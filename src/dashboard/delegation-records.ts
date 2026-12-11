import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { agentDirectory, stateFile } from "../local-config.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { conversationJobPrefix } from "../state/jobs.js";
import { hasConversationMessages, type Message } from "./conversation-records.js";
import { relatedWorkTopic } from "./work-sessions.js";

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
  createdAt: number;
  updatedAt: number;
}

export type DelegationResult = Delegation & { state: "succeeded" | "failed" };

export function initializeDelegations(db: Database.Database) {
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
  if (workerId === chief) return undefined;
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
  if (scope.agentId !== chief || stored?.agentId !== chief || stored.conversationId !== scope.conversationId) {
    return { kind: "unavailable" };
  }
  const messageId = scope.jobId.replace(/^chief-chat-/, "");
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
    SELECT m.delegationId,j.state,j.output,j.error FROM chief_messages m JOIN work_sessions s ON s.conversationId=m.conversationId
    LEFT JOIN agent_jobs j ON j.id='worker-chat-'||m.id
    WHERE s.workIdentity=? AND m.delegationId IS NOT NULL AND m.dispatchError IS NULL ORDER BY m.rowid DESC LIMIT 1
  `).get(row.workIdentity);
  if (!parent || latest?.delegationId !== row.parentId || latest.state !== parent.state ||
      latest.output !== parent.output || latest.error !== parent.error || !["succeeded", "failed"].includes(latest.state ?? "")) {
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

export function importOwnerInstructions(db: Database.Database) {
  const workers = db.prepare<[], { workerId: string }>("SELECT DISTINCT workerId FROM chief_delegations WHERE workerConversationId IS NOT NULL OR state='pending'").all();
  for (const { workerId } of workers) try {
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
        const parent = findDelegation(db, message.parentDelegationId);
        if (!parent || parent.workerId !== workerId || parent.workIdentity !== message.workIdentity) continue;
        db.prepare(`INSERT OR IGNORE INTO chief_delegations
          (id,parentId,requestedBy,originConversationId,originJobId,originSessionId,workerId,workerName,task,workIdentity,
           workerMessageId,workerJobId,workerConversationId,workerSessionId,resultMessageId,state,createdAt,updatedAt)
          VALUES (?,?,'owner',?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)`).run(
          id, parent.id, parent.originConversationId, parent.originJobId, parent.originSessionId,
          workerId, parent.workerName, message.text, parent.workIdentity, message.id, `worker-chat-${message.id}`,
          message.conversationId, message.sessionId, stableDelegationId([id, "result"]), message.createdAt, Date.now());
      }
    });
  } catch { /* Missing Worker history is not evidence that an instruction was delivered. */ }
}

export function originalAssignment(db: Database.Database, delegationId: string) {
  return db.prepare<[string], { text: string; task: string }>(`WITH RECURSIVE ancestors(id,parentId,originJobId,task) AS (
    SELECT id,parentId,originJobId,task FROM chief_delegations WHERE id=?
    UNION ALL SELECT d.id,d.parentId,d.originJobId,d.task FROM chief_delegations d JOIN ancestors a ON a.parentId=d.id
  ) SELECT m.text,a.task FROM ancestors a JOIN chief_messages m ON a.originJobId='chief-chat-'||m.id WHERE a.parentId IS NULL`)
    .get(delegationId);
}

export function delegatedWorkerTask(db: Database.Database, jobId: string) {
  if (!hasMessageColumn(db, "delegationId")) return undefined;
  return db.prepare<[string], { text: string }>(`SELECT text FROM chief_messages WHERE id=? AND delegationId IS NOT NULL`)
    .get(jobId.replace(/^worker-chat-/, ""))?.text;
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
  return readDelegationAgent(chief, db => {
    const origin = taskFor(db, { agentId: chief, jobId: originJobId, conversationId: originConversationId });
    const authorized = db.prepare(`SELECT 1 FROM chief_delegations WHERE id=? AND originJobId=? AND workerId=? AND workerJobId=? AND task=?`)
      .get(delegationId, originJobId, scope.agentId, scope.jobId, task.text);
    if (authorized && origin?.sender === null && origin.delegationId === null) {
      return { tasks: [origin.text, task.text], ownerTaskAt: origin.createdAt };
    }
  });
}
