import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { agentDirectory, stateFile } from "../local-config.js";
import { activeMandate, requireChiefDispatch, requireDispatch } from "../operating-mandate.js";
import { cents, monthlyAudCommitments, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting, type GrowthCostAllocation } from "../growth-accounting.js";
import { growthCostFingerprint, readGrowthCostSources } from "../growth-cost-sources.js";
import { providerAllocations, providerId, separateExpense } from "../provider-allocations.js";
import { evaluateGrowth } from "../growth-policy.js";
import { createGrowthPilotStore, growthPilotCatalog } from "../growth-pilots.js";
import { groupServiceBuyers, queueSalesReview, salesOrderHistory, salesSearchStatus, sharedBraveConnection, salesText, salesCustomerReview, salesDemandAttribution, salesDemandHistory, salesTaxEvidence, salesOrganizationIds } from "../sales.js";
import { bankPayment, deliveryReview } from "../order-operations.js";
import { exactPayment } from "../payment-evidence.js";
import { createDatabase } from "../state/database.js";
import { JobStore, type Job } from "../state/jobs.js";
import { digest } from "../sales-store.js";
import { commercialStrategy, strategyPeriods } from "./strategy-review.js";
import { businessAllocationReview, changeBusinessAllocation } from "./business-allocation.js";
import { workerResponsibility, isChief } from "../team-ownership.js";

const chief = "chief-of-staff";
const deliveryAction = "Check delivery for ";
const deliveryKey = (invoiceId: string) => `followup-report-${invoiceId}`;
const followUpId = (key: string, blocked: boolean) => `sales-${digest(key + (blocked ? "-blocked" : ""))}`;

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

type Finance = Parameters<Parameters<typeof withFinanceDatabase>[0]>[1];

type ExperimentToolFunding = "available" | "free" | "exhausted" | "blocked" | "unknown";

function experimentToolFunding(test: { businessCeilingMills: number; businessMode: "free" | "paid" | null },
  source: ReturnType<typeof readGrowthCostSources>, searchEligible: boolean): ExperimentToolFunding {
  if (!source) return "unknown";
  if (test.businessMode === "free") return "free";
  if (test.businessMode !== "paid") return "unknown";
  const business = source.businessEligibility;
  if (business.connected) {
    if (business.pending || !business.enabled || !searchEligible) return "blocked";
    return Math.min(test.businessCeilingMills, business.allowanceMills) - source.reservedMills >= business.searchMills
      ? "available" : "exhausted";
  }
  try {
    return searchEligible && sharedBraveConnection().salesDiscovery.available > 0 ? "available" : "blocked";
  } catch {
    return "unknown";
  }
}

function currentObligations(db: Database.Database, finance: Finance, now = Date.now()) {
  const payments = finance.orderPayments(chief, now);
  const tax = new Map(salesTaxEvidence().map(row => [row.orderId, row.gstCents]));
  const accepted = new Set(growthAccounting(db).accepted(now).map(sale => sale.reference));
  const pilots = createGrowthPilotStore(db, finance).list(now).map(pilot => ({ ...pilot, accepted: accepted.has(pilot.reference) }));
  const orders = salesOrders().map(order => ({
    ...order, paid: Boolean(exactPayment(payments, { agent: chief, reference: order.invoiceId, amountCents: order.amountCents })),
    accepted: accepted.has(order.invoiceId),
    gstCents: tax.get(order.id) ?? null,
  }));
  return { payments, orders, pilots };
}

function growthAuthorityFacts(db: Database.Database, finance: Finance, now = Date.now()) {
  const source = readGrowthCostSources();
  const { budget, capital } = finance.cashCapital(source, now);
  const { orders, pilots } = currentObligations(db, finance, now);
  const fees = new Map(finance.cardFeeHistory().map(row => [row.reference, row.feeCents]));
  const paidPreorders = pilots.filter(pilot => pilot.kind === "product" && pilot.activePaid && pilot.cancelledAt === null);
  const paidPreorderCustomers = Math.min(new Set(paidPreorders.map(pilot => pilot.customerId)).size,
    new Set(paidPreorders.map(pilot => pilot.buyerEmail)).size);
  const costAllocations = growthAccounting(db).costAllocations();
  const attributedCash = costAllocations.filter(row => row.category === "cash").reduce((sum, row) => sum + row.amountCents, 0);
  const attributedLabor = costAllocations.filter(row => row.category === "labor").reduce((sum, row) => sum + row.amountCents, 0);
  const unallocatedCash = Math.max(0, (capital.review?.cashExpensesCents ?? 0) - attributedCash);
  const unallocatedLabor = Math.max(0, (capital.review?.laborCents ?? 0) - attributedLabor);
  const costReferences = new Set([...orders.map(order => order.invoiceId), ...capital.deliveryCosts.keys()]);
  const charges = source && providerAllocations(source, capital.reconciled && capital.review ? capital.review.usdRateCents : null,
    capital.workers, costReferences);
  const costs = new Map(orders.map(order => {
    const allocations = costAllocations.filter(row => row.target === order.invoiceId);
    const worker = capital.workers.find(row => row.reference === order.invoiceId);
    const cash = allocations.filter(row => row.category === "cash").reduce((sum, row) => sum + row.amountCents, 0);
    const labor = allocations.filter(row => row.category === "labor").reduce((sum, row) => sum + row.amountCents, 0);
    const directCost = Math.max(capital.deliveryCosts.get(order.invoiceId) ?? 0, cash + (worker?.actualCents ?? 0)) +
      (fees.get(order.invoiceId) ?? 0);
    return [order.invoiceId, { directCost, labor, worker }] as const;
  }));
  const sales = groupServiceBuyers(capital.sales, orders);
  const economicSales = sales.map(sale => {
    const cost = costs.get(sale.reference);
    return { ...sale, deliveryCostCents: (cost?.directCost ?? sale.deliveryCostCents) + (cost?.labor ?? 0) + (sale.gstCents ?? 0) };
  });
  const policyInput = {
    ...capital, sales: economicSales, configured: budget.configured, paidPreorderCustomers,
    fundedOrders: orders.filter(order => order.paid && !order.deliveryReceipt).length,
    economicCostsComplete: capital.reconciled && charges?.complete(costAllocations) === true && unallocatedCash === 0 && unallocatedLabor === 0 &&
      !costAllocations.some(row => row.amountCents && (row.target === "shared" || row.target.startsWith("acquisition:"))),
  };
  return { budget, capital, sales, orders, pilots, paidPreorders, policyInput, source, costs, charges,
    costAllocations, costReferences, unallocatedCash, unallocatedLabor };
}

