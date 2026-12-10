import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { agentDirectory } from "../fleet-paths.js";
import { cents, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint, growthCostSources } from "../growth-cost-sources.js";
import { evaluateGrowth } from "../growth-policy.js";
import { createGrowthPilotStore, growthPilotCatalog } from "../growth-pilots.js";
import { queueSalesReview, salesOrderHistory, salesSearchStatus, salesText, salesCustomerReview, salesDemandAttribution, salesDemandHistory, salesTaxEvidence, salesOrganizationIds, salesDemandJobs } from "../sales.js";
import { bankPayment } from "../order-operations.js";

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

function inspectGrowth(db: Database.Database, finance: Parameters<Parameters<typeof withFinanceDatabase>[0]>[1]) {
  const { budget, capital } = finance.cashCapital();
  const receipts = new Map(finance.orderPayments(chief).map(row => [row.reference, row]));
  const fees = new Map(finance.cardFeeHistory().map(row => [row.reference, row.feeCents]));
  const heldCardReferences = finance.orderReversals(chief);
  const cardReferences = new Set(finance.cardRoutes(chief).map(row => row.reference));
  const adjusted = new Map<string, number>();
  for (const debit of finance.cardAdjustmentHistory()) adjusted.set(debit.reference, (adjusted.get(debit.reference) ?? 0) + debit.refundCents);
  const tax = new Map(salesTaxEvidence().map(row => [row.orderId, row.gstCents]));
  const accepted = new Set(capital.sales.map(sale => sale.reference));
  const pilots = createGrowthPilotStore(db, finance).list().map(pilot => ({ ...pilot, accepted: accepted.has(pilot.reference) }));
  const orders = salesOrders().map(order => ({
    ...order, paid: receipts.get(order.invoiceId)?.amountCents === order.amountCents,
    accepted: accepted.has(order.invoiceId),
    gstCents: tax.get(order.id) ?? null,
  }));
  const paidPreorders = pilots.filter(pilot => pilot.kind === "product" && pilot.activePaid && pilot.cancelledAt === null);
  const paidPreorderCustomers = Math.min(new Set(paidPreorders.map(pilot => pilot.customerId)).size,
    new Set(paidPreorders.map(pilot => pilot.buyerEmail)).size);
  const reconciled = capital.reconciled;
  const outcomes = salesCustomerReview();
  const latestOutcomes = new Map(outcomes.map(outcome => [outcome.orderId, outcome]));
  const latestCorrection = new Map(outcomes.filter(outcome => outcome.kind !== "feedback").map(outcome => [outcome.orderId, outcome]));
  const today = new Date().toISOString().slice(0, 10);
  const latestOrder = new Map(orders.map(order => [order.leadId, order.id]));
  const dueFollowUps = orders.filter(order => {
    const outcome = latestOutcomes.get(order.id);
    return order.paid && order.accepted && outcome?.followUpAllowed && outcome.followUpPermission &&
      outcome.nextUpdateOn && outcome.nextUpdateOn <= today && latestOrder.get(order.leadId) === order.id;
  });
  const corrections = orders.filter(order => order.paid && latestCorrection.get(order.id)?.kind === "correction");
  const demand = salesSearchStatus().demandTest;
  const costAllocations = growthAccounting(db).costAllocations();
  const attributedCash = costAllocations.filter(row => row.category === "cash").reduce((sum, row) => sum + row.amountCents, 0);
  const attributedLabor = costAllocations.filter(row => row.category === "labor").reduce((sum, row) => sum + row.amountCents, 0);
  const unallocatedCash = Math.max(0, (capital.review?.cashExpensesCents ?? 0) - attributedCash);
  const unallocatedLabor = Math.max(0, (capital.review?.laborCents ?? 0) - attributedLabor);
  const experiments = salesDemandHistory();
  const attribution = new Map(salesDemandAttribution().map(link => [link.orderId, link.experimentId]));
  const jobAttribution = new Map(salesDemandJobs().map(link => [link.jobId, link.experimentId]));
  let providerCosts: { sourceId: string; agentId: string; jobId: string | null; provider: string; costNanos: number | null; target: string | null }[] | null = null;
  try {
    const source = growthCostSources();
    const refs = new Set(orders.map(order => order.invoiceId));
    providerCosts = source.usage.flatMap(agent => agent.charges.map(charge => ({
      sourceId: `PROVIDER:${agent.agent}:${charge.attemptId}`.toUpperCase(), agentId: agent.agent,
      jobId: charge.jobId, provider: charge.provider, costNanos: charge.status === "actual" ? charge.costNanos : null,
      target: charge.jobId && refs.has(charge.jobId) ? charge.jobId
        : charge.jobId && jobAttribution.has(charge.jobId) ? `test:${jobAttribution.get(charge.jobId)}` : null,
    })));
  } catch {}
  const acceptedByReference = new Map(capital.sales.map(sale => [sale.reference, sale]));
  const historicalAcceptance = new Map(growthAccounting(db).acceptanceHistory().map(sale => [sale.reference, sale]));
  const firstAccepted = new Map<string, string>();
  for (const sale of [...capital.sales].sort((a, b) => a.acceptedAt - b.acceptedAt || a.reference.localeCompare(b.reference))) {
    if (!firstAccepted.has(sale.customerId)) firstAccepted.set(sale.customerId, sale.reference);
  }
  const ownerMinutes = new Map<string, number>();
  for (const outcome of outcomes) ownerMinutes.set(outcome.orderId, (ownerMinutes.get(outcome.orderId) ?? 0) + outcome.minutes);
  const dueRenewals = new Map<string, boolean>();
  for (const order of orders) {
    const outcome = latestOutcomes.get(order.id);
    const acceptance = acceptedByReference.get(order.invoiceId);
    if (!acceptance || !outcome?.nextUpdateOn || outcome.nextUpdateOn > today) continue;
    const key = `${acceptance.customerId}:${outcome.nextUpdateOn.slice(0, 7)}`;
    const renewed = orders.some(other => {
      const sale = acceptedByReference.get(other.invoiceId);
      return other.id !== order.id && sale?.customerId === acceptance.customerId && sale.acceptedAt > acceptance.acceptedAt;
    });
    dueRenewals.set(key, Boolean(dueRenewals.get(key) || renewed));
  }
  const economics = orders.map(order => {
    const sale = acceptedByReference.get(order.invoiceId);
    const costs = costAllocations.filter(row => row.target === order.invoiceId);
    const worker = capital.workers.find(row => row.reference === order.invoiceId);
    const cash = costs.filter(row => row.category === "cash").reduce((sum, row) => sum + row.amountCents, 0);
    const labor = costs.filter(row => row.category === "labor").reduce((sum, row) => sum + row.amountCents, 0);
    const feeCents = fees.get(order.invoiceId) ?? 0;
    const directCost = Math.max(historicalAcceptance.get(order.invoiceId)?.deliveryCostCents ?? 0, cash + (worker?.actualCents ?? 0)) + feeCents;
    return { reference: order.invoiceId, agentId: worker?.agentId ?? chief, customerId: sale?.customerId ?? null,
      experimentId: attribution.get(order.id) ?? null, acceptedCents: sale?.amountCents ?? 0,
      directCostCents: directCost, attributedLaborCents: labor, ownerMinutes: ownerMinutes.get(order.id) ?? 0,
      contributionBeforeSharedCostsCents: (sale?.amountCents ?? 0) - (sale?.gstCents ?? 0) - directCost - labor };
  });
  const experimentEconomics = experiments.map(test => {
    const records = economics.filter(order => order.experimentId === test.id);
    const customers = new Set(records.flatMap(order => order.customerId && firstAccepted.get(order.customerId) === order.reference ? [order.customerId] : [])).size;
    const acquisitionCents = costAllocations.filter(row => row.target === `test:${test.id}`).reduce((sum, row) => sum + row.amountCents, 0);
    return { id: test.id, hypothesis: test.hypothesis, customers, acquisitionCents, ownerMinutes: test.minutes,
      acquisitionCostPerCustomerCents: customers && reconciled && unallocatedCash === 0 && unallocatedLabor === 0 && budget.spentCents === 0
        ? Math.ceil(acquisitionCents / customers) : null,
      contributionBeforeSharedCostsCents: records.reduce((sum, row) => sum + row.contributionBeforeSharedCostsCents, 0) - acquisitionCents };
  });
  const agentEconomics = [...new Set(economics.map(row => row.agentId))].map(agentId => {
    const records = economics.filter(row => row.agentId === agentId);
    return { agentId, acceptedCents: records.reduce((sum, row) => sum + row.acceptedCents, 0),
      contributionBeforeSharedCostsCents: records.reduce((sum, row) => sum + row.contributionBeforeSharedCostsCents, 0) };
  });
  const customerEconomics = [...new Set(economics.flatMap(row => row.customerId ? [row.customerId] : []))].map(customerId => {
    const records = economics.filter(row => row.customerId === customerId);
    return { customerId, acceptedCents: records.reduce((sum, row) => sum + row.acceptedCents, 0),
      contributionBeforeSharedCostsCents: records.reduce((sum, row) => sum + row.contributionBeforeSharedCostsCents, 0) };
  });
  const demandNextAction = !demand ? "Approve a bounded demand test with a reachable buyer."
    : !demand.conversations ? "Find a willing buyer or an authorized request before preparing a quote."
    : !demand.offers ? "Review the buyer's actual problem and prepare a supported quote."
    : demand.accepted ? "Check the agreed invoice and actual payment before starting work."
    : "Review the outstanding quotes and actual buyer objections.";
  const policy = evaluateGrowth({
    ...capital, sales: capital.sales.map(sale => {
      const attributed = economics.find(order => order.reference === sale.reference);
      return { ...sale, deliveryCostCents: (attributed?.directCostCents ?? sale.deliveryCostCents) +
        (attributed?.attributedLaborCents ?? 0) + (sale.gstCents ?? 0) };
    }),
    economicCostsComplete: unallocatedCash === 0 && unallocatedLabor === 0 &&
      providerCosts !== null && providerCosts.every(source => source.costNanos !== null),
    configured: budget.configured, reconciled, paidPreorderCustomers,
    fundedOrders: orders.filter(order => order.paid && !order.deliveryReceipt).length,
    unreleasedProducts: paidPreorders.filter(pilot => !pilot.fulfilled).length,
    activeMonitoringPeriods: pilots.filter(pilot => pilot.kind === "monitoring" && pilot.activePaid &&
      pilot.cancelledAt === null && pilot.period === new Date().toISOString().slice(0, 7) &&
      pilot.usageCount < growthPilotCatalog.monitoring.maxComparisons).length,
    pendingAcceptance: orders.filter(order => order.paid && order.deliveryReceipt && !order.accepted).length +
      pilots.filter(pilot => pilot.activePaid && pilot.cancelledAt === null && !pilot.accepted &&
        (pilot.fulfilled || pilot.kind === "monitoring" && pilot.usageCount > 0 &&
          pilot.period !== null && pilot.period < new Date().toISOString().slice(0, 7))).length,
    refundReviews: pilots.filter(pilot => pilot.activePaid &&
      (pilot.cancelledAt !== null || pilot.kind === "monitoring" && pilot.state === "expired" && pilot.usageCount === 0)).length +
      orders.filter(order => !order.paid && cardReferences.has(order.invoiceId) && heldCardReferences.has(order.invoiceId) &&
        (adjusted.get(order.invoiceId) ?? 0) < order.amountCents).length,
    demandBlocker: demand?.blocker, demandNextAction,
    customerCorrections: corrections.length, dueFollowUps: dueFollowUps.length,
  });
  return { ...policy, configured: budget.configured, reserveCents: budget.reserveCents,
    revenueCents: budget.revenueCents, acceptedCents: capital.acceptedCents,
    contributionCents: capital.contributionCents, availableCents: capital.availableCents, gstCents: capital.gstCents, cardFeesCents: capital.cardFeesCents,
    growthCommittedCents: capital.growthCommittedCents, reserveShortfallCents: capital.reserveShortfallCents,
    growthAvailableCents: capital.growthAvailableCents, reconciled,
    orders, pilots, workers: capital.workers, review: capital.review, catalog: growthPilotCatalog,
    demand, customerCorrections: corrections.length, dueFollowUps: dueFollowUps.length,
    renewalCohort: { due: dueRenewals.size, renewed: [...dueRenewals.values()].filter(Boolean).length },
    economics, experimentEconomics, agentEconomics, customerEconomics, costAllocations, unallocatedCash, unallocatedLabor,
    providerCosts,
    unallocatedPurchases: budget.spentCents, missingTax: capital.missingTax };
}

