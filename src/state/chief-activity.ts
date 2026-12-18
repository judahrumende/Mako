import type Database from "better-sqlite3";
import type { researchEvidence, sourceEvidence } from "./conversation-research.js";
import type { mailEvidence } from "./conversation-mail.js";

export interface PublicActivity {
  label: string;
  at: number;
  kind?: "tool" | "file" | "writing" | "result" | "approval" | "warning";
  status?: string;
  detail?: string;
  boundary?: "start" | "finish";
  subagentId?: string | null;
}

const labels = {
  browser: { label: "Using the isolated browser", kind: "tool" },
  browserQueue: { label: "Checking browser capacity", kind: "tool" },
  prepare: { label: "Preparing response" },
  writing: { label: "Writing response", kind: "writing" },
  respond: { label: "Response received", kind: "result" },
  collectHelpers: { label: "Collecting helper results", kind: "tool" },
  finances: { label: "Checking business finances", kind: "tool" },
  companyRecall: { label: "Checking Team history", kind: "tool" },
  sales: { label: "Reviewing sales records", kind: "tool" },
  auditPreview: { label: "Previewing the supplier audit", kind: "tool" },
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
    case "agent_browser": return "browser";
    case "browser_queue":
    case "prioritise_browser_job": return "browserQueue";
    case "request_operating_expense":
    case "operating_expense_status":
    case "growth_status": return "finances";
    case "preview_supplier_audit": return "auditPreview";
    case "sales_opportunities":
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

export class JobActivity {
  private available = true;
  private draft = "";
  private lastDraftAt = 0;
  private draftTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly db: Database.Database, private readonly jobId: string) {
    try { this.available = hasTable(db, "chief_activity") && hasTable(db, "chief_response_draft"); }
    catch { this.available = false; }
  }

  readonly record = (kind: ActivityKind) => recordChiefActivity(this.db, this.jobId, kind);

  readonly recordBestEffort = (kind: ActivityKind) => {
    if (!this.available) return;
    try { this.record(kind); } catch { this.available = false; }
  };

  private flushDraft() {
    this.draftTimer = undefined;
    this.lastDraftAt = Date.now();
    try { saveResponseDraft(this.db, this.jobId, this.draft); } catch { /* Display telemetry only. */ }
  }

  textStream(enabled: boolean): ((delta: string) => void) | undefined {
    if (!enabled || !this.available) return undefined;
    return delta => {
      const firstText = !this.draft.trim();
      this.draft = (this.draft + delta).slice(0, 24_000);
      if (!this.draft.trim()) return;
      const now = Date.now();
      if (this.lastDraftAt && now - this.lastDraftAt < 120) {
        if (!this.draftTimer) {
          this.draftTimer = setTimeout(() => this.flushDraft(), 120 - (now - this.lastDraftAt));
          this.draftTimer.unref();
        }
        return;
      }
      clearTimeout(this.draftTimer);
      this.flushDraft();
      if (firstText) this.recordBestEffort("writing");
    };
  }

  readonly clearDraft = () => {
    clearTimeout(this.draftTimer);
    this.draftTimer = undefined;
    if (!this.draft) return;
    this.draft = "";
    this.lastDraftAt = 0;
    try { saveResponseDraft(this.db, this.jobId, ""); } catch { /* Display telemetry only. */ }
  };

  finish(hasOutput: () => boolean) {
    clearTimeout(this.draftTimer);
    this.draftTimer = undefined;
    if (!this.draft.trim()) return;
    try {
      if (hasOutput()) this.db.prepare("DELETE FROM chief_response_draft WHERE job_id=?").run(this.jobId);
      else saveResponseDraft(this.db, this.jobId, this.draft);
    } catch { /* Display telemetry only. */ }
  }
}

export function responseDraft(db: Database.Database, jobId: string) {
  return hasTable(db, "chief_response_draft")
    ? db.prepare<[string], { content: string }>("SELECT content FROM chief_response_draft WHERE job_id=?").get(jobId)?.content
    : undefined;
}

