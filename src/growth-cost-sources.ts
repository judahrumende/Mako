import { createHash } from "node:crypto";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, agentIds } from "./fleet-paths.js";
import { businessSalesStatus } from "./integrations/business-sales.js";

type ProviderCost = { attemptId: string; jobId: string | null; provider: string; status: string; costNanos: number | null;
  reservedNanos: number | null; estimatedNanos: number | null; actualNanos: number | null; creditNanos: number };
export function growthCostSources() {
    const usage = agentIds({ order: "locale" }).flatMap(agent => {
        const file = path.join(agentDirectory(agent), "state.db");
        const db = new Database(file, { readonly: true, fileMustExist: true });
        try {
          const charges = db.prepare<[], ProviderCost>(`
            SELECT u.attempt_id AS attemptId, job_id AS jobId, provider, status, reserved_cost_nanos AS reservedNanos,
              CASE WHEN provider='openai' AND r.attempt_id IS NULL THEN u.cost_nanos ELSE estimated_nanos END AS estimatedNanos,
              CASE WHEN status='actual' AND (provider<>'openai' OR r.attempt_id IS NOT NULL) THEN u.cost_nanos END AS actualNanos,
              COALESCE(credit_nanos, 0) AS creditNanos,
              CASE WHEN status='actual' AND (provider<>'openai' OR r.attempt_id IS NOT NULL)
                THEN u.cost_nanos - COALESCE(credit_nanos, 0) END AS costNanos
            FROM provider_usage u LEFT JOIN usage_reconciliations r USING(attempt_id)
            WHERE status <> 'rejected' ORDER BY attempt_id`).all();
          return charges.length ? [{ agent, charges }] : [];
        } finally {
          db.close();
        }
      });
    const { reservedMills, reportedMills, unreportedCalls, pending, unreportedReadCalls, inboxReview,
      creditMills, unmatchedReservations, research, emailCosts: email, outstandingInboxCharges } = businessSalesStatus();
    return { usage, reservedMills, reportedMills, unreportedCalls, pending, unreportedReadCalls, inboxReview,
      creditMills, unmatchedReservations, research, email, outstandingInboxCharges };
}

export function readGrowthCostSources() {
  try {
    return growthCostSources();
  } catch {
    return null;
  }
}

export function growthCostFingerprint(source = readGrowthCostSources()): string | null {
  if (!source) return null;
  const { unreportedReadCalls, ...costs } = source;
  const { pending, usage, reservedMills, unreportedCalls } = costs;
  if (pending || unreportedCalls || unreportedReadCalls || usage.some(agent => agent.charges.some(charge =>
    charge.status !== "actual" || charge.costNanos === null || charge.costNanos < 0))) return null;
  const hash = createHash("sha256").update(JSON.stringify(costs)).digest("hex");
  return `${reservedMills || costs.reportedMills || usage.length ? "activity" : "empty"}:${hash}`;
}
