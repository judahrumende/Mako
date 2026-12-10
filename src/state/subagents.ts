import type Database from "better-sqlite3";
import type { ChatMessage } from "../types.js";
import type { SubagentSelection } from "../inference/subagent-model.js";
import { fileWorkActivity, fileWorkEvidence, type FileWorkScope } from "./conversation-files.js";
import { connectorWorkActivity } from "./chief-activity.js";

export type SubagentStatus = "running" | "succeeded" | "failed" | "blocked" | "interrupted";
export type SubagentRunner = { provider: string; model: string };
export const maxParallelSubagents = 2;
export const subagentCapacityReason = `Temporary subagent execution capacity reached (${maxParallelSubagents} active helpers).`;
type PublicMessage = Pick<ChatMessage, "role" | "content"> & { tools?: string[]; tool?: string };
type SubagentRow = {
  id: string; jobId: string; title: string; task: string; provider: string; model: string;
  status: SubagentStatus; startedAt: number; finishedAt: number | null;
  messages: string; result: string | null; error: string | null; selection?: string | null;
};

export function initializeSubagents(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_subagents (
    id TEXT PRIMARY KEY, jobId TEXT NOT NULL REFERENCES conversation_file_work(jobId),
    title TEXT NOT NULL, task TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','blocked','interrupted')),
    startedAt INTEGER NOT NULL, finishedAt INTEGER, messages TEXT NOT NULL, result TEXT, error TEXT, selection TEXT
  );
  CREATE INDEX IF NOT EXISTS conversation_subagents_job ON conversation_subagents(jobId,startedAt);`);
  db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('conversation_subagents') WHERE name='selection'").get()) {
      db.exec("ALTER TABLE conversation_subagents ADD COLUMN selection TEXT");
    }
  }).immediate();
}

function hasSubagents(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_subagents'").get());
}

export function subagentPurpose(id: string) { return `subagent:${id}`; }

export function subagentCheckpointRequest(db: Database.Database, jobId: string, parentRequestId: string) {
  const row = db.prepare<[string, string], { requestId: string }>(
    `SELECT request_id AS requestId FROM provider_usage
     WHERE job_id=? AND purpose LIKE 'subagent:%' AND status='actual' AND answered=1
     AND rowid > (SELECT rowid FROM provider_usage WHERE request_id=?)
     ORDER BY rowid DESC LIMIT 1`,
  ).get(jobId, parentRequestId);
  return row?.requestId ?? parentRequestId;
}

function publicMessages(messages: ChatMessage[], allowed = new Set(["list_files", "read_file", "write_file", "mkdir"])): PublicMessage[] {
  const calls = new Map<string, string>();
  return messages.map(message => {
    const tools = message.tool_calls?.map(call => {
      const name = allowed.has(call.function.name) ? call.function.name : "Unavailable tool";
      calls.set(call.id, name);
      return name;
    });
    return { role: message.role, content: message.content, tools,
      tool: message.tool_call_id ? calls.get(message.tool_call_id) : undefined };
  });
}

export function startSubagent(db: Database.Database, scope: FileWorkScope, id: string, title: string,
  task: string, runner: SubagentRunner, messages: ChatMessage[], selection?: SubagentSelection) {
  return db.transaction(() => {
    const running = db.prepare("SELECT COUNT(*) FROM conversation_subagents WHERE jobId=? AND status='running'").pluck().get(scope.jobId);
    const blocked = Number(running) >= maxParallelSubagents;
    const decision: SubagentSelection | undefined = blocked && selection
      ? { ...selection, status: "blocked", kind: "limit", reason: subagentCapacityReason } : selection;
    const now = Date.now();
    db.prepare(`INSERT INTO conversation_subagents(id,jobId,title,task,provider,model,status,startedAt,finishedAt,messages,selection,error)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, scope.jobId, title, task, runner.provider, runner.model,
      blocked ? "blocked" : "running", now, blocked ? now : null, JSON.stringify(publicMessages(messages)),
      decision ? JSON.stringify(decision) : null, blocked ? subagentCapacityReason : null);
    return !blocked;
  }).immediate();
}

export function saveSubagentMessages(db: Database.Database, id: string, messages: ChatMessage[], allowed: Set<string>) {
  db.prepare("UPDATE conversation_subagents SET messages=? WHERE id=? AND status='running'")
    .run(JSON.stringify(publicMessages(messages, allowed)), id);
}

export function finishSubagent(db: Database.Database, id: string,
  outcome: { status: "succeeded"; result: string } | { status: "failed" | "blocked" | "interrupted"; error: string }) {
  db.prepare(`UPDATE conversation_subagents SET status=?,finishedAt=?,result=?,error=? WHERE id=? AND status='running'`)
    .run(outcome.status, Date.now(), "result" in outcome ? outcome.result : null, "error" in outcome ? outcome.error : null, id);
}

export function interruptSubagents(db: Database.Database, jobId: string, error: string) {
  if (!hasSubagents(db)) return;
  db.prepare(`UPDATE conversation_subagents SET status='interrupted',finishedAt=?,error=? WHERE jobId=? AND status='running'`)
    .run(Date.now(), error, jobId);
}

export function subagentsForJob(db: Database.Database, jobId: string) {
  if (!hasSubagents(db)) return [];
  const rows = db.prepare<[string], SubagentRow & FileWorkScope>(
    `SELECT s.*,w.agentId,w.conversationId FROM conversation_subagents s
     JOIN conversation_file_work w ON w.jobId=s.jobId WHERE s.jobId=? ORDER BY s.rowid`,
  ).all(jobId);
  const connectors = rows.length ? connectorWorkActivity(db, jobId) : { activity: [], unavailable: [] };
  return rows.map(({ messages, provider, model, selection, ...row }) => {
    const decision: SubagentSelection | null = selection ? JSON.parse(selection) : null;
    const attempts = db.prepare<[string, string], {
      id: string; provider: string; requestedModel: string | null; reportedModel: string | null;
      status: string; startedAt: string; costNanos: number | null; failureReason: string | null;
    }>(`SELECT attempt_id AS id, provider, requested_model AS requestedModel, reported_model AS reportedModel,
      status,started_at AS startedAt,cost_nanos AS costNanos,failure_reason AS failureReason
      FROM provider_usage WHERE job_id=? AND purpose=? ORDER BY rowid`).all(jobId, subagentPurpose(row.id));
    const last = attempts.filter(attempt => attempt.reportedModel).at(-1) ?? attempts.at(-1);
    return {
      ...row, selection: decision, selectedRunner: decision?.status === "blocked" ? null : { provider, model }, actualRunner: last ? {
        provider: last.provider, model: last.reportedModel ?? last.requestedModel, reported: Boolean(last.reportedModel),
      } : null,
      messages: JSON.parse(messages) as PublicMessage[], attempts,
      activity: [...fileWorkActivity(db, jobId, row.id), ...connectors.activity.filter(event => event.subagentId === row.id)]
        .sort((a, b) => a.at - b.at),
      connectorEvidenceUnavailable: connectors.unavailable,
      files: fileWorkEvidence(db, row.agentId, [jobId], row.id),
    };
  });
}