export function recordedJobOperations(db: Database.Database, jobId: string): PublicActivity[] {
  const events = db.prepare<[string], { kind: ActivityKind; at: number }>(
    "SELECT kind,at FROM chief_activity WHERE job_id=? ORDER BY sequence DESC LIMIT 60",
  ).all(jobId).reverse();
  return events.flatMap(event => Object.hasOwn(labels, event.kind) ? [{ ...labels[event.kind], at: event.at }] : []);
}

export function recordedJobTransitions(db: Database.Database, jobId: string): PublicActivity[] {
  const transitions = db.prepare<[string], { kind: string; state: string; at: number }>(
    "SELECT kind,state,at FROM job_transitions WHERE job_id=? ORDER BY sequence DESC LIMIT 60",
  ).all(jobId).reverse();
  return transitions.map(event => ({
    label: event.kind === "claim" ? "Claim acquired"
      : event.kind === "reviewResolved" ? "Review resolved by owner"
      : event.kind === "recovery" ? `Previous claim recovered · ${event.state === "queued" ? "retry scheduled" : event.state === "needs_review" ? "review required" : "failed"}`
      : event.kind === "scheduleStopped" ? "Schedule stopped"
      : event.state === "succeeded" ? "Result committed"
      : event.state === "needs_review" ? "Review required"
      : event.state === "failed" ? "Job failed"
      : event.kind === "pause" ? "Job paused"
      : "Retry scheduled",
    kind: event.kind === "reviewResolved" || event.state === "needs_review" ? "approval" : event.state === "failed" ? "warning"
      : event.state === "succeeded" ? "result" : undefined,
    boundary: event.kind === "claim" ? "start"
      : event.state === "succeeded" || event.state === "failed" ? "finish" : undefined,
    at: event.at,
  }));
}

export function connectorWorkActivity(evidence: {
  research: ReturnType<typeof researchEvidence>;
  mail: ReturnType<typeof mailEvidence>;
  sources: ReturnType<typeof sourceEvidence>;
}): PublicActivity[] {
  const research: PublicActivity[] = evidence.research.map(search => ({
    label: "Searched public web",
    subagentId: search.subagentId,
    at: search.at,
    kind: search.status === "failed" || search.status === "blocked" ? "warning" : "tool",
    status: { succeeded: "Completed", failed: "Failed", reserved: "Outcome unconfirmed", blocked: "Blocked" }[search.status],
    detail: [search.query, search.detail].filter(Boolean).join(" · "),
  }));
  const mail: PublicActivity[] = evidence.mail.map(operation => ({
    label: operation.label, at: operation.at,
    subagentId: operation.subagentId,
    kind: operation.status === "failed" || operation.status === "blocked" ? "warning" : "tool",
    status: { succeeded: "Completed", failed: "Failed", pending: "Outcome unconfirmed", blocked: "Blocked" }[operation.status],
    detail: [operation.query, operation.threadId ? `Thread ${operation.threadId}` : null,
      operation.draft?.subject, operation.detail].filter(Boolean).join(" · "),
  }));
  const pageActivity: PublicActivity[] = [
    ...evidence.sources.sources.flatMap(source => source.attempts.map(attempt => ({ attempt, title: source.title }))),
    ...evidence.sources.unassociated.map(attempt => ({ attempt, title: "Unassociated source" })),
  ].map(({ attempt, title }) => ({
    label: attempt.operation === "cite" ? "Reference source" : "Access public page",
    subagentId: attempt.subagentId,
    at: attempt.at,
    kind: attempt.status === "blocked" || attempt.status === "failed" ? "warning" : "tool",
    status: { pending: "Outcome unconfirmed", read: "Verified read", cited: "Explicit reference", blocked: "Blocked", failed: "Failed" }[attempt.status],
    detail: `${title} · ${attempt.detail}`,
  }));
  return [...research, ...mail, ...pageActivity];
}
