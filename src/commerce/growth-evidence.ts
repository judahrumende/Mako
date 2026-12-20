import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory } from "../fleet-paths.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting, growthAccountingReads } from "../growth-accounting.js";
import { growthCostFingerprint, growthCostSources } from "../growth-cost-sources.js";
import { evaluateGrowth } from "../growth-policy.js";
import { createGrowthPilotStore, readGrowthPilots } from "../growth-pilots.js";
import { salesOrderHistory, salesTaxEvidence, salesDemandJobs } from "../sales.js";
import { exactPayment } from "../payment-evidence.js";

const chief = "chief-of-staff";

type Report = { id: string; invoiceId: string; amountCents: number; deliveryReceipt: string | null };

function salesOrders() {
  const file = path.join(agentDirectory(chief), "bank-orders.db");
  if (!fs.existsSync(file)) return [];
  const history = salesOrderHistory();
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const rows = new Map(db.prepare<[], Report>("SELECT id,invoiceId,amountCents,deliveryReceipt FROM bank_report_orders WHERE catalogFingerprint IS NOT NULL").all()
      .map(row => [row.id, row]));
    return history.flatMap(link => {
      const report = rows.get(link.orderId);
      return report ? [{ ...link, ...report }] : [];
    });
  } finally {
    db.close();
  }
}

type WriteFinance = Parameters<Parameters<typeof withFinanceDatabase>[0]>[1];
export type Finance = Pick<WriteFinance,"orderPayments"|"orderReversals"|"exactPayment"|"cashCapital"|"cardRoutes"|"cardFeeHistory"> & {
  cardAdjustmentHistory:()=>{reference:string;refundCents:number}[];
};

export function currentObligations(db: Database.Database, finance: Finance, now = Date.now(), growth=growthAccountingReads(db)) {
  const payments = finance.orderPayments(chief, now);
  const tax = new Map(salesTaxEvidence().map(row => [row.orderId, row.gstCents]));
  const accepted = new Set(growth.accepted(now).map(sale => sale.reference));
  const pilots = readGrowthPilots(db,now).map(pilot => ({ ...pilot, accepted: accepted.has(pilot.reference) }));
  const orders = salesOrders().map(order => ({
    ...order, paid: Boolean(exactPayment(payments, { agent: chief, reference: order.invoiceId, amountCents: order.amountCents })),
    accepted: accepted.has(order.invoiceId),
    gstCents: tax.get(order.id) ?? null,
  }));
  return { payments, orders, pilots };
}

export function growthEvidence(db: Database.Database, finance: Finance, now = Date.now(), growth=growthAccountingReads(db)) {
  let source: ReturnType<typeof growthCostSources> | null = null;
  try { source = growthCostSources(); } catch {}
  const sourceFingerprint = source ? growthCostFingerprint(source) : null;
  const { budget, capital } = finance.cashCapital(sourceFingerprint, now);
  const { orders, pilots } = currentObligations(db, finance, now, growth);
  const fees = new Map(finance.cardFeeHistory().map(row => [row.reference, row.feeCents]));
  const paidPreorders = pilots.filter(pilot => pilot.kind === "product" && pilot.activePaid && pilot.cancelledAt === null);
  const paidPreorderCustomers = Math.min(new Set(paidPreorders.map(pilot => pilot.customerId)).size,
    new Set(paidPreorders.map(pilot => pilot.buyerEmail)).size);
  const costAllocations = growth.costAllocations();
  const attributedCash = costAllocations.filter(row => row.category === "cash").reduce((sum, row) => sum + row.amountCents, 0);
  const attributedLabor = costAllocations.filter(row => row.category === "labor").reduce((sum, row) => sum + row.amountCents, 0);
  const unallocatedCash = Math.max(0, (capital.review?.cashExpensesCents ?? 0) - attributedCash);
  const unallocatedLabor = Math.max(0, (capital.review?.laborCents ?? 0) - attributedLabor);
  const historicalAcceptance = new Map(growth.acceptanceHistory().map(sale => [sale.reference, sale]));
  const costs = new Map(orders.map(order => {
    const allocations = costAllocations.filter(row => row.target === order.invoiceId);
    const worker = capital.workers.find(row => row.reference === order.invoiceId);
    const cash = allocations.filter(row => row.category === "cash" && row.purpose !== "support")
      .reduce((sum, row) => sum + row.amountCents, 0);
    const support = allocations.filter(row => row.category === "cash" && row.purpose === "support")
      .reduce((sum, row) => sum + row.amountCents, 0);
    const labor = allocations.filter(row => row.category === "labor").reduce((sum, row) => sum + row.amountCents, 0);
    const directCost = Math.max(historicalAcceptance.get(order.invoiceId)?.deliveryCostCents ?? 0, cash + (worker?.actualCents ?? 0)) +
      support + (fees.get(order.invoiceId) ?? 0);
    return [order.invoiceId, { directCost, labor, worker }] as const;
  }));
  const economicSales = capital.sales.map(sale => {
    const cost = costs.get(sale.reference);
    return { ...sale, deliveryCostCents: (cost?.directCost ?? sale.deliveryCostCents) + (cost?.labor ?? 0) + (sale.gstCents ?? 0) };
  });
  const policyInput = {
    ...capital, sales: economicSales, configured: budget.configured, paidPreorderCustomers,
    fundedOrders: orders.filter(order => order.paid && !order.deliveryReceipt).length,
    economicCostsComplete: unallocatedCash === 0 && unallocatedLabor === 0 &&
      costAllocations.every(row=>!!row.purpose) && source !== null &&
      source.usage.every(agent => agent.charges.every(charge => charge.status === "actual" && charge.costNanos !== null)),
  };
  return { budget, capital, orders, pilots, paidPreorders, policyInput, source, costs,
    costAllocations, unallocatedCash, unallocatedLabor };
}

