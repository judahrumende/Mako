import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import { projectOwnerDecisions, type OwnerDecision, type OwnerDecisionEvidence } from "../owner-decision-projection.js";
import type { FileWorkScope } from "./conversation-files.js";
import type { LocalMailDraft } from "./conversation-mail.js";

type Status = "pending" | "succeeded" | "blocked" | "failed";
type Receipt = { id: string; threadId: string };
type Intent = FileWorkScope & LocalMailDraft & {
  mailbox: string; threadId: string | null; messageId: string;
  status: "pending" | "succeeded" | "failed"; providerId: string | null; sentThreadId: string | null;
  detail: string; finishedAt: number | null;
};
type Attempt = FileWorkScope & {
  subagentId: string | null;
  id: number; mailbox: string | null; draftId: string | null; intentId: string | null;
  threadId: string | null; at: number; finishedAt: number | null; status: Status; detail: string;
};

const file = () => path.join(fleetDirectory(), "ordinary-mail.db");

function releaseUnusedClaims(db: Database.Database) {
  db.exec(`DELETE FROM ordinary_thread_claims AS c WHERE NOT EXISTS (
    SELECT 1 FROM ordinary_send_intents i WHERE i.mailbox=c.mailbox AND i.status<>'failed'
      AND (i.threadId=c.threadId OR i.sentThreadId=c.threadId)
  )`);
}

function initializeMail(db: Database.Database) {
  const initialized = db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='ordinary_send_active_reply'");
  if (initialized.get()) return;
  db.transaction(() => {
    if (initialized.get()) return;
    const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ordinary_send_intents'").get();
    if (legacy) db.exec(`
      ALTER TABLE ordinary_send_intents RENAME TO ordinary_send_intents_old;
      ALTER TABLE ordinary_send_attempts RENAME TO ordinary_send_attempts_old;
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ordinary_thread_claims (
        mailbox TEXT NOT NULL, threadId TEXT NOT NULL, agentId TEXT NOT NULL,
        PRIMARY KEY(mailbox,threadId)
      );
      CREATE TABLE ordinary_send_intents (
        id TEXT PRIMARY KEY, agentId TEXT NOT NULL, conversationId TEXT NOT NULL, jobId TEXT NOT NULL,
        mailbox TEXT NOT NULL, threadId TEXT, anchorId TEXT, messageId TEXT NOT NULL UNIQUE,
        recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
        workKey TEXT NOT NULL UNIQUE, replyKey TEXT NOT NULL, topicKey TEXT NOT NULL,
        at INTEGER NOT NULL, finishedAt INTEGER, status TEXT NOT NULL CHECK(status IN ('pending','succeeded','failed')),
        providerId TEXT, sentThreadId TEXT, detail TEXT NOT NULL,
        CHECK((status='succeeded')=(providerId IS NOT NULL AND sentThreadId IS NOT NULL))
      );
      CREATE TABLE ordinary_send_attempts (
        id INTEGER PRIMARY KEY, agentId TEXT NOT NULL, conversationId TEXT NOT NULL, jobId TEXT NOT NULL,
        mailbox TEXT, draftId TEXT, intentId TEXT REFERENCES ordinary_send_intents(id), threadId TEXT,
        at INTEGER NOT NULL, finishedAt INTEGER, status TEXT NOT NULL CHECK(status IN ('pending','succeeded','blocked','failed')),
        detail TEXT NOT NULL, subagentId TEXT
      );
    `);
    if (legacy) {
      const attributed = db.prepare("SELECT 1 FROM pragma_table_info('ordinary_send_attempts_old') WHERE name='subagentId'").get();
      db.exec(`
        INSERT INTO ordinary_send_intents SELECT * FROM ordinary_send_intents_old;
        INSERT INTO ordinary_send_attempts(id,agentId,conversationId,jobId,mailbox,draftId,intentId,threadId,at,finishedAt,status,detail,subagentId)
          SELECT id,agentId,conversationId,jobId,mailbox,draftId,intentId,threadId,at,finishedAt,status,detail,
            ${attributed ? "subagentId" : "NULL"} FROM ordinary_send_attempts_old;
        DROP TABLE ordinary_send_attempts_old;
        DROP TABLE ordinary_send_intents_old;
      `);
      releaseUnusedClaims(db);
    }
    db.exec(`
      CREATE UNIQUE INDEX ordinary_send_active_reply ON ordinary_send_intents(replyKey) WHERE status<>'failed';
      CREATE INDEX ordinary_send_work ON ordinary_send_attempts(agentId,jobId,id);
      CREATE INDEX ordinary_send_topic ON ordinary_send_intents(mailbox,topicKey);
    `);
  }).immediate();
}