export function growthSnapshot() {
  return withFinanceDatabase(inspectGrowth);
}

export function growthStatusForAgent() {
  const { stage, customers, repeatCustomers, acceptedCents, contributionCents, availableCents,
    growthAvailableCents, reconciled, methods, nextAction, orders } = growthSnapshot();
  return JSON.stringify({ stage, customers, repeatCustomers, acceptedCents, contributionCents, availableCents,
    growthAvailableCents, reconciled, methods, nextAction,
    fundedReferences: orders.filter(order => order.paid && !order.deliveryReceipt).map(order => order.invoiceId).slice(0, 10) });
}

export function growthWorkerAuthority(snapshot: ReturnType<typeof growthSnapshot>) {
  const usedReferences = new Set(snapshot.workers.map(worker => worker.reference));
  const fundedReferences = [
    ...snapshot.orders.filter(order => order.paid && !order.deliveryReceipt).map(order => ({
      reference: order.invoiceId, methods: [9],
    })),
    ...snapshot.pilots.filter(pilot => pilot.activePaid && !pilot.accepted && pilot.cancelledAt === null &&
      (pilot.kind === "product" ? !pilot.fulfilled : pilot.state === "paid" &&
        pilot.period === new Date().toISOString().slice(0, 7))).map(pilot => ({
      reference: pilot.reference, methods: pilot.kind === "product" ? [5, 8, 10] : [1, 2, 3],
    })),
  ].filter(order => !usedReferences.has(order.reference));
  const rate = snapshot.reconciled ? snapshot.review?.usdRateCents : null;
  return { methods: snapshot.methods, fundedReferences, rate,
    reconciled: snapshot.reconciled, availableUsdCents: rate ? Math.floor(snapshot.availableCents * 100 / rate) : 0,
    growthUsdCents: rate ? Math.floor(snapshot.growthAvailableCents * 100 / rate) : 0 };
}

