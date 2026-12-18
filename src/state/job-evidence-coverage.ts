import type Database from "better-sqlite3";
import { isSupervisedJob, jobEvidenceFields, type Job } from "./jobs.js";

export type HistoricalEvidenceCategory = "activity" | "transitions" | "attempts" | "partialOutput" | "files" | "mail" | "subagents";

export function preserveHistoricalEvidenceCoverage(db: Database.Database) {
  const tables = new Set(db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  db.exec(`CREATE TABLE IF NOT EXISTS job_evidence_gaps (
    jobId TEXT NOT NULL REFERENCES agent_jobs(id), category TEXT NOT NULL,
    PRIMARY KEY(jobId,category)
  )`);
  if (!tables.has("agent_jobs")) return;

  const jobs = db.prepare<[], Pick<Job, "id" | "state" | "attempts" | "startedAt">>(
    `SELECT id,state,attempts,${jobEvidenceFields(db)} FROM agent_jobs`,
  ).all();
  const scopes = tables.has("conversation_file_work") ? new Set(
    db.prepare<[], { jobId: string }>("SELECT jobId FROM conversation_file_work").all().map(row => row.jobId),
  ) : new Set<string>();
  const insert = db.prepare<[string, HistoricalEvidenceCategory]>("INSERT OR IGNORE INTO job_evidence_gaps(jobId,category) VALUES (?,?)");
  for (const job of jobs) {
    if (job.state === "queued" && job.startedAt === null && job.attempts === 0) continue;
    if (!tables.has("chief_activity")) insert.run(job.id, "activity");
    if (!tables.has("job_transitions")) insert.run(job.id, "transitions");
    if (!tables.has("provider_usage")) insert.run(job.id, "attempts");
    if (!tables.has("chief_response_draft") && isSupervisedJob(job.id)) insert.run(job.id, "partialOutput");
    if (!scopes.has(job.id)) continue;
    if (!tables.has("conversation_file_operations")) insert.run(job.id, "files");
    if (!tables.has("conversation_mail_operations")) insert.run(job.id, "mail");
    if (!tables.has("conversation_subagents") && job.startedAt !== null) insert.run(job.id, "subagents");
  }
}

export function jobEvidenceGaps(db: Database.Database, jobIds?: readonly string[]): ReadonlySet<HistoricalEvidenceCategory> {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_evidence_gaps'").get()) return new Set();
  return new Set(db.prepare<{ jobs: string | null }, { category: HistoricalEvidenceCategory }>(
    "SELECT DISTINCT category FROM job_evidence_gaps WHERE @jobs IS NULL OR jobId IN (SELECT value FROM json_each(@jobs))",
  ).all({ jobs: jobIds === undefined ? null : JSON.stringify(jobIds) }).map(row => row.category));
}
