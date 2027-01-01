import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { ChatMessage } from "../types.js";
import { initializeUsage, readUsage, jobChainUsage, accountedCheckpointRow, hasUncheckpointedUsage, hasNonRejectedUsage, type CheckpointWatermark } from "./provider-usage.js";
import type { InferenceStop } from "../inference/client.js";
import { assertWorkerLease, type WorkerLease } from "../dispatch-lock.js";
import { markInboxFailed, markInboxProcessed } from "./inbox-records.js";
import { interruptSubagents } from "./subagents.js";
import { businessStackAssignment } from "../skills/business-stack.js";
import { resolveJobSkillRole } from "../skills/role-skills.js";
import { fleetDirectory } from "../fleet-paths.js";
import { signalDispatchWake } from "../dispatch-wake.js";
import {
  admitCapabilityJob,
  capabilityScopeDigest,
  pinCapabilityScope,
  type CapabilityScope,
} from "../commerce/agent-capabilities.js";

export type JobState = "queued" | "running" | "succeeded" | "failed" | "needs_review";
type Trigger = "operator" | "message" | "followup";

export interface Continuation {
  prompt: string;
  dueAt: number;
}

export interface JobCheckpoint {
  messages: ChatMessage[];
  businessHelperRequestId?: string;
  collectedBusinessHelperIds?: string[];
  continuation?: Continuation;
  writtenFiles?: string[];
  catalogPrepared?: boolean;
  loadedSkills?: string[];
  skillDraft?: { procedure: string; artifact: string };
}

export interface Job {
  id: string;
  trigger: Trigger;
  prompt: string;
  dueAt: number;
  state: JobState;
  attempts: number;
  claim: string | null;
  leaseUntil: number | null;
  effectStarted: number;
  inboxId: string | null;
  output: string | null;
  error: string | null;
  capabilityScopeJson?: string | null;
  executionOrigin?: "live" | "fixture" | "mixed" | null;
  failureKind?: JobFailureKind | null;
  resolution?: "owner" | null;
  startedAt: number | null;
  finishedAt: number | null;
  lastEventAt: number | null;
  lastObservedAt: number | null;
}

type JobFailureKind = InferenceStop["kind"] | "definitive-throttle" | "internal" | "recovery";
export type JobFailure = { description: string; kind: JobFailureKind };
export type ClaimResult =
  | { kind: "fresh"; job: Job }
  | { kind: "replay"; job: Job }
  | { kind: "blocked"; reason?: "owner-review" };

const fields = `id, trigger, prompt, due_at AS dueAt, state, attempts, claim,
  lease_until AS leaseUntil, effect_started AS effectStarted, inbox_id AS inboxId, output, error`;
export const executionFreshMs = 20_000;
const operatorResolution = "Resolved by operator.";

export function jobResolvedByOwner(job: Pick<Job, "state" | "error" | "failureKind" | "resolution">): boolean {
  return (job.state === "succeeded" || job.state === "failed") &&
    (job.resolution === "owner" || job.failureKind == null && job.error === operatorResolution);
}

export function jobEvidenceFields(db: Database.Database): string {
  const columns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(agent_jobs)").all().map(column => column.name));
  const failure = columns.has("failure_kind") ? "failure_kind" : "NULL";
  const transitions = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(job_transitions)").all().map(column => column.name));
  const resolution = transitions.has("job_id") && transitions.has("kind")
    ? `CASE WHEN EXISTS (SELECT 1 FROM job_transitions WHERE job_id=agent_jobs.id AND kind='reviewResolved') THEN 'owner' ELSE NULL END`
    : "NULL";
  return [["started_at", "startedAt"], ["finished_at", "finishedAt"], ["transition_at", "lastEventAt"],
    ["observed_at", "lastObservedAt"]].map(([column, alias]) => `${columns.has(column!) ? column : "NULL"} AS ${alias}`)
    .concat(`${failure} AS failureKind`, `${resolution} AS resolution`,
      `${columns.has("capability_scope_json") ? "capability_scope_json" : "NULL"} AS capabilityScopeJson`,
      `${columns.has("execution_origin") ? "execution_origin" : "NULL"} AS executionOrigin`).join(", ");
}