export function reserveGrowthWorker(input: { jobId: string; agentId: string; method: number; reference: string; maxSpend: number }) {
  return withFinanceDatabase((db, finance) => db.transaction(() => {
    const snapshot = inspectGrowth(db, finance);
    if (!snapshot.configured) return;
    const authority = growthWorkerAuthority(snapshot);
    const limit = input.method === 9 ? authority.availableUsdCents : authority.growthUsdCents;
    if (!authority.reconciled || authority.methods.find(method => method.method === input.method)?.blocker ||
        !authority.fundedReferences.some(order => order.reference === input.reference && order.methods.includes(input.method)) ||
        input.maxSpend > limit || fs.existsSync(agentDirectory(input.agentId))) {
      throw new Error("Review the funded work and current growth allocation before creating a worker.");
    }
    growthAccounting(db).reserveWorker(input.jobId, input.agentId, input.reference,
      Math.ceil(input.maxSpend * (authority.rate ?? 0) / 100));
  }).immediate());
}

export function releaseFailedGrowthWorker(jobId: string, agentId: string) {
  if (!fs.existsSync(agentDirectory(agentId))) {
    withFinanceDatabase(db => growthAccounting(db).releaseFailedWorker(jobId, agentId));
  }
}

export function growthWorkerActive(agentId: string) {
  return withFinanceDatabase((db, finance) => {
    const accounting = growthAccounting(db);
    const worker = accounting.allocations().find(row => row.agentId === agentId);
    if (!worker) return true;
    const pilot = worker.reference.startsWith("GP-") ?
      createGrowthPilotStore(db, finance).list().find(row => row.reference === worker.reference) : undefined;
    if (worker.reference.startsWith("GP-") && (!pilot || pilot.cancelledAt !== null ||
        pilot.kind === "monitoring" && pilot.period !== new Date().toISOString().slice(0, 7))) return false;
    return worker.closedAt === null && finance.orderPayments(chief).some(receipt => receipt.reference === worker.reference) &&
      !accounting.accepted().some(sale => sale.reference === worker.reference) &&
      (worker.amountCents === 0 ? worker.actualCents === 0 : worker.actualCents < worker.amountCents);
  });
}

