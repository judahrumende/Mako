import type Database from "better-sqlite3";
import { fileWorkActivity, fileWorkScope } from "./conversation-files.js";
import { delegatedFileReadActivity } from "./delegated-file-reads.js";
import { researchEvidence, sourceEvidence } from "./conversation-research.js";
import { mailEvidence } from "./conversation-mail.js";

export interface PublicActivity {
  label: string;
  at: number;
  kind?: "tool" | "file" | "writing" | "result" | "approval" | "warning";
  status?: string;
  detail?: string;
  boundary?: "start" | "finish";
}

const labels = {
  prepare: { label: "Preparing response" },
  writing: { label: "Writing response", kind: "writing" },
  respond: { label: "Response received", kind: "result" },
  finances: { label: "Checking business finances", kind: "tool" },
  sales: { label: "Reviewing sales records", kind: "tool" },
  files: { label: "Checking workspace files", kind: "file" },
  draft: { label: "Preparing a draft", kind: "writing" },
  review: { label: "Preparing a review request", kind: "approval" },
  catalog: { label: "Preparing the approved catalog report", kind: "writing" },
  skills: { label: "Checking approved skills", kind: "file" },
  workflow: { label: "Preparing reusable workflow", kind: "writing" },
  goals: { label: "Updating agent goals", kind: "tool" },
  followup: { label: "Proposing follow-up", kind: "tool" },
  creating: { label: "Creating agent", kind: "tool" },
  created: { label: "Agent created", kind: "result" },
  assigned: { label: "Assignment saved", kind: "result" },
  creationFailed: { label: "Agent creation not confirmed", kind: "warning" },
  tool: { label: "Working on the task", kind: "tool" },
  result: { label: "Step completed", kind: "result" },
  error: { label: "Step could not complete", kind: "warning" },
} satisfies Record<string, Omit<PublicActivity, "at">>;

export type ActivityKind = keyof typeof labels;

