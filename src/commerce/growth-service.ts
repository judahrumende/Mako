import { createHash } from "node:crypto";
import { queueSalesReview } from "../sales.js";
import { executeGrowthCommand } from "./growth-commands.js";
import { growthSnapshot } from "./growth-snapshot.js";

export { growthSnapshot, growthStatusForAgent } from "./growth-snapshot.js";
export { growthWorkerActive, growthWorkerAuthority, growthProposalAuthority } from "./growth-evidence.js";
export { reserveGrowthWorker, reserveGrowthWorkerInTransaction } from "./growth-commands.js";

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

export function recordGrowthReview(snapshot = growthSnapshot()) {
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
  const result = executeGrowthCommand(payload);
  const snapshot = result === null ? growthSnapshot() : undefined;
  try { recordGrowthReview(snapshot); }
  catch { /* Saved financial actions do not depend on the review history being available. */ }
  return result ?? snapshot;
}