function withMail<T>(action: (db: Database.Database) => T): T {
  fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(file(), fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
      throw new Error("Mail coordination storage must be private.");
    }
  } finally { fs.closeSync(fd); }
  const db = new Database(file());
  try {
    db.pragma("foreign_keys = ON");
    initializeMail(db);
    const attributed = db.prepare("SELECT 1 FROM pragma_table_info('ordinary_send_attempts') WHERE name='subagentId'");
    if (!attributed.get()) db.transaction(() => {
      if (!attributed.get()) {
        db.exec("ALTER TABLE ordinary_send_attempts ADD COLUMN subagentId TEXT");
      }
    }).immediate();
    return action(db);
  } finally { db.close(); }
}

export function beginOrdinarySend(scope: FileWorkScope, mailbox: string | null, draftId: string | null, subagentId?: string) {
  return withMail(db => db.prepare(`INSERT INTO ordinary_send_attempts
    (agentId,conversationId,jobId,subagentId,mailbox,draftId,at,status,detail) VALUES(?,?,?,?,?,?,?,'pending','Send outcome unconfirmed.')`)
    .run(scope.agentId, scope.conversationId, scope.jobId, subagentId ?? null, mailbox, draftId, Date.now()).lastInsertRowid);
}

export function finishOrdinaryAttempt(id: number | bigint, status: "blocked" | "failed", detail: string, threadId: string | null) {
  withMail(db => db.prepare(`UPDATE ordinary_send_attempts SET status=?,detail=?,finishedAt=?,threadId=?
    WHERE id=? AND intentId IS NULL`).run(status, detail, Date.now(), threadId, id));
  return { status, detail };
}

function find(db: Database.Database, id: string) {
  return db.prepare<[string], Intent>(`SELECT *,recipient AS "to" FROM ordinary_send_intents WHERE id=?`).get(id);
}

function associate(db: Database.Database, attempt: number | bigint, intent: Intent) {
  db.prepare("UPDATE ordinary_send_attempts SET intentId=?,threadId=? WHERE id=?")
    .run(intent.id, intent.threadId, attempt);
}

export function priorOrdinaryIntent(scope: FileWorkScope, mailbox: string, draftId: string, attempt: number | bigint) {
  return withMail(db => db.transaction(() => {
    const intent = find(db, draftId);
    if (intent?.agentId !== scope.agentId || intent.conversationId !== scope.conversationId || intent.mailbox !== mailbox) return;
    associate(db, attempt, intent);
    return intent;
  }).immediate());
}