export function executionStatus(job: Pick<Job, "state" | "lastObservedAt" | "leaseUntil">, now = Date.now()) {
  if (job.state !== "running") return "inactive" as const;
  return job.lastObservedAt !== null && job.lastObservedAt <= now && now - job.lastObservedAt < executionFreshMs &&
    (job.leaseUntil ?? 0) > now ? "fresh" as const : "unconfirmed" as const;
}
const pauseKey = "archipelago_pause";
const dashboardJobPrefix = "dashboard-";
export const chiefChatJobPrefix = "chief-chat-";
export const workerChatJobPrefix = "worker-chat-";
export const chiefChatPromptLimit = 12_000;
export type ConversationJobKind = "chief-chat" | "worker-chat";
type SupervisedJobKind = "dashboard" | ConversationJobKind;
type SupervisedClaimPolicy = { kind: "direct" } | { kind: "worker"; fleetPaused: boolean };

export function conversationJobKind(agentId: string): ConversationJobKind {
  return agentId === "chief-of-staff" ? "chief-chat" : "worker-chat";
}

export function conversationJobPrefix(agentId: string): string {
  return conversationJobKind(agentId) + "-";
}

export function conversationMessageId(jobId: string): string | undefined {
  const prefix = [chiefChatJobPrefix, workerChatJobPrefix].find(value => jobId.startsWith(value));
  return prefix ? jobId.slice(prefix.length) : undefined;
}

export function supervisedJobId(requestId: string, kind: SupervisedJobKind = "dashboard"): string {
  return `${kind}-${requestId}`;
}

export function isSupervisedJob(id: string): boolean {
  return id.startsWith(dashboardJobPrefix) || conversationMessageId(id) !== undefined;
}

export class JobStore {
  private readonly fields: string;
  constructor(private readonly db: Database.Database, initialize = true) {
    if (!initialize) {
      this.fields = `${fields}, ${jobEvidenceFields(db)}`;
      return;
    }
    initializeUsage(db);
    db.transaction(() => {
      db.exec(`
      CREATE TABLE IF NOT EXISTS agent_jobs (
        id TEXT PRIMARY KEY,
        trigger TEXT NOT NULL CHECK (trigger IN ('operator', 'message', 'followup')),
        prompt TEXT NOT NULL,
        due_at INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'needs_review')),
        attempts INTEGER NOT NULL DEFAULT 0,
        claim TEXT,
        lease_until INTEGER,
        effect_started INTEGER NOT NULL DEFAULT 0,
        inbox_id TEXT UNIQUE REFERENCES inbox_messages(id),
        parent_id TEXT UNIQUE REFERENCES agent_jobs(id),
        output TEXT,
        error TEXT,
        CHECK ((state = 'running') = (claim IS NOT NULL AND lease_until IS NOT NULL))
      );
      CREATE INDEX IF NOT EXISTS agent_jobs_due ON agent_jobs(state, due_at, id);
      CREATE UNIQUE INDEX IF NOT EXISTS one_running_job ON agent_jobs(state) WHERE state = 'running';
      CREATE TABLE IF NOT EXISTS job_checkpoints (
        job_id TEXT PRIMARY KEY REFERENCES agent_jobs(id),
        usage_row INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS recurring_jobs (
        id TEXT PRIMARY KEY,
        prompt TEXT NOT NULL,
        interval_ms INTEGER NOT NULL,
        next_due_at INTEGER NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS agent_alerts (
        job_id TEXT NOT NULL REFERENCES agent_jobs(id),
        kind TEXT NOT NULL CHECK (kind IN ('needs_review', 'paused')),
        checks INTEGER NOT NULL DEFAULT 0, next_check INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (job_id, kind)
      );
      CREATE TABLE IF NOT EXISTS job_transitions (
        sequence INTEGER PRIMARY KEY, job_id TEXT NOT NULL REFERENCES agent_jobs(id),
        claim TEXT, kind TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS job_transitions_job ON job_transitions(job_id, sequence);
      `);
      const columns = db.pragma("table_info(agent_jobs)") as { name: string }[];
      for (const [name, definition] of [
        ["claim_started_at", "INTEGER"],
        ["work_ms", "INTEGER NOT NULL DEFAULT 0"],
        ["retry_count", "INTEGER NOT NULL DEFAULT 0"],
        ["schedule_id", "TEXT REFERENCES recurring_jobs(id)"],
        ["started_at", "INTEGER"],
        ["finished_at", "INTEGER"],
        ["transition_at", "INTEGER"],
        ["observed_at", "INTEGER"],
        ["failure_kind", "TEXT"],
        ["execution_origin", "TEXT"],
      ]) {
        if (!columns.some(column => column.name === name)) db.exec(`ALTER TABLE agent_jobs ADD COLUMN ${name} ${definition}`);
      }
    }).immediate();
    this.fields = `${fields}, ${jobEvidenceFields(db)}`;
  }

