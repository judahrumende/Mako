import { financeOverview, readFinanceDatabase } from "./manual-finance.js";
import { growthAccountingReads } from "./growth-accounting.js";
import { financeHistory } from "./finance-history.js";
import { growthCostFingerprint, growthCostSources } from "./growth-cost-sources.js";

const unconfigured = { currency: "AUD", status: "unconfigured", availableCents: null } as const;

function costsCovered(costs: ReturnType<typeof growthCostSources>, rate: number | null, paidCents: number) {
  if (costs.unreportedCalls || costs.pending) return false;
  let nanos = BigInt(costs.reportedMills) * 1_000_000n;
  for (const { charges } of costs.usage) {
    for (const charge of charges) {
      if (charge.status !== "actual" || charge.costNanos === null || charge.costNanos < 0) return false;
      nanos += BigInt(charge.costNanos);
    }
  }
  return nanos === 0n || (rate !== null && rate > 0 && nanos * BigInt(rate) <= BigInt(paidCents) * 1_000_000_000n);
}

export function financePosition() {
  return readFinanceDatabase(db => {
    const now = Date.now();
    const costs = growthCostSources({ requireAgentHistory: true });
    const fingerprint = growthCostFingerprint(costs);
    const { budget, capital } = financeOverview(db, growthAccountingReads(db)).cashCapital(fingerprint, now);
    if (!budget.configured) return unconfigured;
    const history = financeHistory(now, read => read(db));
    const consistent = db.prepare(`SELECT COUNT(*) FROM bank_receipts HAVING
      COUNT(*)=COUNT(DISTINCT upper(trim(statementId))) AND COUNT(*)=COUNT(DISTINCT reference)
      AND COUNT(*)=COUNT(CASE WHEN amountCents>0 AND length(trim(statementId))>0 THEN 1 END)`).get();
    const workers = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='growth_worker_commitments'").get();
    if (!history.opening || !consistent || !workers) {
      throw new Error("Incomplete finance records.");
    }
    let depositsCents = 0;
    let withdrawalsCents = 0;
    let grossReceiptsCents = 0;
    let reversalsCents = 0;
    for (const event of history.ordered) {
      if (event.type === "deposit") depositsCents += event.amountCents;
      if (event.type === "withdrawal") withdrawalsCents -= event.amountCents;
      if (event.type === "payment") grossReceiptsCents += event.amountCents;
      if (event.type === "reversal") reversalsCents -= event.amountCents;
    }
    const receiptsCents = grossReceiptsCents - reversalsCents - capital.cardFeesCents;
    if (receiptsCents !== budget.revenueCents) {
      throw new Error("Settlement and bank records disagree.");
    }
    const recorded = {
      currency: "AUD", openingCents: budget.seedCents - depositsCents + withdrawalsCents,
      depositsCents, withdrawalsCents, capitalCents: budget.seedCents,
      grossReceiptsCents, reversalsCents, feesCents: capital.cardFeesCents, receiptsCents,
      reserveCents: budget.reserveCents,
    };
    if (!capital.reconciled || !capital.review ||
      !costsCovered(costs, capital.review.usdRateCents, capital.review.cashExpensesCents + capital.workerPaidCents)) {
      return { ...recorded, status: "review", availableCents: null };
    }
    const expensesCents = budget.spentCents + capital.workerPaidCents + capital.operatingExpenseCents;
    const cashCents = budget.seedCents + receiptsCents - expensesCents;
    const commitmentsCents = budget.committedCents - budget.spentCents + capital.workerReservedCents +
      capital.review.otherCommitmentsCents;
    const liabilitiesCents = capital.gstCents + capital.review.holdsCents;
    const restrictedCents = Math.max(0, grossReceiptsCents - reversalsCents - capital.acceptedCents);
    return {
      ...recorded, status: "ready", expensesCents, cashCents, commitmentsCents, liabilitiesCents, restrictedCents,
      availableCents: Math.max(0, cashCents - commitmentsCents - budget.reserveCents - liabilitiesCents - restrictedCents),
    };
  }) ?? unconfigured;
}
