import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export function initializeConversations(db: Database.Database) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS chief_conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, updatedAt INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS chief_messages (
      id TEXT PRIMARY KEY, conversationId TEXT NOT NULL REFERENCES chief_conversations(id),
      text TEXT NOT NULL, prompt TEXT NOT NULL, createdAt INTEGER NOT NULL, dispatchError TEXT, modelSelection TEXT
    );
    CREATE INDEX IF NOT EXISTS chief_messages_conversation ON chief_messages(conversationId,createdAt);`);
    const columns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(chief_messages)").all().map(row => row.name));
    for (const column of ["modelSelection", "requestRouting", "delegationId", "parentDelegationId", "sender", "originConversationId", "originJobId"]) {
      if (!columns.has(column)) db.exec(`ALTER TABLE chief_messages ADD COLUMN ${column} TEXT`);
    }
  }).immediate();
}

export function initializeWorkSessions(db: Database.Database) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS work_sessions (
      id TEXT PRIMARY KEY,
      conversationId TEXT NOT NULL UNIQUE REFERENCES chief_conversations(id),
      workIdentity TEXT,
      relatedSessionId TEXT REFERENCES work_sessions(id),
      grouping TEXT NOT NULL CHECK(grouping IN ('owner-selected','new-work','inactivity','historical'))
    );`);
    const missing = db.prepare<[], { id: string }>(`SELECT c.id FROM chief_conversations c
      LEFT JOIN work_sessions s ON s.conversationId=c.id WHERE s.id IS NULL`).all();
    const insert = db.prepare("INSERT OR IGNORE INTO work_sessions(id,conversationId,grouping) VALUES (?,?, 'historical')");
    for (const row of missing) insert.run(randomUUID(), row.id);
  }).immediate();
}

export function initializeDelegations(db: Database.Database) {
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
    resolution TEXT, failureKind TEXT,
    UNIQUE(workerId,workerMessageId), UNIQUE(workerId,workerJobId)
  );`;
  db.transaction(() => {
    db.exec(create("chief_delegations"));
    const columns = db.prepare<[], { name: string }>("PRAGMA table_info(chief_delegations)").all();
    if (!columns.some(column => column.name === "parentId")) {
      const names = columns.map(column => column.name).join(",");
      db.exec(`${create("chief_delegations_next")}
        INSERT INTO chief_delegations_next (${names}) SELECT ${names} FROM chief_delegations;
        DROP TABLE chief_delegations;
        ALTER TABLE chief_delegations_next RENAME TO chief_delegations;`);
    } else {
      if (!columns.some(column => column.name === "resolution")) db.exec("ALTER TABLE chief_delegations ADD COLUMN resolution TEXT");
      if (!columns.some(column => column.name === "failureKind")) db.exec("ALTER TABLE chief_delegations ADD COLUMN failureKind TEXT");
    }
    db.exec(`CREATE INDEX IF NOT EXISTS chief_delegations_origin ON chief_delegations(originJobId,createdAt);
      CREATE UNIQUE INDEX IF NOT EXISTS chief_delegations_single_revision
        ON chief_delegations(parentId) WHERE requestedBy='chief' AND parentId IS NOT NULL;`);
  }).immediate();
}

/** Local answers have no dispatchable message, prompt or Job. */
export function initializeCommandHistory(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cc_turns (
      id TEXT PRIMARY KEY, conversationId TEXT NOT NULL REFERENCES chief_conversations(id),
      request TEXT NOT NULL, kind TEXT NOT NULL, createdAt INTEGER NOT NULL, answer TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cc_turn_history ON cc_turns(conversationId,createdAt);
    CREATE TABLE IF NOT EXISTS cc_operations (
      id TEXT PRIMARY KEY, turnId TEXT NOT NULL REFERENCES cc_turns(id), ordinal INTEGER NOT NULL,
      type TEXT NOT NULL, canonicalArgs TEXT NOT NULL, dependsOn TEXT NOT NULL DEFAULT '[]',
      state TEXT NOT NULL, revision INTEGER NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
      decisionKey TEXT, proposalId TEXT, jobId TEXT, receiptRef TEXT, reason TEXT, UNIQUE(turnId,ordinal)
    );
    CREATE TABLE IF NOT EXISTS cc_events (
      eventId TEXT PRIMARY KEY, operationId TEXT NOT NULL REFERENCES cc_operations(id),
      sequence INTEGER NOT NULL, type TEXT NOT NULL, actorRef TEXT NOT NULL, at INTEGER NOT NULL,
      revision INTEGER NOT NULL, payload TEXT NOT NULL, sourceEventId TEXT,
      UNIQUE(operationId,sequence), UNIQUE(operationId,sourceEventId)
    );
  `);
}