const key = (values: (string | null)[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
export const ordinaryMessageId = (draftId: string) => `ordinary-${draftId}@archipelago.local`;

export class OrdinarySendBlocked extends Error {}

function claim(db: Database.Database, mailbox: string, threadId: string, agentId: string) {
  db.prepare("INSERT OR IGNORE INTO ordinary_thread_claims VALUES(?,?,?)").run(mailbox, threadId, agentId);
  return Boolean(db.prepare("SELECT 1 FROM ordinary_thread_claims WHERE mailbox=? AND threadId=? AND agentId=?")
    .get(mailbox, threadId, agentId));
}

export function reserveOrdinaryIntent(input: {
  scope: FileWorkScope; mailbox: string; draft: LocalMailDraft & { threadId: string | null; jobId: string };
  ownerTaskAt: number; anchor: string | null; priorMessageIds: string[]; attempt: number | bigint;
}) {
  const { scope, mailbox, draft, ownerTaskAt, anchor, priorMessageIds, attempt } = input;
  return withMail(db => db.transaction(() => {
    if (find(db, draft.id)) throw new OrdinarySendBlocked("This draft already has a recorded send intent. Check its outcome.");
    const threadId = draft.threadId;
    if (threadId) {
      // An interrupted new-thread send may have reached Gmail without returning its thread ID.
      const prior = db.prepare<{ mailbox: string; ids: string }, { agentId: string }>(`
        SELECT agentId FROM ordinary_send_intents WHERE mailbox=@mailbox
          AND messageId IN (SELECT value FROM json_each(@ids))
      `).all({ mailbox, ids: JSON.stringify(priorMessageIds) });
      if (prior.some(intent => !claim(db, mailbox, threadId, intent.agentId)) ||
          !claim(db, mailbox, threadId, scope.agentId)) {
        throw new OrdinarySendBlocked("This Gmail thread already has a responsible agent.");
      }
      if (db.prepare(`SELECT 1 FROM ordinary_send_intents WHERE mailbox=@mailbox AND status='pending'
        AND (threadId=@thread OR messageId IN (SELECT value FROM json_each(@ids)))`)
        .get({ mailbox, thread: threadId, ids: JSON.stringify(priorMessageIds) })) {
        throw new OrdinarySendBlocked("This thread has an unconfirmed send. Check its outcome before replying.");
      }
    }
    const workKey = key([scope.agentId, scope.jobId]);
    const topicKey = key([mailbox, draft.to, draft.subject.replace(/^(?:re:\s*)+/i, "").trim().toLowerCase()]);
    const replyKey = draft.threadId ? key([mailbox, draft.threadId, anchor])
      : topicKey;
    if (db.prepare(`SELECT 1 FROM ordinary_send_intents WHERE workKey=? OR (replyKey=? AND status<>'failed')`)
      .get(workKey, replyKey)) {
      throw new OrdinarySendBlocked("An ordinary send is already recorded for this work or message. Check its outcome before another email.");
    }
    if (!draft.threadId && db.prepare(`SELECT 1 FROM ordinary_send_intents WHERE mailbox=? AND status<>'failed' AND
      (topicKey=? OR (threadId IS NULL AND recipient=? AND status='pending'))`).get(mailbox, topicKey, draft.to)) {
      throw new OrdinarySendBlocked("An ordinary send is already recorded for this recipient and topic, or an earlier send remains unconfirmed. Check its outcome.");
    }
    if (db.prepare(`SELECT 1 FROM ordinary_send_intents
      WHERE status='failed' AND (replyKey=? OR (? IS NULL AND mailbox=? AND topicKey=?))
        AND (finishedAt IS NULL OR finishedAt>=? OR ?<>?)`)
      .get(replyKey, draft.threadId, mailbox, topicKey, ownerTaskAt, draft.jobId, scope.jobId)) {
      throw new OrdinarySendBlocked("A prior send was rejected. Start new owner-authorized work and prepare a new draft.");
    }
    const messageId = ordinaryMessageId(draft.id);
    db.prepare(`INSERT INTO ordinary_send_intents
      (id,agentId,conversationId,jobId,mailbox,threadId,anchorId,messageId,recipient,subject,body,workKey,replyKey,topicKey,at,status,detail)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending','Send intent recorded. Delivery unconfirmed; do not resend.')`)
      .run(draft.id, scope.agentId, scope.conversationId, scope.jobId, mailbox, draft.threadId, anchor, messageId,
        draft.to, draft.subject, draft.body, workKey, replyKey, topicKey, Date.now());
    const intent = find(db, draft.id);
    if (!intent) throw new Error("Send intent was not recorded.");
    associate(db, attempt, intent);
    return intent;
  }).immediate());
}

export function finishOrdinaryIntent(intent: Intent, outcome: Receipt | { failed: string }) {
  return withMail(db => db.transaction(() => {
    if ("failed" in outcome) {
      db.prepare(`UPDATE ordinary_send_intents SET status='failed',detail=?,finishedAt=? WHERE id=? AND status='pending'`)
        .run(outcome.failed, Date.now(), intent.id);
      releaseUnusedClaims(db);
    } else {
      if (intent.threadId && intent.threadId !== outcome.threadId) throw new Error("Unexpected Gmail thread.");
      const responsible = claim(db, intent.mailbox, outcome.threadId, intent.agentId);
      const detail = responsible ? "Gmail confirmed the exact sent message."
        : "Gmail confirmed the exact sent message. The returned thread already has a responsible agent; use owner review before replying.";
      db.prepare(`UPDATE ordinary_send_intents SET status='succeeded',providerId=?,sentThreadId=?,detail=?,finishedAt=?
        WHERE id=? AND status='pending'`).run(outcome.id, outcome.threadId, detail, Date.now(), intent.id);
    }
    return find(db, intent.id) ?? intent;
  }).immediate());
}

export function ordinaryIntentResult(intent: Intent) {
  return {
    status: intent.status === "succeeded" ? "sent" : intent.status === "pending" ? "unconfirmed" : "failed",
    draftId: intent.id, mailbox: intent.mailbox, messageId: intent.messageId, providerId: intent.providerId,
    threadId: intent.sentThreadId ?? intent.threadId, detail: intent.detail,
  };
}

export type OrdinaryMailOwnerDecision = OwnerDecision & {
  agentId: string;
  agentName: string;
  intentId: string;
  jobId: string;
  startedAt: number;
  attemptCount: number;
  lastAttemptAt: number;
};

export function ordinarySendOwnerDecisions(agentId: string, agentName: string, checkedAt = Date.now()): OrdinaryMailOwnerDecision[] {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(agentId) || !agentName.trim() ||
      !Number.isSafeInteger(checkedAt) || checkedAt < 0 || !fs.existsSync(file())) return [];
  const rows = withMail(db => db.prepare<[string], {
    intentId: string; jobId: string; startedAt: number; attemptCount: number; lastAttemptAt: number | null;
  }>(`SELECT i.id AS intentId,i.jobId,i.at AS startedAt,COUNT(a.id) AS attemptCount,MAX(a.at) AS lastAttemptAt
      FROM ordinary_send_intents i LEFT JOIN ordinary_send_attempts a ON a.intentId=i.id
      WHERE i.agentId=? AND i.status='pending'
      GROUP BY i.id,i.jobId,i.at ORDER BY i.at DESC,i.id`).all(agentId));
  const checked = new Map<string, Omit<OrdinaryMailOwnerDecision, keyof OwnerDecision | "agentId" | "agentName">>();
  const evidence: OwnerDecisionEvidence[] = rows.map(row => {
    const sourceId = `ordinary-mail:${agentId}:${row.intentId}`;
    checked.set(sourceId, {
      intentId: row.intentId, jobId: row.jobId, startedAt: row.startedAt,
      attemptCount: row.attemptCount, lastAttemptAt: row.lastAttemptAt ?? row.startedAt,
    });
    return {
      sourceId, cause: "ordinary-mail-unconfirmed", scope: JSON.stringify([agentId, row.intentId]), kind: "mail",
      verifiedAt: checkedAt,
      affected: [{ kind: "effect", id: row.intentId }, { kind: "job", id: row.jobId }],
      risk: "Do not resend while this exact send outcome is unknown.",
      authority: "Existing send intent is held for reconciliation only; no new send authority is granted.",
      reconciliation: row.attemptCount > 1
        ? `${row.attemptCount - 1} follow-up confirmation attempt(s) did not confirm a sent-message receipt.`
        : "No follow-up confirmation attempt is recorded after the original send.",
      evidenceNeeded: "Find a matching sent-message receipt for this exact send intent. If no receipt is found, keep it held and do not resend.",
      action: { label: "Review send Job", href: `/jobs/${encodeURIComponent(agentId)}/${encodeURIComponent(row.jobId)}` },
    };
  });
  return projectOwnerDecisions(evidence).flatMap(decision => {
    const detail = decision.sourceIds.map(sourceId => checked.get(sourceId)).find(Boolean);
    return detail ? [{ ...decision, ...detail, agentId, agentName }] : [];
  });
}

export function ordinarySendEvidence(agentId: string, jobIds?: readonly string[]) {
  if (!fs.existsSync(file())) return [];
  return withMail(db => db.prepare<{ agent: string; jobs: string | null }, Attempt>(
    `SELECT * FROM ordinary_send_attempts WHERE agentId=@agent AND
      (@jobs IS NULL OR jobId IN (SELECT value FROM json_each(@jobs))) ORDER BY id DESC`,
  ).all({ agent: agentId, jobs: jobIds === undefined ? null : JSON.stringify(jobIds) }).map(attempt => {
    const intent = attempt.intentId ? find(db, attempt.intentId) : undefined;
    return {
      ...attempt, id: `send-${attempt.id}`, operation: "gmail_send", label: "Send ordinary email", query: null,
      status: intent?.status ?? attempt.status, detail: intent?.detail ?? attempt.detail,
      threadId: intent?.sentThreadId ?? attempt.threadId, finishedAt: intent?.finishedAt ?? attempt.finishedAt,
      references: intent ? [intent.messageId, ...(intent.providerId ? [intent.providerId] : [])] : [],
      draft: intent ? { id: intent.id, to: intent.to, subject: intent.subject, body: intent.body } : null,
    };
  }));
}
