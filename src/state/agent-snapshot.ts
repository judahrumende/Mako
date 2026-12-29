import Database from "better-sqlite3";
import { agentDirectory, agentIds } from "../fleet-paths.js";
import { loadAgent, stateFile, type LoadedAgentConfig } from "../local-config.js";
import { agentSchemaVersion, assertSupportedAgentSchemaVersion, createDatabase } from "./database.js";
import { SCHEMA_VERSION } from "./schema.js";

export function readAgentSnapshot<T>(id: string, read: (db: Database.Database, config: LoadedAgentConfig, directory: string) => T): T {
  const directory = agentDirectory(id);
  const config = loadAgent(directory);
  const db = new Database(stateFile(directory), { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => {
      // Make the schema check the first read in this snapshot. Otherwise a
      // newer runtime can commit a schema upgrade after the check but before
      // this read transaction begins.
      assertSupportedAgentSchemaVersion(db);
      return read(db, config, directory);
    })();
  } finally {
    db.close();
  }
}

export function upgradeExistingAgents(ids = agentIds()) {
  const unavailable: string[] = [];
  for (const id of ids) {
    try {
      const version = readAgentSnapshot(id, db => agentSchemaVersion(db));
      if (version === SCHEMA_VERSION) continue;
      createDatabase(stateFile(agentDirectory(id))).close();
    } catch { unavailable.push(id); }
  }
  return unavailable;
}
