import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { currentManagerTurn, isChief, workerResponsibility } from "../team-ownership.js";
import { agentDirectory, stateFile } from "../local-config.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { conversationJobPrefix, conversationMessageId, workerChatJobPrefix, type Job } from "../state/jobs.js";
import { hasConversationMessages, type Message } from "./conversation-records.js";
import { relatedWorkTopic } from "./work-sessions.js";
import { conversationTurnRelation } from "./conversation-turns.js";

const chief = "chief-of-staff";
export type DelegationState = "pending" | "queued" | "running" | "waiting" | "succeeded" | "failed" | "blocked";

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
  resolution?: Job["resolution"];
  failureKind?: Job["failureKind"];
  createdAt: number;
  updatedAt: number;
}

export type DelegationResult = Delegation & { state: "succeeded" | "failed" };
export type Commitment = Pick<Delegation, "id" | "task" | "parentId" | "originJobId" | "originConversationId" |
  "workerId" | "workerJobId" | "workerMessageId" | "workerConversationId" | "resultMessageId" | "workIdentity">;
type LinkedDelegation = Delegation & { workerConversationId: string; state: "queued" | "running" | "waiting" };

export type DelegationProgress =
  | { kind: "intent"; row: Delegation & { state: "pending" } }
  | { kind: "blocked"; row: Delegation & { state: "blocked" }; needsMirror: boolean }
  | { kind: "linked"; row: LinkedDelegation }
  | { kind: "outcome"; row: DelegationResult; notified: boolean }
  | { kind: "unconfirmed"; row: Delegation };

export function delegationProgress(db: Database.Database, row: Delegation): DelegationProgress {
  if (row.state === "pending") return { kind: "intent", row: { ...row, state: row.state } };
  if (row.state === "blocked") return { kind: "blocked", row: { ...row, state: row.state }, needsMirror: Boolean(row.parentId && !row.workerConversationId) };
  if (row.state === "succeeded" || row.state === "failed") return {
    kind: "outcome", row: { ...row, state: row.state },
    notified: Boolean(db.prepare("SELECT 1 FROM chief_messages WHERE id=?").get(row.resultMessageId)),
  };
  if (row.workerConversationId) return { kind: "linked", row: { ...row, state: row.state, workerConversationId: row.workerConversationId } };
  return { kind: "unconfirmed", row };
}

export function hasDelegations(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_delegations'").get());
}

export function findDelegation(db: Database.Database, id: string) {
  return db.prepare<[string], Delegation>("SELECT * FROM chief_delegations WHERE id=?").get(id);
}

