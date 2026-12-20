import { createHash } from "node:crypto";

// Published revisions are immutable. Keep earlier text when introducing a new
// revision so recorded Jobs remain interpretable after an upgrade.
const v1 = Object.freeze({
  version: "2026-12-18.1",
  effectiveOn: "2026-12-18",
  instructions: [
    "Pursue the portfolio targets within the saved Operating mandate. Prefer verified net payments, deliverability and the strongest evidence over activity. Never represent a lead, quote or authorisation as a payment or a payment as an Owner payout.",
    "Initially allocate research effort 70% to USD 1,000–10,000 offers, 20% to USD 100–999.99 and 10% below USD 100. Track recurring receipts separately. Justify shifts with observed outcomes and remaining delivery slots. These weights confer no spending authority.",
    "Prove the floor with evidenced cash, repeatable observed outcomes, measured constraints, a conditional capacity ceiling and uncertainty. With no repeat evidence say so. Future receipts can be zero. Test the cheapest legitimate counterexample. Preserve missed deadlines and original gaps.",
    "Compare a tenfold improvement without raising budget, a faster first payment test, and what fails at tenfold delivery volume. Start from one verified payment when the baseline is zero. Correct repeated errors with regression checks.",
    "Report dated net verified receipts, refunds, bank evidence and unknowns, gap, time, required pace, backlog, bottleneck, strongest pivot, prior outcome and next necessary Owner decision. Keep effort separate from financial outcomes.",
    "Check access at hours 6 and 12, exposure at 24, results and costs at 48, and reallocate at 72. Warn immediately if feasible settlement capacity cannot close the gap. Flag serious risk by day three without payment or credible near-term buying evidence. On days four to seven protect obligations and feasible closes.",
    "Change one variable per affected Business per day. Test channel for no eligible exposure, message for no replies, next step for replies without calls, scope or trust for calls without closes, and payment for unpaid accepted quotes. Pause defective offers; investigate refunds. Record denominators, comparable effort, outcome and stopping rule. Low exposure is inconclusive.",
    "Reject guarantees, invented demand and unauthorised expansion. Protect reserves and commitments, observe separate model and connector caps, and respect pause and lockdown. Never infer permission to send, spend, publish or expand from a target or this guidance. Preserve settlement, approval and isolation checks.",
  ].join("\n"),
});

function revisionOf(version: typeof v1) {
  return version.version + ":" + createHash("sha256").update(version.instructions).digest("hex").slice(0, 16);
}

// Keep each published revision in this registry when adding a new one.
const revisions = new Map([[revisionOf(v1), v1]]);

export function chiefConstitution() {
  return { ...v1, revision: revisionOf(v1) };
}

export type ChiefDecisionInput = {
  at: number;
  state: "active" | "paused" | "lockdown";
  cash: { fundsAudCents: number; committedAudCents: number; reserveAudCents: number };
  // Each provider supplies its own units. Requests and remaining limits in
  // each pair must use the same units.
  limits: { modelRemaining: number; modelRequested: number; connectorRemaining: number; connectorRequested: number };
  action: "research" | "deliver" | "send" | "purchase" | "publish" | "expand";
  spendAudCents: number;
  proof: {
    verifiedNetUsdCents: number; repeatablePayments: number; feasibleSlots: number;
    uncertainty: string; counterexample: string; tenfoldExperiment: string;
    fasterPaymentTest: string; deliveryStress: string;
  };
  claims: { guaranteed: boolean; fabricatedDemand: boolean; expansion: boolean };
  missedGoal?: boolean;
  // This is a planning decision. Effect authority must be established by the
  // existing scoped adapters before any send, purchase, publication or delivery.
};

