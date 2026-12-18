import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { agentIds, fleetDirectory } from "./fleet-paths.js";

function hasRetirementStatus(id: string, statuses: string[]): boolean {
  const file = path.join(fleetDirectory(), "teams.db");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid Team ledger.");
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='worker_retirement_cases'").get()) return false;
    return !!db.prepare(`SELECT 1 FROM worker_retirement_cases WHERE workerId=? AND status IN (${statuses.map(() => "?").join(",")})`).get(id, ...statuses);
  } finally { db.close(); }
}

export function workerRetired(id: string) {
  return hasRetirementStatus(id, ["retired"]);
}

export function workerWorkStopped(id: string) {
  return hasRetirementStatus(id, ["adverse", "retired"]);
}

// Read the authoritative history once for fleet-sized observations.
export function workforceRetirementStatus(): { retired: Set<string>; stopped: Set<string> } {
  const result = { retired: new Set<string>(), stopped: new Set<string>() };
  const file = path.join(fleetDirectory(), "teams.db");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return result;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid Team ledger.");
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='worker_retirement_cases'").get()) return result;
    const rows = db.prepare<[], { workerId: string; status: string }>(
      "SELECT DISTINCT workerId,status FROM worker_retirement_cases WHERE status IN ('adverse','retired')",
    ).all();
    for (const row of rows) {
      result.stopped.add(row.workerId);
      if (row.status === "retired") result.retired.add(row.workerId);
    }
    return result;
  } finally { db.close(); }
}

export function activeAgentIds() {
  const { retired } = workforceRetirementStatus();
  return agentIds().filter(id => !retired.has(id));
}