  enqueue(prompt: string, dueAt = Date.now()): string {
    const id = this.insert("operator", prompt, dueAt);
    signalDispatchWake(this.db);
    return id;
  }

  enqueueOnce(id: string, prompt: string, verifiedOutput?: string,
    options: { capabilityScope?: CapabilityScope } = {}): string {
    const result = this.db.transaction(() => {
      const existing = this.get(id);
      if (existing) {
        if (existing.prompt !== prompt ||
            (verifiedOutput !== undefined && (existing.state !== "succeeded" || existing.output !== verifiedOutput)) ||
            options.capabilityScope && existing.capabilityScopeJson &&
              capabilityScopeDigest(JSON.parse(existing.capabilityScopeJson)) !== capabilityScopeDigest(options.capabilityScope) ||
            !options.capabilityScope && existing.capabilityScopeJson) {
          throw new Error("Job ID already exists with different work.");
        }
        if (options.capabilityScope && !existing.capabilityScopeJson) {
          if (existing.state !== "queued" || existing.attempts !== 0) {
            throw new Error("Capability scope cannot be added after Job execution starts.");
          }
          pinCapabilityScope(this.db, id, options.capabilityScope);
        }
        return existing.id;
      }
      this.insert("operator", prompt, Date.now(), undefined, undefined, id);
      if (options.capabilityScope) pinCapabilityScope(this.db, id, options.capabilityScope);
      if (verifiedOutput !== undefined) {
        const now = Date.now();
        this.db.prepare("UPDATE agent_jobs SET state = 'succeeded', output = ?, finished_at = ?, transition_at = ? WHERE id = ?")
          .run(verifiedOutput, now, now, id);
        this.recordTransition(id, null, "complete", "succeeded", now);
      }
      return id;
    }).immediate();
    signalDispatchWake(this.db);
    return result;
  }

  failBeforeStart(id: string, error: string): void {
    this.db.transaction(() => {
      const now = Date.now();
      const changed = this.db.prepare(`UPDATE agent_jobs SET state='failed', error=?, failure_kind='internal', finished_at=?, transition_at=?
        WHERE id=? AND state='queued' AND attempts=0`).run(error, now, now, id).changes;
      if (changed) this.recordTransition(id, null, "fail", "failed", now);
    }).immediate();
  }

  expireUnstartedBusinessJob(id: string, now: number): boolean {
    return this.db.transaction(() => {
      const changed = this.db.prepare(`UPDATE agent_jobs
        SET state='failed',error='Business assignment expired before execution.',failure_kind='recovery',
          finished_at=?,transition_at=?
        WHERE id=? AND id GLOB 'commercial-work-*' AND state='queued' AND attempts=0
          AND claim IS NULL AND lease_until IS NULL AND started_at IS NULL AND effect_started=0
          AND NOT EXISTS (SELECT 1 FROM provider_usage WHERE job_id=agent_jobs.id)
          AND NOT EXISTS (SELECT 1 FROM job_checkpoints WHERE job_id=agent_jobs.id)
          AND NOT EXISTS (SELECT 1 FROM job_transitions WHERE job_id=agent_jobs.id
            AND state IN ('running','needs_review','succeeded','failed'))`).run(now, now, id).changes;
      if (changed) this.recordTransition(id, null, "assignmentExpired", "failed", now);
      return changed === 1;
    }).immediate();
  }

