import type Database from "better-sqlite3";
import {businessSalesStatus} from "../integrations/business-sales.js";
import { readFinanceProjection } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { evaluateGrowth } from "../growth-policy.js";
import { growthPilotCatalog } from "../growth-pilots.js";
import { salesSearchStatus, salesCustomerReview, salesDemandAttribution, salesDemandHistory } from "../sales.js";
import { growthEvidence, providerCostEvidence, type Finance } from "./growth-evidence.js";

const chief = "chief-of-staff";

function inspectGrowth(db: Database.Database, finance: Finance, growth: ReturnType<typeof import("../growth-accounting.js").growthAccountingReads>) {
  const now = Date.now();
  const { budget, capital, orders, pilots, paidPreorders, policyInput, source, costs,
    costAllocations, unallocatedCash, unallocatedLabor } = growthEvidence(db, finance, now, growth);
  const heldCardReferences = finance.orderReversals(chief, now);
  const cardReferences = new Set(finance.cardRoutes(chief).map(row => row.reference));
  const adjusted = new Map<string, number>();
  for (const debit of finance.cardAdjustmentHistory()) adjusted.set(debit.reference, (adjusted.get(debit.reference) ?? 0) + debit.refundCents);
  const reconciled = capital.reconciled;
  const outcomes = salesCustomerReview();
  const latestOutcomes = new Map(outcomes.map(outcome => [outcome.orderId, outcome]));
  const latestCorrection = new Map(outcomes.filter(outcome => outcome.kind !== "feedback").map(outcome => [outcome.orderId, outcome]));
  const today = new Date(now).toISOString().slice(0, 10);
  const latestOrder = new Map(orders.map(order => [order.leadId, order.id]));
  const dueFollowUps = orders.filter(order => {
    const outcome = latestOutcomes.get(order.id);
    return order.paid && order.accepted && outcome?.followUpAllowed && outcome.followUpPermission &&
      outcome.nextUpdateOn && outcome.nextUpdateOn <= today && latestOrder.get(order.leadId) === order.id;
  });
  const corrections = orders.filter(order => order.paid && latestCorrection.get(order.id)?.kind === "correction");
  const demand = salesSearchStatus().demandTest;
  const experiments = salesDemandHistory();
  const attribution = new Map(salesDemandAttribution().map(link => [link.orderId, link.experimentId]));
  const providerCosts = providerCostEvidence(source, orders);
  const acceptedByReference = new Map(capital.sales.map(sale => [sale.reference, sale]));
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
    const { directCost = 0, labor = 0, worker } = costs.get(order.invoiceId) ?? {};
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
    ...policyInput,
    unreleasedProducts: paidPreorders.filter(pilot => !pilot.fulfilled).length,
    activeMonitoringPeriods: pilots.filter(pilot => pilot.kind === "monitoring" && pilot.activePaid &&
      pilot.cancelledAt === null && pilot.period === today.slice(0, 7) &&
      pilot.usageCount < growthPilotCatalog.monitoring.maxComparisons).length,
    pendingAcceptance: orders.filter(order => order.paid && order.deliveryReceipt && !order.accepted).length +
      pilots.filter(pilot => pilot.activePaid && pilot.cancelledAt === null && !pilot.accepted &&
        (pilot.fulfilled || pilot.kind === "monitoring" && pilot.usageCount > 0 &&
          pilot.period !== null && pilot.period < today.slice(0, 7))).length,
    refundReviews: pilots.filter(pilot => pilot.activePaid &&
      (pilot.cancelledAt !== null || pilot.kind === "monitoring" && pilot.state === "expired" && pilot.usageCount === 0)).length +
      orders.filter(order => !order.paid && cardReferences.has(order.invoiceId) && heldCardReferences.has(order.invoiceId) &&
        (adjusted.get(order.invoiceId) ?? 0) < order.amountCents).length,
    demandBlocker: demand?.blocker, demandNextAction,
    customerCorrections: corrections.length, dueFollowUps: dueFollowUps.length,
  }, now);
  // The reconciliation covers total expenses. Allocations identify which costs
  // belong to orders and trials without treating the remainder as free.
  const orderReferences=new Set(orders.map(order=>order.invoiceId));
  const attributed=(target:(id:string)=>boolean)=>costAllocations.filter(row=>target(row.target))
    .reduce((sum,row)=>sum+row.amountCents,0);
  const status=businessSalesStatus();
  const verifiedCosts=!!source && !source.pending && !source.unreportedCalls && !status.unreportedReadCalls &&
    source.usage.every(agent=>agent.charges.every(charge=>charge.status==="actual" && charge.costNanos!==null));
  const financial={
    currency:"AUD" as const,
    orderAllocationsCents:attributed(id=>orderReferences.has(id)),
    acquisitionAllocationsCents:attributed(id=>/^test:[1-9]\d*$/.test(id)),
    sharedOrUnallocatedCents:capital.review?unallocatedCash+unallocatedLabor:null,
    taxCents:capital.missingTax.length?null:capital.gstCents,
    feeCents:capital.cardFeesCents,
    verifiedProfitCents:capital.reconciled && verifiedCosts && capital.review && capital.review.reconciledAt<=now
      ?capital.contributionCents:null,
  };
  return { ...policy, financial, configured: budget.configured, reserveCents: budget.reserveCents,
    revenueCents: budget.revenueCents, acceptedCents: capital.acceptedCents,
    contributionCents: capital.contributionCents, availableCents: capital.availableCents, gstCents: capital.gstCents, cardFeesCents: capital.cardFeesCents,
    growthCommittedCents: capital.growthCommittedCents, reserveShortfallCents: capital.reserveShortfallCents,
    growthAvailableCents: capital.growthAvailableCents, reconciled,
    orders, pilots, workers: growth.workerCommitmentHistory(), review: capital.review, catalog: growthPilotCatalog,
    demand, customerCorrections: corrections.length, dueFollowUps: dueFollowUps.length,
    renewalCohort: { due: dueRenewals.size, renewed: [...dueRenewals.values()].filter(Boolean).length },
    economics, experimentEconomics, agentEconomics, customerEconomics, costAllocations, unallocatedCash, unallocatedLabor,
    providerCosts,
    unallocatedPurchases: budget.spentCents, missingTax: capital.missingTax };
}

export function growthSnapshot() {
  return readFinanceProjection((db, finance) => inspectGrowth(db, finance, finance.growth));
}

export function growthStatusForAgent() {
  const { stage, customers, repeatCustomers, acceptedCents, contributionCents, availableCents,
    growthAvailableCents, reconciled, methods, nextAction, orders } = growthSnapshot();
  return JSON.stringify({ stage, customers, repeatCustomers, acceptedCents, contributionCents, availableCents,
    growthAvailableCents, reconciled, methods, nextAction,
    fundedReferences: orders.filter(order => order.paid && !order.deliveryReceipt).map(order => order.invoiceId).slice(0, 10) });
}
