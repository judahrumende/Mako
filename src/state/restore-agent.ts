import Database from "better-sqlite3";
import { basename } from "node:path";
import { loadAgent } from "../local-config.js";
import { agentRecords } from "./agent-records.js";
import { agentSchemaVersion, ensureAgentSchema } from "./database.js";
import { JobStore } from "./jobs.js";
import { SCHEMA_VERSION } from "./schema.js";

function agentColumns(db: Database.Database) {
  return new Set(db.prepare<[], string>(`
    SELECT json_array(t.name, c.name, c.type, c.pk) AS columnId
    FROM sqlite_schema t JOIN pragma_table_info(t.name) c
    WHERE t.type='table' AND t.name NOT LIKE 'sqlite_%'
  `).pluck().all());
}

function requiredAgentColumns() {
  const db = new Database(":memory:");
  try {
    ensureAgentSchema(db);
    return agentColumns(db);
  } finally {
    db.close();
  }
}

const required = requiredAgentColumns();

export function verifyRestoredAgent(directory: string, db: Database.Database) {
  const actual = agentColumns(db);
  if (agentSchemaVersion(db) !== SCHEMA_VERSION || [...required].some(column => !actual.has(column))) {
    throw new Error("Incompatible agent schema. Restore with the matching Archipelago release.");
  }
  new JobStore(db, false).schedules();
  if (agentRecords(db).getIdentity("archipelago_id") !== basename(directory)) {
    throw new Error("The saved agent identity does not match its directory.");
  }
  try {
    loadAgent(directory);
  } catch {
    throw new Error("Incompatible agent profile. Use a backup with a valid agent configuration.");
  }
}
