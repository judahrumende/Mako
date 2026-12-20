import type Database from "better-sqlite3";
import type { PublicActivity } from "./chief-activity.js";

type ReadEvidence = {
  delegationId: string;
  workerId: string;
  workerJobId: string;
  path: string;
  status: "read" | "missing" | "restricted" | "too-large" | "unavailable";
};

export function initializeDelegatedFileReads(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS chief_delegated_file_reads (
    id INTEGER PRIMARY KEY, jobId TEXT NOT NULL REFERENCES agent_jobs(id), delegationId TEXT NOT NULL,
    workerId TEXT NOT NULL, workerJobId TEXT NOT NULL, path TEXT NOT NULL,
    status TEXT NOT NULL, at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS chief_delegated_file_reads_job ON chief_delegated_file_reads(jobId,id);`);
}

export function recordDelegatedFileRead(db: Database.Database, jobId: string, evidence: ReadEvidence) {
  db.prepare("INSERT INTO chief_delegated_file_reads(jobId,delegationId,workerId,workerJobId,path,status,at) VALUES (?,?,?,?,?,?,?)")
    .run(jobId, evidence.delegationId, evidence.workerId, evidence.workerJobId, evidence.path, evidence.status, Date.now());
}

export function delegatedFileReadActivity(db: Database.Database, jobId: string): PublicActivity[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_delegated_file_reads'").get()) return [];
  const rows = db.prepare<[string], ReadEvidence & { at: number }>(
    "SELECT * FROM chief_delegated_file_reads WHERE jobId=? ORDER BY id",
  ).all(jobId);
  return rows.map(row => ({
    label: "Read delegated Worker output", kind: row.status === "read" ? "file" : "warning",
    at: row.at, status: row.status === "read" ? "Completed" : "Failed",
    detail: `${row.workerId} · ${row.path} · ${row.status === "read" ? "Read current workspace contents" : row.status}`,
  }));
}

export function delegatedFileReadReferences(db: Database.Database, jobIds: readonly string[]) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_delegated_file_reads'").get()) return [];
  return db.prepare<[string], Pick<ReadEvidence, "delegationId" | "workerId" | "workerJobId" | "path">>(`
    SELECT DISTINCT delegationId,workerId,workerJobId,path FROM chief_delegated_file_reads
    WHERE jobId IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify(jobIds));
}
