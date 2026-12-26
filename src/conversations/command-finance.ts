import { createHash } from "node:crypto";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { readCustomerPaymentLedger } from "../commerce/customer-payment-ledger.js";
import { launchDeadline } from "../commerce/owner-clock.js";
import { projectOwnerProgress } from "../commerce/owner-progress.js";
import { activePayments } from "../payment-evidence.js";
import { financeProjection, readFinanceDatabase } from "../manual-finance.js";

type Scope = { kind: string };
const links = {
  budget: "/finance?tab=overview", payments: "/finance?tab=invoices", settlement: "/finance",
  costs: "/finance?tab=growth", payouts: "/finance?tab=goals", usage: "/finance?tab=model-costs",
};
type Source = keyof typeof links;
type Row = { key: string; source: Source; recorded?: number | null; calculated?: number | null;
  currency: "AUD" | "USD"; reason?: string; [detail: string]: unknown };

function money(cents: number | null, prefix = "A$") {
  return cents === null ? "unknown" : prefix + (cents / 100).toLocaleString("en-AU", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
}

const date = (at: number) => new Date(at).toLocaleString("en-AU", {
  timeZone: "Australia/Perth", dateStyle: "medium", timeStyle: "medium",
}) + " AWST";

// Use the Owner ledger's inclusive cutoffs, including the original balance before
// any later reversal. The new reporting target must not change spending authority.
type Progress = ReturnType<typeof projectOwnerProgress>;

function payoutGaps(state: Progress | undefined, launch: number) {
  return [100_000, 3_000_000].map((targetCents, index) => {
    const milestone = state?.clock.milestones[index];
    const deadline = milestone?.deadline ?? launchDeadline(launch, index);
    const paidAtDeadlineCents = milestone?.paidAtDeadlineCents ?? null;
    return {
      key: index === 0 ? "weeklyGap" : "monthlyGap", source: "payouts" as const, currency: "AUD" as const,
      policyVersion: 2, launch, deadline, targetCents, paidAtDeadlineCents,
      calculated: state ? Math.max(0, targetCents - state.clock.paidCents) : null,
      ...(!state && { reason: "missing_receipts" }),
      gapAtDeadlineCents: paidAtDeadlineCents === null ? null : Math.max(0, targetCents - paidAtDeadlineCents),
      previousPolicy: index === 0 ? null : { version: 1, targetCents: 1_000_000,
        gapAtDeadlineCents: paidAtDeadlineCents === null ? null : Math.max(0, 1_000_000 - paidAtDeadlineCents) },
    };
  });
}

// Isolate unavailable evidence. A damaged settlement or usage store must not
// make a known starting budget disappear or turn missing receipts into zero.
function observe<T>(read: () => T) {
  try { return read(); } catch { return undefined; }
}

function financeEvidence(launch: number | null, now: number) {
  return readFinanceDatabase(db => {
    const finance = financeProjection(db);
    const budget = finance.baseBudget();
    const evidence = observe(() => {
      const progress = projectOwnerProgress(db, launch, now);
      const { capital } = finance.cashCapital(progress.fingerprint, now);
      const reversed = new Set(db.prepare<[number], string>(
        "SELECT reference FROM bank_reversals WHERE reversedAt <= ?").pluck().all(now));
      const payments = new Map(activePayments(db, now).map(p => [p.reference, p.amountCents]));
      return { progress, capital, reversed, payments };
    });
    return { budget, ...evidence };
  });
}

function providerCost(progress?: Progress) {
  if (!progress) return null;
  let nanos = 0;
  for (const { charges } of progress.costs.usage) {
    for (const { status, costNanos } of charges) {
      if (status !== "actual" || costNanos === null || costNanos < 0 || !Number.isSafeInteger(costNanos)) return null;
      nanos += costNanos;
    }
  }
  return Number.isSafeInteger(nanos) ? nanos : null;
}

export function answerFinanceQuestion(request: {
  text: string; scope: Scope; modelSelection?: unknown; workMode?: string; attachments?: unknown[];
}, observedAt: number) {
  if (request.modelSelection != null || request.attachments?.length || (request.workMode && request.workMode !== "text")) return;
  if (!/^what have i earned, what can i spend and what have i actually received[?.]?$/i.test(request.text.trim())) return;
  return readCommandFinance(request.scope, observedAt);
}

export function readCommandFinance(scope: Scope, observedAt: number) {
  if (process.env.ARCHIPELAGO_COMMAND_CENTRE_FINANCE !== "1" || scope.kind !== "portfolio") return;
  const clock = observe(() => {
    const { launch } = commercialLaunchClock(observedAt);
    if (launch !== null && (!Number.isSafeInteger(launch) || launch < 0 || launch > observedAt)) return;
    return { launch };
  });
  const launch = clock?.launch ?? null;
  const accounts = observe(() => financeEvidence(launch, observedAt));
  const { budget, progress, capital, reversed, payments } = accounts ?? {};
  const ledger = observe(() => readCustomerPaymentLedger(observedAt));
  const customer = ledger?.payments.filter(p => p.currency === "AUD" && p.state !== "test");
  const total = customer?.reduce((n, p) => n + p.netCents, 0);
  const customerCents = !ledger || ledger.review.length || total === undefined || !Number.isSafeInteger(total)
    || (!customer?.length && (!progress || progress.revenueCents > 0)) ? null : total;
  const incomplete = !payments || !ledger || !!ledger.review.length || customer?.some(p =>
    p.netCents > 0 && !reversed?.has(p.reference) && payments.get(p.reference) !== p.netCents);
  const seed = budget?.configured ? budget.seedCents : null;
  const spendable = budget?.configured && capital ? capital.availableCents : null;
  const paid = launch === null || !progress ? null : progress.clock.paidCents;
  const profit = incomplete ? null : progress?.profitCents ?? null;
  const settled = incomplete ? null : progress?.revenueCents ?? null;
  const gaps = launch === null ? [] : payoutGaps(progress, launch);
  const review = capital?.review;
  const nanos = providerCost(progress);
  const usd = nanos === null ? null : Math.round(nanos / 10_000_000);
  const rows: Row[] = [
    { key: "seed", recorded: seed, currency: "AUD", source: "budget" },
    { key: "reserve", recorded: budget?.configured ? budget.reserveCents : null, currency: "AUD", source: "budget" },
    { key: "spendable", calculated: spendable, currency: "AUD", source: "budget" },
    { key: "customerPayments", recorded: customerCents, currency: "AUD", source: "payments" },
    { key: "settlement", recorded: settled, currency: "AUD", source: "settlement",
      reversedCount: reversed?.size, ...(incomplete && { reason: "incomplete_settlement" }) },
    { key: "providerCosts", recorded: usd, currency: "USD", source: "usage", costNanos: nanos },
    { key: "approvedPurchases", recorded: budget ? budget.committedCents - budget.spentCents : null,
      currency: "AUD", source: "budget" },
    { key: "paidPurchases", recorded: budget?.spentCents ?? null, currency: "AUD", source: "budget" },
    { key: "cashExpenses", recorded: review?.cashExpensesCents ?? null, currency: "AUD", source: "costs" },
    { key: "labor", recorded: review?.laborCents ?? null, currency: "AUD", source: "costs" },
    { key: "holds", recorded: review?.holdsCents ?? null, currency: "AUD", source: "costs" },
    { key: "otherCommitments", recorded: review?.otherCommitmentsCents ?? null, currency: "AUD", source: "costs" },
    { key: "profit", calculated: profit, currency: "AUD", source: "costs",
      ...(profit === null && { reason: incomplete ? "incomplete_settlement" : "missing_costs" }) },
    { key: "ownerReceipts", recorded: paid, currency: "AUD", source: "payouts", launch,
      ...(paid === null && { reason: !clock ? "missing_launch" : launch === null ? "pre_launch" : "missing_receipts" }) },
    ...gaps,
  ];
  for (const row of rows) {
    const amount = row.recorded ?? row.calculated;
    if (amount != null && !Number.isSafeInteger(amount)) throw Error("Invalid finance amount");
    if (row.recorded === null || row.calculated === null) row.reason ??= "missing_" + row.source;
  }
  const sources = [...new Set(rows.map(row => row.source))].map(id => {
    const claims = rows.filter(row => row.source === id);
    const missing = claims.filter(row => row.reason && row.reason !== "pre_launch").length;
    const available = missing < claims.length || (id === "payouts" && launch !== null);
    return {
      id, kind: "finance", href: links[id], observedAt: available ? observedAt : null,
      availability: !available ? "missing" : missing ? "partial" : "current",
      revision: available ? createHash("sha256").update(JSON.stringify(claims)).digest("hex") : null,
    };
  });
  const missing = rows.filter(row => row.reason && row.reason !== "pre_launch").length;
  const output = [
    `Reconciled net profit ${money(profit)}. Spendable now ${money(spendable)}.`,
    !clock ? "Commercial launch evidence is unavailable." : launch === null ? "Pre-launch. The payout clock has not started." :
      `Verified Owner receipts since ${date(launch)} total ${money(paid)}.`,
    `Customer payments (net) ${money(customerCents)}. Confirmed settlements ${money(settled)}.`,
    `Operating funds ${money(seed)}. Protected reserve ${money(budget?.configured ? budget.reserveCents : null)}.`,
    "Deposits and allocations do not count as earnings.",
    `Model costs ${nanos !== null && nanos > 0 && nanos < 5_000_000 ? "under US$0.01" : money(usd, "US$")}.`,
    gaps.length ? "The same receipts count towards both goals." : "",
    ...gaps.map(g => `${g.key === "weeklyGap" ? "Seven days" : "One calendar month"} · ${money(g.targetCents)} by ${date(g.deadline)}. Current gap ${money(g.calculated)}.` +
      (g.gapAtDeadlineCents === null ? "" : ` Gap at deadline ${money(g.gapAtDeadlineCents)}.`)),
    gaps[1]?.previousPolicy?.gapAtDeadlineCents != null
      ? `The prior A$10,000 monthly policy had a ${money(gaps[1].previousPolicy.gapAtDeadlineCents)} gap at that deadline.` : "",
    incomplete ? "Incomplete settlement evidence. Check Finance before relying on these totals." : "",
    !incomplete && profit === null ? "Costs are missing or unreconciled." : "",
    reversed?.size ? "Reversed settlements are excluded from current totals." : "",
    `Checked ${date(observedAt)}.`,
  ].filter(Boolean).join(" ");
  return {
    version: 1 as const, kind: "answer", operationType: "finance", state: "completed" as const, observedAt,
    output, currency: "AUD", period: "all_time", rows, sources, coverage: { assessed: rows.length - missing, missing, total: rows.length },
    next: ["View Finance"], jobId: null, approvalId: null,
  };
}
