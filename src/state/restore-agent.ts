import type Database from "better-sqlite3";
import { basename } from "node:path";
import { loadAgent } from "../local-config.js";
import { agentRecords } from "./agent-records.js";
import { agentSchemaVersion } from "./database.js";
import { SCHEMA_VERSION } from "./schema.js";

export function verifyRestoredAgent(directory: string, db: Database.Database) {
  if (agentSchemaVersion(db) !== SCHEMA_VERSION) {
    throw new Error("Incompatible agent schema. Restore with the matching Archipelago release.");
  }
  if (agentRecords(db).getIdentity("archipelago_id") !== basename(directory)) {
    throw new Error("The saved agent identity does not match its directory.");
  }
  try {
    loadAgent(directory);
  } catch {
    throw new Error("Incompatible agent profile. Use a backup with a valid agent configuration.");
  }
}