export function stableDelegationId(parts: readonly string[]) {
  const hex = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function ownerDelegationId(workerId: string, messageId: string) {
  return stableDelegationId([workerId, messageId, "owner-intervention"]);
}

export function ownerInterventionLink(db: Database.Database, workerId: string, conversationId: string, messageId: string) {
  if (isChief(workerId)) return undefined;
  const parent = db.prepare<[string], Pick<Message, "delegationId" | "originConversationId" | "originJobId">>(
    `SELECT delegationId,originConversationId,originJobId FROM chief_messages WHERE conversationId=?
     AND delegationId IS NOT NULL AND dispatchError IS NULL ORDER BY rowid DESC LIMIT 1`,
  ).get(conversationId);
  if (!parent) return undefined;
  return {
    delegationId: ownerDelegationId(workerId, messageId),
    parentDelegationId: parent.delegationId,
    originConversationId: parent.originConversationId,
    originJobId: parent.originJobId,
  };
}

export function readDelegationAgent<T>(id: string, action: (db: Database.Database) => T) {
  const db = new Database(stateFile(agentDirectory(id)), { readonly: true, fileMustExist: true, timeout: 100 });
  try { return action(db); } finally { db.close(); }
}

function hasMessageColumn(db: Database.Database, column: string) {
  return db.prepare<[], { name: string }>("PRAGMA table_info(chief_messages)").all().some(row => row.name === column);
}

export function workerLink(row: Delegation) {
  return readDelegationAgent(row.workerId, db => {
    if (!hasConversationMessages(db) || !hasMessageColumn(db, "delegationId")) return undefined;
    return db.prepare<[string, string], { conversationId: string; sessionId: string; dispatchError: string | null }>(
      `SELECT m.conversationId,s.id AS sessionId,m.dispatchError FROM chief_messages m JOIN work_sessions s ON s.conversationId=m.conversationId
       WHERE m.id=? AND m.delegationId=?`,
    ).get(row.workerMessageId, row.id);
  });
}

export function hasLinkedWorkerMessage(db: Database.Database, row: Pick<Delegation, "id" | "workerMessageId" | "workerConversationId">) {
  return Boolean(db.prepare("SELECT 1 FROM chief_messages WHERE id=? AND delegationId=? AND conversationId=?")
    .get(row.workerMessageId, row.id, row.workerConversationId));
}

type DelegationContext =
  | { kind: "assignment" }
  | { kind: "review"; outcome: DelegationResult }
  | { kind: "unavailable" };

export function delegationContext(db: Database.Database, scope: FileWorkScope): DelegationContext {
  const stored = fileWorkScope(db, scope.jobId);
  if (stored?.agentId !== scope.agentId || stored.conversationId !== scope.conversationId || !isChief(scope.agentId)) {
    return { kind: "unavailable" };
  }
  if (!scope.jobId.startsWith(conversationJobPrefix(scope.agentId))) return { kind: "unavailable" };
  const messageId = scope.jobId.slice(conversationJobPrefix(scope.agentId).length);
  if (hasDelegations(db)) {
    const row = db.prepare<[string, string], Delegation>(`SELECT d.* FROM chief_delegations d
      JOIN chief_messages m ON m.id=d.resultMessageId AND m.delegationId=d.id
      WHERE d.resultMessageId=? AND d.originConversationId=? AND m.conversationId=d.originConversationId`)
      .get(messageId, scope.conversationId);
    if (row && (row.state === "succeeded" || row.state === "failed")) {
      return { kind: "review", outcome: { ...row, state: row.state } };
    }
  }
  return db.prepare(`SELECT 1 FROM chief_messages WHERE id=? AND conversationId=? AND delegationId IS NULL`)
    .get(messageId, scope.conversationId) ? { kind: "assignment" } : { kind: "unavailable" };
}

/** Worker-side check in the same transaction that accepts a revision. */
export function revisionBlock(db: Database.Database, row: Delegation, parent: Delegation | undefined) {
  if (!row.parentId) return undefined;
  const latest = db.prepare<[string], { delegationId: string; state: string | null; output: string | null; error: string | null }>(`
    SELECT m.delegationId,m.jobState AS state,m.jobOutput AS output,m.jobError AS error
    FROM ${conversationTurnRelation(db, conversationJobPrefix(row.workerId))} m JOIN work_sessions s ON s.conversationId=m.conversationId
    WHERE s.workIdentity=? AND m.delegationId IS NOT NULL AND m.dispatchError IS NULL ORDER BY m.messageRow DESC LIMIT 1
  `).get(row.workIdentity);
  // A source-verification rejection changes the Chief's assessment of an
  // otherwise completed Worker turn. The original output must still match.
  const rejectedBySource = parent?.state === "failed" &&
    parent.error === "Source verification rejected the proposed corrections." &&
    latest?.state === "succeeded" && latest.error === null;
  if (!parent || latest?.delegationId !== row.parentId || (!rejectedBySource && latest.state !== parent.state) ||
      latest.output !== parent.output || (!rejectedBySource && latest.error !== parent.error) ||
      !["succeeded", "failed"].includes(latest.state ?? "")) {
    return "This outcome is no longer the latest completed Worker turn. Review the current Worker conversation.";
  }
}

export function assignmentWorkIdentity(db: Database.Database, originSessionId: string, workerId: string, task: string, id: string) {
  const prior = db.prepare<[string, string], Pick<Delegation, "task" | "workIdentity">>(
    `SELECT task,workIdentity FROM chief_delegations WHERE originSessionId=? AND workerId=? AND parentId IS NULL
     AND (workerConversationId IS NOT NULL OR state='pending') ORDER BY rowid DESC`,
  ).all(originSessionId, workerId);
  const [matching, ...ambiguous] = new Set(prior.filter(row => row.task === task ||
    relatedWorkTopic(row.task, task, row.workIdentity === prior[0]?.workIdentity)).map(row => row.workIdentity));
  return matching && !ambiguous.length ? matching : stableDelegationId([id, "work"]);
}

export function importOwnerInstructions(db: Database.Database, managerId = chief) {
  const transferred = new Map<string, Commitment>();
  const workers = db.prepare<[], { workerId: string }>("SELECT DISTINCT workerId FROM chief_delegations WHERE workerConversationId IS NOT NULL OR state='pending'").all();
  for (const { workerId } of workers) try {
    const responsibility = workerResponsibility(workerId);
    readDelegationAgent(workerId, worker => {
      if (!hasMessageColumn(worker, "parentDelegationId")) return;
      const messages = worker.prepare<[], {
        id: string; delegationId: string; parentDelegationId: string; text: string; conversationId: string;
        sessionId: string; workIdentity: string; createdAt: number;
      }>(`SELECT m.id,m.delegationId,m.parentDelegationId,m.text,m.conversationId,m.createdAt,s.id AS sessionId,s.workIdentity
        FROM chief_messages m JOIN work_sessions s ON s.conversationId=m.conversationId
        WHERE m.parentDelegationId IS NOT NULL AND m.sender IS NULL AND m.delegationId IS NOT NULL
        ORDER BY m.rowid`).all();
      for (const message of messages) {
        const id = ownerDelegationId(workerId, message.id);
        if (message.delegationId !== id || findDelegation(db, id)) continue;
        const local = findDelegation(db, message.parentDelegationId);
        const parent = local ?? transferred.get(message.parentDelegationId);
        if (!parent || parent.workerId !== workerId || parent.workIdentity !== message.workIdentity) continue;
        if (!local || !currentManagerTurn(db, managerId, parent.originJobId, responsibility)) {
          transferred.set(id, {
            id, task: message.text, parentId: parent.id, workerId, workerMessageId: message.id, workerJobId: `${workerChatJobPrefix}${message.id}`,
            workerConversationId: message.conversationId, workIdentity: message.workIdentity,
            originJobId: parent.originJobId, originConversationId: parent.originConversationId,
            resultMessageId: stableDelegationId([id, "result"]),
          });
          continue;
        }
        db.prepare(`INSERT OR IGNORE INTO chief_delegations
          (id,parentId,requestedBy,originConversationId,originJobId,originSessionId,workerId,workerName,task,workIdentity,
           workerMessageId,workerJobId,workerConversationId,workerSessionId,resultMessageId,state,createdAt,updatedAt)
          VALUES (?,?,'owner',?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)`).run(
          id, local.id, local.originConversationId, local.originJobId, local.originSessionId,
          workerId, local.workerName, message.text, local.workIdentity, message.id, `${workerChatJobPrefix}${message.id}`,
          message.conversationId, message.sessionId, stableDelegationId([id, "result"]), message.createdAt, Date.now());
      }
    });
  } catch { /* Missing Worker history is not evidence that an instruction was delivered. */ }
  return transferred.values();
}

export function originalAssignment(db: Database.Database, delegationId: string, managerId = chief) {
  return db.prepare<[string], { text: string; task: string }>(`WITH RECURSIVE ancestors(id,parentId,originJobId,task) AS (
    SELECT id,parentId,originJobId,task FROM chief_delegations WHERE id=?
    UNION ALL SELECT d.id,d.parentId,d.originJobId,d.task FROM chief_delegations d JOIN ancestors a ON a.parentId=d.id
  ) SELECT m.text,a.task FROM ancestors a JOIN ${conversationTurnRelation(db, conversationJobPrefix(managerId))} m ON a.originJobId=m.expectedJobId WHERE a.parentId IS NULL`)
    .get(delegationId);
}

export function delegatedWorkerTask(db: Database.Database, jobId: string) {
  if (!hasMessageColumn(db, "delegationId")) return undefined;
  const messageId = conversationMessageId(jobId);
  if (!jobId.startsWith(workerChatJobPrefix) || !messageId) return undefined;
  return db.prepare<[string], { text: string; teamRevision: number; sender: string | null; managerId: string | null; delegationId: string }>(`
    SELECT text,teamRevision,sender,managerId,delegationId FROM chief_messages WHERE id=? AND delegationId IS NOT NULL`)
    .get(messageId);
}

type OwnerTask = Pick<Message, "text" | "createdAt" | "sender" | "delegationId" | "originJobId" | "originConversationId">;

function taskFor(db: Database.Database, scope: FileWorkScope): OwnerTask | undefined {
  const stored = fileWorkScope(db, scope.jobId);
  const prefix = conversationJobPrefix(scope.agentId);
  if (!stored || stored.agentId !== scope.agentId || stored.conversationId !== scope.conversationId ||
    !scope.jobId.startsWith(prefix)) return;
  return db.prepare<[string, string], OwnerTask>(`SELECT text,createdAt,sender,delegationId,originJobId,originConversationId
    FROM chief_messages WHERE id=? AND conversationId=?`).get(scope.jobId.slice(prefix.length), scope.conversationId);
}

export function ownerTaskEvidence(db: Database.Database, scope: FileWorkScope) {
  if (!db.prepare("SELECT 1 FROM agent_jobs WHERE id=? AND state='running'").get(scope.jobId)) return;
  const task = taskFor(db, scope);
  if (!task) return;
  if (task.sender === null) return { tasks: [task.text], ownerTaskAt: task.createdAt };
  if (task.sender !== "Chief of Staff" || !task.delegationId || !task.originJobId || !task.originConversationId) return;
  const { delegationId, originJobId, originConversationId } = task;
  const current = workerResponsibility(scope.agentId);
  const { managerId } = current;
  return readDelegationAgent(managerId, db => {
    if (!currentManagerTurn(db, managerId, originJobId, current)) return;
    const origin = taskFor(db, { agentId: managerId, jobId: originJobId, conversationId: originConversationId });
    const authorized = db.prepare(`SELECT 1 FROM chief_delegations WHERE id=? AND originJobId=? AND workerId=? AND workerJobId=? AND task=?`)
      .get(delegationId, originJobId, scope.agentId, scope.jobId, task.text);
    if (authorized && origin?.sender === null && origin.delegationId === null) {
      return { tasks: [origin.text, task.text], ownerTaskAt: origin.createdAt };
    }
  });
}