  refreshQueuedPrompt(id: string, prompt: string): boolean {
    if (!prompt.trim()) throw new Error("Job prompt is required.");
    return this.db.transaction(() => {
      const now = Date.now();
      const changed = this.db.prepare(`UPDATE agent_jobs SET prompt=?, transition_at=?
        WHERE id=? AND state='queued' AND attempts<=1 AND effect_started=0
          AND NOT EXISTS (SELECT 1 FROM provider_usage WHERE job_id=agent_jobs.id)`).run(prompt, now, id).changes;
      if (changed) this.recordTransition(id, null, "promptUpdated", "queued", now);
      return changed === 1;
    }).immediate();
  }

  refreshClaimedPrompt(id: string, claim: string, prompt: string): boolean {
    if (!prompt.trim()) throw new Error("Job prompt is required.");
    return this.db.transaction(() => {
      const now = Date.now();
      const changed = this.db.prepare(`UPDATE agent_jobs SET prompt=?, transition_at=?
        WHERE id=? AND state='running' AND attempts BETWEEN 1 AND 2 AND effect_started=0 AND claim=?
          AND NOT EXISTS (SELECT 1 FROM provider_usage WHERE job_id=agent_jobs.id)`)
        .run(prompt, now, id, claim).changes;
      if (changed) this.recordTransition(id, claim, "promptUpdated", "running", now);
      return changed === 1;
    }).immediate();
  }

  requeueClaimedPrompt(id: string, claim: string): boolean {
    return this.db.transaction(() => {
      const now = Date.now();
      const changed = this.db.prepare(`UPDATE agent_jobs SET state='queued',claim=NULL,lease_until=NULL,
        claim_started_at=NULL,started_at=NULL,finished_at=NULL,transition_at=?,observed_at=NULL,error=NULL,failure_kind=NULL
        WHERE id=? AND state='running' AND attempts=1 AND effect_started=0 AND claim=?
          AND NOT EXISTS (SELECT 1 FROM provider_usage WHERE job_id=agent_jobs.id)`)
        .run(now, id, claim).changes;
      if (changed) this.recordTransition(id, null, "promptRefreshQueued", "queued", now);
      return changed === 1;
    }).immediate();
  }

  get(id: string): Job | undefined {
    return this.db.prepare(`SELECT ${this.fields} FROM agent_jobs WHERE id = ?`).get(id) as Job | undefined;
  }

