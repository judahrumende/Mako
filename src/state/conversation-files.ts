import type Database from "better-sqlite3";
import type { PublicActivity } from "./chief-activity.js";
import type { WorkScope } from "./work-scope.js";

export type FileOperation = "list_files" | "read_file" | "write_file" | "mkdir";
export type FileWorkScope = WorkScope;
const fileEvidenceOperations = ["read_file", "write_file", "mkdir"] as const;
const fileEvidenceStatus = "succeeded";
export type FileEvidence = FileWorkScope & { path: string; operation: typeof fileEvidenceOperations[number]; at: number };
type FileWorkRecord = {
  operation: FileOperation | "unavailable"; path: string | null; at: number; status: string; detail: string; subagentId: string | null;
};

export function initializeConversationFiles(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_file_work (
      jobId TEXT PRIMARY KEY REFERENCES agent_jobs(id),
      agentId TEXT NOT NULL,
      conversationId TEXT NOT NULL REFERENCES chief_conversations(id)
    );
    CREATE TABLE IF NOT EXISTS conversation_file_operations (
      id INTEGER PRIMARY KEY,
      jobId TEXT NOT NULL REFERENCES conversation_file_work(jobId),
      operation TEXT NOT NULL CHECK(operation IN ('list_files','read_file','write_file','mkdir','unavailable')),
      path TEXT,
      at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','succeeded','failed')),
      detail TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS conversation_file_operations_job ON conversation_file_operations(jobId,id);
  `);
  db.transaction(() => {
    const columns = db.prepare<[], { name: string }>("PRAGMA table_info(conversation_file_operations)").all();
    if (!columns.some(column => column.name === "subagentId")) {
      db.exec("ALTER TABLE conversation_file_operations ADD COLUMN subagentId TEXT");
    }
    if (!columns.some(column => column.name === "contentSha256")) {
      db.exec("ALTER TABLE conversation_file_operations ADD COLUMN contentSha256 TEXT");
    }
  }).immediate();
}

function hasFileWork(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_file_work'").get());
}

export function fileWorkScope(db: Database.Database, jobId: string) {
  return hasFileWork(db) ? db.prepare<[string], FileWorkScope>(
    "SELECT * FROM conversation_file_work WHERE jobId=?",
  ).get(jobId) : undefined;
}

export function registerFileWork(db: Database.Database, scope: FileWorkScope) {
  db.prepare("INSERT INTO conversation_file_work(jobId,agentId,conversationId) VALUES (?,?,?)")
    .run(scope.jobId, scope.agentId, scope.conversationId);
}

export function beginFileOperation(db: Database.Database, jobId: string, operation: FileOperation | "unavailable", path: string | null, subagentId?: string) {
  return db.prepare("INSERT INTO conversation_file_operations(jobId,operation,path,at,status,detail,subagentId) VALUES (?,?,?,?,'pending','',?)")
    .run(jobId, operation, path, Date.now(), subagentId ?? null).lastInsertRowid;
}

export function finishFileOperation(db: Database.Database, id: number | bigint, status: "succeeded" | "failed", detail: string, contentSha256: string | null = null) {
  db.prepare("UPDATE conversation_file_operations SET status=?,detail=?,contentSha256=? WHERE id=?").run(status, detail, contentSha256, id);
}

export function currentFileWrite(db: Database.Database, file: FileWorkScope & { path: string }):
  { status: "recorded"; digest: string } | { status: "unavailable" | "restricted" } {
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(conversation_file_operations)").all()
    .some(column => column.name === "contentSha256")) return { status: "unavailable" };
  const last = db.prepare<[string, string], FileWorkScope & { status: string; contentSha256: string | null }>(`
    SELECT w.agentId,w.jobId,w.conversationId,o.status,o.contentSha256
    FROM conversation_file_operations o JOIN conversation_file_work w ON w.jobId=o.jobId
    WHERE w.agentId=? AND o.path=? AND o.operation='write_file' AND o.status IN ('pending','succeeded')
    ORDER BY o.id DESC LIMIT 1
  `).get(file.agentId, file.path);
  if (!last || last.status !== "succeeded") return { status: "unavailable" };
  if (last.jobId !== file.jobId || last.conversationId !== file.conversationId) return { status: "restricted" };
  if (!last.contentSha256) return { status: "unavailable" };
  return { status: "recorded", digest: last.contentSha256 };
}

export function hasConflictingOutput(db: Database.Database, jobId: string, childId: string | undefined, path: string, includeParent: boolean) {
  return Boolean(db.prepare(`SELECT 1 FROM conversation_file_operations
    WHERE jobId=? AND subagentId IS NOT ? AND lower(path)=lower(?)
    AND (? OR subagentId IS NOT NULL)
    AND operation IN ('write_file','mkdir') AND status IN ('pending','succeeded') LIMIT 1`)
    .get(jobId, childId ?? null, path, includeParent ? 1 : 0));
}

export function fileWorkRecords(db: Database.Database, jobId: string): FileWorkRecord[] {
  const attributed = Boolean(db.prepare("SELECT 1 FROM pragma_table_info('conversation_file_operations') WHERE name='subagentId'").get());
  return db.prepare<[string], FileWorkRecord>(
    `SELECT operation,path,at,status,detail,${attributed ? "subagentId" : "NULL AS subagentId"} FROM conversation_file_operations
     WHERE jobId=? ORDER BY id`,
  ).all(jobId);
}

export function fileWorkActivity(events: FileWorkRecord[]): PublicActivity[] {
  const labels = {
    list_files: "List workspace folder", read_file: "Read workspace file",
    write_file: "Write workspace file", mkdir: "Create workspace folder", unavailable: "Unavailable tool",
  };
  return events.map(event => ({
    label: event.operation === "write_file" && event.status === "succeeded" ? "Wrote workspace file" : labels[event.operation],
    kind: event.status === "failed" ? "warning" : "file",
    at: event.at,
    subagentId: event.subagentId,
    status: event.status === "succeeded" ? "Completed" : event.status === "failed" ? "Failed" : "Outcome unconfirmed",
    detail: [event.path, event.detail].filter(Boolean).join(" · "),
  }));
}

export function childFileEvidence(scope: FileWorkScope, records: FileWorkRecord[], subagentId: string): FileEvidence[] {
  const files = new Map<string, FileEvidence>();
  for (const { path, operation, at, status, subagentId: child } of records) {
    if (child !== subagentId || !path || path === "." || status !== fileEvidenceStatus) continue;
    const recordedOperation = fileEvidenceOperations.find(value => value === operation);
    if (!recordedOperation) continue;
    const key = JSON.stringify([path, recordedOperation]);
    const latest = Math.max(files.get(key)?.at ?? at, at);
    files.delete(key);
    files.set(key, { ...scope, path, operation: recordedOperation, at: latest });
  }
  return [...files.values()].reverse();
}

export function fileWorkEvidence(db: Database.Database, agentId: string, jobIds?: readonly string[], subagentId?: string): FileEvidence[] {
  if (!hasFileWork(db)) return [];
  if (subagentId && !db.prepare("SELECT 1 FROM pragma_table_info('conversation_file_operations') WHERE name='subagentId'").get()) return [];
  return db.prepare<{ agent: string; jobs: string | null; operations: string; status: string; child?: string }, FileEvidence>(
    `SELECT w.agentId,w.conversationId,w.jobId,o.path,o.operation,MAX(o.at) AS at
     FROM conversation_file_operations o JOIN conversation_file_work w ON w.jobId=o.jobId
     WHERE w.agentId=@agent AND o.status=@status AND o.path NOT IN ('','.') AND o.operation IN (SELECT value FROM json_each(@operations))
     AND (@jobs IS NULL OR w.jobId IN (SELECT value FROM json_each(@jobs)))
     ${subagentId ? "AND o.subagentId=@child" : ""}
     GROUP BY w.jobId,o.path,o.operation ORDER BY MAX(o.id) DESC`,
  ).all({ agent: agentId, jobs: jobIds === undefined ? null : JSON.stringify(jobIds), operations: JSON.stringify(fileEvidenceOperations),
    status: fileEvidenceStatus, ...(subagentId ? { child: subagentId } : {}) });
}
