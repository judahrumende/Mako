import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { agentDirectory } from "./fleet-paths.js";

export function chiefLaunchTime(now: number) {
  const file = path.join(agentDirectory("chief-of-staff"), "agent.json");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid Chief launch record.");
    const createdAt = JSON.parse(fs.readFileSync(file, "utf8")).createdAt;
    if (!Number.isSafeInteger(createdAt) || createdAt <= 0 || createdAt > now) throw new Error("Invalid Chief launch time.");
    return createdAt as number;
  }
  return null;
}

export function payoutLaunchTime(db: Database.Database, now: number) {
  const chief = chiefLaunchTime(now);
  if (chief !== null) return chief;
  // Existing installations can have a capital record before a Chief is created.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='capital_changes'").get()) return now;
  return db.prepare<[], number>("SELECT MIN(at) FROM capital_changes").pluck().get() ?? now;
}

export function launchDeadline(startedAt: number, months: number) {
  if (months === 0) return startedAt + 7 * 86_400_000;
  const date = new Date(startedAt);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(date.getTime());
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, last.getUTCDate()));
  return date.getTime();
}
