import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, loadAgent, stateFile } from "../local-config.js";
import { agentIds, fleetPaused } from "../supervisor.js";
import { readOpenRouterKey } from "../agent/provider.js";
import { checkMonthlySpendingReservation, checkSpendingReservation, InferenceStop, readUsage } from "../inference/openrouter.js";
import { openAiStatus } from "../inference/openai-session.js";
import { executionStatus, JobStore } from "../state/jobs.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { recordChiefActivity } from "../state/chief-activity.js";
import { growthWorkerActive } from "./growth-service.js";
import { reportJobPaymentActive } from "../order-operations.js";
import { enqueueDelegatedMessage, enqueueDelegationResult, withConversationAgent } from "./chief-service.js";

const chief = "chief-of-staff";
const maximumAssignments = 4;
type DelegationState = "pending" | "queued" | "running" | "waiting" | "succeeded" | "failed" | "blocked";

export interface Delegation {
  id: string;
  originConversationId: string;
  originJobId: string;
  originSessionId: string;
  workerId: string;
  workerName: string;
  task: string;
  workIdentity: string;
  workerMessageId: string;
  workerJobId: string;
  workerConversationId: string | null;
  workerSessionId: string | null;
  resultMessageId: string;
  state: DelegationState;
  error: string | null;
  output: string | null;
  createdAt: number;
  updatedAt: number;
}

export type DelegationResult = Delegation & { state: "succeeded" | "failed" };

