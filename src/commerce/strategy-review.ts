type StrategyEvidence = {
  configured: boolean;
  reconciled: boolean;
  costsComplete: boolean;
  availableCents: number;
  reserveShortfallCents: number;
  payoutBlocked: boolean;
  fundedOrders: number;
  pendingAcceptance: number;
  corrections: number;
  refundReviews: number;
  acceptedCents: number;
  contributionCents: number;
  customers: number;
  repeatCustomers: number;
  reversedReferences: string[];
  ownerMinutes: number;
  delivered: number;
  orders: string[];
  demand: { id: number; conversations: number; offers: number; accepted: number; blocker: string | null;
    minutes: number; timeLimitMinutes: number; observations: { id: string; kind: string; evidence: string; details: string | null }[] } | null;
};

export function commercialStrategy(facts: StrategyEvidence, now = Date.now()) {
  const evidence = [
    ...facts.orders.slice(0, 20).map(id => `Order ${id}`),
    ...(facts.demand?.observations.filter(row => row.kind !== "research").slice(0, 20).map(row =>
      `Demand ${facts.demand!.id}, ${row.kind} ${row.id}: ${row.evidence}`) ?? []),
    ...(facts.demand ? [`Demand test ${facts.demand.id}: ${facts.demand.conversations} conversations, ${facts.demand.offers} qualified quotes, ${facts.demand.accepted} accepted quotes.`] : []),
    `Independent buyers: ${facts.customers}; repeat buyers: ${facts.repeatCustomers}; verified deliveries: ${facts.delivered}; recorded Owner time: ${facts.ownerMinutes} minutes.`,
    ...(facts.reconciled && facts.costsComplete
      ? [`Reconciled contribution: AUD ${(facts.contributionCents / 100).toFixed(2)}.`]
      : ["Contribution is unconfirmed until costs and settlement are reconciled."]),
    ...facts.reversedReferences.map(reference => `Reversed receipt: ${reference}`),
  ];
  if (facts.reconciled) evidence.push(`Reconciled accepted payments: AUD ${(facts.acceptedCents / 100).toFixed(2)}`);
  const choice = (constraint: string, action: string, stopRule: string, uncertainty: string, alternative: string) => ({
    constraint, action, stopRule, uncertainty, alternative, evidence,
    costRangeCents: [0, 0] as [number, number],
    deadline: nextReviewDate(now),
    authority: "Local review only. New offers, pricing exceptions, increased spending, recruitment and changes outside the approved plan require Owner approval.",
  });
  if (!facts.configured) return choice("capital", "Set up an operating allowance.",
    "Do not commit funds without an approved allowance.", "Available capital is unknown.", "Expansion has no approved funding.");
  if (facts.refundReviews || facts.corrections) return choice("quality", "Review the outstanding refund or correction evidence.",
    "Stop before any refund or replacement without the applicable approval.", "Customer reports need verification.", "New acquisition leaves obligations unresolved.");
  if (facts.fundedOrders || facts.pendingAcceptance) return choice("delivery", "Verify funded delivery and outstanding buyer acceptance.",
    "Stop when obligations are verified or the payment is reversed.", "A paid order alone does not establish acceptance.", "New sales compete with existing obligations.");
  if (facts.reversedReferences.length) return choice("settlement", "Review the reversed receipts and revise the affected demand evidence.",
    "Exclude reversed sales from qualification and stop dependent spending until funds are verified.", "A reversal can invalidate earlier contribution and demand.", "Expansion based on the earlier receipt would overstate results.");
  if (!facts.reconciled || !facts.costsComplete) return choice("evidence", "Reconcile actual costs, taxes and settled receipts.",
    "Stop until missing evidence is supplied; do not allocate unverified profit.", "Contribution cannot be established from incomplete costs.", "Expansion would rely on unverified margins.");
  if (facts.reserveShortfallCents || facts.payoutBlocked || facts.availableCents <= 0) return choice("capital",
    "Review protected payouts, reserves and available funds.",
    "No new discretionary spending while funding is unavailable.", "The next test has no confirmed usable funding.", "A paid test could breach protected commitments.");
  if (facts.acceptedCents > 0 && facts.contributionCents <= 0) return choice("pricing",
    "Review the offer's price and verified delivery costs before another sale.",
    "Stop the current offer if contribution remains non-positive.", "Cost reduction or a new price needs validation and approval.", "More volume would repeat a loss.");
  if (facts.demand?.blocker || facts.demand && facts.demand.minutes >= facts.demand.timeLimitMinutes) return choice("demand",
    "Review the ended demand test and propose one changed hypothesis.",
    "Do not restart without approval of a bounded test.", "A failed or expired test cannot prove future demand.", "Repeating the same test has no evidence of improvement.");
  const losses = facts.demand?.observations.filter(row => row.kind === "loss") ?? [];
  if (losses.length) return choice("fit", "Review the recorded lost-sale reasons before changing the offer.",
    "Stop at a supported hypothesis or record insufficient evidence.", "Loss reasons are reported observations and may need corroboration.", "More outreach does not resolve documented objections.");
  if (facts.customers >= 3 && facts.repeatCustomers >= 2 && facts.contributionCents > 0) return choice("capacity",
    "Review funded delivery capacity and the need for a dedicated Team.",
    "Reuse spare capacity first. Stop before recruitment without Owner approval.", "Repeat demand does not establish a management bottleneck.",
    "Adding a Chief before measuring workload would add cost and complexity.");
  if (facts.customers && facts.contributionCents > 0) return choice("demand",
    "Review repeat demand from independent paying customers for the existing offer.",
    "Stop at the approved test limit or on reversed payment.", "Positive contribution does not establish repeat demand.", "A new Team lacks evidence of sustained demand and management need.");
  if (facts.demand && facts.demand.conversations && !facts.demand.offers) return choice("fit",
    "Review the buyer's stated needs against the supported offer.",
    "Stop if scope or permission is unverified.", "A conversation does not establish willingness to pay.", "A wider campaign would not resolve scope uncertainty.");
  if (facts.demand && facts.demand.offers > 0 && !facts.demand.accepted) return choice("demand",
    "Review outstanding quotes and recorded buyer responses.",
    "Stop at the approved test deadline without sending unrequested reminders.", "No acceptance is recorded. Silence does not establish a price objection.",
    "Changing price without buyer evidence would confound the test.");
  if (facts.demand && facts.demand.observations.some(row => row.kind === "buyer-request") && !facts.demand.conversations) return choice("permission",
    "Check the permitted response route for the recorded buyer request.",
    "Stop if contact permission is absent or expired.", "A public request does not establish contact permission.", "A quote without permission cannot be sent.");
  return choice("demand", "Review one permissioned buyer request for a bounded demand test.",
    "Stop at the approved deadline or when permission or funds expire.", "No repeat demand or conversion rate is established.", "Hiring or building a new offer lacks verified demand.");
}

function nextReviewDate(now: number) {
  const date = new Date(now);
  const days = 7 - (date.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days)).toISOString().slice(0, 10);
}

export function strategyPeriods(now: number) {
  const date = new Date(now);
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return [`weekly-${day.toISOString().slice(0, 10)}`, `monthly-${date.toISOString().slice(0, 7)}`];
}
