import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, agentIds } from "./fleet-paths.js";
import { businessSalesStatus } from "./integrations/business-sales.js";

type ProviderCost = { attemptId: string; jobId: string | null; provider: string; status: string; costNanos: number | null };
export function growthCostSources({ requireAgentHistory = false } = {}) {
    const usage = agentIds({ order: "locale" }).flatMap(agent => {
        const file = path.join(agentDirectory(agent), "state.db");
        if (!requireAgentHistory && !fs.existsSync(file)) return [];
        const db = new Database(file, { readonly: true, fileMustExist: true });
        try {
          if (!requireAgentHistory && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_usage'").get()) return [];
          const charges = db.prepare<[], ProviderCost>(`SELECT attempt_id AS attemptId,job_id AS jobId,provider,status,cost_nanos AS costNanos
            FROM provider_usage WHERE status <> 'rejected' ORDER BY attempt_id`).all();
          return charges.length ? [{ agent, charges }] : [];
        } finally {
          db.close();
        }
      });
    const { reservedMills, reportedMills, unreportedCalls, pending, unreportedReadCalls } = businessSalesStatus();
    return { usage, reservedMills, reportedMills, unreportedCalls, pending, unreportedReadCalls };
}

export function growthCostFingerprint(source?: ReturnType<typeof growthCostSources>): string | null {
  try {
    const { unreportedReadCalls, ...costs } = source ?? growthCostSources();
    const { pending, usage, reservedMills } = costs;
    if (pending || usage.some(agent => agent.charges.some(charge =>
      charge.status === "pending" || charge.status === "unresolved"))) return null;
    const evidence = unreportedReadCalls ? { ...costs, unreportedReadCalls } : costs;
    const hash = createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
    return `${reservedMills || unreportedReadCalls || usage.length ? "activity" : "empty"}:${hash}`;
  } catch {
    return null;
  }
}
