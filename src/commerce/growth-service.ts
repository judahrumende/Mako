import { executeGrowthCommand } from "./growth-commands.js";
import { growthSnapshot } from "./growth-snapshot.js";
import { recordGrowthReview } from "./growth-review.js";

export { growthSnapshot, growthStatusForAgent } from "./growth-snapshot.js";
export { growthWorkerActive, growthWorkerAuthority, growthProposalAuthority } from "./growth-evidence.js";
export { reserveGrowthWorker, reserveGrowthWorkerInTransaction } from "./growth-commands.js";
export { growthReviewPrompt, growthReviewOutput, recordGrowthReview } from "./growth-review.js";

export function growthService(payload?: unknown) {
  if (payload === undefined) return growthSnapshot();
  const result = executeGrowthCommand(payload);
  const snapshot = result === null ? growthSnapshot() : undefined;
  try { recordGrowthReview(snapshot); }
  catch { /* Saved financial actions do not depend on review history. */ }
  return result ?? snapshot;
}
