import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { agentSchemaVersion, createDatabase, ensureAgentSchema } from "../state/database.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { JobStore } from "../state/jobs.js";
import { initializeAgentDomains } from "../state/agent-schema.js";
import { jobExecutionEvidence } from "../jobs/job-execution-evidence.js";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { agentDirectory } from "../fleet-paths.js";
import { workspaceAgentWork } from "../jobs/workspace-reads.js";
import { registerFileWork } from "../state/conversation-files.js";
import { readAgentSnapshot, upgradeExistingAgents } from "../state/agent-snapshot.js";

const futureSchemaVersion = SCHEMA_VERSION + 1;
const unsupportedSchemaError = () => new RegExp(`Unsupported agent schema version ${futureSchemaVersion}`);

it("installs every agent domain once and upgrades a version 11 subset without losing work", () => {
  const connection = createDatabase(":memory:");
  try {
    const db = connection.raw;
    const schema = () => db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
    const initial = schema();
    expect(agentSchemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(initial.map(row => row.name)).toEqual(expect.arrayContaining([
      "agent_jobs", "provider_usage", "chief_conversations", "work_sessions", "chief_delegations",
      "conversation_file_operations", "conversation_mail_operations", "conversation_subagents", "learned_workflows",
      "agent_capability_scopes", "agent_capability_outcomes", "business_work_helper_attempts",
    ]));
    initializeAgentDomains(db);
    expect(schema()).toEqual(initial);
    const id = new JobStore(db, false).enqueue("Keep my existing work.");
    db.exec(`DROP TABLE conversation_subagents; DROP TABLE chief_delegated_file_reads;
      DELETE FROM schema_version WHERE version>=12;`);
    expect(agentSchemaVersion(db)).toBe(11);
    ensureAgentSchema(db);
    expect(agentSchemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(schema()).toEqual(initial);
    expect(new JobStore(db, false).get(id)?.prompt).toBe("Keep my existing work.");
  } finally {
    connection.close();
  }
});

it.each([
  { version: 17, layout: "neither" },
  { version: 18, layout: "helpers" },
  { version: 18, layout: "capabilities" },
])("preserves queued work and $layout evidence across a v$version upgrade and restart", ({ version, layout }) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-agent-upgrade-"));
  const file = path.join(home, "state.sqlite");
  try {
    const fixture = createDatabase(file);
    let id: string;
    try {
      const db = fixture.raw;
      id = new JobStore(db, false).enqueue("Keep this queued Job.");
      db.prepare("DELETE FROM schema_version WHERE version > ?").run(version);
      if (layout === "helpers") {
        db.prepare(`INSERT INTO business_work_helper_attempts
          (helperId,businessId,workKey,claimant,generation,jobId,taskId,taskSha256,state,startedAt)
          VALUES ('helper','business','work','agent',1,?,'task','digest','running',100)`).run(id);
      } else {
        db.exec("DROP TABLE business_work_helper_attempts");
      }
      if (layout === "capabilities") {
        db.exec(`INSERT INTO agent_capability_scopes(scope_hash,scope_json,status,updated_at)
          VALUES ('scope','{}','suspended',100)`);
      } else {
        db.exec(`DROP TABLE agent_capability_run_cases;
          DROP TABLE agent_capability_assessment_runs;
          DROP TABLE agent_capability_failures;
          DROP TABLE agent_capability_events;
          DROP TABLE agent_capability_corpus_trust;
          DROP TABLE agent_capability_lifecycle;
          DROP TABLE agent_capability_outcomes;
          DROP TABLE agent_capability_results;
          DROP TABLE agent_capability_assessments;
          DROP TABLE agent_capability_cases;
          DROP TABLE agent_capability_scopes;
          ALTER TABLE agent_jobs DROP COLUMN execution_origin;
          ALTER TABLE agent_jobs DROP COLUMN capability_scope_json;`);
      }
      expect(agentSchemaVersion(db)).toBe(version);
    } finally {
      fixture.close();
    }
    for (let pass = 0; pass < 2; pass++) {
      const connection = createDatabase(file);
      try {
        const db = connection.raw;
        expect(agentSchemaVersion(db)).toBe(SCHEMA_VERSION);
        expect(new JobStore(db, false).get(id)?.prompt).toBe("Keep this queued Job.");
        expect(db.prepare("SELECT capability_scope_json, execution_origin FROM agent_jobs WHERE id=?").get(id))
          .toEqual({ capability_scope_json: null, execution_origin: null });
        expect(db.prepare("SELECT scope_hash,status FROM agent_capability_scopes").all())
          .toEqual(layout === "capabilities" ? [{ scope_hash: "scope", status: "suspended" }] : []);
        expect(db.prepare("SELECT jobId,state FROM business_work_helper_attempts").all())
          .toEqual(layout === "helpers" ? [{ jobId: id, state: "running" }] : []);
      } finally {
        connection.close();
      }
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("does not publish a successful version after an unexpected migration error", () => {
  const connection = createDatabase(":memory:");
  try {
    const db = connection.raw;
    db.exec(`DROP TABLE chief_messages;
      CREATE TABLE chief_messages (id TEXT PRIMARY KEY);
      DELETE FROM schema_version WHERE version>=12;`);
    const before = db.prepare("SELECT sql FROM sqlite_master ORDER BY name").all();
    expect(() => ensureAgentSchema(db)).toThrow();
    expect(agentSchemaVersion(db)).toBe(11);
    expect(db.prepare("SELECT sql FROM sqlite_master ORDER BY name").all()).toEqual(before);
  } finally {
    connection.close();
  }
});

it("preserves an existing database journal mode during startup schema checks", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-journal-mode-"));
  const file = path.join(home, "state.sqlite");
  try {
    createDatabase(file).close();
    const configured = new Database(file);
    configured.pragma("journal_mode = DELETE");
    configured.close();

    const reopened = createDatabase(file);
    try {
      expect((reopened.raw.pragma("journal_mode") as { journal_mode: string }[])[0].journal_mode).toBe("delete");
    } finally {
      reopened.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("refuses a future schema before writes and leaves the newer database intact", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-future-schema-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const agentId = "future-schema-agent";
  try {
    const directory = await createConfiguredAgent({ id: agentId, name: agentId, instructions: "Fixture", openRouterKey: "fixture" });
    const file = stateFile(directory);
    createDatabase(file).close();

    const fixture = new Database(file);
    fixture.pragma("journal_mode = DELETE");
    fixture.exec(`CREATE TABLE future_schema_marker (value TEXT NOT NULL); INSERT INTO future_schema_marker VALUES ('keep-v${futureSchemaVersion}'); INSERT INTO schema_version (version) VALUES (${futureSchemaVersion});`);
    const schemaBefore = fixture.prepare<[], { name: string; sql: string | null }>(
      "SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name",
    ).all();
    const journalModeBefore = (fixture.pragma("journal_mode") as { journal_mode: string }[])[0].journal_mode;
    fixture.close();
    const bytesBeforeOpen = fs.readFileSync(file);
    const sidecarsBeforeOpen = fs.readdirSync(home).filter(name => name.startsWith(path.basename(file) + "-"));

    expect(() => createDatabase(file)).toThrow(unsupportedSchemaError());
    expect(fs.readFileSync(file)).toEqual(bytesBeforeOpen);
    expect(fs.readdirSync(home).filter(name => name.startsWith(path.basename(file) + "-"))).toEqual(sidecarsBeforeOpen);

    const direct = new Database(file);
    try {
      const directSchemaBefore = direct.prepare<[], { name: string; sql: string | null }>(
        "SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name",
      ).all();
      expect(() => ensureAgentSchema(direct)).toThrow(unsupportedSchemaError());
      expect(direct.prepare("SELECT value FROM future_schema_marker").get()).toEqual({ value: `keep-v${futureSchemaVersion}` });
      expect(direct.prepare("SELECT MAX(version) AS version FROM schema_version").get()).toEqual({ version: futureSchemaVersion });
      expect(direct.prepare("SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name").all()).toEqual(directSchemaBefore);
    } finally {
      direct.close();
    }

    const snapshotRead = vi.fn(() => "should not run");
    expect(() => readAgentSnapshot(agentId, snapshotRead)).toThrow(unsupportedSchemaError());
    expect(snapshotRead).not.toHaveBeenCalled();
    expect(upgradeExistingAgents([agentId])).toEqual([agentId]);

    const verify = new Database(file, { readonly: true });
    try {
      expect(verify.prepare("SELECT value FROM future_schema_marker").get()).toEqual({ value: `keep-v${futureSchemaVersion}` });
      expect(verify.prepare("SELECT MAX(version) AS version FROM schema_version").get()).toEqual({ version: futureSchemaVersion });
      expect(verify.prepare("SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name").all()).toEqual(schemaBefore);
      expect((verify.pragma("journal_mode") as { journal_mode: string }[])[0].journal_mode).toBe(journalModeBefore);
    } finally {
      verify.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});

it("refuses a future WAL schema without changing its schema or journal mode", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-future-wal-schema-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const agentId = "future-wal-schema-agent";
  let pinnedReader: Database.Database | undefined;
  try {
    const directory = await createConfiguredAgent({ id: agentId, name: agentId, instructions: "Fixture", openRouterKey: "fixture" });
    const file = stateFile(directory);
    createDatabase(file).close();

    pinnedReader = new Database(file, { readonly: true, fileMustExist: true });
    pinnedReader.exec("BEGIN");
    expect(pinnedReader.prepare("SELECT MAX(version) AS version FROM schema_version").get()).toEqual({ version: SCHEMA_VERSION });
    const writer = new Database(file);
    try {
      writer.exec(`CREATE TABLE future_wal_marker (value TEXT NOT NULL); INSERT INTO future_wal_marker VALUES ('keep-v${futureSchemaVersion}'); INSERT INTO schema_version (version) VALUES (${futureSchemaVersion});`);
    } finally {
      writer.close();
    }

    const walPath = `${file}-wal`;
    expect(fs.existsSync(walPath)).toBe(true);
    const walBefore = fs.readFileSync(walPath);
    const walSidecarsBefore = fs.readdirSync(home).filter(name => name.startsWith(path.basename(file) + "-"));
    const schemaBefore = new Database(file, { readonly: true, fileMustExist: true });
    let before: Array<{ name: string; sql: string | null }>;
    try {
      before = schemaBefore.prepare<[], { name: string; sql: string | null }>(
        "SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name",
      ).all();
    } finally {
      schemaBefore.close();
    }

    expect(() => createDatabase(file)).toThrow(unsupportedSchemaError());

    const after = new Database(file, { readonly: true, fileMustExist: true });
    try {
      expect(after.prepare("SELECT value FROM future_wal_marker").get()).toEqual({ value: `keep-v${futureSchemaVersion}` });
      expect(after.prepare("SELECT MAX(version) AS version FROM schema_version").get()).toEqual({ version: futureSchemaVersion });
      expect(after.prepare<[], { name: string; sql: string | null }>(
        "SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name",
      ).all()).toEqual(before);
      expect((after.pragma("journal_mode") as { journal_mode: string }[])[0].journal_mode).toBe("wal");
      expect(fs.readFileSync(walPath)).toEqual(walBefore);
      expect(fs.readdirSync(home).filter(name => name.startsWith(path.basename(file) + "-"))).toEqual(walSidecarsBefore);
    } finally {
      after.close();
    }
  } finally {
    pinnedReader?.exec("ROLLBACK");
    pinnedReader?.close();
    fs.rmSync(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});

it("pins snapshot schema validation to the read transaction when a newer runtime commits", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-snapshot-schema-race-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const agentId = "snapshot-schema-race";
  try {
    const directory = await createConfiguredAgent({ id: agentId, name: agentId, instructions: "Fixture", openRouterKey: "fixture" });
    const file = stateFile(directory);
    createDatabase(file).close();

    const originalTransaction = Database.prototype.transaction;
    const transactionSpy = vi.spyOn(Database.prototype, "transaction");
    transactionSpy.mockImplementation(function (this: Database.Database, callback) {
      const run = originalTransaction.call(this, callback);
      return ((...args: unknown[]) => {
        const newer = new Database(file);
        try {
          newer.exec(`CREATE TABLE future_snapshot_marker (value TEXT NOT NULL); INSERT INTO future_snapshot_marker VALUES ('v${futureSchemaVersion}'); INSERT INTO schema_version (version) VALUES (${futureSchemaVersion});`);
        } finally {
          newer.close();
        }
        return run(...args as never[]);
      }) as typeof run;
    });

    const reader = vi.fn(() => "must not read a newer schema");
    try {
      expect(() => readAgentSnapshot(agentId, reader)).toThrow(unsupportedSchemaError());
      expect(reader).not.toHaveBeenCalled();
    } finally {
      transactionSpy.mockRestore();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});

it("does not invent historical execution evidence when migrating absent evidence tables", () => {
  const connection = createDatabase(":memory:");
  try {
    const db = connection.raw;
    const id = "worker-chat-old";
    new JobStore(db, false).enqueueOnce(id, "Earlier work", "Saved result");
    db.exec(`DROP TABLE job_evidence_gaps; DROP TABLE chief_activity; DROP TABLE job_transitions;
      DROP TABLE chief_response_draft; DELETE FROM schema_version WHERE version>=12;`);
    const read = (jobId: string) => {
      const job = new JobStore(db, false).get(jobId);
      if (!job) throw new Error("Job not found");
      return jobExecutionEvidence(db, "alpha").detail(job);
    };
    const before = read(id);
    expect(before.partialEvidence).toEqual(expect.arrayContaining(["activity", "transitions", "partialOutput"]));
    ensureAgentSchema(db);
    expect(read(id).partialEvidence).toEqual(expect.arrayContaining(before.partialEvidence));
    expect(read(id).hasCommittedOutput).toBe(true);
    const fresh = "worker-chat-new";
    new JobStore(db, false).enqueueOnce(fresh, "New work", "New result");
    expect(read(fresh).partialEvidence).toEqual([]);
  } finally {
    connection.close();
  }
});

it("retains scoped historical gaps in both the job and inspector after migration", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-schema-coverage-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Fixture", openRouterKey: "fixture" });
    const file = stateFile(agentDirectory("alpha"));
    const db = new Database(file);
    const jobId = "worker-chat-old";
    const conversationId = "historical-conversation";
    try {
      const jobs = new JobStore(db, false);
      jobs.enqueueOnce(jobId, "Earlier work", "Saved result");
      jobs.enqueueOnce("new-job", "Unrelated work", "Other result");
      db.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,?,?)").run(conversationId, "Old work", 1);
      registerFileWork(db, { jobId, agentId: "alpha", conversationId });
      db.exec(`DROP TABLE job_evidence_gaps; DROP TABLE conversation_file_operations;
        DROP TABLE conversation_mail_operations; DELETE FROM schema_version WHERE version>=12;`);
      const inspector = (id: string) => workspaceAgentWork("alpha", { kind: "job", id });
      expect(inspector(jobId).evidenceAvailability).toMatchObject({ files: "unavailable", mail: "unavailable" });
      ensureAgentSchema(db);
      expect(inspector(jobId).evidenceAvailability).toMatchObject({ files: "unavailable", mail: "unavailable" });
      expect(inspector("new-job").evidenceAvailability.files).toBe("available");
      const job = new JobStore(db, false).get(jobId);
      if (!job) throw new Error("Job not found.");
      expect(jobExecutionEvidence(db, "alpha").detail(job).evidenceAvailability).toMatchObject({ files: "unavailable", mail: "unavailable" });
    } finally { db.close(); }
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
