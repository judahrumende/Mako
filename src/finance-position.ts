import { financeOverview, readFinanceDatabase } from "./manual-finance.js";
import { growthAccountingReads } from "./growth-accounting.js";
import { checkedFinancePostings } from "./finance-history.js";
import { financeResults } from "./finance-results.js";
import { growthCostSources, netToolNanos } from "./growth-cost-sources.js";
import { convertedCents, sourceHash, providerId } from "./provider-allocations.js";
import { payoutCalendar } from "./operating-expenses.js";

const unconfigured = { currency: "AUD", status: "unconfigured", availableCents: null } as const;

function providerExpenses(source: ReturnType<typeof growthCostSources>, rate: number | null) {
  const models = source.usage.flatMap(({ agent, charges }) => charges.map(charge => ({ agent, ...charge,
    sourceHash: sourceHash(providerId(agent, charge.attemptId)),
    audCents: charge.costNanos === null ? null : convertedCents(BigInt(charge.costNanos), rate) })));
  const unmatched = models.filter(model => model.costNanos === null).length + source.unreportedCalls + source.unreportedReadCalls;
  const toolCents = source.pending || source.unreportedCalls || source.unreportedReadCalls ? null : convertedCents(netToolNanos(source), rate);
  const audCents = unmatched || !rate || toolCents === null ? null :
    models.reduce<number | null>((sum, model) => sum === null || model.audCents === null ? null : sum + model.audCents, toolCents);
  const { reservedMills, reportedMills, research, email, outstandingInboxCharges, unreportedCalls, unreportedReadCalls } = source;
  const tools = { reservedMills, reportedMills, statementMills: source.statementMills, creditMills: source.creditMills, research, email,
    reportedCharges: source.reportedCharges, outstanding: outstandingInboxCharges, unmatchedReservations: source.unmatchedReservations,
    unreportedCalls, unreportedReadCalls, pending: source.pending !== null, pendingMills: source.pending?.mills ?? null,
    audCents: toolCents, sourceHash: sourceHash("PROVIDER:TOOLS") };
  return { currency: "USD", models, tools, unmatched, audCents, audCentsPerUsd: rate };
}

export function financePosition() {
  const source = growthCostSources();
  const withoutBudget = () => ({ ...unconfigured, providerExpenses: providerExpenses(source, null) });
  return readFinanceDatabase(db => {
    const now = Date.now();
    const accounting = growthAccountingReads(db);
    const { budget, capital } = financeOverview(db, accounting).cashCapital(source, now);
    if (!budget.configured) return withoutBudget();
    let depositsCents = 0;
    let withdrawalsCents = 0;
    let grossReceiptsCents = 0;
    let reversalsCents = 0;
    const postings = checkedFinancePostings(db, now);
    for (const event of postings) {
      if (event.type === "deposit") depositsCents += event.amountCents;
      if (event.type === "withdrawal") withdrawalsCents -= event.amountCents;
      if (event.type === "payment") grossReceiptsCents += event.amountCents;
      if (event.type === "reversal") reversalsCents -= event.amountCents;
    }
    const receiptsCents = grossReceiptsCents - reversalsCents - capital.cardFeesCents;
    const restrictedCents = grossReceiptsCents - reversalsCents - capital.acceptedCents;
    if (receiptsCents !== budget.revenueCents || restrictedCents < 0) {
      throw new Error("Settlement and bank records disagree.");
    }
    const recorded = {
      results: financeResults(accounting, capital, postings, budget.spentCents, now, source),
      providerExpenses: providerExpenses(source, capital.reconciled ? capital.review?.usdRateCents ?? null : null),
      currency: "AUD", openingCents: budget.seedCents - depositsCents + withdrawalsCents,
      depositsCents, withdrawalsCents, capitalCents: budget.seedCents,
      grossReceiptsCents, reversalsCents, feesCents: capital.cardFeesCents, receiptsCents,
      reserveCents: budget.reserveCents,
      ownerPayout: {
        verifiedCents: capital.verifiedPayoutCents,
        pendingCents: capital.payoutState.pendingCents,
        restorationCents: capital.payoutState.restorationCents,
        legacyCents: capital.payoutState.legacyCents,
        allocation: capital.payout,
        calendar: payoutCalendar(capital.payoutStartedAt, now, capital.payoutState),
      },
    };
    if (!capital.reconciled || !capital.review) {
      return { ...recorded, status: "review", availableCents: null };
    }
    const expensesCents = budget.spentCents + capital.workerPaidCents + capital.operatingExpenseCents + capital.operatingPaidCents + capital.payoutFeeCents;
    const cashCents = budget.seedCents + receiptsCents - expensesCents - capital.outgoingPayoutCents;
    const commitmentsCents = budget.committedCents - budget.spentCents + capital.workerReservedCents +
      capital.review.otherCommitmentsCents + capital.operatingReservedCents;
    const liabilitiesCents = capital.gstCents + capital.review.holdsCents;
    return {
      ...recorded, status: "ready", expensesCents, cashCents, commitmentsCents, liabilitiesCents, restrictedCents,
      availableCents: capital.unrestrictedCashCents,
    };
  }) ?? withoutBudget();
}