  schedule(id: string, prompt: string, intervalMs: number, firstDueAt: number): void {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(id) || !prompt.trim() || prompt.length > 4000 ||
        !Number.isSafeInteger(intervalMs) || intervalMs < 300_000 || intervalMs > 31 * 86_400_000 ||
        !Number.isSafeInteger(firstDueAt) || firstDueAt < 0 || firstDueAt > 8_640_000_000_000_000) {
      throw new Error("Invalid schedule. Use a task ID, prompt, and interval between five minutes and 31 days.");
    }
    this.db.prepare(`INSERT INTO recurring_jobs (id, prompt, interval_ms, next_due_at) VALUES (?, ?, ?, ?)`)
      .run(id, prompt, intervalMs, firstDueAt);
  }

  stopSchedule(id: string): void {
    this.db.transaction(() => {
      if (!this.db.prepare("UPDATE recurring_jobs SET enabled = 0 WHERE id = ?").run(id).changes) {
        throw new Error("Schedule not found.");
      }
      const now = Date.now();
      this.db.prepare(`INSERT INTO job_transitions(job_id,kind,state,at)
        SELECT id,'scheduleStopped','failed',? FROM agent_jobs WHERE schedule_id = ? AND state = 'queued'`).run(now, id);
      this.db.prepare(`UPDATE agent_jobs SET state = 'failed', error = 'Schedule stopped before dispatch.', failure_kind='internal', finished_at = ?, transition_at = ?
        WHERE schedule_id = ? AND state = 'queued'`).run(now, now, id);
    }).immediate();
  }

  schedules() {
    return this.db.prepare(`SELECT id, prompt, interval_ms AS intervalMs, next_due_at AS nextDueAt, enabled
      FROM recurring_jobs ORDER BY id`).all();
  }

  scheduleFor(jobId: string): string | undefined {
    const value = this.db.prepare("SELECT schedule_id FROM agent_jobs WHERE id = ?").pluck().get(jobId);
    return typeof value === "string" ? value : undefined;
  }

  nextSchedule(): number | undefined {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'recurring_jobs'").get()) return undefined;
    const due = this.db.prepare(`SELECT MIN(next_due_at) FROM recurring_jobs AS schedule WHERE enabled = 1
      AND NOT EXISTS (SELECT 1 FROM agent_jobs WHERE schedule_id = schedule.id
        AND state IN ('queued', 'running', 'needs_review'))`).pluck().get();
    return typeof due === "number" ? due : undefined;
  }

  eligibleSchedules() {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'recurring_jobs'").get()) return [];
    return this.db.prepare<[], { id: string; prompt: string; dueAt: number }>(`SELECT id, prompt, next_due_at AS dueAt
      FROM recurring_jobs AS schedule WHERE enabled = 1
      AND NOT EXISTS (SELECT 1 FROM agent_jobs WHERE schedule_id = schedule.id
        AND state IN ('queued', 'running', 'needs_review')) ORDER BY next_due_at, id`).all();
  }

  private enqueueSchedules(now: number): void {
    const due = this.db.prepare(`SELECT id, prompt, interval_ms AS intervalMs, next_due_at AS dueAt
      FROM recurring_jobs AS schedule WHERE enabled = 1 AND next_due_at <= ?
      AND NOT EXISTS (SELECT 1 FROM agent_jobs WHERE schedule_id = schedule.id
        AND state IN ('queued', 'running', 'needs_review'))`).all(now) as
      Array<{ id: string; prompt: string; intervalMs: number; dueAt: number }>;
    for (const schedule of due) {
      const id = this.insert("operator", schedule.prompt, schedule.dueAt);
      this.db.prepare("UPDATE agent_jobs SET schedule_id = ? WHERE id = ?").run(schedule.id, id);
      const next = schedule.dueAt + (Math.floor((now - schedule.dueAt) / schedule.intervalMs) + 1) * schedule.intervalMs;
      this.db.prepare("UPDATE recurring_jobs SET next_due_at = ? WHERE id = ?").run(next, schedule.id);
    }
  }

  message(to: string, content: string, now = Date.now()): string {
    const id = this.db.transaction(() => {
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO inbox_messages (id, from_address, to_address, content, received_at, status)
        VALUES (?, 'operator', ?, ?, ?, 'received')
      `).run(id, to, content, new Date(now).toISOString());
      return this.insert("message", content, now, id);
    }).immediate();
    signalDispatchWake(this.db);
    return id;
  }

  private insert(trigger: Trigger, prompt: string, dueAt: number, inboxId?: string, parentId?: string, id: string = randomUUID()): string {
    const limit = conversationMessageId(id) !== undefined ? chiefChatPromptLimit : 4_000;
    if (!prompt.trim() || prompt.length > limit) throw new Error(`Job prompt must be 1 to ${limit.toLocaleString("en-US")} characters.`);
    if (!Number.isSafeInteger(dueAt) || dueAt < 0) throw new Error("Invalid job due time.");
    const now = Date.now();
    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO agent_jobs (id, trigger, prompt, due_at, inbox_id, parent_id, transition_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, trigger, prompt, dueAt, inboxId ?? null, parentId ?? null, now);
      const identityTable = !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='identity'").get();
      const agent = identityTable ? this.db.prepare("SELECT value FROM identity WHERE key='archipelago_id'").pluck().get() as string | undefined : undefined;
      const role = agent ? businessStackAssignment(agent) : undefined;
      if (role) resolveJobSkillRole(this.db, id, fleetDirectory(), role, undefined, prompt);
    })();
    return id;
  }

  next(includeConversations = true): Job | undefined {
    const filter = includeConversations ? "" : `AND id NOT LIKE '${chiefChatJobPrefix}%' AND id NOT LIKE '${workerChatJobPrefix}%'`;
    return this.db.prepare(`SELECT ${this.fields} FROM agent_jobs WHERE state = 'queued' ${filter} ORDER BY due_at, id LIMIT 1`).get() as Job | undefined;
  }

  running(): Job | undefined {
    return this.db.prepare(`SELECT ${this.fields} FROM agent_jobs WHERE state = 'running'`).get() as Job | undefined;
  }

  recent(): Job[] {
    return this.db.prepare(`SELECT ${this.fields} FROM agent_jobs ORDER BY rowid DESC LIMIT 20`).all() as Job[];
  }

  reviews(): Job[] {
    return this.db.prepare(`SELECT ${this.fields} FROM agent_jobs WHERE state = 'needs_review' ORDER BY due_at, id LIMIT 100`).all() as Job[];
  }

  pause(reason: string): void {
    this.db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)").run(pauseKey, reason);
  }

  resume(): void {
    this.db.prepare("DELETE FROM kv WHERE key = ?").run(pauseKey);
    signalDispatchWake(this.db);
  }

  pauseReason(): string | undefined {
    return (this.db.prepare("SELECT value FROM kv WHERE key = ?").get(pauseKey) as { value: string } | undefined)?.value;
  }

  usage(id: string) {
    return jobChainUsage(this.db, id);
  }

  claimQueued(now: number, leaseUntil: number): ClaimResult {
    const job = this.claim(now, leaseUntil, true);
    return job ? { kind: "fresh", job } : { kind: "blocked" };
  }

  claimDashboardJob(requestId: string, prompt: string, now: number, leaseUntil: number, kind: SupervisedJobKind = "dashboard",
    policy: SupervisedClaimPolicy = { kind: "direct" }): ClaimResult {
    return this.db.transaction((): ClaimResult => {
      if (policy.kind === "worker") {
        if (policy.fleetPaused || this.pauseReason() || this.reviews().length) return { kind: "blocked", reason: "owner-review" };
      } else if (this.pauseReason() || this.running()) return { kind: "blocked" };
      const id = supervisedJobId(requestId, kind);
      const existing = this.get(id);
      if (existing) {
        if (existing.prompt !== prompt) throw new Error("This run ID belongs to a different task.");
        if (existing.state !== "queued" || kind === "dashboard") return { kind: "replay", job: existing };
      }
      if (policy.kind === "worker" && (this.pauseReason() || this.running())) return { kind: "blocked" };
      if (!existing) {
        this.insert("operator", prompt, now, undefined, undefined, id);
      }
      const job = this.claim(now, leaseUntil, true, id);
      return job ? { kind: "fresh", job } : { kind: "blocked" };
    }).immediate();
  }

  claim(now: number, leaseUntil: number, cumulative = false, exactId?: string): Job | undefined {
    return this.db.transaction((): Job | undefined => {
      if (this.pauseReason() || this.running()) return undefined;
      if (!exactId) this.enqueueSchedules(now);
      const next = exactId ? this.get(exactId) : this.next(false);
      if (!next || next.state !== "queued" || next.dueAt > now) return undefined;
      if (next.id.startsWith("commercial-work-") && !next.capabilityScopeJson) {
        const dueAt = now + 60_000;
        const changed = this.db.prepare("UPDATE agent_jobs SET due_at=?,transition_at=? WHERE id=? AND state='queued'")
          .run(dueAt, now, next.id).changes;
        if (changed) this.recordTransition(next.id, null, "capabilityScopeRequired", "queued", now);
        return undefined;
      }
      const capability = admitCapabilityJob(this.db, next.id, now);
      if (!capability.allowed) {
        const dueAt = now + 60_000;
        const changed = this.db.prepare("UPDATE agent_jobs SET due_at=?,transition_at=? WHERE id=? AND state='queued'")
          .run(dueAt, now, next.id).changes;
        if (changed) this.recordTransition(next.id, null, "capabilityBlocked", "queued", now);
        return undefined;
      }
      const claim = randomUUID();
      const deadline = cumulative ? Math.max(now, leaseUntil - this.usage(next.id).workMs) : leaseUntil;
      this.db.prepare(`
        UPDATE agent_jobs SET state = 'running', claim = ?, lease_until = ?, claim_started_at = ?,
          started_at = ?, finished_at = NULL, transition_at = ?, observed_at = ?,
          attempts = attempts + 1, error = NULL, failure_kind = NULL,
          execution_origin = CASE WHEN execution_origin IS NULL THEN ? WHEN execution_origin = ? THEN execution_origin ELSE 'mixed' END
        WHERE id = ?
      `).run(claim, deadline, now, now, now, now,
        process.env.ARCHIPELAGO_FIXTURE_URL ? "fixture" : "live",
        process.env.ARCHIPELAGO_FIXTURE_URL ? "fixture" : "live", next.id);
      this.recordTransition(next.id, claim, "claim", "running", now);
      return this.get(next.id);
    }).immediate();
  }

  observe(job: Job, now = Date.now()): void {
    this.db.prepare(`UPDATE agent_jobs SET observed_at = ? WHERE id = ? AND state = 'running'
      AND claim = ? AND lease_until > ?`).run(now, job.id, job.claim, now);
  }

  complete(job: Job, output: string, continuation?: Continuation): void {
    this.db.transaction(() => {
      this.transition(job, "succeeded", output);
      if (job.inboxId) markInboxProcessed(this.db, [job.inboxId]);
      if (continuation) this.insert("followup", continuation.prompt, continuation.dueAt, undefined, job.id);
      this.db.prepare("DELETE FROM job_checkpoints WHERE job_id = ?").run(job.id);
    }).immediate();
  }

  checkpoint(id: string): JobCheckpoint | undefined {
    const row = this.db.prepare("SELECT payload FROM job_checkpoints WHERE job_id = ?").pluck().get(id);
    return typeof row === "string" ? JSON.parse(row) : undefined;
  }

  saveCheckpoint(job: Job, requestId: string, data: JobCheckpoint,
    watermark: CheckpointWatermark = "response"): void {
    this.db.transaction(() => {
      const usage = accountedCheckpointRow(this.db, job.id, requestId, watermark);
      const result = this.db.prepare(`
        UPDATE agent_jobs SET effect_started = 0 WHERE id = ? AND state = 'running' AND claim = ?
      `).run(job.id, job.claim);
      if (result.changes !== 1) throw new Error("Job claim lost.");
      this.db.prepare(`INSERT INTO job_checkpoints VALUES (?, ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET usage_row = excluded.usage_row, payload = excluded.payload
      `).run(job.id, usage, JSON.stringify(data));
    }).immediate();
  }

  markEffect(job: Job): void {
    const result = this.db.prepare(`
      UPDATE agent_jobs SET effect_started = 1 WHERE id = ? AND state = 'running' AND claim = ?
    `).run(job.id, job.claim);
    if (result.changes !== 1) throw new Error("Job claim lost.");
  }

  recover(lease: WorkerLease, maxRetries = 2): void {
    assertWorkerLease(lease, this.db.name);
    const job = this.running();
    if (!job) return;
    this.interrupt(job, { kind: "recovery", description: "Previous worker stopped before completing this job." },
      isSupervisedJob(job.id) ? "fail" : "retry", maxRetries, true);
    if (readUsage(this.db).unresolved) this.pause("Provider usage needs operator reconciliation.");
  }

  review(id: string, state: "succeeded" | "failed"): void {
    this.db.transaction(() => {
      const job = this.db.prepare(`SELECT ${this.fields} FROM agent_jobs WHERE id = ? AND state = 'needs_review'`).get(id) as Job | undefined;
      if (!job) throw new Error("No job with that ID needs review.");
      const now = Date.now();
      this.db.prepare("UPDATE agent_jobs SET state = ?, error = ?, failure_kind = NULL, finished_at = ?, transition_at = ? WHERE id = ?").run(state, operatorResolution, now, now, id);
      this.recordTransition(id, null, "reviewResolved", state, now);
      this.db.prepare("DELETE FROM job_checkpoints WHERE job_id = ?").run(id);
      if (job.inboxId) {
        if (state === "succeeded") markInboxProcessed(this.db, [job.inboxId]);
        else markInboxFailed(this.db, [job.inboxId]);
      }
    }).immediate();
  }

  retryThrottled(id: string): boolean {
    const changed = this.db.transaction(() => {
      const job = this.db.prepare(`SELECT 1 FROM agent_jobs WHERE id = ? AND state = 'failed'
        AND effect_started = 0 AND (failure_kind = 'definitive-throttle'
        OR (failure_kind IS NULL AND error LIKE '% returned HTTP 429.'))
        AND NOT EXISTS (SELECT 1 FROM job_transitions WHERE job_id=agent_jobs.id AND kind='reviewResolved')`).get(id);
      if (!job || hasNonRejectedUsage(this.db, id)) return false;
      const now = Date.now();
      const changed = this.db.prepare(`UPDATE agent_jobs SET state = 'queued', error = NULL, failure_kind = NULL, due_at = ?, retry_count = 0,
        finished_at = NULL, transition_at = ?, observed_at = NULL
        WHERE id = ? AND state = 'failed'`).run(now, now, id).changes === 1;
      if (changed) this.recordTransition(id, null, "retry", "queued", now);
      return changed;
    }).immediate();
    if (changed) signalDispatchWake(this.db);
    return changed;
  }

  interrupt(job: Job, failure: JobFailure | string, action: "retry" | "pause" | "fail", maxRetries = 2, recovered = false): JobState {
    return this.db.transaction(() => {
      const chargedOrUnknown = hasUncheckpointedUsage(this.db, job.id);
      const error = typeof failure === "string" ? failure : failure.description;
      const failureKind = typeof failure === "string" ? null : failure.kind;
      const current = this.running();
      const retries = this.usage(job.id).retries;
      let state: JobState = action === "fail" || (action === "retry" && retries >= maxRetries) ? "failed" : "queued";
      if (chargedOrUnknown || current?.effectStarted) state = "needs_review";
      const retry = action === "retry" && state === "queued";
      const nextDue = retry ? Date.now() + (retries + 1) * 2_000 : job.dueAt;
      this.transition(job, state, null, error, nextDue, recovered ? "recovery" : action, failureKind);
      interruptSubagents(this.db, job.id, error);
      if (retry) this.db.prepare("UPDATE agent_jobs SET retry_count = retry_count + 1 WHERE id = ?").run(job.id);
      if (state === "failed") this.db.prepare("DELETE FROM job_checkpoints WHERE job_id = ?").run(job.id);
      if (action === "pause") this.pause(error);
      if (state === "needs_review" || action === "pause") {
        this.db.prepare(`INSERT INTO agent_alerts(job_id, kind) VALUES (?, ?) ON CONFLICT DO NOTHING`)
          .run(job.id, state === "needs_review" ? "needs_review" : "paused");
      }
      if (job.inboxId && state === "failed") markInboxFailed(this.db, [job.inboxId]);
      return state;
    }).immediate();
  }

  private recordTransition(id: string, claim: string | null, kind: string, state: JobState, at: number) {
    this.db.prepare("INSERT INTO job_transitions(job_id,claim,kind,state,at) VALUES (?,?,?,?,?)").run(id, claim, kind, state, at);
  }

  private transition(job: Job, state: JobState, output: string | null, error: string | null = null, dueAt = job.dueAt, kind = "complete",
    failureKind: JobFailureKind | null = null): void {
    const now = Date.now();
    const result = this.db.prepare(`
      UPDATE agent_jobs SET state = ?, output = ?, error = ?, failure_kind = ?, due_at = ?, claim = NULL, lease_until = NULL
        , work_ms = work_ms + COALESCE(MAX(0, MIN(?, lease_until) - claim_started_at), 0), claim_started_at = NULL,
        finished_at = ?, transition_at = ?, observed_at = NULL
      WHERE id = ? AND state = 'running' AND claim = ?
    `).run(state, output, error, failureKind, dueAt, now, state === "succeeded" || state === "failed" ? now : null, now, job.id, job.claim);
    if (result.changes !== 1) throw new Error("Job claim lost.");
    this.recordTransition(job.id, job.claim, kind, state, now);
  }
}
