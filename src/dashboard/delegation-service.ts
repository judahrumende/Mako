import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, loadAgent, stateFile } from "../local-config.js";
import { agentIds, fleetPaused } from "../supervisor.js";
import { readOpenRouterKey } from "../agent/provider.js";
import { checkMonthlySpendingReservation, checkSpendingReservation, InferenceStop, readUsage } from "../inference/openrouter.js";
import { openAiStatus } from "../inference/openai-session.js";
import { executionStatus, jobResolvedByOwner, JobStore } from "../state/jobs.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { recordChiefActivity } from "../state/chief-activity.js";
import { growthWorkerActive } from "./growth-service.js";
import { reportJobPaymentActive } from "../order-operations.js";
import { enqueueDelegatedMessage, enqueueDelegationResult, withConversationAgent } from "./chief-service.js";
import { relatedWorkTopic } from "./work-sessions.js";

const chief = "chief-of-staff";
const maximumAssignments = 4;
const maximumRevisions = 2;
type DelegationState = "pending" | "queued" | "running" | "waiting" | "succeeded" | "failed" | "blocked";

export interface Delegation {
  id: string;
  parentId: string | null;
  requestedBy: "chief" | "owner";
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
  if (db.prepare<[], { name: string }>("PRAGMA table_info(chief_delegations)").all().some(column => column.name === "parentId")) return;
  const create = (table: string) => `CREATE TABLE IF NOT EXISTS ${table} (
    id TEXT PRIMARY KEY,
    parentId TEXT REFERENCES ${table}(id),
    requestedBy TEXT NOT NULL DEFAULT 'chief' CHECK(requestedBy IN ('chief','owner')),
    originConversationId TEXT NOT NULL REFERENCES chief_conversations(id),
    originJobId TEXT NOT NULL REFERENCES agent_jobs(id),
    originSessionId TEXT NOT NULL REFERENCES work_sessions(id),
    workerId TEXT NOT NULL, workerName TEXT NOT NULL, task TEXT NOT NULL, workIdentity TEXT NOT NULL,
    workerMessageId TEXT NOT NULL, workerJobId TEXT NOT NULL,
    workerConversationId TEXT, workerSessionId TEXT,
    resultMessageId TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK(state IN ('pending','queued','running','waiting','succeeded','failed','blocked')),
    error TEXT, output TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
    UNIQUE(workerId,workerMessageId), UNIQUE(workerId,workerJobId)
  );`;
  db.transaction(() => {
    db.exec(create("chief_delegations"));
    const columns = db.prepare<[], { name: string }>("PRAGMA table_info(chief_delegations)").all();
    if (!columns.some(column => column.name === "parentId")) {
      // The stable assignment ID already deduplicates Chief requests. Owner instructions
      // have their own message IDs and may legitimately repeat the exact same text.
      const names = columns.map(column => column.name).join(",");
      db.exec(`${create("chief_delegations_next")}
        INSERT INTO chief_delegations_next (${names}) SELECT ${names} FROM chief_delegations;
        DROP TABLE chief_delegations;
        ALTER TABLE chief_delegations_next RENAME TO chief_delegations;`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS chief_delegations_origin ON chief_delegations(originJobId,createdAt);
      CREATE UNIQUE INDEX IF NOT EXISTS chief_delegations_single_revision
        ON chief_delegations(parentId) WHERE requestedBy='chief' AND parentId IS NOT NULL;`);
  }).immediate();
}

function hasDelegations(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_delegations'").get());
}

function stableId(parts: readonly string[]) {
  const hex = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function ownerDelegationId(workerId: string, messageId: string) {
  return stableId([workerId, messageId, "owner-intervention"]);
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
  if (fleetPaused()) return "Fleet is paused.";
  if (jobs.pauseReason()) return "Worker is paused.";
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
    return db.prepare<[string, string], { conversationId: string; sessionId: string; dispatchError: string | null }>(
      `SELECT m.conversationId,s.id AS sessionId,m.dispatchError FROM chief_messages m JOIN work_sessions s ON s.conversationId=m.conversationId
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
  function accepted(link: NonNullable<ReturnType<typeof workerLink>>) {
    update(db, row, link.dispatchError ? "blocked" : "queued", link.dispatchError, null, link);
    recordChiefActivity(db, row.originJobId, link.dispatchError ? "error" : "assigned");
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
  enqueueDelegatedMessage(row, undefined, row.parentId ? find(db, row.parentId) : undefined);
  const link = workerLink(row);
  if (!link) throw new Error("Worker assignment not yet confirmed.");
  accepted(link);
}

function activateRecorded(db: Database.Database, row: Delegation) {
  db.transaction(() => activate(db, find(db, row.id)!)).immediate();
  const current = find(db, row.id)!;
  if (current.state !== "blocked" || !current.parentId || current.workerConversationId) return;
  // A rejected revision is still an inspectable instruction, but never a queued job.
  // The Chief's blocker is committed before mirroring across databases.
  enqueueDelegatedMessage(current, current.error ?? "Revision blocked.");
  const link = workerLink(current);
  if (link) update(db, current, "blocked", current.error, null, link);
}

export function authorizedDelegationOrigin(db: Database.Database, scope: FileWorkScope) {
  const stored = fileWorkScope(db, scope.jobId);
  if (scope.agentId !== chief || stored?.agentId !== chief || stored.conversationId !== scope.conversationId) return false;
  const messageId = scope.jobId.replace(/^chief-chat-/, "");
  return Boolean(db.prepare(`SELECT 1 FROM chief_messages WHERE id=? AND conversationId=? AND delegationId IS NULL`)
    .get(messageId, scope.conversationId));
}

export function delegationUnderReview(db: Database.Database, scope: FileWorkScope): DelegationResult | undefined {
  if (scope.agentId !== chief || !hasDelegations(db)) return;
  const stored = fileWorkScope(db, scope.jobId);
  if (stored?.agentId !== chief || stored.conversationId !== scope.conversationId) return;
  const row = db.prepare<[string, string], Delegation>(`SELECT d.* FROM chief_delegations d
    JOIN chief_messages m ON m.id=d.resultMessageId AND m.delegationId=d.id
    WHERE d.resultMessageId=? AND d.originConversationId=? AND m.conversationId=d.originConversationId`)
    .get(scope.jobId.replace(/^chief-chat-/, ""), scope.conversationId);
  if (row && (row.state === "succeeded" || row.state === "failed")) return { ...row, state: row.state };
}

export function reviseDelegatedWork(db: Database.Database, scope: FileWorkScope, delegationId: string, task: string, beforeEffect: () => void) {
  const parent = delegationUnderReview(db, scope);
  if (!parent || parent.id !== delegationId || new JobStore(db, false).get(scope.jobId)?.state !== "running") {
    throw new Error("Only the active Chief review of this recorded outcome may request a revision.");
  }
  initialize(db);
  const id = stableId([parent.id, "revision"]);
  const row = db.transaction(() => {
    const prior = find(db, id);
    if (prior) {
      if (prior.task !== task) throw new Error("This outcome already has a revision request. Review its actual result before continuing.");
      return prior;
    }
    const count = db.prepare("SELECT COUNT(*) FROM chief_delegations WHERE workIdentity=? AND parentId IS NOT NULL AND requestedBy='chief'")
      .pluck().get(parent.workIdentity);
    const error = typeof count !== "number" || count >= maximumRevisions
      ? "Automatic revision limit reached. Ask the owner to review the remaining work."
      : null;
    beforeEffect();
    const now = Date.now();
    db.prepare(`INSERT INTO chief_delegations
      (id,parentId,originConversationId,originJobId,originSessionId,workerId,workerName,task,workIdentity,
       workerMessageId,workerJobId,resultMessageId,state,error,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, parent.id, parent.originConversationId, scope.jobId, parent.originSessionId, parent.workerId, parent.workerName, task,
      parent.workIdentity, id, `worker-chat-${id}`, stableId([id, "result"]), error ? "blocked" : "pending", error, now, now);
    if (error) recordChiefActivity(db, scope.jobId, "error");
    return find(db, id)!;
  }).immediate();
  try { activateRecorded(db, row); } catch { /* The reconciler will finish linking the committed intent. */ }
  return find(db, id)!;
}

/** Worker-side check in the same transaction that accepts a revision. */
export function revisionBlock(db: Database.Database, row: Delegation, parent: Delegation | undefined) {
  if (!row.parentId) return undefined;
  const latest = db.prepare<[string], { delegationId: string; state: string | null; output: string | null; error: string | null }>(`
    SELECT m.delegationId,j.state,j.output,j.error FROM chief_messages m JOIN work_sessions s ON s.conversationId=m.conversationId
    LEFT JOIN agent_jobs j ON j.id='worker-chat-'||m.id
    WHERE s.workIdentity=? AND m.delegationId IS NOT NULL AND m.dispatchError IS NULL ORDER BY m.rowid DESC LIMIT 1
  `).get(row.workIdentity);
  if (!parent || latest?.delegationId !== row.parentId || latest.state !== parent.state ||
      latest.output !== parent.output || latest.error !== parent.error || !["succeeded", "failed"].includes(latest.state ?? "")) {
    return "This outcome is no longer the latest completed Worker turn. Review the current Worker conversation.";
  }
}

function assignmentWorkIdentity(db: Database.Database, originSessionId: string, workerId: string, task: string, id: string) {
  const prior = db.prepare<[string, string], Pick<Delegation, "task" | "workIdentity">>(
    `SELECT task,workIdentity FROM chief_delegations WHERE originSessionId=? AND workerId=? AND parentId IS NULL
     AND (workerConversationId IS NOT NULL OR state='pending') ORDER BY rowid DESC`,
  ).all(originSessionId, workerId);
  const [matching, ...ambiguous] = new Set(prior.filter(row => row.task === task ||
    relatedWorkTopic(row.task, task, row.workIdentity === prior[0]?.workIdentity)).map(row => row.workIdentity));
  return matching && !ambiguous.length ? matching : stableId([id, "work"]);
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
      assignmentWorkIdentity(db, session.id, workerId, task, id), id, `worker-chat-${id}`, stableId([id, "result"]), now, now);
    return find(db, id)!;
  }).immediate();
  // Intent is committed before writing to the other agent's database. Reconciliation uses
  // the same message ID and verifies the linked message, even if this process stopped halfway.
  try { activateRecorded(db, row); }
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
      const reason = fleetPaused() ? "Fleet is paused." : jobs.pauseReason() ? "Worker is paused."
        : jobs.reviews().length ? "Worker needs an owner decision." : null;
      return { state: reason ? "waiting" : "queued", error: reason, output: null };
    }
    if (job.state === "needs_review") return { state: "waiting", error: job.error ?? "Worker needs owner review.", output: null };
    return { state: job.state, error: job.error, output: job.output, fresh: executionStatus(job) === "fresh" };
  });
}

export function delegationsForJob(db: Database.Database, originJobId: string) {
  if (!hasDelegations(db)) return [];
  const jobs = new JobStore(db, false);
  return db.prepare<[string], Delegation>("SELECT * FROM chief_delegations WHERE originJobId=? ORDER BY createdAt,rowid").all(originJobId)
    .map(row => {
      const reviewId = `chief-chat-${row.resultMessageId}`;
      const reviewJobId = jobs.get(reviewId) ? reviewId : null;
      try {
        const current = observe(row);
        const ownerResolved = (current.state === "succeeded" || current.state === "failed") && jobResolvedByOwner({ state: current.state, error: current.error });
        return { ...row, ...current, reviewJobId, ownerResolved, state: current.state === "running" && !current.fresh ? "unconfirmed" : current.state,
          recovery: current.error && !ownerResolved ? delegationRecovery(row.workerId, current.error, row.workerConversationId) : undefined };
      } catch { return { ...row, reviewJobId, state: "unconfirmed" }; }
    });
}

export function delegationRecovery(workerId: string, reason: string, conversationId?: string | null) {
  const worker = `/agents/${encodeURIComponent(workerId)}`;
  if (conversationId && /revision limit|no longer the latest/i.test(reason)) {
    return { label: "Review Worker conversation", href: `/agents?bot=${encodeURIComponent(workerId)}&chat=${encodeURIComponent(conversationId)}` };
  }
  if (/report order|payment settlement|funded assignment/i.test(reason)) return { label: "Review work", href: "/work" };
  if (/fleet is paused/i.test(reason)) return { label: "Open fleet settings", href: "/settings" };
  if (/chief of staff or fleet/i.test(reason)) return { label: "Review Chief jobs", href: "/agents/chief-of-staff?tab=jobs#reviews" };
  if (/budget exhausted|spending limit/i.test(reason)) return { label: "Review spending", href: `${worker}?tab=money` };
  if (/paused|provider|setup|monetary request/i.test(reason)) return { label: "Open agent settings", href: `${worker}?tab=settings` };
  return { label: "Review Worker jobs", href: `${worker}?tab=jobs#reviews` };
}

function importOwnerInstructions(db: Database.Database) {
  const workers = db.prepare<[], { workerId: string }>("SELECT DISTINCT workerId FROM chief_delegations WHERE workerConversationId IS NOT NULL OR state='pending'").all();
  for (const { workerId } of workers) try {
    readWorker(workerId, worker => {
      if (!worker.prepare<[], { name: string }>("PRAGMA table_info(chief_messages)").all().some(column => column.name === "parentDelegationId")) return;
      const messages = worker.prepare<[], {
        id: string; delegationId: string; parentDelegationId: string; text: string; conversationId: string;
        sessionId: string; workIdentity: string; createdAt: number;
      }>(`SELECT m.id,m.delegationId,m.parentDelegationId,m.text,m.conversationId,m.createdAt,s.id AS sessionId,s.workIdentity
        FROM chief_messages m JOIN work_sessions s ON s.conversationId=m.conversationId
        WHERE m.parentDelegationId IS NOT NULL AND m.sender IS NULL AND m.delegationId IS NOT NULL
        ORDER BY m.rowid`).all();
      for (const message of messages) {
        const id = ownerDelegationId(workerId, message.id);
        if (message.delegationId !== id || find(db, id)) continue;
        const parent = find(db, message.parentDelegationId);
        if (!parent || parent.workerId !== workerId || parent.workIdentity !== message.workIdentity) continue;
        db.prepare(`INSERT OR IGNORE INTO chief_delegations
          (id,parentId,requestedBy,originConversationId,originJobId,originSessionId,workerId,workerName,task,workIdentity,
           workerMessageId,workerJobId,workerConversationId,workerSessionId,resultMessageId,state,createdAt,updatedAt)
          VALUES (?,?,'owner',?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)`).run(
          id, parent.id, parent.originConversationId, parent.originJobId, parent.originSessionId,
          workerId, parent.workerName, message.text, parent.workIdentity, message.id, `worker-chat-${message.id}`,
          message.conversationId, message.sessionId, stableId([id, "result"]), message.createdAt, Date.now());
      }
    });
  } catch { /* Missing Worker history is not evidence that an instruction was delivered. */ }
}

export function reconcileDelegations() {
  if (!fs.existsSync(stateFile(agentDirectory(chief)))) return;
  withConversationAgent(chief, db => {
    if (!hasDelegations(db)) return;
    initialize(db);
    db.transaction(() => importOwnerInstructions(db)).immediate();
    const rows = db.prepare<[], Delegation>(`SELECT d.* FROM chief_delegations d
      LEFT JOIN chief_messages m ON m.id=d.resultMessageId
      WHERE d.state NOT IN ('blocked','succeeded','failed')
        OR (d.state IN ('succeeded','failed') AND m.id IS NULL)
        OR (d.state='blocked' AND d.parentId IS NOT NULL AND d.workerConversationId IS NULL)
      ORDER BY d.createdAt,d.rowid`).all();
    for (const row of rows) try {
      activateRecorded(db, row);
      db.transaction(() => {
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
  return db.prepare<[string], { text: string }>(`SELECT text FROM chief_messages WHERE id=? AND delegationId IS NOT NULL`)
    .get(jobId.replace(/^worker-chat-/, ""))?.text;
}

export function delegatedExecutionBlock(workerId: string, db: Database.Database, task: string) {
  return delegatedPaymentBlock(workerId, task) ?? delegationAuthority(workerId, db);
}