type AuthorityFacts = ReturnType<typeof growthEvidence>;

export function providerCostEvidence(source: AuthorityFacts["source"], orders: AuthorityFacts["orders"]) {
  if (!source) return null;
  const jobAttribution = new Map(salesDemandJobs().map(link => [link.jobId, link.experimentId]));
  const refs = new Set(orders.map(order => order.invoiceId));
  return source.usage.flatMap(agent => agent.charges.map(charge => ({
    sourceId: `PROVIDER:${agent.agent}:${charge.attemptId}`.toUpperCase(), agentId: agent.agent,
    jobId: charge.jobId, provider: charge.provider, costNanos: charge.status === "actual" ? charge.costNanos : null,
    target: charge.jobId && refs.has(charge.jobId) ? charge.jobId
      : charge.jobId && jobAttribution.has(charge.jobId) ? `test:${jobAttribution.get(charge.jobId)}` : null,
  })));
}

type AuthoritySnapshot = Pick<AuthorityFacts, "orders" | "pilots"> &
  { workers: Array<{ reference: string; releasedAt?: number | null }> } &
  Pick<AuthorityFacts["capital"], "reconciled" | "review" | "availableCents" | "growthAvailableCents"> &
  Pick<ReturnType<typeof evaluateGrowth>, "methods">;

export function growthWorkerAuthority(snapshot: AuthoritySnapshot, now = Date.now()) {
  const usedReferences = new Set(snapshot.workers
    .filter(worker => worker.releasedAt == null)
    .map(worker => worker.reference));
  const fundedReferences = [
    ...snapshot.orders.filter(order => order.paid && !order.deliveryReceipt).map(order => ({
      reference: order.invoiceId, methods: [9],
    })),
    ...snapshot.pilots.filter(pilot => pilot.activePaid && !pilot.accepted && pilot.cancelledAt === null &&
      (pilot.kind === "product" ? !pilot.fulfilled : pilot.state === "paid" &&
        pilot.period === new Date(now).toISOString().slice(0, 7))).map(pilot => ({
      reference: pilot.reference, methods: pilot.kind === "product" ? [5, 8, 10] : [1, 2, 3],
    })),
  ].filter(order => !usedReferences.has(order.reference));
  const rate = snapshot.reconciled ? snapshot.review?.usdRateCents : null;
  return { methods: snapshot.methods, fundedReferences, rate,
    reconciled: snapshot.reconciled, availableUsdCents: rate ? Math.floor(snapshot.availableCents * 100 / rate) : 0,
    growthUsdCents: rate ? Math.floor(snapshot.growthAvailableCents * 100 / rate) : 0 };
}

export function proposalEvidence(db: Database.Database, finance: Finance) {
  const now = Date.now();
  const { budget, capital, orders, pilots, policyInput } = growthEvidence(db, finance, now);
  const policy = evaluateGrowth(policyInput, now);
  return {
    configured: budget.configured, stage: policy.stage, availableCents: capital.availableCents,
    orders, workers: capital.workers, review: capital.review,
    authority: growthWorkerAuthority({ ...capital, orders, pilots, ...policy }, now),
  };
}

export function growthProposalAuthority() {
  return withFinanceDatabase((db, finance) => db.transaction(() => proposalEvidence(db, finance))());
}

export function growthWorkerActive(agentId: string) {
  return withFinanceDatabase((db, finance) => {
    const accounting = growthAccounting(db);
    const worker = accounting.allocations().find(row => row.agentId === agentId);
    if (!worker) return true;
    const now = Date.now();
    const pilot = createGrowthPilotStore(db, finance).byReference(worker.reference, now);
    const order = pilot ? undefined : salesOrders().find(row => row.invoiceId === worker.reference);
    const funded = pilot ? pilot.activePaid && pilot.cancelledAt === null &&
      (pilot.kind !== "monitoring" || pilot.period === new Date(now).toISOString().slice(0, 7)) :
      order && finance.exactPayment({ agent: chief, reference: order.invoiceId, amountCents: order.amountCents }, now);
    return worker.closedAt === null && Boolean(funded) &&
      !accounting.accepted(now).some(sale => sale.reference === worker.reference) &&
      (worker.amountCents === 0 ? worker.actualCents === 0 : worker.actualCents < worker.amountCents);
  });
}
