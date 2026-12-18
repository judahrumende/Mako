import type Database from "better-sqlite3";

export const dispatchPriority = `CASE
  WHEN length(id) = 16 AND id GLOB 'AP*' AND substr(id,3) NOT GLOB '*[^0-9A-F]*' THEN 1
  WHEN trigger = 'message' THEN 2
  WHEN id GLOB 'sales-*' AND trigger = 'operator' THEN 4 ELSE 3 END`;

export function runningPriority(db: Database.Database) {
  return db.prepare<[], number>(`SELECT ${dispatchPriority} FROM agent_jobs WHERE state='running'`).pluck().get();
}

export function priorityHeadroom(db: Database.Database, priority: number) {
  return Number(db.prepare(`SELECT value FROM kv WHERE key='dispatch-ceiling' AND EXISTS (
    SELECT 1 FROM agent_jobs WHERE state='running' AND ${dispatchPriority} < ?
  )`).pluck().get(priority) ?? 0);
}