export const growthReviewPrompt = "Review current growth evidence using growth_status. Recommend one cash-first next action. Keep payments, purchases and messages behind owner approval.";

export function growthReviewOutput(snapshot = growthSnapshot()) {
  return [
    "Growth review calculated locally from recorded payments and customer evidence. No model inference was needed.",
    `Commercial stage: ${snapshot.stage}. Independent service customers: ${snapshot.customers}.`,
    ...(snapshot.demand ? [`Demand test: ${snapshot.demand.conversations} recorded conversations, ${snapshot.demand.offers} qualified quotes, ${snapshot.demand.accepted} accepted quotes. Payment and delivery evidence remain separate.`] : []),
    `Accepted payments: AUD ${(snapshot.acceptedCents / 100).toFixed(2)}.`,
    snapshot.reconciled ? `Available reinvestment: AUD ${(snapshot.growthAvailableCents / 100).toFixed(2)}.` : "Costs need reconciliation before new growth spending.",
    snapshot.nextAction,
  ].join("\n\n");
}

export function recordGrowthReview() {
  const snapshot = growthSnapshot();
  if (!snapshot.configured || (!snapshot.orders.length && !snapshot.pilots.length && !snapshot.review && !snapshot.demand)) return;
  const output = growthReviewOutput(snapshot);
  const key = createHash("sha256").update(JSON.stringify({
    orders: snapshot.orders,
    pilots: snapshot.pilots.map(({ id, state, usageCount }) => ({ id, state, usageCount })),
    output,
  })).digest("hex");
  queueSalesReview(`growth-${key}`, growthReviewPrompt, output);
}

