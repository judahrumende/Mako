import fs from "node:fs";
import Database from "better-sqlite3";
import { agentDirectory, stateFile } from "../local-config.js";
import { fileWorkScope, registerFileWork } from "../state/conversation-files.js";
import { ensureAgentSchema } from "../state/database.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { parseChiefModelSelection } from "../inference/chief-models.js";
import { chiefChatJobPrefix, workerChatJobPrefix, conversationJobKind, conversationJobPrefix, conversationMessageId, supervisedJobId, JobStore } from "../state/jobs.js";
import { conversationTurnRelation, undispatchedTurn, outstandingTurn } from "./conversation-turns.js";

export interface Conversation {
  id: string;
  title: string;
  updatedAt: number;
  archived: number;
}

export interface Message {
  id: string;
  conversationId: string;
  text: string;
  prompt: string;
  createdAt: number;
  dispatchError: string | null;
  modelSelection: string | null;
  requestRouting: string | null;
  delegationId: string | null;
  parentDelegationId: string | null;
  sender: string | null;
  originConversationId: string | null;
  originJobId: string | null;
}

export const unconfirmedConversationChange = "Could not confirm the conversation change. Check its saved state before retrying.";

export class ConversationInputError extends Error {
  constructor(message: string, readonly ownerMessage = message) { super(message); }
}
export class ConversationRejected extends ConversationInputError {}

export function ownerMessageReceipt(agentId: string, messageId: string) {
  const id = conversationIdentifier(messageId);
  const db = new Database(stateFile(agentDirectory(agentId)), { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => {
      const row = hasConversationMessages(db)
        ? db.prepare<[string], Message>("SELECT * FROM chief_messages WHERE id=?").get(id)
        : undefined;
      if (!row || row.sender != null) return { status: "absent" as const };
      const route: unknown = row.requestRouting == null ? { kind: "selected", conversationId: row.conversationId } : JSON.parse(row.requestRouting);
      const modelSelection = row.modelSelection == null ? null : parseChiefModelSelection(JSON.parse(row.modelSelection));
      if ((row.requestRouting != null && JSON.stringify(route) !== row.requestRouting) ||
          (row.modelSelection != null && JSON.stringify(modelSelection) !== row.modelSelection)) {
        throw new Error("Saved message routing unavailable.");
      }
      return {
        status: "accepted" as const, id, conversationId: row.conversationId, text: row.text,
        route, modelSelection,
        workMode: fileWorkScope(db, conversationJobId(agentId, id)) ? "files" : "text",
      };
    })();
  } finally {
    db.close();
  }
}

export function withConversationAgent<T>(agentId: string, action: (db: Database.Database) => T): T {
  const directory = agentDirectory(agentId);
  if (!fs.existsSync(stateFile(directory))) throw new ConversationRejected("Set up this agent first.");
  const db = new Database(stateFile(directory), { fileMustExist: true, timeout: 100 });
  try {
    db.pragma("foreign_keys = ON");
    ensureAgentSchema(db);
    return action(db);
  } finally {
    db.close();
  }
}

export function readConversationAgent<T>(agentId: string, action: (db: Database.Database) => T): T {
  return readAgentSnapshot(agentId, db => action(db));
}

export function conversationIdentifier(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new ConversationRejected("Invalid conversation or message ID.");
  }
  return value;
}

export function getConversation(db: Database.Database, id: string) {
  const conversation = db.prepare<[string], Conversation>("SELECT * FROM chief_conversations WHERE id=?").get(id);
  if (!conversation) throw new ConversationRejected("Conversation not found.");
  return conversation;
}

export function conversationJobId(agentId: string, messageId: string): string {
  return supervisedJobId(messageId, conversationJobKind(agentId));
}

export function hasConversationMessages(db: Database.Database): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_messages'").get());
}

const reviewJobPrefix = chiefChatJobPrefix + "review-";

export function messageForJob(db: Database.Database, jobId: string) {
  const messageId = conversationMessageId(jobId);
  if (jobId.startsWith(reviewJobPrefix) && db.prepare("SELECT 1 FROM sqlite_master WHERE name='cc_operations'").get()) {
    return db.prepare<[string, string], Pick<Message, "conversationId" | "text">>(`SELECT t.conversationId,json_extract(t.request,'$.text') AS text
      FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId WHERE o.id=? AND o.jobId=? AND o.type='business_review'`)
      .get(jobId.slice(reviewJobPrefix.length), jobId);
  }
  return messageId && hasConversationMessages(db)
    ? db.prepare<[string], Pick<Message, "conversationId" | "text">>("SELECT conversationId,text FROM chief_messages WHERE id=?").get(messageId)
    : undefined;
}

