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
} from "./schema.js";
import { initializeAgentDomains } from "./agent-schema.js";
import { agentRecords } from "./agent-records.js";
import { turnRecords } from "./turn-records.js";
import { installedResources } from "./installed-resources.js";
import { financialRecords } from "./financial-records.js";
import { heartbeatRecords } from "./heartbeat-records.js";
import { inboxRecords } from "./inbox-records.js";
import { fleetHistory } from "./fleet-history.js";

type DatabaseType = BetterSqlite3.Database;

export function createDatabase(dbPath: string): AutomatonDatabase {
  // Ensure directory exists
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const db = new Database(dbPath);

  try {
    db.pragma("journal_mode = WAL");
    db.pragma("wal_autocheckpoint = 1000");
    db.pragma("foreign_keys = ON");
    const integrity = db.pragma("integrity_check") as { integrity_check: string }[];
    if (integrity[0]?.integrity_check !== "ok") {
      throw new Error(`Database integrity check failed: ${JSON.stringify(integrity)}`);
    }
    ensureAgentSchema(db);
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

export function ensureAgentSchema(db: DatabaseType): void {
  if (agentSchemaVersion(db) >= SCHEMA_VERSION) return;
  db.transaction(() => {
    if (agentSchemaVersion(db) >= SCHEMA_VERSION) return;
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

  function teamColumns() {
    addColumn("chief_messages", "teamRevision",
      "ALTER TABLE chief_messages ADD COLUMN teamRevision INTEGER NOT NULL DEFAULT 0");
    addColumn("chief_messages", "managerId", "ALTER TABLE chief_messages ADD COLUMN managerId TEXT");
  }

  function reconciliationColumns() {
    addColumn("usage_reconciliations", "estimated_nanos", "ALTER TABLE usage_reconciliations ADD COLUMN estimated_nanos INTEGER");
    addColumn("usage_reconciliations", "credit_nanos", "ALTER TABLE usage_reconciliations ADD COLUMN credit_nanos INTEGER NOT NULL DEFAULT 0");
  }

  function installObjectives() {
    // Earlier v14 layouts without billing could skip the reconciliation migration.
    if (currentVersion >= 14) reconciliationColumns();
    db.exec(`CREATE TABLE IF NOT EXISTS commercial_objectives (
      id TEXT PRIMARY KEY,
      evidenceJobId TEXT NOT NULL REFERENCES agent_jobs(id),
      expectedOutcome TEXT NOT NULL,
      priority INTEGER NOT NULL,
      deadline INTEGER NOT NULL,
      maxCostUsdNanos INTEGER NOT NULL CHECK(maxCostUsdNanos >= 0),
      nextAction TEXT NOT NULL,
      stopCondition TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','stopped')),
      jobId TEXT UNIQUE REFERENCES agent_jobs(id)
    ) STRICT`);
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
      apply: teamColumns,
    },
    {
      version: 14,
      apply: reconciliationColumns,
    },
    {
      version: 15,
      apply: () => {
        // The pre-merge billing schema used versions 13 and 14 without Team metadata.
        if (currentVersion === 13 || currentVersion === 14) teamColumns();
        addColumn("provider_usage", "billing_account", "ALTER TABLE provider_usage ADD COLUMN billing_account TEXT");
      },
    },
    {
      version: 16,
      apply: installObjectives,
    },
    {
      version: 17,
      apply: () => {
        // The supervision branch also published v16 without objectives.
        if (currentVersion === 16) installObjectives();
        db.exec(`CREATE TABLE IF NOT EXISTS delegation_observations (
          delegationId TEXT PRIMARY KEY REFERENCES chief_delegations(id),
          role TEXT, workload TEXT, allowanceMs INTEGER,
          workerEventAt INTEGER, workerAttempts INTEGER, workerThrottleAt INTEGER
        )`);
      },
    },
    {
      version: 18,
      apply: () => {
        db.exec(`CREATE TABLE IF NOT EXISTS delegation_quality_checks (
          delegationId TEXT PRIMARY KEY REFERENCES chief_delegations(id), checks TEXT NOT NULL
        )`);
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
