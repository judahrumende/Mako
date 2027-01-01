/**
 * Automaton Database
 *
 * SQLite-backed persistent state for the automaton.
 * Uses better-sqlite3 for synchronous, single-process access.
 */

import Database from "better-sqlite3";
import type BetterSqlite3 from "better-sqlite3";
import fs from "fs";
import path from "path";

import type { AutomatonDatabase } from "./database-contract.js";
import {
  SCHEMA_VERSION,
  CREATE_TABLES,
  MIGRATION_V2,
  MIGRATION_V3,
  MIGRATION_V4,
  MIGRATION_V4_ALTER,
  MIGRATION_V4_ALTER2,
  MIGRATION_V4_ALTER_INBOX_STATUS,
  MIGRATION_V4_ALTER_INBOX_RETRY,
  MIGRATION_V4_ALTER_INBOX_MAX_RETRIES,
  MIGRATION_V5,
  MIGRATION_V6,
  MIGRATION_V7,
  MIGRATION_V8,
  MIGRATION_V9,
  MIGRATION_V9_ALTER_CHILDREN_ROLE,
  MIGRATION_V10,
  MIGRATION_V11,
  MIGRATION_V14,
  MIGRATION_V15,
  MIGRATION_V16,
} from "./schema.js";
import { initializeRoleLearning } from "../skills/role-learning.js";
import { initializeCommandHistory } from "./conversation-schema.js";
import { initializeAgentDomains } from "./agent-schema.js";
import { migrateAgentCapabilitySchema } from "../commerce/agent-capabilities.js";
import { agentRecords } from "./agent-records.js";
import { turnRecords } from "./turn-records.js";
import { installedResources } from "./installed-resources.js";
import { financialRecords } from "./financial-records.js";
import { heartbeatRecords } from "./heartbeat-records.js";
import { inboxRecords } from "./inbox-records.js";
import { fleetHistory } from "./fleet-history.js";
import { initializeBusinessWorkHelpers } from "./business-work-helpers.js";

type DatabaseType = BetterSqlite3.Database;

export function createDatabase(dbPath: string): AutomatonDatabase {
  // Ensure directory exists
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const databaseExisted = dbPath !== ":memory:" && fs.existsSync(dbPath);
  if (databaseExisted) {
    // Reject a stable future-schema file through a readonly handle, before a
    // writable SQLite open can perform any optional journal maintenance.
    const preflight = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      assertSupportedAgentSchemaVersion(preflight);
    } finally {
      preflight.close();
    }
  }
  const db = new Database(dbPath);

  try {
    // Refuse databases written by a newer runtime before changing any SQLite
    // settings or allowing older code to operate on unknown schema state.
    assertSupportedAgentSchemaVersion(db);
    // Keep the persisted journal mode for an existing database. Changing it
    // here races a newer runtime that may commit a future schema after the
    // version check above but before this pragma. New databases can still
    // start in WAL mode; existing databases retain their current mode.
    if (!databaseExisted) db.pragma("journal_mode = WAL");
    db.pragma("wal_autocheckpoint = 1000");
    db.pragma("foreign_keys = ON");
    const integrity = db.pragma("integrity_check") as { integrity_check: string }[];
    if (integrity[0]?.integrity_check !== "ok") {
      throw new Error(`Database integrity check failed: ${JSON.stringify(integrity)}`);
    }
    ensureAgentSchema(db);
    // A newer runtime can finish an upgrade while this runtime is opening the
    // connection. Recheck before handing a possibly stale-schema handle out.
    assertSupportedAgentSchemaVersion(db);
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    ...agentRecords(db),
    ...turnRecords(db),
    ...installedResources(db),
    ...financialRecords(db),
    ...heartbeatRecords(db),
    ...inboxRecords(db),
    ...fleetHistory(db),
    runTransaction: fn => withTransaction(db, fn),
    close: () => db.close(),
    raw: db,
  };
}

export function agentSchemaVersion(db: DatabaseType): number {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version'").get()) return 0;
  return db.prepare<[], { version: number | null }>("SELECT MAX(version) AS version FROM schema_version").get()?.version ?? 0;
}

