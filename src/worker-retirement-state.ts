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

export function activeAgentIds() {
  return agentIds().filter(id => !workerRetired(id));
}