function initialize(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS chief_delegations (
    id TEXT PRIMARY KEY,
    originConversationId TEXT NOT NULL REFERENCES chief_conversations(id),
    originJobId TEXT NOT NULL REFERENCES agent_jobs(id),
    originSessionId TEXT NOT NULL REFERENCES work_sessions(id),
    workerId TEXT NOT NULL, workerName TEXT NOT NULL, task TEXT NOT NULL, workIdentity TEXT NOT NULL,
    workerMessageId TEXT NOT NULL UNIQUE, workerJobId TEXT NOT NULL UNIQUE,
    workerConversationId TEXT, workerSessionId TEXT,
    resultMessageId TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK(state IN ('pending','queued','running','waiting','succeeded','failed','blocked')),
    error TEXT, output TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
    UNIQUE(originJobId,workerId,task)
  );
  CREATE INDEX IF NOT EXISTS chief_delegations_origin ON chief_delegations(originJobId,createdAt);`);
}

function hasDelegations(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_delegations'").get());
}

function stableId(parts: readonly string[]) {
  const hex = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function find(db: Database.Database, id: string) {
  return db.prepare<[string], Delegation>("SELECT * FROM chief_delegations WHERE id=?").get(id);
}

function workerKnown(id: string) {
  return id !== chief && agentIds().includes(id);
}

/** Recheck on the Worker at claim time as well as before creating an assignment. */
export function delegationAuthority(workerId: string, db: Database.Database): string | undefined {
  if (!workerKnown(workerId)) return "Selected Worker is unavailable.";
  let config: ReturnType<typeof loadAgent>;
  try { config = loadAgent(agentDirectory(workerId)); } catch { return "Worker setup is unavailable."; }
  const jobs = new JobStore(db, false);
  if (fleetPaused() || jobs.pauseReason()) return "Worker or fleet is paused.";
  if (jobs.reviews().length) return "Worker needs an owner decision.";
  const queued = db.prepare("SELECT COUNT(*) FROM agent_jobs WHERE id LIKE 'worker-chat-%' AND state='queued'").pluck().get();
  if (typeof queued === "number" && queued >= 20) return "Worker's conversation queue is full.";
  if (!config.unattended || config.providerChain[0] === "chatgpt") return "Worker has no approved monetary request limit.";
  if (config.businessAssignment && !growthWorkerActive(workerId)) return "Worker's funded assignment ended or needs payment or allocation review.";
  const fixture = Boolean(process.env.ARCHIPELAGO_FIXTURE_URL);
  try {
    const provider = config.providerChain[0];
    if (provider === "openai") {
      if (fixture || !openAiStatus().connected) return "Worker inference provider is unavailable.";
      checkMonthlySpendingReservation(db, {
        monthlyLimitNanos: config.monthlyLimitNanos ?? config.lifetimeLimitNanos,
        maxRequestNanos: config.unattended.maxRequestNanos,
        approvedPlanLimitNanos: config.businessAssignment ? config.businessAssignment.workerCapUsdCents * 10_000_000 : undefined,
      });
    } else if (provider === "openrouter") {
      if (!fixture && (process.env.ARCHIPELAGO_ALLOW_PAID !== "1" || !readOpenRouterKey(config, agentDirectory(workerId)))) {
        return "Worker inference provider is unavailable.";
      }
      checkSpendingReservation(db, {
        ...config, maxRequestNanos: config.unattended.maxRequestNanos,
      });
    } else return "Worker inference provider is unavailable.";
    if (!jobs.running() && readUsage(db).unresolved) return "Worker model usage needs owner reconciliation.";
  } catch (error) {
    return error instanceof InferenceStop ? error.message : "Worker inference authority could not be confirmed.";
  }
}

export function delegatedPaymentBlock(workerId: string, task: string) {
  const orderFile = path.join(agentDirectory(workerId), "bank-orders.db");
  if (!fs.existsSync(orderFile)) return undefined;
  const db = new Database(orderFile, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    const orders = db.prepare<[], { invoiceId: string; prompt: string; deliveryReceipt: string | null }>(
      "SELECT invoiceId,prompt,deliveryReceipt FROM bank_report_orders",
    ).all();
    if (orders.some(row => task.toLowerCase().includes(row.invoiceId.toLowerCase()) || task.trim() === row.prompt.trim())) {
      return "Report order work must use its existing payment and approval workflow.";
    }
    // A free-text assignment cannot establish that an open unpaid order is unrelated.
    // Keep automatic spending blocked in that case; the manual reviewed path remains available.
    if (orders.some(row => row.deliveryReceipt === null && !reportJobPaymentActive(workerId, row.invoiceId))) {
      return "An open report order needs payment settlement. Use a reviewed job for unrelated work.";
    }
  } finally { db.close(); }
}

function readWorker<T>(id: string, action: (db: Database.Database) => T) {
  const db = new Database(stateFile(agentDirectory(id)), { readonly: true, fileMustExist: true, timeout: 100 });
  try { return action(db); } finally { db.close(); }
}

function workerLink(row: Delegation) {
  return readWorker(row.workerId, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_messages'").get()) return undefined;
    if (!db.prepare<[], { name: string }>("PRAGMA table_info(chief_messages)").all().some(column => column.name === "delegationId")) return undefined;
    return db.prepare<[string, string], { conversationId: string; sessionId: string }>(
      `SELECT m.conversationId,s.id AS sessionId FROM chief_messages m JOIN work_sessions s ON s.conversationId=m.conversationId
       WHERE m.id=? AND m.delegationId=?`,
    ).get(row.workerMessageId, row.id);
  });
}

function update(db: Database.Database, row: Delegation, state: DelegationState, error: string | null, output: string | null = null,
  link?: { conversationId: string; sessionId: string }) {
  if (row.state === state && row.error === error && row.output === output && !link) return;
  db.prepare(`UPDATE chief_delegations SET state=?,error=?,output=?,updatedAt=?,
    workerConversationId=COALESCE(?,workerConversationId),workerSessionId=COALESCE(?,workerSessionId) WHERE id=?`)
    .run(state, error, output, Date.now(), link?.conversationId ?? null, link?.sessionId ?? null, row.id);
}

function activate(db: Database.Database, row: Delegation) {
  if (row.state !== "pending") return;
  function accepted(link: { conversationId: string; sessionId: string }) {
    update(db, row, "queued", null, null, link);
    recordChiefActivity(db, row.originJobId, "assigned");
  }
  function blocked(reason: string) {
    update(db, row, "blocked", reason);
    recordChiefActivity(db, row.originJobId, "error");
  }
  if (!workerKnown(row.workerId) || !fs.existsSync(stateFile(agentDirectory(row.workerId)))) return blocked("Selected Worker is unavailable.");
  const existing = workerLink(row);
  if (existing) return accepted(existing);
  const jobs = new JobStore(db, false);
  const reason = fleetPaused() || jobs.pauseReason() || jobs.reviews().length ? "Chief of Staff or fleet needs attention."
    : delegatedPaymentBlock(row.workerId, row.task) ?? readWorker(row.workerId, worker => delegationAuthority(row.workerId, worker));
  if (reason) return blocked(reason);
  enqueueDelegatedMessage(row);
  const link = workerLink(row);
  if (!link) throw new Error("Worker assignment not yet confirmed.");
  accepted(link);
}

export function authorizedDelegationOrigin(db: Database.Database, scope: FileWorkScope) {
  const stored = fileWorkScope(db, scope.jobId);
  if (scope.agentId !== chief || stored?.agentId !== chief || stored.conversationId !== scope.conversationId) return false;
  const messageId = scope.jobId.replace(/^chief-chat-/, "");
  return Boolean(db.prepare(`SELECT 1 FROM chief_messages WHERE id=? AND conversationId=? AND delegationId IS NULL`)
    .get(messageId, scope.conversationId));
}

export function delegateWork(db: Database.Database, scope: FileWorkScope, workerId: string, task: string, beforeEffect: () => void) {
  if (!authorizedDelegationOrigin(db, scope) || new JobStore(db, false).get(scope.jobId)?.state !== "running") {
    throw new Error("Only the active Chief of Staff conversation may delegate work.");
  }
  initialize(db);
  const id = stableId([scope.jobId, workerId, task]);
  const row = db.transaction(() => {
    const prior = find(db, id);
    if (prior) return prior;
    const count = db.prepare("SELECT COUNT(*) FROM chief_delegations WHERE originJobId=?").pluck().get(scope.jobId);
    if (typeof count !== "number" || count >= maximumAssignments) throw new Error("Assignment limit reached for this Chief message.");
    const session = db.prepare<[string], { id: string }>("SELECT id FROM work_sessions WHERE conversationId=?").get(scope.conversationId);
    if (!session) throw new Error("Originating work session is unavailable.");
    let name = workerId;
    if (workerKnown(workerId)) try { name = loadAgent(agentDirectory(workerId)).name; } catch { /* Worker setup is unavailable. */ }
    beforeEffect();
    const now = Date.now();
    db.prepare(`INSERT INTO chief_delegations
      (id,originConversationId,originJobId,originSessionId,workerId,workerName,task,workIdentity,
       workerMessageId,workerJobId,resultMessageId,state,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`).run(
      id, scope.conversationId, scope.jobId, session.id, workerId, name, task,
      stableId([session.id, workerId, task]), id, `worker-chat-${id}`, stableId([id, "result"]), now, now);
    return find(db, id)!;
  }).immediate();
  // Intent is committed before writing to the other agent's database. Reconciliation uses
  // the same message ID and verifies the linked message, even if this process stopped halfway.
  try { db.transaction(() => activate(db, find(db, row.id)!)).immediate(); }
  catch { /* Leave durable intent pending. The dispatcher will reconcile it. */ }
  return find(db, id)!;
}

function observe(row: Delegation): Pick<Delegation, "state" | "error" | "output"> & { fresh?: boolean } {
  if (!row.workerConversationId || ["blocked", "succeeded", "failed"].includes(row.state)) return row;
  return readWorker(row.workerId, db => {
    const jobs = new JobStore(db, false);
    const job = jobs.get(row.workerJobId);
    if (!job) throw new Error("Worker job unavailable.");
    if (job.state === "queued") {
      const waiting = fleetPaused() || jobs.pauseReason() || jobs.reviews().length;
      return { state: waiting ? "waiting" : "queued", error: waiting ? "Worker or fleet is paused or needs review." : null, output: null };
    }
    if (job.state === "needs_review") return { state: "waiting", error: job.error ?? "Worker needs owner review.", output: null };
    return { state: job.state, error: job.error, output: job.output, fresh: executionStatus(job) === "fresh" };
  });
}

export function delegationsForJob(db: Database.Database, originJobId: string) {
  if (!hasDelegations(db)) return [];
  return db.prepare<[string], Delegation>("SELECT * FROM chief_delegations WHERE originJobId=? ORDER BY createdAt,rowid").all(originJobId)
    .map(row => {
      try {
        const current = observe(row);
        return { ...row, ...current, state: current.state === "running" && !current.fresh ? "unconfirmed" : current.state };
      } catch { return { ...row, state: "unconfirmed" }; }
    });
}

export function reconcileDelegations() {
  if (!fs.existsSync(stateFile(agentDirectory(chief)))) return;
  withConversationAgent(chief, db => {
    if (!hasDelegations(db)) return;
    const rows = db.prepare<[], Delegation>(`SELECT d.* FROM chief_delegations d
      LEFT JOIN chief_messages m ON m.id=d.resultMessageId
      WHERE d.state NOT IN ('blocked','succeeded','failed')
        OR (d.state IN ('succeeded','failed') AND m.id IS NULL)
      ORDER BY d.createdAt,d.rowid`).all();
    for (const row of rows) try {
      db.transaction(() => {
        activate(db, find(db, row.id)!);
        const current = find(db, row.id)!;
        const observed = observe(current);
        update(db, current, observed.state, observed.error, observed.output);
        const parent = new JobStore(db, false).get(row.originJobId);
        if ((observed.state === "succeeded" || observed.state === "failed") &&
            parent && (parent.state === "succeeded" || parent.state === "failed")) {
          enqueueDelegationResult(db, { ...current, ...observed, state: observed.state });
        }
      }).immediate();
    } catch { /* Keep last confirmed state. Retry without creating another assignment. */ }
  });
}

export function delegatedWorkerTask(db: Database.Database, jobId: string) {
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(chief_messages)").all().some(column => column.name === "delegationId")) return undefined;
  return db.prepare<[string], { text: string }>(`SELECT text FROM chief_messages WHERE id=? AND sender='Chief of Staff' AND delegationId IS NOT NULL`)
    .get(jobId.replace(/^worker-chat-/, ""))?.text;
}

export function delegatedExecutionBlock(workerId: string, db: Database.Database, task: string) {
  return delegatedPaymentBlock(workerId, task) ?? delegationAuthority(workerId, db);
}