/** Fail closed when a database was written by a runtime newer than this one. */
export function assertSupportedAgentSchemaVersion(db: DatabaseType): void {
  const version = agentSchemaVersion(db);
  if (version > SCHEMA_VERSION) {
    throw new Error(`Unsupported agent schema version ${version}; this runtime supports up to ${SCHEMA_VERSION}. Refusing to open or migrate this database.`);
  }
}

export function ensureAgentSchema(db: DatabaseType): void {
  assertSupportedAgentSchemaVersion(db);
  if (agentSchemaVersion(db) === SCHEMA_VERSION) return;
  db.transaction(() => {
    assertSupportedAgentSchemaVersion(db);
    if (agentSchemaVersion(db) === SCHEMA_VERSION) return;
    db.exec(CREATE_TABLES);
    applyMigrations(db);
  }).immediate();
}

function applyMigrations(db: DatabaseType): void {
  const currentVersion = agentSchemaVersion(db);

  function addColumn(table: string, column: string, sql: string) {
    if (!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=?").get(table, column)) db.exec(sql);
  }
  function legacyColumns() {
    addColumn("inbox_messages", "to_address", MIGRATION_V4_ALTER);
    addColumn("inbox_messages", "raw_content", MIGRATION_V4_ALTER2);
    addColumn("inbox_messages", "status", MIGRATION_V4_ALTER_INBOX_STATUS);
    addColumn("inbox_messages", "retry_count", MIGRATION_V4_ALTER_INBOX_RETRY);
    addColumn("inbox_messages", "max_retries", MIGRATION_V4_ALTER_INBOX_MAX_RETRIES);
  }

  const migrations: { version: number; apply: () => void }[] = [
    {
      version: 2,
      apply: () => db.exec(MIGRATION_V2),
    },
    {
      version: 3,
      apply: () => db.exec(MIGRATION_V3),
    },
    {
      version: 4,
      apply: () => {
        db.exec(MIGRATION_V4);
        legacyColumns();
      },
    },
    {
      version: 5,
      apply: () => db.exec(MIGRATION_V5),
    },
    {
      version: 6,
      apply: () => db.exec(MIGRATION_V6),
    },
    {
      version: 7,
      apply: () => db.exec(MIGRATION_V7),
    },
    {
      version: 8,
      apply: () => db.exec(MIGRATION_V8),
    },
    {
      version: 9,
      apply: () => {
        db.exec(MIGRATION_V9);
        addColumn("children", "role", MIGRATION_V9_ALTER_CHILDREN_ROLE);
      },
    },
    {
      version: 10,
      apply: () => db.exec(MIGRATION_V10),
    },
    {
      version: 11,
      apply: () => {
        addColumn("children", "chain_type", MIGRATION_V11);
      },
    },
    {
      version: 12,
      apply: () => {
        legacyColumns();
        addColumn("children", "role", MIGRATION_V9_ALTER_CHILDREN_ROLE);
        addColumn("children", "chain_type", MIGRATION_V11);
        initializeAgentDomains(db);
      },
    },
    {
      version: 13,
      apply: () => initializeRoleLearning(db),
    },
    { version: 14, apply: () => db.exec(MIGRATION_V14) },
    { version: 15, apply: () => db.exec(MIGRATION_V15) },
    { version: 16, apply: () => db.exec(MIGRATION_V16) },
    {
      version: 17,
      apply: () => {
        // Early Command Centre stores used v14 for commands instead of attachments.
        // They may already have passed through the v15 and v16 migrations.
        if (currentVersion >= 14) db.exec(MIGRATION_V14);
        initializeCommandHistory(db);
      },
    },
    { version: 18, apply: () => migrateAgentCapabilitySchema(db) },
    {
      version: 19,
      apply: () => {
        // Version 18 shipped on separate branches with either capabilities or helper attempts.
        migrateAgentCapabilitySchema(db);
        addColumn("agent_jobs", "execution_origin", "ALTER TABLE agent_jobs ADD COLUMN execution_origin TEXT");
        initializeBusinessWorkHelpers(db);
      },
    },
  ];

  for (const m of migrations) {
    if (currentVersion < m.version) {
      db.transaction(() => {
        if (db.prepare("SELECT 1 FROM schema_version WHERE version=?").get(m.version)) return;
        m.apply();
        db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(m.version);
      }).immediate();
    }
  }
}

// ─── Exported Helpers ───────────────────────────────────────────

export function withTransaction<T>(db: DatabaseType, fn: () => T): T {
  const transaction = db.transaction(() => fn());
  return transaction();
}

export function checkpointWAL(db: DatabaseType): void {
  db.pragma("wal_checkpoint(TRUNCATE)");
}

export { pruneStaleKV } from "./agent-records.js";
export {
  insertPolicyDecision,
  getPolicyDecisions,
  insertSpendRecord,
  getSpendByWindow,
  pruneSpendRecords,
  onchainTxInsert,
  onchainTxGetByHash,
  onchainTxGetAll,
  onchainTxUpdateStatus,
} from "./financial-records.js";
export type { PolicyDecisionRow, SpendTrackingRow } from "./financial-records.js";
export {
  insertGoal,
  getGoalById,
  updateGoalStatus,
  getActiveGoals,
  insertTask,
  getTaskById,
  updateTaskStatus,
  getReadyTasks,
  getTasksByGoal,
} from "./goal-records.js";
export type { GoalStatus, TaskGraphStatus, GoalRow, TaskGraphRow } from "./goal-records.js";
export { insertEvent, getRecentEvents, getEventsByGoal, getEventsByType } from "./event-records.js";
export type { EventStreamRow } from "./event-records.js";
export {
  insertKnowledge,
  getKnowledgeByCategory,
  searchKnowledge,
  updateKnowledge,
  deleteKnowledge,
} from "./knowledge-records.js";
export type { KnowledgeStoreRow } from "./knowledge-records.js";
export {
  getHeartbeatSchedule,
  getHeartbeatTask,
  updateHeartbeatSchedule,
  upsertHeartbeatSchedule,
  insertHeartbeatHistory,
  getHeartbeatHistory,
  acquireTaskLease,
  releaseTaskLease,
  clearExpiredLeases,
  insertWakeEvent,
  consumeNextWakeEvent,
  getUnconsumedWakeEvents,
  insertDedupKey,
  pruneExpiredDedupKeys,
  isDeduplicated,
} from "./heartbeat-records.js";
export {
  claimInboxMessages,
  markInboxProcessed,
  markInboxFailed,
  resetInboxToReceived,
  getUnprocessedInboxCount,
} from "./inbox-records.js";
export type { InboxMessageRow } from "./inbox-records.js";
export {
  lifecycleInsertEvent,
  lifecycleGetEvents,
  lifecycleGetLatestState,
  getChildrenByStatus,
  updateChildStatus,
  deleteChild,
  agentCacheUpsert,
  agentCacheGet,
  agentCacheGetValid,
  agentCachePrune,
} from "./fleet-history.js";
export {
  insertSoulHistory,
  getSoulHistory,
  getSoulVersion,
  getCurrentSoulVersion,
  getLatestSoulHistory,
} from "./soul-history.js";
export {
  inferenceInsertCost,
  inferenceGetSessionCosts,
  inferenceGetDailyCost,
  inferenceGetHourlyCost,
  inferenceGetModelCosts,
  inferencePruneCosts,
  modelRegistryUpsert,
  modelRegistryGet,
  modelRegistryGetAll,
  modelRegistryGetAvailable,
  modelRegistrySetEnabled,
} from "./inference-records.js";
export { metricsInsertSnapshot, metricsGetSnapshots, metricsGetLatest, metricsPruneOld } from "./metric-records.js";
export { sessionSummaryInsert, sessionSummaryGet, sessionSummaryGetRecent } from "../memory/session-summary.js";
export { wmInsert, wmGetBySession, wmUpdate, wmDelete, wmPrune, wmClearExpired } from "../memory/working.js";
export {
  episodicInsert,
  episodicGetRecent,
  episodicSearch,
  episodicMarkAccessed,
  episodicPrune,
} from "../memory/episodic.js";
export {
  semanticUpsert,
  semanticGet,
  semanticSearch,
  semanticGetByCategory,
  semanticDelete,
  semanticPrune,
} from "../memory/semantic.js";
export {
  proceduralUpsert,
  proceduralGet,
  proceduralRecordOutcome,
  proceduralSearch,
  proceduralDelete,
} from "../memory/procedural.js";
export {
  relationshipUpsert,
  relationshipGet,
  relationshipRecordInteraction,
  relationshipUpdateTrust,
  relationshipGetTrusted,
  relationshipDelete,
} from "../memory/relationship.js";