function inspectGrowth(db: Database.Database, finance: Finance) {
  const now = Date.now();
  const { budget, capital, sales, orders, pilots, paidPreorders, policyInput, source, costs, charges,
    costAllocations, costReferences, unallocatedCash, unallocatedLabor } = growthAuthorityFacts(db, finance, now);
  const bankReversedReferences = finance.reversed(chief);
  const cardReferences = new Set(finance.cardRoutes(chief).map(row => row.reference));
  const heldCardReferences = finance.orderReversals(chief, now);
  const adjusted = new Map<string, number>();
  for (const debit of finance.cardAdjustmentHistory()) adjusted.set(debit.reference, (adjusted.get(debit.reference) ?? 0) + debit.refundCents);
  const cardRefunds = new Map<string, { signedCents: number; verified: boolean }>();
  for (const entry of finance.cardRefundEntries(chief, now)) {
    const prior = cardRefunds.get(entry.reference);
    cardRefunds.set(entry.reference, {
      signedCents: (prior?.signedCents ?? 0) + entry.signedCents,
      verified: prior ? prior.verified && entry.verified : entry.verified,
    });
  }
  const refundByReference = new Map(orders.map(order => {
    if (bankReversedReferences.has(order.invoiceId)) return [order.invoiceId, order.amountCents] as const;
    const refund = cardRefunds.get(order.invoiceId);
    if (!refund) return [order.invoiceId, 0] as const;
    return [order.invoiceId, refund.verified ? Math.max(0, -refund.signedCents) : null] as const;
  }));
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
  const followUps = [
    ...corrections.map(order => {
      const correction = latestCorrection.get(order.id);
      return {
        key: `followup-support-${order.invoiceId}-${correction?.id}`,
        action: `Review correction for ${order.invoiceId}`,
        output: `Draft for Owner review: “Thank you for flagging a possible error in ${order.invoiceId}. Could you confirm the affected SKU and unit so we can compare the approved exports?” No message was sent. Buyer report (unverified): ${correction?.evidence}`,
      };
    }),
    ...orders.filter(order => order.paid && !order.deliveryReceipt).map(order => ({
      key: deliveryKey(order.invoiceId),
      action: deliveryAction + order.invoiceId,
      order,
    })),
    ...dueFollowUps.map(order => {
      const date = latestOutcomes.get(order.id)?.nextUpdateOn;
      return {
        key: `followup-reminder-${order.invoiceId}-${date}`,
        action: `Buyer update for ${order.invoiceId}`,
        output: `Draft for Owner review: “Here is your requested ${date} reminder about ${order.invoiceId}. Would you like another comparison? We would need two fresh approved exports.” No message was sent. Permission must still be valid at send time.`,
      };
    }),
  ];
  const salesSearch = salesSearchStatus();
  const demand = salesSearch.demandTest;
  const experiments = salesDemandHistory();
  const attribution = new Map(salesDemandAttribution().map(link => [link.orderId, link.experimentId]));
  const providerCosts = source && source.usage.flatMap(agent => agent.charges.map(charge => {
    const sourceId = providerId(agent.agent, charge.attemptId);
    return { sourceId, agentId: agent.agent, jobId: charge.jobId, provider: charge.provider,
      costNanos: charge.costNanos, ...charges?.expected.get(sourceId) };
  }));
  const activeAcceptedByReference = new Map(sales.map(sale => [sale.reference, sale]));
  const acceptedHistory = growthAccounting(db).acceptanceHistory().flatMap(sale => {
    const order = orders.find(candidate => candidate.invoiceId === sale.reference);
    return order ? [{ ...sale, amountCents: order.amountCents }] : [];
  });
  const groupedAcceptedHistory = groupServiceBuyers(acceptedHistory, orders);
  const acceptedHistoryByReference = new Map(groupedAcceptedHistory.map(sale => [sale.reference, sale]));
  const firstAccepted = new Map<string, string>();
  for (const sale of [...sales].sort((a, b) => a.acceptedAt - b.acceptedAt || a.reference.localeCompare(b.reference))) {
    if (!firstAccepted.has(sale.customerId)) firstAccepted.set(sale.customerId, sale.reference);
  }
  const ownerMinutes = new Map<string, number>();
  for (const outcome of outcomes) ownerMinutes.set(outcome.orderId, (ownerMinutes.get(outcome.orderId) ?? 0) + outcome.minutes);
  const dueRenewals = new Map<string, boolean>();
  for (const order of orders) {
    const outcome = latestOutcomes.get(order.id);
    const acceptance = activeAcceptedByReference.get(order.invoiceId);
    if (!acceptance || !outcome?.nextUpdateOn || outcome.nextUpdateOn > today) continue;
    const key = `${acceptance.customerId}:${outcome.nextUpdateOn.slice(0, 7)}`;
    const renewed = orders.some(other => {
      const sale = activeAcceptedByReference.get(other.invoiceId);
      return other.id !== order.id && sale?.customerId === acceptance.customerId && sale.acceptedAt > acceptance.acceptedAt;
    });
    dueRenewals.set(key, Boolean(dueRenewals.get(key) || renewed));
  }
  const economics = orders.map(order => {
    const sale = acceptedHistoryByReference.get(order.invoiceId);
    const activeSale = activeAcceptedByReference.get(order.invoiceId);
    const { directCost = 0, labor = 0, worker } = costs.get(order.invoiceId) ?? {};
    const recordedRefund = refundByReference.get(order.invoiceId);
    const refundCents = recordedRefund === undefined ? 0 : recordedRefund;
    const gstCents = !sale ? 0
      : capital.missingTax.includes(order.invoiceId) ? null
      : activeSale ? activeSale.gstCents ?? null
      : refundCents === order.amountCents ? 0 : null;
    return { reference: order.invoiceId, agentId: worker?.agentId ?? chief, customerId: activeSale?.customerId ?? null,
      experimentId: attribution.get(order.id) ?? null, acceptedCents: activeSale?.amountCents ?? 0,
      hasAcceptedHistory: Boolean(sale), refundCents, gstCents,
      directCostCents: directCost, attributedLaborCents: labor, ownerMinutes: ownerMinutes.get(order.id) ?? 0,
      contributionBeforeSharedCostsCents: refundCents === null || gstCents === null ? null
        : (sale?.amountCents ?? 0) - (sale ? refundCents : 0) - gstCents - directCost - labor };
  });
  const experimentEconomics = experiments.map(test => {
    const records = economics.filter(order => order.experimentId === test.id);
    const funnel = test.funnel ?? { discoveredOrganizations: 0, permissionedOrganizations: 0, respondedOrganizations: 0 };
    const acquiredCustomers = new Set(records.flatMap(order =>
      order.customerId && firstAccepted.get(order.customerId) === order.reference ? [order.customerId] : []));
    const acceptedSales = records.filter(order => order.customerId !== null);
    const hasAcceptedHistory = records.some(order => order.hasAcceptedHistory);
    const repeatCounts = new Map<string, number>();
    for (const order of acceptedSales) {
      if (order.customerId) repeatCounts.set(order.customerId, (repeatCounts.get(order.customerId) ?? 0) + 1);
    }
    const experimentOrders = orders.filter(order => attribution.get(order.id) === test.id);
    const refundOrders = experimentOrders.filter(order => bankReversedReferences.has(order.invoiceId) ||
      Boolean(cardRefunds.get(order.invoiceId)?.verified && cardRefunds.get(order.invoiceId)!.signedCents < 0));
    const refundAmounts = experimentOrders.map(order => {
      const recordedRefund = refundByReference.get(order.invoiceId);
      return recordedRefund === undefined ? 0 : recordedRefund;
    });
    const refundsCents = refundAmounts.some(amount => amount === null) ? null
      : refundAmounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
    const costsComplete = policyInput.economicCostsComplete === true;
    const searchEligible = Boolean(salesSearch.enabled && salesSearch.last?.day !== today);
    const toolFunding = experimentToolFunding(test, source, searchEligible);
    const acquisitionCents = costAllocations.filter(row => row.target === `test:${test.id}`)
      .reduce((sum, row) => sum + row.amountCents, 0);
    const taxComplete = records.every(row => row.gstCents !== null);
    const contributionKnown = costsComplete && refundsCents !== null && taxComplete &&
      records.every(row => row.contributionBeforeSharedCostsCents !== null);
    const contributionBeforeSharedCostsCents = contributionKnown
      ? records.reduce((sum, row) => sum + (row.contributionBeforeSharedCostsCents ?? 0), 0) - acquisitionCents
      : null;
    const recommendation = test.blocker
      ? { action: "stop" as const, reason: test.blocker }
      : refundsCents === null
        ? { action: "inconclusive" as const, reason: "Experiment refund evidence is incomplete." }
        : !taxComplete
          ? { action: "inconclusive" as const, reason: "Experiment GST allocation is unresolved." }
      : !costsComplete
        ? { action: "inconclusive" as const, reason: "Experiment costs are not fully reconciled." }
        : contributionBeforeSharedCostsCents === null
          ? { action: "inconclusive" as const, reason: "Experiment contribution cannot be fully attributed." }
        : !hasAcceptedHistory
          ? toolFunding === "available" || toolFunding === "free"
            ? { action: "continue" as const, reason: toolFunding === "free"
              ? "Continue the free pilot without paid business-tool spend."
              : "The test has eligible discovery permission and funding within its approved limits." }
            : toolFunding === "unknown"
              ? { action: "inconclusive" as const, reason: "Current discovery funding and permission are unavailable." }
            : { action: "blocked" as const, reason: toolFunding === "exhausted"
                ? "The approved business-tool ceiling is exhausted."
                : "Discovery is not currently permitted or funded." }
          : contributionBeforeSharedCostsCents <= 0
            ? { action: "revise" as const, reason: "Verified accepted sales have non-positive contribution before shared costs." }
            : toolFunding === "available" || toolFunding === "free"
              ? { action: "continue" as const, reason: "Verified accepted sales have positive contribution before shared costs and current acquisition remains eligible." }
              : toolFunding === "unknown"
                ? { action: "inconclusive" as const, reason: "Contribution is positive, but current acquisition funding and permission are unavailable." }
                : { action: "blocked" as const, reason: toolFunding === "exhausted"
                  ? "The approved business-tool ceiling is exhausted."
                  : "Discovery is not currently permitted or funded." };
    return {
      id: test.id, hypothesis: test.hypothesis, market: test.market, channel: test.channel,
      customers: acquiredCustomers.size, ownerMinutes: test.minutes, acquisitionCents,
      metrics: {
        research: test.observationCounts.research ?? 0,
        buyerRequests: test.observationCounts["buyer-request"] ?? 0,
        discoveredOrganizations: funnel.discoveredOrganizations,
        permissionedOrganizations: funnel.permissionedOrganizations,
        respondedOrganizations: funnel.respondedOrganizations,
        conversations: test.conversations, offers: test.offers, acceptedQuotes: test.accepted,
        acceptedSales: acceptedSales.length, refundedOrders: refundOrders.length, refundsCents,
        repeatBuyers: [...repeatCounts.values()].filter(count => count > 1).length,
      },
      costs: {
        complete: costsComplete, acquisitionCents: costsComplete ? acquisitionCents : null,
        contributionBeforeSharedCostsCents: costsComplete ? contributionBeforeSharedCostsCents : null,
      },
      contributionBeforeSharedCostsCents: costsComplete ? contributionBeforeSharedCostsCents : null,
      acquisitionCostPerCustomerCents: acquiredCustomers.size && costsComplete
        ? Math.ceil(acquisitionCents / acquiredCustomers.size) : null,
      limits: { timeLimitMinutes: test.timeLimitMinutes, minutes: test.minutes, lossLimitCents: test.lossLimitCents,
        businessCeilingMills: test.businessCeilingMills, businessToolFunding: toolFunding, blocker: test.blocker },
      recommendation,
    };
  });
  const agentEconomics = [...new Set(economics.map(row => row.agentId))].map(agentId => {
    const records = economics.filter(row => row.agentId === agentId);
    return { agentId, acceptedCents: records.reduce((sum, row) => sum + row.acceptedCents, 0),
      contributionBeforeSharedCostsCents: records.some(row => row.contributionBeforeSharedCostsCents === null) ? null :
        records.reduce((sum, row) => sum + (row.contributionBeforeSharedCostsCents ?? 0), 0) };
  });
  const customerEconomics = [...new Set(economics.flatMap(row => row.customerId ? [row.customerId] : []))].map(customerId => {
    const records = economics.filter(row => row.customerId === customerId);
    return { customerId, acceptedCents: records.reduce((sum, row) => sum + row.acceptedCents, 0),
      contributionBeforeSharedCostsCents: records.some(row => row.contributionBeforeSharedCostsCents === null) ? null :
        records.reduce((sum, row) => sum + (row.contributionBeforeSharedCostsCents ?? 0), 0) };
  });
  const demandNextAction = !demand ? "Approve a bounded demand test with a reachable buyer."
    : !demand.conversations ? "Find a willing buyer or an authorized request before preparing a quote."
    : !demand.offers ? "Review the buyer's actual problem and prepare a supported quote."
    : demand.accepted ? "Check the agreed invoice and actual payment before starting work."
    : "Review the outstanding quotes and actual buyer objections.";
  const refundReviews = pilots.filter(pilot => pilot.activePaid &&
    (pilot.cancelledAt !== null || pilot.kind === "monitoring" && pilot.state === "expired" && pilot.usageCount === 0)).length +
    orders.filter(order => !order.paid && cardReferences.has(order.invoiceId) && heldCardReferences.has(order.invoiceId) &&
      (adjusted.get(order.invoiceId) ?? 0) < order.amountCents).length;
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
    refundReviews,
    demandBlocker: demand?.blocker, demandNextAction,
    customerCorrections: corrections.length, dueFollowUps: dueFollowUps.length,
  }, now);
  const strategy = commercialStrategy({
    configured: budget.configured, reconciled, costsComplete: policyInput.economicCostsComplete,
    availableCents: capital.availableCents, reserveShortfallCents: capital.reserveShortfallCents,
    payoutBlocked: capital.payoutBlocked, fundedOrders: policyInput.fundedOrders,
    pendingAcceptance: orders.filter(order => order.paid && order.deliveryReceipt && !order.accepted).length,
    corrections: corrections.length, refundReviews,
    acceptedCents: capital.acceptedCents, contributionCents: capital.contributionCents,
    customers: policy.customers, repeatCustomers: policy.repeatCustomers,
    reversedReferences: [...new Set(growthAccounting(db).acceptanceHistory().map(sale => sale.reference))]
      .filter(reference => bankReversedReferences.has(reference) ||
        Boolean(cardRefunds.get(reference)?.verified && cardRefunds.get(reference)!.signedCents < 0)),
    ownerMinutes: (demand?.minutes ?? 0) + [...ownerMinutes.values()].reduce((sum, minutes) => sum + minutes, 0),
    delivered: orders.filter(order => order.paid && order.deliveryReceipt).length,
    orders: orders.map(order => order.invoiceId), demand: demand ?? null,
  }, now);
  const allocationFacts = {
    strategy, contributionCents: capital.contributionCents, growthAvailableCents: capital.growthAvailableCents,
    recentPaidBuyers: new Set(capital.sales.filter(sale => sale.kind !== "product" &&
      sale.acceptedAt >= now - 45 * 86_400_000 && sale.acceptedAt <= now).map(sale => sale.customerId)).size,
    unresolvedObligations: orders.filter(order => order.paid && !order.accepted).length +
      pilots.filter(pilot => pilot.activePaid && (!pilot.accepted ||
        pilot.kind === "monitoring" && pilot.period === today.slice(0, 7))).length +
      corrections.length + refundReviews +
      capital.workers.filter(worker => worker.closedAt === null).length +
      Number(!reconciled || capital.payoutBlocked || capital.reserveShortfallCents > 0 ||
        (capital.review?.holdsCents ?? 0) > 0 || (capital.review?.otherCommitmentsCents ?? 0) > 0),
  };
  return { ...policy, configured: budget.configured, reserveCents: budget.reserveCents,
    strategy,
    businessAllocation: businessAllocationReview(db, allocationFacts),
    revenueCents: budget.revenueCents, acceptedCents: capital.acceptedCents,
    contributionCents: capital.contributionCents, availableCents: capital.availableCents, gstCents: capital.gstCents, cardFeesCents: capital.cardFeesCents,
    growthCommittedCents: capital.growthCommittedCents, reserveShortfallCents: capital.reserveShortfallCents,
    growthAvailableCents: capital.growthAvailableCents, reconciled,
    orders, pilots, workers: growthAccounting(db).workerCommitmentHistory(), review: capital.review, catalog: growthPilotCatalog,
    demand, customerCorrections: corrections.length, dueFollowUps: dueFollowUps.length, followUps,
    renewalCohort: { due: dueRenewals.size, renewed: [...dueRenewals.values()].filter(Boolean).length },
    economics, experimentEconomics, agentEconomics, customerEconomics, costAllocations, unallocatedCash, unallocatedLabor,
    providerCosts, toolCost: charges?.expected.get("PROVIDER:TOOLS"), costSources: growthAccounting(db).costSources(), costReferences: [...costReferences],
    unallocatedPurchases: budget.spentCents, missingTax: capital.missingTax };
}

