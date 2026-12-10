import type { GrowthAcceptance } from "./growth-accounting.js";

type AcceptedSale = GrowthAcceptance & { amountCents: number };

export const growthMethods = [
  { method: 9, name: "Research and audits", requirement: "service" },
  { method: 7, name: "Custom implementations", requirement: "manual", condition: "Require a prepaid scope, acceptance fixture, bounded support and verified delivery capability." },
  { method: 14, name: "Funded freelance work", requirement: "manual", condition: "Require a funded milestone, permitted platform access, fees and a measurable contribution." },
  { method: 6, name: "Managed local services", requirement: "manual", condition: "Require a specific paid customer, agreed baseline and measurable deliverable without ranking guarantees." },
  { method: 5, name: "Skills and templates", requirement: "product" },
  { method: 8, name: "Guides and training", requirement: "product" },
  { method: 10, name: "Digital storefront", requirement: "product" },
  { method: 1, name: "Agent subscription tools", requirement: "software" },
  { method: 2, name: "SaaS", requirement: "software" },
  { method: 3, name: "Usage-based API", requirement: "software" },
  { method: 12, name: "Referrals", requirement: "manual", condition: "Require opt-in introductions, signed payer terms and verified attribution." },
  { method: 4, name: "Hosting", requirement: "manual", condition: "Require a prepaid service period, capped infrastructure costs, isolation and a restore test." },
  { method: 11, name: "Sponsorships", requirement: "manual", condition: "Require measured opted-in audience reach, clear disclosures and a prepaid placement." },
  { method: 15, name: "x402 payments", requirement: "manual", condition: "Require verified repeat API demand and separately approved payment and settlement integration." },
  { method: 13, name: "Prizes", requirement: "manual", condition: "Require eligible rules, permitted AI use and bounded spare capacity; awards are not forecast cash." },
  { method: 17, name: "Grants and gifts", requirement: "manual", condition: "Require documented eligibility and separately accounted restricted funds; applications are not cash." },
  { method: 16, name: "Trading research", requirement: "paper" },
] as const;

export function evaluateGrowth(input: {
  configured: boolean;
  sales: AcceptedSale[];
  contributionCents: number;
  acceptedCents: number;
  growthAvailableCents: number;
  availableCents: number;
  reconciled: boolean;
  paidPreorderCustomers: number;
  fundedOrders: number;
  unreleasedProducts?: number;
  activeMonitoringPeriods?: number;
  pendingAcceptance?: number;
  refundReviews?: number;
  reserveShortfallCents?: number;
  demandBlocker?: string | null;
  customerCorrections?: number;
  dueFollowUps?: number;
  demandNextAction?: string;
  economicCostsComplete?: boolean;
}, now = Date.now()) {
  const serviceSales = input.sales.filter(sale => sale.kind !== "product");
  const buyers = new Set(serviceSales.map(sale => sale.customerId));
  const date = new Date(now);
  const monthBefore = (months: number) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - months, 1)).toISOString().slice(0, 7);
  const latestCompletedMonth = monthBefore(1);
  const oldestRecentMonth = monthBefore(3);
  const periods = new Map<string, Set<string>>();
  for (const sale of input.sales) {
    if (sale.kind !== "monitoring" || !sale.period ||
        sale.period < oldestRecentMonth || sale.period > latestCompletedMonth ||
        (sale.amountCents - sale.deliveryCostCents) * 100 < sale.amountCents * 65) continue;
    const owned = periods.get(sale.customerId) ?? new Set<string>();
    owned.add(sale.period);
    periods.set(sale.customerId, owned);
  }
  const repeatCustomers = [...periods.values()].filter(owned => owned.size >= 2 && owned.has(latestCompletedMonth)).length;
  const profitable = input.acceptedCents > 0 && input.contributionCents * 100 >= input.acceptedCents * 65;
  const productPreorderReady = input.configured && input.reconciled && buyers.size >= 2 && serviceSales.length >= 3 &&
    input.growthAvailableCents > 0;
  const productReady = productPreorderReady && input.paidPreorderCustomers >= 2;
  const softwareReady = input.configured && input.reconciled && buyers.size >= 3 && repeatCustomers >= 2 &&
    profitable && input.economicCostsComplete !== false && input.growthAvailableCents > 0;
  const stage = !input.configured ? 0 : softwareReady ? 4 : productReady ? 3 : input.sales.length ? 2 : 1;
  const methods = growthMethods.map((method, index) => {
    const blocker = method.requirement === "service"
      ? input.configured ? null : "Set up operating funds."
      : method.requirement === "product" ? productReady ? null : "Require three accepted deliveries, two independent buyers, two paid preorders and growth capital."
       : method.requirement === "software" ? softwareReady ? null : "Require three buyers, two customers paying for two recent completed periods (including last month), 65% contribution, complete cost evidence and growth capital."
      : method.requirement === "paper" ? "Paper research only; no live capital."
      : method.condition;
    return { ...method, priority: index + 1, blocker };
  });
  const nextAction = !input.configured ? "Set up an operating allowance."
    : input.refundReviews ? "Review cancelled or expired paid obligations and record any actual refunds."
    : input.fundedOrders ? "Complete and verify the funded customer work."
    : input.activeMonitoringPeriods ? "Complete the paid monitoring periods within their agreed scope and quota."
    : input.unreleasedProducts ? input.paidPreorderCustomers >= 2
      ? "Release the verified kit to the independently paid preorder customers."
      : "Review the paid preorder obligation and validate demand with a second independent buyer."
    : input.pendingAcceptance ? "Record the customer's acceptance and actual delivery costs."
    : input.customerCorrections ? "Review the customer's requested correction."
    : (input.reserveShortfallCents ?? 0) > 0 ? "Review the reserve shortfall before approving further growth spending."
    : !input.reconciled && input.sales.length ? "Reconcile expenses and customer acceptance before allocating profits."
    : input.dueFollowUps ? "Review the buyer's requested follow-up for the next supplier update."
    : input.demandBlocker ? "Review the ended demand test and approve a changed hypothesis before further discovery."
    : buyers.size > 0 && buyers.size < 10 ? "Find the next independent paying customer for a verified, profitable offer."
    : softwareReady ? "Review a funded monitoring or software design partner."
    : productReady ? "Review repeat purchases and the next validated digital product offer."
    : productPreorderReady ? "Validate a reusable product with paid preorders, or sell the next monitoring period."
    : input.sales.length ? "Offer a fresh paid comparison or monitoring period to an interested buyer."
    : input.demandNextAction ?? "Find a qualified buyer through an authorized introduction for the AUD 299 supplier audit.";
  return { stage, customers: buyers.size, repeatCustomers, productPreorderReady, softwareReady, methods, nextAction };
}