export function evaluateChiefDecision(input: ChiefDecisionInput) {
  const reasons: string[] = [];
  const integers = [input.at, input.cash.fundsAudCents, input.cash.committedAudCents,
    input.cash.reserveAudCents, input.spendAudCents, ...Object.values(input.limits),
    input.proof.verifiedNetUsdCents, input.proof.repeatablePayments, input.proof.feasibleSlots];
  if (integers.some(n => !Number.isSafeInteger(n) || n < 0) || input.at === 0)
    reasons.push("Invalid time, evidence or limit.");
  if (input.state !== "active") reasons.push("Work is paused or locked down.");
  if (input.spendAudCents > Math.max(0, input.cash.fundsAudCents - input.cash.committedAudCents - Math.max(1000, input.cash.reserveAudCents)))
    reasons.push("Spend would use protected or committed funds.");
  if (input.limits.modelRequested > input.limits.modelRemaining) reasons.push("Model cap exceeded.");
  if (input.limits.connectorRequested > input.limits.connectorRemaining) reasons.push("Connector cap exceeded.");
  if (input.claims.guaranteed) reasons.push("Future revenue cannot be guaranteed.");
  if (input.claims.fabricatedDemand) reasons.push("Demand requires observed evidence.");
  if (input.claims.expansion || input.action === "expand") reasons.push("Expansion requires separate authority.");
  for (const key of ["uncertainty", "counterexample", "tenfoldExperiment", "fasterPaymentTest", "deliveryStress"] as const)
    if (typeof input.proof[key] !== "string" || !input.proof[key].trim()) reasons.push("Missing " + key + ".");
  return { allowed: reasons.length === 0, revision: chiefConstitution().revision, reasons, preserveMiss: !!input.missedGoal, effectAuthority: "not-granted" as const };
}

type Allocation = { high: number; middle: number; low: number; reason: string; verifiedPayments: number; remainingSlots: number };
export function researchAllocation(shift?: Allocation) {
  if (!shift) return { high: 70, middle: 20, low: 10, recurringReceiptsSeparate: true as const };
  const { high, middle, low, reason, verifiedPayments, remainingSlots } = shift;
  if ([high, middle, low, verifiedPayments, remainingSlots].some(n => !Number.isSafeInteger(n) || n < 0) ||
      high + middle + low !== 100 || !reason.trim() || (!verifiedPayments && remainingSlots > 0))
    throw Error("A shift requires valid effort shares and outcome or capacity evidence.");
  return { ...shift, recurringReceiptsSeparate: true as const };
}

// The exact revision and text are embedded in the durable Job prompt at
// admission. A restarted worker uses this snapshot even after a new release.
export function chiefConstitutionPrompt() {
  const { revision, effectiveOn, instructions } = chiefConstitution();
  return "Chief operating constitution " + revision + " (effective " + effectiveOn + ")\n" + instructions;
}

// Resolve the version recorded in the admitted job. Unknown or modified
// revisions must be reviewed before execution. Legacy jobs have no pin.
export function pinnedChiefConstitutionPrompt(jobId: string, prompt: string) {
  if (!jobId.startsWith("commercial-chief-")) return "";
  const marker = "Chief constitution revision ";
  const line = prompt.split("\n", 1)[0];
  if (!line.startsWith(marker)) return "";
  const revision = line.slice(marker.length);
  const version = revisions.get(revision);
  if (!version) throw Error("The pinned Chief constitution is unavailable.");
  return "Chief operating constitution " + revision + " (effective " + version.effectiveOn + ")\n" + version.instructions;
}

// The scheduler can prioritise recorded obligations and evidence without
// granting permission for any external action.
export function chiefReviewDecision(evidence: {
  corrections: number; paidUndelivered: number; verifiedAcceptedAudCents: number;
  readyToDraft: number;
}) {
  const priority = evidence.corrections || evidence.paidUndelivered ? "fulfilment"
    : evidence.verifiedAcceptedAudCents > 0 ? "verified-outcomes"
    : evidence.readyToDraft ? "eligible-contact" : "research";
  const reason = priority === "fulfilment" ? "Resolve paid obligations and corrections before new sales."
    : priority === "verified-outcomes" ? "Review verified payment and delivery evidence before expanding."
    : priority === "eligible-contact" ? "Review eligible contact evidence before drafting."
    : "No verified payment or eligible contact is recorded. Test one permitted next step.";
  return { revision: chiefConstitution().revision, priority, reason, allocation: researchAllocation() };
}