export function conversationJobTitleExpression(db: Database.Database): string {
  const review = db.prepare("SELECT 1 FROM sqlite_master WHERE name='cc_operations'").get()
    ? `CASE WHEN agent_jobs.id LIKE '${reviewJobPrefix}%' THEN
        (SELECT json_extract(t.request,'$.text') FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId
         WHERE o.id=substr(agent_jobs.id,${reviewJobPrefix.length + 1}) AND o.jobId=agent_jobs.id AND o.type='business_review') END,` : "";
  return hasConversationMessages(db)
    ? `COALESCE(${review}(SELECT text FROM chief_messages WHERE id=CASE
        WHEN agent_jobs.id LIKE '${chiefChatJobPrefix}%' THEN substr(agent_jobs.id,${chiefChatJobPrefix.length + 1})
        WHEN agent_jobs.id LIKE '${workerChatJobPrefix}%' THEN substr(agent_jobs.id,${workerChatJobPrefix.length + 1}) END),prompt)`
    : "prompt";
}

type UnlinkedMessage = Pick<Message, "id" | "conversationId" | "text" | "createdAt" | "dispatchError"> & { title: string };

export function unlinkedConversationMessages(db: Database.Database, agentId: string, options: {
  conversationId?: string; includeBlocked?: boolean; limit?: number;
} = {}) {
  if (!hasConversationMessages(db)) return [];
  return db.prepare<{ conversationId: string | null; includeBlocked: number; limit: number }, UnlinkedMessage>(`
    SELECT id,conversationId,text,substr(text,1,96) AS title,createdAt,dispatchError
    FROM ${conversationTurnRelation(db, conversationJobPrefix(agentId))}
    WHERE jobId IS NULL AND (@includeBlocked OR dispatchError IS NULL)
      AND (@conversationId IS NULL OR conversationId=@conversationId)
    ORDER BY createdAt LIMIT @limit
  `).all({
    conversationId: options.conversationId ?? null,
    includeBlocked: Number(options.includeBlocked ?? false), limit: options.limit ?? -1,
  });
}

export function countUndispatchedConversationMessages(db: Database.Database, agentId: string): number {
  if (!hasConversationMessages(db)) return 0;
  return db.prepare<[], { count: number }>(`
    SELECT COUNT(*) AS count FROM ${conversationTurnRelation(db, conversationJobPrefix(agentId))}
    WHERE ${undispatchedTurn}
  `).get()?.count ?? 0;
}

export function countOutstandingTurns(db: Database.Database, agentId: string, conversationId?: string) {
  const reviews = agentId === "chief-of-staff" && db.prepare("SELECT 1 FROM sqlite_master WHERE name='cc_operations'").get()
    ? db.prepare<[string | null], number>(`SELECT COUNT(*) FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId
      JOIN agent_jobs j ON j.id=o.jobId WHERE o.type='business_review' AND j.state IN ('queued','running')
      AND t.conversationId=coalesce(?,t.conversationId)`).pluck().get(conversationId ?? null) ?? 0 : 0;
  return reviews + (db.prepare<[string | null, string | null], { count: number }>(`
    SELECT COUNT(*) AS count FROM ${conversationTurnRelation(db, conversationJobPrefix(agentId))}
    WHERE ${outstandingTurn} AND (? IS NULL OR conversationId=?)
  `).get(conversationId ?? null, conversationId ?? null)?.count ?? 0);
}

type NewMessage = Pick<Message, "id" | "conversationId" | "text" | "prompt" | "createdAt"> &
  Partial<Omit<Message, "id" | "conversationId" | "text" | "prompt" | "createdAt" | "dispatchError">>;
type TurnAdmission = { kind: "linked"; workMode: "text" | "files" } | { kind: "blocked"; error: string };

export function persistConversationTurn(db: Database.Database, agentId: string, message: NewMessage, admission: TurnAdmission, title?: string) {
  if (!db.inTransaction) throw new Error("Conversation turn persistence requires an admission transaction.");
  const { id, conversationId, text, prompt, createdAt } = message;
  db.prepare(`INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,modelSelection,requestRouting,
    delegationId,parentDelegationId,sender,originConversationId,originJobId,dispatchError)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, conversationId, text, prompt, createdAt,
    message.modelSelection ?? null, message.requestRouting ?? null, message.delegationId ?? null,
    message.parentDelegationId ?? null, message.sender ?? null, message.originConversationId ?? null,
    message.originJobId ?? null, admission.kind === "blocked" ? admission.error : null);
  if (admission.kind === "linked") {
    const jobId = conversationJobId(agentId, id);
    new JobStore(db, false).enqueueOnce(jobId, prompt);
    if (admission.workMode === "files") registerFileWork(db, { agentId, conversationId, jobId });
  }
  db.prepare("UPDATE chief_conversations SET title=COALESCE(?,title),updatedAt=? WHERE id=?")
    .run(title ?? null, createdAt, conversationId);
}
