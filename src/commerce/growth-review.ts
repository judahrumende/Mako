import { createHash } from "node:crypto";
import { agentDirectory, loadAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { fleetPaused } from "../state/fleet-state.js";
import { growthSnapshot } from "./growth-snapshot.js";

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

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// Keep the former Sales identity recognizable across upgrades so an unchanged
// review is never recorded twice.
export function recordGrowthReview(snapshot = growthSnapshot()) {
  if (!snapshot.configured || (!snapshot.orders.length && !snapshot.pilots.length && !snapshot.review && !snapshot.demand))
    return { status: "idle" as const };
  const output = growthReviewOutput(snapshot);
  const key = hash(JSON.stringify({
    orders: snapshot.orders,
    pilots: snapshot.pilots.map(({ id, state, usageCount }) => ({ id, state, usageCount })),
    output,
  }));
  const jobId = `growth-review-${key}`;
  const legacyId = `sales-${hash(`growth-${key}`).slice(0, 32)}`;
  try {
    const directory = agentDirectory("chief-of-staff");
    loadAgent(directory);
    const db = createDatabase(stateFile(directory));
    try {
      const jobs = new JobStore(db.raw, false);
      return db.raw.transaction(() => {
        const existing = jobs.get(jobId) ?? jobs.get(legacyId);
        if (existing) return { status: "existing" as const, jobId: existing.id };
        const paused = fleetPaused() || !!jobs.pauseReason() || jobs.reviews().length > 0;
        // A blocked review remains in the workspace queue and is picked up
        // after the existing pause or review is resolved.
        jobs.enqueueOnce(jobId, paused ? `${growthReviewPrompt}\n\n${output}` : growthReviewPrompt, paused ? undefined : output);
        return { status: paused ? "blocked" as const : "recorded" as const, jobId };
      }).immediate();
    } finally { db.close(); }
  } catch {
    return { status: "blocked" as const, reason: "Chief or review records unavailable." };
  }
}

// Queued reviews retain the evidence captured at admission. Older Sales jobs
// did not carry a snapshot and continue to use the current local projection.
export function queuedGrowthReviewOutput(id: string, prompt: string): string | undefined {
  if (id.startsWith("growth-review-") && prompt.startsWith(growthReviewPrompt + "\n\n"))
    return prompt.slice(growthReviewPrompt.length + 2);
  if (id.startsWith("sales-") && prompt === growthReviewPrompt) return growthReviewOutput();
}