export function growthSnapshot() {
  return withFinanceDatabase(inspectGrowth);
}

export function growthStatusForAgent() {
  const { stage, customers, repeatCustomers, acceptedCents, contributionCents, availableCents,
    growthAvailableCents, reconciled, methods, nextAction, orders, strategy, businessAllocation } = growthSnapshot();
  return JSON.stringify({ stage, customers, repeatCustomers, acceptedCents, contributionCents, availableCents,
    growthAvailableCents, reconciled, methods, nextAction, strategy, businessAllocation,
    fundedReferences: orders.filter(order => order.paid && !order.deliveryReceipt).map(order => order.invoiceId).slice(0, 10) });
}

type AuthorityFacts = ReturnType<typeof growthAuthorityFacts>;
type AuthoritySnapshot = Pick<AuthorityFacts, "orders" | "pilots"> &
  Pick<AuthorityFacts["capital"], "workers" | "reconciled" | "review" | "availableCents" | "growthAvailableCents"> &
  Pick<ReturnType<typeof evaluateGrowth>, "methods">;

export function growthWorkerAuthority(snapshot: AuthoritySnapshot, now = Date.now()) {
  const usedReferences = new Set(snapshot.workers.map(worker => worker.reference));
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

export function growthProposalAuthority() {
  return withFinanceDatabase((db, finance) => {
    const now = Date.now();
    const { budget, capital, orders, pilots, policyInput } = growthAuthorityFacts(db, finance, now);
    const policy = evaluateGrowth(policyInput, now);
    return {
      configured: budget.configured, stage: policy.stage, availableCents: capital.availableCents,
      remainingCashCents: budget.reserveCents + capital.unrestrictedCashCents - capital.reserveShortfallCents,
      monthlyAudCents: monthlyAudCommitments(db),
      growthCommittedCents: capital.growthCommittedCents, payoutBlocked: capital.payoutBlocked,
      growthAllocationCents: capital.payoutBlocked ? 0 : capital.growthAllocationCents,
      legacyEligibleCents: Math.max(0, capital.contributionCents - (capital.review?.holdsCents ?? 0)),
      legacyGrowthPercent: Math.min(budget.reinvestPercent, activeMandate()?.terms.growthPercent ?? budget.reinvestPercent),
      orders, workers: capital.workers, review: capital.review,
      authority: growthWorkerAuthority({ ...capital, orders, pilots, ...policy }, now),
    };
  });
}

type GrowthReservation = { jobId: string; agentId: string; method: number; reference: string; maxSpend: number };

export function reserveGrowthWorkerInTransaction(db: Database.Database, finance: Finance, input: GrowthReservation): boolean {
  if (!db.inTransaction) throw new Error("Reserve growth funding in the finance transaction.");
  const now = Date.now();
  const { budget, capital, orders, pilots, policyInput } = growthAuthorityFacts(db, finance, now);
  if (!budget.configured) return false;
  const authority = growthWorkerAuthority({ ...capital, orders, pilots, ...evaluateGrowth(policyInput, now) }, now);
  const limit = input.method === 9 ? authority.availableUsdCents : authority.growthUsdCents;
  if (!authority.reconciled || authority.methods.find(method => method.method === input.method)?.blocker ||
      !authority.fundedReferences.some(order => order.reference === input.reference && order.methods.includes(input.method)) ||
      input.maxSpend > limit || fs.existsSync(agentDirectory(input.agentId))) {
    throw new Error("Review the funded work and current growth allocation before creating a worker.");
  }
  const audCents = Math.ceil(input.maxSpend * (authority.rate ?? 0) / 100);
  requireChiefDispatch("manageTeams", { usdNanos: input.maxSpend * 10_000_000 },
    { monthlyAudCents: monthlyAudCommitments(db) + audCents, remainingCashCents: budget.reserveCents + capital.unrestrictedCashCents - audCents });
  growthAccounting(db).reserveWorker(input.jobId, input.agentId, input.reference, audCents);
  return true;
}

export function reserveGrowthWorker(input: GrowthReservation) {
  return withFinanceDatabase((db, finance) => db.transaction(() =>
    reserveGrowthWorkerInTransaction(db, finance, input)).immediate());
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
      accounting.workerHasAllowance(worker);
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

export function currentDeliveryReview(jobs: JobStore, job: Job) {
  if (job.trigger !== "followup" || !job.prompt.startsWith(deliveryAction)) return;
  const invoiceId = job.prompt.slice(deliveryAction.length);
  const current = deliveryReview(chief, jobs, invoiceId);
  if (!current) return { jobId: invoiceId, status: "Delivery recorded" };
  const reviewId = followUpId(deliveryKey(invoiceId), "blocker" in current);
  const jobId = jobs.get(reviewId)?.id ?? invoiceId;
  return "blocker" in current ? { jobId, status: current.blocker } :
    { jobId, status: "Completed", outcome: current.output };
}

function reviewCommitment(items: ReturnType<typeof growthSnapshot>["followUps"]) {
  if (!items.length) return false;
  requireChiefDispatch();
  const db = createDatabase(stateFile(agentDirectory(chief)));
  try {
    return db.raw.transaction(() => {
      const jobs = new JobStore(db.raw, false);
      if (jobs.pauseReason() || jobs.reviews().length) return false;
      for (const item of items) {
        const result = "order" in item ? deliveryReview(chief, jobs, item.order.invoiceId) : item;
        if (!result) continue;
        const id = followUpId(item.key, "blocker" in result);
        if (jobs.get(id)) continue;
        if ("blocker" in result) {
          jobs.enqueueOnce(id, item.action, undefined, "followup");
          jobs.failBeforeStart(id, result.blocker);
        } else {
          jobs.enqueueOnce(id, item.action, result.output, "followup");
        }
        return true;
      }
      return false;
    }).immediate();
  } finally { db.close(); }
}

export function recordGrowthReview(snapshot = growthSnapshot()) {
  const reviewed = reviewCommitment(snapshot.followUps);
  if (snapshot.configured) recordStrategyReviews(snapshot);
  if (snapshot.businessAllocation.records.length) recordBusinessTeamReview(snapshot);
  if (!snapshot.configured || (!snapshot.orders.length && !snapshot.pilots.length && !snapshot.review && !snapshot.demand)) return reviewed;
  const output = growthReviewOutput(snapshot);
  const key = createHash("sha256").update(JSON.stringify({
    orders: snapshot.orders,
    pilots: snapshot.pilots.map(({ id, state, usageCount }) => ({ id, state, usageCount })),
    output,
  })).digest("hex");
  queueSalesReview(`growth-${key}`, growthReviewPrompt, output);
  return reviewed;
}

function recordBusinessTeamReview(snapshot: ReturnType<typeof growthSnapshot>) {
  if (snapshot.strategy.constraint !== "capacity") return;
  for (const allocation of snapshot.businessAllocation.records) {
    if (allocation.closedAt !== null || !isChief(allocation.chiefId) ||
        !allocation.workers.every(worker => workerResponsibility(worker).managerId === allocation.chiefId)) continue;
    requireDispatch(allocation.chiefId, "manageTeams");
    const db = createDatabase(stateFile(agentDirectory(allocation.chiefId)));
    try {
      db.raw.transaction(() => {
        const jobs = new JobStore(db.raw, false);
        if (jobs.pauseReason() || jobs.reviews().length) return;
        const id = `business-${digest(`${allocation.offer}-${allocation.allocatedAt}-${allocation.chiefId}`)}`;
        if (jobs.get(id)) return;
        jobs.enqueueOnce(id, "Review dedicated supplier audit Team capacity. " +
          "Review delivery quality and supervision within your own Team. The offer, customer relationship and settlement remain with the fleet. " +
          "Use only approved resources. Do not contact customers, spend funds or expand authority from this review.", undefined, "followup");
      }).immediate();
    } finally { db.close(); }
  }
}

function recordStrategyReviews(snapshot: ReturnType<typeof growthSnapshot>) {
  requireChiefDispatch();
  const db = createDatabase(stateFile(agentDirectory(chief)));
  try {
    db.raw.transaction(() => {
      const jobs = new JobStore(db.raw, false);
      if (jobs.pauseReason() || jobs.reviews().length) return;
      const { strategy } = snapshot;
      for (const period of strategyPeriods(Date.now())) {
        const id = `sales-${digest(`strategy-${period}-${strategy.constraint}-${strategy.action}`)}`;
        if (jobs.get(id)) continue;
        const output = [
          `${period} commercial strategy review. Binding constraint: ${strategy.constraint}.`,
          `Next action: ${strategy.action}`,
          `Estimated preparation cost: AUD 0.00. Deadline: ${strategy.deadline}.`,
          `Stop rule: ${strategy.stopRule}`,
          `Uncertainty: ${strategy.uncertainty}`,
          `Lower-ranked alternative: ${strategy.alternative}`,
          ...strategy.evidence,
          strategy.authority,
        ].join("\n\n");
        jobs.enqueueOnce(id, "Review commercial strategy", output);
      }
    }).immediate();
  } finally { db.close(); }
}

export function growthService(payload?: unknown) {
  if (payload === undefined) return growthSnapshot();
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Choose a growth action.");
  const input = Object.fromEntries(Object.entries(payload));
  if (input.approved !== true) throw new Error("Confirm the exact owner action.");
  if (["allocate-business", "business-worker-disposition", "close-business"].includes(String(input.action))) {
    withFinanceDatabase((db, finance) => db.transaction(() => {
      const snapshot = inspectGrowth(db, finance);
      changeBusinessAllocation(db, {
        strategy: snapshot.strategy, contributionCents: snapshot.contributionCents,
        growthAvailableCents: snapshot.growthAvailableCents,
        unresolvedObligations: snapshot.businessAllocation.unresolvedObligations,
        recentPaidBuyers: snapshot.businessAllocation.recentPaidBuyers,
      }, input);
    }).immediate());
    return growthSnapshot();
  }
  const result = withFinanceDatabase((db, finance) => db.transaction(() => {
    const accounting = growthAccounting(db);
    const pilots = createGrowthPilotStore(db, finance);
    const now = Date.now();
    if (input.action === "accept") {
      const { orders, payments } = currentObligations(db, finance, now);
      const order = orders.find(row => row.id === input.id);
      if (!order?.paid || !order.deliveryReceipt) throw new Error("Confirm an exact paid and delivered comparison first.");
      if (order.kind === "monitoring") {
        const receipt = exactPayment(payments, { agent: chief, reference: order.invoiceId, amountCents: order.amountCents });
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
      const priorReferences = new Set(orders.filter(row =>
        row.leadId === order.leadId || organizations.get(row.leadId) === organizations.get(order.leadId)).map(row => row.invoiceId));
      const priorIds = new Set(accounting.acceptanceHistory()
        .filter(row => priorReferences.has(row.reference)).map(row => row.customerId));
      if (priorIds.size && !priorIds.has(customerId)) {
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
      }, now);
    } else if (input.action === "resolve-tax") {
      accounting.resolveTax(salesText(input.reference, "invoice reference", 100), cents(input.gstCents, 0),
        salesText(input.evidence, "verified invoice GST evidence", 500));
    } else if (input.action === "reconcile") {
      const { source, costReferences, capital, costAllocations } = growthAuthorityFacts(db, finance, now);
      const sourceFingerprint = growthCostFingerprint(source);
      if (!source || !sourceFingerprint) throw new Error("Review unavailable provider cost records first.");
      const review = {
        evidence: salesText(input.evidence, "verified bank and cost reconciliation evidence", 1000),
        cashExpensesCents: cents(input.cashExpensesCents, 0), laborCents: cents(input.laborCents, 0),
        holdsCents: cents(input.holdsCents, 0), otherCommitmentsCents: cents(input.otherCommitmentsCents, 0),
        reconciledAt: Date.now(), sourceFingerprint,
        usdRateCents: input.usdRateCents === null || input.usdRateCents === undefined ? null : cents(input.usdRateCents),
      };
      const charges = providerAllocations(source, review.usdRateCents, capital.workers, costReferences);
      if (charges.ambiguous) throw new Error("Resolve conflicting provider cost sources before reconciling.");
      const corrections = costAllocations.filter(row => {
        const charge = charges.expected.get(row.sourceId);
        return charge && charge.amountCents !== null && !charges.matches(row);
      });
      accounting.reconcile(review, corrections, source);
    } else if (input.action === "allocate-cost" || input.action === "assign-cost") {
      const { capital, charges, costReferences } = growthAuthorityFacts(db, finance, now);
      if (!capital.reconciled) throw new Error("Reconcile verified costs before allocating them.");
      const target = salesText(input.target, "order invoice or experiment reference", 128);
      const invoice = target.replace(/^acquisition:/, "");
      if (target !== "shared" && !costReferences.has(invoice) &&
          (input.action === "assign-cost" || !salesDemandHistory().some(test => `test:${test.id}` === target))) {
        throw new Error("Choose an existing order or experiment.");
      }
      if (input.action === "assign-cost") {
        const sourceId = salesText(input.sourceId, "existing expense", 160);
        if (sourceId.startsWith("experiment:") && target !== "shared" && !target.startsWith("acquisition:")) {
          throw new Error("Assign a demand test to acquisition or shared costs.");
        }
        accounting.assignCost({ sourceId, target, evidence: salesText(input.evidence, "verified attribution", 1000) });
        return null;
      }
      const category = input.category;
      if (category !== "cash" && category !== "labor") throw new Error("Choose cash expense or economic labor.");
      const sourceId = salesText(input.sourceId, "unique expense or time source ID", 128).toUpperCase();
      if (!separateExpense(sourceId)) throw new Error("Assign the existing cost instead.");
      const record: GrowthCostAllocation = { sourceId, target, category, amountCents: cents(input.amountCents, 0),
        evidence: salesText(input.evidence, "verified cost evidence", 1000) };
      if (sourceId.startsWith("PROVIDER:") && !charges?.matches(record)) {
        throw new Error("Use the net converted charge and its recorded target. Worker costs are already included.");
      }
      accounting.allocateCost(record);
    } else if (input.action === "worker-cost" || input.action === "close-worker") {
      const worker = accounting.allocations().find(row => row.jobId === input.jobId && row.agentId === input.agentId);
      if (!worker) throw new Error("This request does not match the current Worker allocation. Reload Finance before updating costs.");
      const closing = input.action === "close-worker";
      if (closing) {
        const { capital } = finance.cashCapital(undefined, now);
        if (!capital.reconciled ||
          (finance.orderPayments(chief, now).some(receipt => receipt.reference === worker.reference) &&
            !capital.sales.some(sale => sale.reference === worker.reference))) {
          throw new Error("Review the completed or reversed funded work and reconcile actual costs before releasing its remaining commitment.");
        }
      }
      accounting.recordWorkerCost(worker.agentId, cents(input.actualCents, 0),
        salesText(input.evidence, "verified worker cost evidence", 1000), readGrowthCostSources());
      if (closing) accounting.closeWorker(worker.agentId);
    } else if (input.action === "issue") {
      if (!finance.bank()) throw new Error("Confirm the receiving bank details before issuing a pilot invoice.");
      return pilots.issue(input, evaluateGrowth(growthAuthorityFacts(db, finance, now).policyInput, now));
    } else {
      const id = salesText(input.id, "pilot order ID", 64);
      if (input.action === "accept-pilot") {
        const pilot = pilots.find(id, now);
        if (!pilot?.activePaid || pilot.cancelledAt !== null ||
            (pilot.kind === "product" ? !pilot.fulfilled :
              !pilot.usageCount || !pilot.period || pilot.period >= new Date(now).toISOString().slice(0, 7))) {
          throw new Error("Confirm a fulfilled product or completed monitoring period with active payment.");
        }
        const gstCents = cents(input.gstCents, 0);
        if (gstCents > pilot.amountCents) throw new Error("GST cannot exceed the agreed invoice.");
        accounting.accept({
          reference: pilot.reference, customerId: pilot.customerId, kind: pilot.kind, period: pilot.period,
          evidence: salesText(input.evidence, "customer acceptance evidence", 1000),
          deliveryCostCents: cents(input.deliveryCostCents, 0), acceptedAt: Date.now(),
          gstCents,
        }, now);
        return null;
      }
      if (input.action === "settle") return pilots.settle(id, bankPayment(
        salesText(input.statementId, "statement ID", 128), input.amountAud, input.date));
      if (input.action === "reverse") return pilots.reverse(id, salesText(input.reason, "actual refund or reversal evidence", 500));
      if (input.action === "fulfill") return pilots.fulfillProduct(id, input.approved);
      if (input.action === "compare") return pilots.useMonitoring(id, input);
      if (input.action === "cancel") {
        const pilot = pilots.find(id, now);
        if (pilot && accounting.accepted(now).some(row => row.reference === pilot.reference)) throw new Error("This delivery was accepted. Record an actual refund or reversal.");
        return pilots.cancel(id, input.approved);
      }
      throw new Error("Choose a valid growth action.");
    }
    return null;
  }).immediate());
  const snapshot = result === null ? growthSnapshot() : undefined;
  try { recordGrowthReview(snapshot); }
  catch { /* Saved financial actions do not depend on the review history being available. */ }
  return result ?? snapshot;
}