export function growthService(payload?: unknown) {
  if (payload === undefined) return growthSnapshot();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Choose a growth action.");
  const input = Object.fromEntries(Object.entries(payload));
  if (input.approved !== true) throw new Error("Confirm the exact owner action.");
  const result = withFinanceDatabase((db, finance) => db.transaction(() => {
    const accounting = growthAccounting(db);
    const pilots = createGrowthPilotStore(db, finance);
    const snapshot = inspectGrowth(db, finance);
    if (input.action === "accept") {
      const order = snapshot.orders.find(row => row.id === input.id);
      if (!order?.paid || !order.deliveryReceipt) throw new Error("Confirm an exact paid and delivered comparison first.");
      if (order.kind === "monitoring") {
        const receipt = finance.orderPayments(chief).find(row => row.reference === order.invoiceId);
        const bankMonth = receipt ? new Intl.DateTimeFormat("sv-SE", {
          timeZone: "Australia/Sydney", year: "numeric", month: "2-digit",
        }).format(receipt.receivedAt) : null;
        const utcMonth = receipt ? new Date(receipt.receivedAt).toISOString().slice(0, 7) : null;
        if (!receipt || (utcMonth !== order.period && bankMonth !== order.period)) {
          throw new Error("Confirm monitoring receipts against the actual paid UTC period.");
        }
      }
      const customerId = salesText(input.customerId, "independent customer identifier", 100).toLowerCase();
      const organizations = new Map(salesOrganizationIds().map(row => [row.leadId, row.organizationId]));
      const priorReferences = new Set(snapshot.orders.filter(row =>
        row.leadId === order.leadId || organizations.get(row.leadId) === organizations.get(order.leadId)).map(row => row.invoiceId));
      if (accounting.acceptanceHistory().some(row => priorReferences.has(row.reference) && row.customerId !== customerId)) {
        throw new Error("Use the same organization identifier for this customer's repeat purchases.");
      }
      const gstCents = order.gstCents ?? cents(input.legacyGstCents, 0);
      if (gstCents > order.amountCents) throw new Error("GST cannot exceed the agreed invoice.");
      const taxEvidence = order.gstCents === null ? salesText(input.taxEvidence, "actual legacy invoice GST evidence", 500) : undefined;
      accounting.accept({
        reference: order.invoiceId, customerId,
        kind: order.kind, period: order.period, evidence: salesText(input.evidence, "customer acceptance evidence", 1000),
        deliveryCostCents: cents(input.deliveryCostCents, 0), acceptedAt: Date.now(),
        gstCents, taxEvidence,
      });
    } else if (input.action === "resolve-tax") {
      accounting.resolveTax(salesText(input.reference, "invoice reference", 100), cents(input.gstCents, 0),
        salesText(input.evidence, "verified invoice GST evidence", 500));
    } else if (input.action === "reconcile") {
      const sourceFingerprint = growthCostFingerprint();
      if (!sourceFingerprint) throw new Error("Review unavailable provider cost records first.");
      accounting.reconcile({
        evidence: salesText(input.evidence, "verified bank and cost reconciliation evidence", 1000),
        cashExpensesCents: cents(input.cashExpensesCents, 0), laborCents: cents(input.laborCents, 0),
        holdsCents: cents(input.holdsCents, 0), otherCommitmentsCents: cents(input.otherCommitmentsCents, 0),
        reconciledAt: Date.now(), sourceFingerprint,
        usdRateCents: input.usdRateCents === null || input.usdRateCents === undefined ? null : cents(input.usdRateCents),
      });
    } else if (input.action === "allocate-cost") {
      if (!snapshot.reconciled) throw new Error("Reconcile verified costs before allocating them.");
      const category = input.category;
      if (category !== "cash" && category !== "labor") throw new Error("Choose cash expense or economic labor.");
      const target = salesText(input.target, "order invoice or experiment reference", 100);
      if (!snapshot.orders.some(order => order.invoiceId === target) &&
          !snapshot.experimentEconomics.some(test => `test:${test.id}` === target)) throw new Error("Choose an existing order or experiment.");
      const sourceId = salesText(input.sourceId, "unique expense or time source ID", 128).toUpperCase();
      if (sourceId.startsWith("PROVIDER:")) {
        const source = snapshot.providerCosts?.find(row => row.sourceId === sourceId);
        if (!source || source.costNanos === null || category !== "cash" || source.target && source.target !== target) {
          throw new Error("Use the confirmed provider charge and its recorded job or acquisition test.");
        }
      }
      accounting.allocateCost({ sourceId, target, category,
        amountCents: cents(input.amountCents), evidence: salesText(input.evidence, "verified cost evidence", 1000) });
    } else if (input.action === "worker-cost") {
      accounting.recordWorkerCost(salesText(input.agentId, "worker ID", 32), cents(input.actualCents, 0),
        salesText(input.evidence, "actual bank charge evidence", 1000));
    } else if (input.action === "close-worker") {
      const worker = snapshot.workers.find(row => row.agentId === input.agentId);
      if (!worker || !snapshot.reconciled || !growthCostFingerprint() ||
          (finance.orderPayments(chief).some(receipt => receipt.reference === worker.reference) &&
           !accounting.accepted().some(sale => sale.reference === worker.reference))) {
        throw new Error("Review the completed or reversed funded work and reconcile actual costs before releasing its remaining commitment.");
      }
      accounting.recordWorkerCost(worker.agentId, cents(input.actualCents, 0),
        salesText(input.evidence, "verified final cost evidence", 1000));
      accounting.closeWorker(worker.agentId);
    } else if (input.action === "issue") {
      if (!finance.bank()) throw new Error("Confirm the receiving bank details before issuing a pilot invoice.");
      return pilots.issue(input, snapshot);
    } else {
      const id = salesText(input.id, "pilot order ID", 64);
      if (input.action === "accept-pilot") {
        const pilot = snapshot.pilots.find(row => row.id === id);
        if (!pilot?.activePaid || pilot.cancelledAt !== null ||
            (pilot.kind === "product" ? !pilot.fulfilled :
              !pilot.usageCount || !pilot.period || pilot.period >= new Date().toISOString().slice(0, 7))) {
          throw new Error("Confirm a fulfilled product or completed monitoring period with active payment.");
        }
        const gstCents = cents(input.gstCents, 0);
        if (gstCents > pilot.amountCents) throw new Error("GST cannot exceed the agreed invoice.");
        accounting.accept({
          reference: pilot.reference, customerId: pilot.customerId, kind: pilot.kind, period: pilot.period,
          evidence: salesText(input.evidence, "customer acceptance evidence", 1000),
          deliveryCostCents: cents(input.deliveryCostCents, 0), acceptedAt: Date.now(),
          gstCents,
        });
        return inspectGrowth(db, finance);
      }
      if (input.action === "settle") return pilots.settle(id, bankPayment(
        salesText(input.statementId, "statement ID", 128), input.amountAud, input.date));
      if (input.action === "reverse") return pilots.reverse(id, salesText(input.reason, "actual refund or reversal evidence", 500));
      if (input.action === "fulfill") return pilots.fulfillProduct(id, input.approved);
      if (input.action === "compare") return pilots.useMonitoring(id, input);
      if (input.action === "cancel") {
        if (accounting.accepted().some(row => row.reference === `GP-${id}`)) throw new Error("This delivery was accepted. Record an actual refund or reversal.");
        return pilots.cancel(id, input.approved);
      }
      throw new Error("Choose a valid growth action.");
    }
    return inspectGrowth(db, finance);
  }).immediate());
  try { recordGrowthReview(); }
  catch { /* Saved financial actions do not depend on the review history being available. */ }
  return result;
}
