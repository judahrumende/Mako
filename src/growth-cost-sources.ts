import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { fleetDirectory } from "./fleet-paths.js";
import { businessSalesStatus } from "./integrations/business-sales.js";

type ProviderCost = { attemptId: string; jobId: string | null; provider: string; status: string; costNanos: number | null };
export function growthCostSources() {
    const root = path.join(fleetDirectory(), "agents");
    const agents = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : [];
    const usage = agents.filter(agent => agent.isDirectory() && /^[a-z][a-z0-9-]{0,31}$/.test(agent.name))
      .sort((a, b) => a.name.localeCompare(b.name)).flatMap(agent => {
        const file = path.join(root, agent.name, "state.db");
        if (!fs.existsSync(file)) return [];
        const db = new Database(file, { readonly: true, fileMustExist: true });
        try {
          if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='provider_usage'").get()) return [];
          const charges = db.prepare<[], ProviderCost>(`SELECT attempt_id AS attemptId,job_id AS jobId,provider,status,cost_nanos AS costNanos
            FROM provider_usage WHERE status <> 'rejected' ORDER BY attempt_id`).all();
          return charges.length ? [{ agent: agent.name, charges }] : [];
        } finally {
          db.close();
        }
      });
    const { reservedMills, reportedMills, unreportedCalls, pending } = businessSalesStatus();
    return { usage, reservedMills, reportedMills, unreportedCalls, pending };
}

export function growthCostFingerprint(): string | null {
  try {
    const { usage, reservedMills, reportedMills, unreportedCalls, pending } = growthCostSources();
    if (pending || usage.some(agent => agent.charges.some(charge =>
      charge.status === "pending" || charge.status === "unresolved"))) return null;
    const hash = createHash("sha256").update(JSON.stringify({ usage, reservedMills, reportedMills, unreportedCalls, pending })).digest("hex");
    return `${reservedMills || usage.some(agent => agent.charges.length) ? "activity" : "empty"}:${hash}`;
  } catch {
    return null;
  }
}
