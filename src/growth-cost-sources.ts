import { createHash } from "node:crypto";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, agentIds } from "./fleet-paths.js";
import { businessSalesStatus } from "./integrations/business-sales.js";

type ProviderCost = { attemptId: string; jobId: string | null; provider: string; status: string; costNanos: number | null };
export function growthCostSources() {
    const usage = agentIds({ order: "locale" }).flatMap(agent => {
        const file = path.join(agentDirectory(agent), "state.db");
        const db = new Database(file, { readonly: true, fileMustExist: true });
        try {
          const charges = db.prepare<[], ProviderCost>(`SELECT attempt_id AS attemptId,job_id AS jobId,provider,status,cost_nanos AS costNanos
            FROM provider_usage WHERE status <> 'rejected' ORDER BY attempt_id`).all();
          return charges.length ? [{ agent, charges }] : [];
        } finally {
          db.close();
        }
      });
    const { reservedMills, reportedMills, unreportedCalls, pending, unreportedReadCalls, inboxReview } = businessSalesStatus();
    return { usage, reservedMills, reportedMills, unreportedCalls, pending, unreportedReadCalls, inboxReview };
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