export function initializeChiefActivity(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS chief_activity (
    sequence INTEGER PRIMARY KEY, job_id TEXT NOT NULL REFERENCES agent_jobs(id),
    kind TEXT NOT NULL, at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS chief_activity_job ON chief_activity(job_id, sequence);
  CREATE TABLE IF NOT EXISTS chief_response_draft (
    job_id TEXT PRIMARY KEY REFERENCES agent_jobs(id), content TEXT NOT NULL
  );`);
}

export function recordChiefActivity(db: Database.Database, jobId: string, kind: ActivityKind) {
  db.prepare("INSERT INTO chief_activity(job_id,kind,at) VALUES (?,?,?)").run(jobId, kind, Date.now());
}

export function toolActivity(name: string): ActivityKind {
  switch (name) {
    case "growth_status": return "finances";
    case "sales_list": return "sales";
    case "list_files":
    case "read_file": return "files";
    case "write_file":
    case "draft_sales_message": return "draft";
    case "request_purchase": return "review";
    case "prepare_catalog_report": return "catalog";
    case "skills_list":
    case "skill_view": return "skills";
    case "save_workflow": return "workflow";
    case "create_goal":
    case "complete_goal": return "goals";
    case "schedule_followup": return "followup";
    default: return "tool";
  }
}

function hasTable(db: Database.Database, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

export function saveResponseDraft(db: Database.Database, jobId: string, content: string) {
  db.prepare(`INSERT INTO chief_response_draft(job_id,content) VALUES (?,?)
    ON CONFLICT(job_id) DO UPDATE SET content=excluded.content`).run(jobId, content);
}

export function responseDraft(db: Database.Database, jobId: string) {
  return hasTable(db, "chief_response_draft")
    ? db.prepare<[string], { content: string }>("SELECT content FROM chief_response_draft WHERE job_id=?").get(jobId)?.content
    : undefined;
}

export function chiefActivity(db: Database.Database, jobId: string): PublicActivity[] {
  const events = hasTable(db, "chief_activity") ? db.prepare<[string], { kind: ActivityKind; at: number }>(
    "SELECT kind,at FROM chief_activity WHERE job_id=? ORDER BY sequence DESC LIMIT 60",
  ).all(jobId).reverse() : [];
  const operations = events.flatMap(event => Object.hasOwn(labels, event.kind) ? [{ ...labels[event.kind], at: event.at }] : []);
  const transitions = hasTable(db, "job_transitions") ? db.prepare<[string], { kind: string; state: string; at: number }>(
    "SELECT kind,state,at FROM job_transitions WHERE job_id=? ORDER BY sequence DESC LIMIT 60",
  ).all(jobId).reverse() : [];
  const lifecycle: PublicActivity[] = transitions.map(event => ({
    label: event.kind === "claim" ? "Claim acquired"
      : event.kind === "reviewResolved" ? "Review resolved by owner"
      : event.kind === "recovery" ? `Previous claim recovered · ${event.state === "queued" ? "retry scheduled" : event.state === "needs_review" ? "review required" : "failed"}`
      : event.kind === "scheduleStopped" ? "Schedule stopped"
      : event.state === "succeeded" ? "Result committed"
      : event.state === "needs_review" ? "Review required"
      : event.state === "failed" ? "Job failed"
      : event.kind === "pause" ? "Job paused"
      : "Retry scheduled",
    kind: event.state === "needs_review" ? "approval" : event.state === "failed" ? "warning"
      : event.state === "succeeded" ? "result" : undefined,
    boundary: event.kind === "claim" ? "start"
      : event.state === "succeeded" || event.state === "failed" ? "finish" : undefined,
    at: event.at,
  }));
  const history: PublicActivity[] = [...lifecycle.filter(event => event.boundary === "start"), ...operations,
    ...lifecycle.filter(event => event.boundary !== "start")].sort((a, b) => a.at - b.at).slice(-60);
  const files = [...fileWorkActivity(db, jobId), ...delegatedFileReadActivity(db, jobId)];
  const { activity: connectors } = connectorWorkActivity(db, jobId);
  if (!files.length && !connectors.length) return history;
  return [...history.filter(event => event.boundary !== "finish"), ...files, ...connectors,
    ...history.filter(event => event.boundary === "finish")].sort((a, b) => a.at - b.at);
}

type ConnectorActivity = PublicActivity & { subagentId: string | null };

export function connectorWorkActivity(db: Database.Database, jobId: string) {
  const scope = fileWorkScope(db, jobId);
  const unavailable: string[] = [];
  if (!scope) return { activity: [], unavailable };
  function read<T>(name: string, action: () => T[]): T[] {
    try { return action(); }
    catch { unavailable.push(name); return []; }
  }
  const research: ConnectorActivity[] = read("Research searches", () => researchEvidence(scope.agentId, [jobId])).map(search => ({
    label: "Searched public web",
    subagentId: search.subagentId,
    at: search.at,
    kind: search.status === "failed" || search.status === "blocked" ? "warning" : "tool",
    status: { succeeded: "Completed", failed: "Failed", reserved: "Outcome unconfirmed", blocked: "Blocked" }[search.status],
    detail: [search.query, search.detail].filter(Boolean).join(" · "),
  }));
  const mail: ConnectorActivity[] = read("Gmail operations", () => mailEvidence(db, scope.agentId, [jobId])).map(operation => ({
    label: operation.label, at: operation.at,
    subagentId: operation.subagentId,
    kind: operation.status === "failed" || operation.status === "blocked" ? "warning" : "tool",
    status: { succeeded: "Completed", failed: "Failed", pending: "Outcome unconfirmed", blocked: "Blocked" }[operation.status],
    detail: [operation.query, operation.threadId ? `Thread ${operation.threadId}` : null,
      operation.draft?.subject, operation.detail].filter(Boolean).join(" · "),
  }));
  const pageActivity: ConnectorActivity[] = read("Source records", () => {
    const pages = sourceEvidence(scope.agentId, [jobId]);
    return [
      ...pages.sources.flatMap(source => source.attempts.map(attempt => ({ attempt, title: source.title }))),
      ...pages.unassociated.map(attempt => ({ attempt, title: "Unassociated source" })),
    ];
  }).map(({ attempt, title }) => ({
    label: attempt.operation === "cite" ? "Reference source" : "Access public page",
    subagentId: attempt.subagentId,
    at: attempt.at,
    kind: attempt.status === "blocked" || attempt.status === "failed" ? "warning" : "tool",
    status: { pending: "Outcome unconfirmed", read: "Verified read", cited: "Explicit reference", blocked: "Blocked", failed: "Failed" }[attempt.status],
    detail: `${title} · ${attempt.detail}`,
  }));
  return { activity: [...research, ...mail, ...pageActivity], unavailable };
}
