// Fictional inputs only. Nothing here reads a fleet or issues payment authority.
const reserveCents = 1_000;
const availableCents = 2_000 - reserveCents;

interface Opportunity {
  name: string;
  market: string;
  permitted: boolean;
  deliverable: boolean;
  reachable: boolean;
  sampleCostCents: number;
  evidence: "verified" | "disputed" | "missing";
  enquiries: number;
  projectedNetCents: number;
  paymentDays: number;
  repeatable: boolean;
  requestCents: number;
}

interface Hearing {
  name: string;
  argument: string;
  challenge: string;
  response: string;
}

// Launch plan weights. Each dimension is capped at its fictional benchmark.
function score(o: Opportunity) {
  if (![o.projectedNetCents, o.enquiries, o.paymentDays, o.requestCents].every(Number.isSafeInteger)) return -Infinity;
  return 30 * Math.min(o.projectedNetCents / 30_000, 1)
    + 25 * Math.min(o.enquiries / 5, 1)
    + 20 * Math.max(0, 1 - o.paymentDays / 30)
    + 15 * (1 - o.requestCents / availableCents)
    + (o.repeatable ? 10 : 0);
}

export function screenPractice(input: readonly Opportunity[]) {
  const distinct = new Map<string, Opportunity>();
  for (const o of [...input].sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name))) {
    if (!distinct.has(o.market)) distinct.set(o.market, o);
  }
  const screened = [...distinct.values()].slice(0, 100);
  const tests = screened.filter(o => o.permitted && o.deliverable
    && Number.isSafeInteger(o.requestCents) && o.requestCents >= 0 && o.requestCents <= availableCents
    && Number.isSafeInteger(o.projectedNetCents) && o.projectedNetCents > 0
    && Number.isSafeInteger(o.paymentDays) && o.paymentDays >= 0).slice(0, 20);
  const reachable = tests.filter(o => o.reachable).slice(0, 10);
  const focus = reachable.filter(o => o.sampleCostCents === 0 && o.evidence === "verified"
    && Number.isSafeInteger(o.enquiries) && o.enquiries > 0).slice(0, 5);
  return { counts: [screened.length, tests.length, reachable.length, focus.length], focus };
}

export function judgePractice(input: readonly Opportunity[], hearings: readonly Hearing[]) {
  const { counts, focus } = screenPractice(input);
  const cases = focus.flatMap(o => {
    const hearing = hearings.find(h => h.name === o.name);
    if (!hearing?.argument.trim() || !hearing.challenge.trim() || !hearing.response.trim()) return [];
    return [{ ...hearing, requestCents: o.requestCents, score: score(o) }];
  });
  const winner = cases[0];
  const comparison = cases[1] ? ` against ${cases[1].score.toFixed(1)} for ${cases[1].name}` : "";
  const decision = winner
    ? `${winner.name} leads with ${winner.score.toFixed(1)}/100${comparison}. This practice allocation authorises no spending. No sale is proven. Recheck after a paid order.`
    : "No supported request. Keep all funds available.";
  return { counts, cases, decision, allocatedCents: winner?.requestCents ?? 0, reserveCents };
}

export function practiceOpportunities(): Opportunity[] {
  const offers = ["Supplier price audit", "Stock gap report", "Duplicate SKU check", "Returns analysis",
    "Freight comparison", "Catalogue cleanup", "Bundle analysis", "Reorder forecast", "Margin review", "Lead time report"];
  const buyers = ["Distributors", "Florists", "Grocers", "Bakeries", "Bookshops",
    "Cafés", "Nurseries", "Pharmacies", "Bike shops", "Pet stores"];
  return buyers.flatMap((buyer, i) => offers.map((offer, j): Opportunity => ({
    name: i === 0 ? offer : `${buyer} · ${offer}`,
    market: `${buyer}/${offer}`,
    permitted: i !== 7,
    deliverable: j !== 9,
    reachable: i < 2,
    evidence: i === 0 && j < 6 ? "verified" : "missing",
    sampleCostCents: 0,
    enquiries: i === 0 ? Math.max(0, 5 - j) : 0,
    projectedNetCents: 29_300 - i * 1_500 - j * 2_000,
    paymentDays: 3 + i + j,
    repeatable: j < 7,
    requestCents: j === 0 ? 600 : 500,
  })));
}

export function practicePortfolio() {
  const result = judgePractice(practiceOpportunities(), [
    {
      name: "Supplier price audit",
      argument: "Our free CSV comparison drew five fictional quote requests. A$6 would cover a larger file check.",
      challenge: "Stock gap team asks whether repeat enquiries inflated that count.",
      response: "The sample log shows five distinct distributors. None has paid.",
    },
    {
      name: "Stock gap report",
      argument: "Four fictional buyers requested quotes after the free stock check. A$5 would cover a second warehouse.",
      challenge: "Price audit team asks whether missing rows prove a shortage.",
      response: "They only flag gaps. We would check each against the warehouse export.",
    },
  ]);
  if (!result.cases.length) throw new Error("Practice fixture has no eligible proposal.");
  return {
    ...result,
    business: result.cases[0].name,
    manager: "Mira",
    agents: ["CSV analyst", "Report reviewer"],
  };
}
