import type { Posting } from "./finance-history.js";
import type { growthAccountingReads, GrowthCostAllocation } from "./growth-accounting.js";
import { providerAllocations, sourceHash } from "./provider-allocations.js";
import type { growthCostSources } from "./growth-cost-sources.js";

type Accounting = ReturnType<typeof growthAccountingReads>;
type Capital = ReturnType<Accounting["capital"]>;

function group<T>(rows: T[], key: (row: T) => string | undefined) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (!id) continue;
    const items = groups.get(id);
    if (items) items.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

type Expense = Omit<GrowthCostAllocation, "evidence">;

function total(rows: Expense[], category?: GrowthCostAllocation["category"]) {
  return rows.reduce((sum, row) => !category || row.category === category ? sum + row.amountCents : sum, 0);
}

export function financeResults(accounting: Accounting, capital: Capital, postings: Posting[], purchasesCents: number, now: number,
  source: ReturnType<typeof growthCostSources>) {
  const review = capital.reconciled && capital.review && capital.review.reconciledAt <= now ? capital.review : null;
  const allocations = accounting.costAllocations();
  const sources = accounting.costSources();
  const unassignedCents = sources.reduce((sum, row) => row.target ? sum : sum + row.amountCents, 0);
  const classified: Expense[] = [
    ...allocations.filter(row => !row.target.startsWith("test:")),
    ...sources.flatMap(row => row.target ? [{ ...row, target: row.target }] : []),
  ];
  const byTarget = group(classified, row => row.target);
  const history = new Map(accounting.acceptanceHistory().map(sale => [sale.reference, sale]));
  const active = new Map(capital.sales.map(sale => [sale.reference, sale]));
  const workers = new Map(capital.workers.map(worker => [worker.reference, worker]));
  const issues = [];
  if (!review) issues.push("Review costs, tax and USD conversions in Growth.");
  const payments = group(postings, row => row.reference);
  const charges = providerAllocations(source, review?.usdRateCents ?? null, capital.workers, new Set([...payments.keys(), ...history.keys()]));
  const allocated = review && charges.complete(allocations) &&
    total(allocations, "cash") === review.cashExpensesCents && total(allocations, "labor") === review.laborCents;
  if (review && !allocated) {
    issues.push("Allocate all reconciled cash and labour costs in Growth.");
  }
  const workersConfirmed = capital.workers.every(worker => worker.evidence);
  if (!workersConfirmed) issues.push("Confirm actual Worker costs.");
  const orders = [];
  for (const [reference, events] of payments) {
    const grossCents = events.find(row => row.type === "payment")?.amountCents;
    if (!grossCents) throw new Error("Missing original payment.");
    const refundsCents = events.reduce((sum, row) => row.type === "reversal" ? sum - row.amountCents : sum, 0);
    const feesCents = events.reduce((sum, row) => row.type === "expense" ? sum - row.amountCents : sum, 0);
    const original = history.get(reference);
    const sale = active.get(reference);
    const worker = workers.get(reference);
    const direct = byTarget.get(reference) ?? [];
    const acquisition = byTarget.get(`acquisition:${reference}`) ?? [];
    const acquisitionCents = acquisition.length ? total(acquisition) : null;
    const laborCents = direct.some(row => row.category === "labor") ? total(direct, "labor") : null;
    const workerCents = worker && !worker.evidence ? null : worker?.actualCents ?? 0;
    const assignedDelivery = workerCents === null ? null : total(direct, "cash") + workerCents;
    const deliveryFloor = capital.deliveryCosts.get(reference);
    const deliveryCents = deliveryFloor !== undefined && assignedDelivery !== null && assignedDelivery >= deliveryFloor ? assignedDelivery : null;
    const gstCents = capital.missingTax.includes(reference) ? null : sale?.gstCents ?? (refundsCents === grossCents ? 0 : null);
    const missing = [];
    if (!sale && refundsCents !== grossCents) missing.push("Active settlement and delivery acceptance");
    if (gstCents === null) missing.push("GST");
    if (deliveryCents === null) missing.push("Delivery cost allocation");
    if (acquisitionCents === null) missing.push("Acquisition cost");
    if (laborCents === null) missing.push("Owner labour");
    const contributionCents = !issues.length && !missing.length && !unassignedCents &&
      gstCents !== null && acquisitionCents !== null && laborCents !== null && deliveryCents !== null
      ? grossCents - refundsCents - gstCents - feesCents - acquisitionCents - laborCents - deliveryCents : null;
    orders.push({ reference, accepted: Boolean(sale), acceptedAt: original?.acceptedAt ?? null,
      grossCents, refundsCents, feesCents, gstCents, acquisitionCents, deliveryCents, workerCents, laborCents,
      missing, contributionCents });
  }
  const references = new Set(orders.map(row => row.reference));
  if ([...history.keys()].some(reference => !references.has(reference))) issues.push("Missing payment history.");
  if (orders.some(order => order.missing.length)) issues.push("Check missing order evidence.");
  const profitCents = !issues.length && review ? capital.acceptedCents - capital.gstCents - capital.cardFeesCents -
    purchasesCents - capital.workerPaidCents - capital.operatingPaidCents - review.cashExpensesCents - review.laborCents : null;
  return {
    period: "All time", through: now, reconciledAt: review?.reconciledAt ?? null, currency: "AUD",
    thirtyDayProfitCents: null, thirtyDayBlocker: "Cumulative expense records do not establish 30 days of reconciled Profit.",
    acceptedCents: capital.acceptedCents, gstCents: capital.missingTax.length ? null : capital.gstCents, feesCents: capital.cardFeesCents,
    purchasesCents, operatingPaidCents: capital.operatingPaidCents, workerCents: workersConfirmed ? capital.workerPaidCents : null, cashExpensesCents: review?.cashExpensesCents ?? null,
    laborCents: review?.laborCents ?? null, sharedCents: allocated && !unassignedCents ? total(byTarget.get("shared") ?? []) : null,
    unassignedCents, profitCents, issues, orders,
    corrections: accounting.corrections().map(({ sourceId, ...row }) => ({
      ...row, sourceHash: sourceHash(sourceId),
    })),
    allocations: [...classified, ...sources.filter(row => !row.target)].map(({ sourceId, category, target, amountCents }) => ({
      sourceHash: sourceHash(sourceId), category, target, amountCents,
    })),
  };
}
