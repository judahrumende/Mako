import type Database from "better-sqlite3";
import type { FileWorkScope } from "./conversation-files.js";
import { ordinarySendEvidence } from "./ordinary-mail.js";

export const mailOperationLabels = {
  gmail_search: "Search Gmail",
  gmail_read_thread: "Read Gmail thread",
  gmail_prepare_draft: "Prepare local email draft",
};
export type MailOperation = keyof typeof mailOperationLabels;
type MailStatus = "pending" | "blocked" | "failed" | "succeeded";
export type LocalMailDraft = { id: string; to: string; subject: string; body: string };
type MailInput = {
  operation: MailOperation;
  mailbox: string | null;
  query: string | null;
  threadId: string | null;
};
type MailRow = FileWorkScope & MailInput & {
  subagentId: string | null;
  id: number; at: number; finishedAt: number | null; status: MailStatus; detail: string;
  referenceIds: string; draftId: string | null; recipient: string | null; subject: string | null; body: string | null;
};

export function initializeConversationMail(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_mail_operations (
      id INTEGER PRIMARY KEY,
      jobId TEXT NOT NULL REFERENCES conversation_file_work(jobId),
      operation TEXT NOT NULL CHECK(operation IN ('gmail_search','gmail_read_thread','gmail_prepare_draft')),
      mailbox TEXT, query TEXT, threadId TEXT,
      at INTEGER NOT NULL, finishedAt INTEGER,
      status TEXT NOT NULL CHECK(status IN ('pending','blocked','failed','succeeded')),
      detail TEXT NOT NULL, referenceIds TEXT NOT NULL DEFAULT '[]',
      draftId TEXT UNIQUE, recipient TEXT, subject TEXT, body TEXT, subagentId TEXT,
      CHECK((draftId IS NULL AND recipient IS NULL AND subject IS NULL AND body IS NULL) OR
        (operation='gmail_prepare_draft' AND status='succeeded' AND draftId IS NOT NULL AND
         recipient IS NOT NULL AND subject IS NOT NULL AND body IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS conversation_mail_job ON conversation_mail_operations(jobId,id);
  `);
  db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('conversation_mail_operations') WHERE name='subagentId'").get()) {
      db.exec("ALTER TABLE conversation_mail_operations ADD COLUMN subagentId TEXT");
    }
  }).immediate();
}

export function beginMailOperation(db: Database.Database, jobId: string, input: MailInput, subagentId?: string) {
  return db.prepare(`INSERT INTO conversation_mail_operations(jobId,subagentId,operation,mailbox,query,threadId,at,status,detail)
    VALUES(?,?,?,?,?,?,?, 'pending','Outcome not yet confirmed.')`).run(
    jobId, subagentId ?? null, input.operation, input.mailbox, input.query, input.threadId, Date.now(),
  ).lastInsertRowid;
}

type Outcome =
  | { status: "blocked" | "failed"; detail: string }
  | { status: "succeeded"; mailbox: string; detail: string; references: string[]; draft?: LocalMailDraft };

export function finishMailOperation(db: Database.Database, id: number | bigint, outcome: Outcome) {
  const result = db.prepare(`UPDATE conversation_mail_operations SET status=?,detail=?,finishedAt=?,
    mailbox=COALESCE(?,mailbox),referenceIds=?,draftId=?,recipient=?,subject=?,body=?
    WHERE id=? AND status='pending'`).run(
    outcome.status, outcome.detail, Date.now(),
    outcome.status === "succeeded" ? outcome.mailbox : null,
    JSON.stringify(outcome.status === "succeeded" ? outcome.references : []),
    outcome.status === "succeeded" ? outcome.draft?.id ?? null : null,
    outcome.status === "succeeded" ? outcome.draft?.to ?? null : null,
    outcome.status === "succeeded" ? outcome.draft?.subject ?? null : null,
    outcome.status === "succeeded" ? outcome.draft?.body ?? null : null, id,
  );
  if (result.changes !== 1) throw new Error("Mail operation is unavailable.");
}

export function hasReadThread(db: Database.Database, scope: FileWorkScope, mailbox: string, threadId: string) {
  return Boolean(db.prepare(`SELECT 1 FROM conversation_mail_operations o
    JOIN conversation_file_work w ON w.jobId=o.jobId
    WHERE w.agentId=? AND w.conversationId=? AND o.mailbox=? AND o.threadId=?
      AND o.operation='gmail_read_thread' AND o.status='succeeded' AND json_array_length(o.referenceIds)>0
    LIMIT 1`).get(scope.agentId, scope.conversationId, mailbox, threadId));
}

export function ownedMailDraft(db: Database.Database, scope: FileWorkScope, mailbox: string, draftId: string) {
  return db.prepare<{ agentId: string; conversationId: string; mailbox: string; draftId: string },
    LocalMailDraft & { jobId: string; threadId: string | null; anchor: string | null }>(`
    SELECT o.draftId AS id,o.recipient AS "to",o.subject,o.body,o.jobId,o.threadId,
      (SELECT json_extract(r.referenceIds,'$[#-1]') FROM conversation_mail_operations r
        WHERE r.jobId=o.jobId AND r.mailbox=o.mailbox AND r.threadId=o.threadId AND r.id<o.id
          AND r.operation='gmail_read_thread' AND r.status='succeeded' AND json_array_length(r.referenceIds)>0
        ORDER BY r.id DESC LIMIT 1) AS anchor
    FROM conversation_mail_operations o JOIN conversation_file_work w ON w.jobId=o.jobId
    WHERE w.agentId=@agentId AND w.conversationId=@conversationId AND o.mailbox=@mailbox AND o.draftId=@draftId
      AND o.operation='gmail_prepare_draft' AND o.status='succeeded'
  `).get({ agentId: scope.agentId, conversationId: scope.conversationId, mailbox, draftId });
}

export function lastReadMessage(db: Database.Database, scope: FileWorkScope, mailbox: string, threadId: string) {
  const row = db.prepare<[string, string, string], { messageId: string }>(`
    SELECT json_extract(referenceIds,'$[#-1]') AS messageId FROM conversation_mail_operations
    WHERE jobId=? AND mailbox=? AND threadId=? AND operation='gmail_read_thread' AND status='succeeded'
      AND json_array_length(referenceIds)>0 ORDER BY id DESC LIMIT 1
  `).get(scope.jobId, mailbox, threadId);
  return row?.messageId;
}

export function mailEvidence(db: Database.Database, agentId: string, jobIds?: readonly string[]) {
  const attributed = db.prepare("SELECT 1 FROM pragma_table_info('conversation_mail_operations') WHERE name='subagentId'").get();
  const local = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_mail_operations'").get()
    ? db.prepare<{ agent: string; jobs: string | null }, MailRow>(
      `SELECT w.agentId,w.conversationId,o.* ${attributed ? "" : ",NULL AS subagentId"} FROM conversation_mail_operations o
       JOIN conversation_file_work w ON w.jobId=o.jobId
       WHERE w.agentId=@agent AND (@jobs IS NULL OR o.jobId IN (SELECT value FROM json_each(@jobs)))
       ORDER BY o.id DESC`,
    ).all({ agent: agentId, jobs: jobIds === undefined ? null : JSON.stringify(jobIds) }).map(row => {
      const { draftId, recipient, subject, body, referenceIds, ...operation } = row;
      const references: unknown = JSON.parse(referenceIds);
      const draft = draftId !== null && recipient !== null && subject !== null && body !== null
        ? { id: draftId, to: recipient, subject, body } : null;
      const label = operation.operation === "gmail_prepare_draft" && operation.status === "succeeded"
        ? "Prepared local email draft" : mailOperationLabels[operation.operation];
      return { ...operation, label, references: Array.isArray(references) ? references.filter((id): id is string => typeof id === "string") : [], draft };
    }) : [];
  return [...local, ...ordinarySendEvidence(agentId, jobIds)].sort((a, b) => b.at - a.at);
}
