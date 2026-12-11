import fs from "node:fs";
import Database from "better-sqlite3";
import { agentDirectory, stateFile } from "../local-config.js";
import { initializeChiefActivity } from "../state/chief-activity.js";
import { fileWorkScope, initializeConversationFiles } from "../state/conversation-files.js";
import { parseChiefModelSelection } from "../inference/chief-models.js";
import { chiefChatJobPrefix, workerChatJobPrefix, conversationJobKind, conversationJobPrefix, conversationMessageId, supervisedJobId } from "../state/jobs.js";
import { initializeWorkSessions } from "./work-sessions.js";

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

export class ConversationRejected extends Error {}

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
    // Keep the historical table names so existing Chief records need no copy or identity migration.
    db.exec(`CREATE TABLE IF NOT EXISTS chief_conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, updatedAt INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS chief_messages (
      id TEXT PRIMARY KEY, conversationId TEXT NOT NULL REFERENCES chief_conversations(id),
      text TEXT NOT NULL, prompt TEXT NOT NULL, createdAt INTEGER NOT NULL, dispatchError TEXT, modelSelection TEXT
    );
    CREATE INDEX IF NOT EXISTS chief_messages_conversation ON chief_messages(conversationId,createdAt);`);
    for (const column of ["modelSelection", "requestRouting", "delegationId", "parentDelegationId", "sender", "originConversationId", "originJobId"]) {
      const hasColumn = () => db.prepare<[], { name: string }>("PRAGMA table_info(chief_messages)").all().some(row => row.name === column);
      if (!hasColumn()) db.transaction(() => {
        if (!hasColumn()) db.exec(`ALTER TABLE chief_messages ADD COLUMN ${column} TEXT`);
      }).immediate();
    }
    initializeChiefActivity(db);
    initializeConversationFiles(db);
    initializeWorkSessions(db);
    return action(db);
  } finally {
    db.close();
  }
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

export function messageForJob(db: Database.Database, jobId: string) {
  const messageId = conversationMessageId(jobId);
  return messageId && hasConversationMessages(db)
    ? db.prepare<[string], Pick<Message, "conversationId" | "text">>("SELECT conversationId,text FROM chief_messages WHERE id=?").get(messageId)
    : undefined;
}

export function conversationJobTitleExpression(db: Database.Database): string {
  return hasConversationMessages(db)
    ? `COALESCE((SELECT text FROM chief_messages WHERE id=CASE
        WHEN agent_jobs.id LIKE '${chiefChatJobPrefix}%' THEN substr(agent_jobs.id,${chiefChatJobPrefix.length + 1})
        WHEN agent_jobs.id LIKE '${workerChatJobPrefix}%' THEN substr(agent_jobs.id,${workerChatJobPrefix.length + 1}) END),prompt)`
    : "prompt";
}

type UnlinkedMessage = Pick<Message, "id" | "conversationId" | "text" | "createdAt" | "dispatchError"> & { title: string };

export function unlinkedConversationMessages(db: Database.Database, agentId: string, options: {
  conversationId?: string; includeBlocked?: boolean; limit?: number;
} = {}) {
  if (!hasConversationMessages(db)) return [];
  return db.prepare<{ prefix: string; conversationId: string | null; includeBlocked: number; limit: number }, UnlinkedMessage>(`
    SELECT m.id,m.conversationId,m.text,substr(m.text,1,96) AS title,m.createdAt,m.dispatchError
    FROM chief_messages m LEFT JOIN agent_jobs j ON j.id=@prefix||m.id
    WHERE j.id IS NULL AND (@includeBlocked OR m.dispatchError IS NULL)
      AND (@conversationId IS NULL OR m.conversationId=@conversationId)
    ORDER BY m.createdAt LIMIT @limit
  `).all({
    prefix: conversationJobPrefix(agentId), conversationId: options.conversationId ?? null,
    includeBlocked: Number(options.includeBlocked ?? false), limit: options.limit ?? -1,
  });
}

export function countUndispatchedConversationMessages(db: Database.Database, agentId: string): number {
  if (!hasConversationMessages(db)) return 0;
  return db.prepare<[string], { count: number }>(`
    SELECT COUNT(*) AS count FROM chief_messages m LEFT JOIN agent_jobs j ON j.id=?||m.id
    WHERE m.dispatchError IS NULL AND j.id IS NULL
  `).get(conversationJobPrefix(agentId))?.count ?? 0;
}
