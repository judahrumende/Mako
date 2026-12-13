import { financeOverview, readFinanceDatabase } from "./manual-finance.js";
import { growthAccountingReads, type growthWorkerCommitments, type GrowthReconciliation } from "./growth-accounting.js";
import { checkedFinancePostings } from "./finance-history.js";
import { growthCostFingerprint, growthCostSources } from "./growth-cost-sources.js";

const unconfigured = { currency: "AUD", status: "unconfigured", availableCents: null } as const;

function costsCovered(costs: ReturnType<typeof growthCostSources>, review: GrowthReconciliation,
  workers: ReturnType<typeof growthWorkerCommitments>) {
  if (costs.unreportedCalls || costs.unreportedReadCalls || costs.pending) return false;
  const audCentsPerUsd = review.usdRateCents;
  const covered = (usdNanos: bigint, paidCents: number) => usdNanos === 0n ||
    (audCentsPerUsd !== null && audCentsPerUsd > 0 && usdNanos * BigInt(audCentsPerUsd) <= BigInt(paidCents) * 1_000_000_000n);
  const workerCosts = new Map(workers.map(worker => [worker.agentId, worker.actualCents]));
  let operatingNanos = BigInt(costs.reportedMills) * 1_000_000n;
  for (const { agent, charges } of costs.usage) {
    let nanos = 0n;
    for (const charge of charges) {
      if (charge.status !== "actual" || charge.costNanos === null || charge.costNanos < 0) return false;
      nanos += BigInt(charge.costNanos);
    }
    const workerPaidCents = workerCosts.get(agent);
    if (workerPaidCents === undefined) operatingNanos += nanos;
    else if (!covered(nanos, workerPaidCents)) return false;
  }
  return covered(operatingNanos, review.cashExpensesCents);
}

export function financePosition() {
  return readFinanceDatabase(db => {
    const now = Date.now();
    const costs = growthCostSources({ requireAgentHistory: true });
    const fingerprint = growthCostFingerprint(costs);
    const { budget, capital } = financeOverview(db, growthAccountingReads(db)).cashCapital(fingerprint, now);
    if (!budget.configured) return unconfigured;
    let depositsCents = 0;
    let withdrawalsCents = 0;
    let grossReceiptsCents = 0;
    let reversalsCents = 0;
    for (const event of checkedFinancePostings(db, now)) {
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
      currency: "AUD", openingCents: budget.seedCents - depositsCents + withdrawalsCents,
      depositsCents, withdrawalsCents, capitalCents: budget.seedCents,
      grossReceiptsCents, reversalsCents, feesCents: capital.cardFeesCents, receiptsCents,
      reserveCents: budget.reserveCents,
    };
    if (!capital.reconciled || !capital.review ||
      !costsCovered(costs, capital.review, capital.workers)) {
      return { ...recorded, status: "review", availableCents: null };
    }
    const expensesCents = budget.spentCents + capital.workerPaidCents + capital.operatingExpenseCents;
    const cashCents = budget.seedCents + receiptsCents - expensesCents;
    const commitmentsCents = budget.committedCents - budget.spentCents + capital.workerReservedCents +
      capital.review.otherCommitmentsCents;
    const liabilitiesCents = capital.gstCents + capital.review.holdsCents;
    return {
      ...recorded, status: "ready", expensesCents, cashCents, commitmentsCents, liabilitiesCents, restrictedCents,
      availableCents: capital.unrestrictedCashCents,
    };
  }) ?? unconfigured;
}
