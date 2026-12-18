import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import { hostIdentity, hostMayDispatch } from "../host-authority.js";

export const pauseKey = "archipelago_pause";
export const ownerPauseKeys = { agent: "owner_agent_pause", business: "owner_business_pause" };
export const legacyOwnerPause = "Paused by operator.";

export function agentPauses(db: Database.Database) {
  const rows = db.prepare<[string, string, string], { key: string; value: string }>(
    "SELECT key, value FROM kv WHERE key IN (?, ?, ?)").all(pauseKey, ownerPauseKeys.agent, ownerPauseKeys.business);
  const reason = rows.find(row => row.key === pauseKey)?.value;
  return {
    agent: reason === legacyOwnerPause || rows.some(row => row.key === ownerPauseKeys.agent),
    business: rows.some(row => row.key === ownerPauseKeys.business),
    recovery: reason === legacyOwnerPause ? undefined : reason,
  };
}

export function fleetPaused(): boolean {
  return fs.existsSync(path.join(fleetDirectory(), "automation.paused"));
}

export function fleetCopyMarker(directory = fleetDirectory()) {
  for (const name of ["backup-manifest.json", "restore-rehearsal.json"]) {
    if (fs.lstatSync(path.join(directory, name), { throwIfNoEntry: false })) return name;
  }
}

export function requireExecutionHost({ inspection = false } = {}): void {
  const marker = fleetCopyMarker();
  if (!inspection) {
    try {
      if (hostIdentity() && !hostMayDispatch()) throw new Error("No authority.");
    } catch {
      throw new Error("Dispatch disabled. This host has no current execution authority.");
    }
  }
  if (marker && (!inspection || marker === "backup-manifest.json") &&
      !(marker === "restore-rehearsal.json" && hostMayDispatch())) {
    throw new Error("Dispatch disabled. A backup or restored copy has no execution authority. Use the original fleet.");
  }
}

export function fleetRun() {
  if (fleetPaused()) return null;
  try {
    const resumed = fs.lstatSync(path.join(fleetDirectory(), "automation.resumed"), { bigint: true, throwIfNoEntry: false });
    return resumed ? `${resumed.ino}:${resumed.ctimeNs}` : "initial";
  } catch { return null; }
}

export function pauseFleet(paused: boolean): void {
  const directory = fleetDirectory();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const marker = path.join(directory, "automation.paused");
  if (paused) fs.closeSync(fs.openSync(marker, fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600));
  else {
    try { fs.renameSync(marker, path.join(directory, "automation.resumed")); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
}
