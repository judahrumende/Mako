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

it("refuses a future schema before writes and leaves the v18 database intact", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-future-schema-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const agentId = "future-schema-agent";
  try {
    const directory = await createConfiguredAgent({ id: agentId, name: agentId, instructions: "Fixture", openRouterKey: "fixture" });
    const file = stateFile(directory);
    createDatabase(file).close();

    const fixture = new Database(file);
    fixture.pragma("journal_mode = DELETE");
    fixture.exec("CREATE TABLE future_schema_marker (value TEXT NOT NULL); INSERT INTO future_schema_marker VALUES ('keep-v18'); INSERT INTO schema_version (version) VALUES (18);");
    const schemaBefore = fixture.prepare<[], { name: string; sql: string | null }>(
      "SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name",
    ).all();
    const journalModeBefore = (fixture.pragma("journal_mode") as { journal_mode: string }[])[0].journal_mode;
    fixture.close();

    expect(() => createDatabase(file)).toThrow(/Unsupported agent schema version 18/);

    const direct = new Database(file);
    try {
      const directSchemaBefore = direct.prepare<[], { name: string; sql: string | null }>(
        "SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name",
      ).all();
      expect(() => ensureAgentSchema(direct)).toThrow(/Unsupported agent schema version 18/);
      expect(direct.prepare("SELECT value FROM future_schema_marker").get()).toEqual({ value: "keep-v18" });
      expect(direct.prepare("SELECT MAX(version) AS version FROM schema_version").get()).toEqual({ version: 18 });
      expect(direct.prepare("SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') ORDER BY type,name").all()).toEqual(directSchemaBefore);
    } finally {
      direct.close();
    }

    const snapshotRead = vi.fn(() => "should not run");
    expect(() => readAgentSnapshot(agentId, snapshotRead)).toThrow(/Unsupported agent schema version 18/);
    expect(snapshotRead).not.toHaveBeenCalled();
    expect(upgradeExistingAgents([agentId])).toEqual([agentId]);

    const verify = new Database(file, { readonly: true });
    try {
      expect(verify.prepare("SELECT value FROM future_schema_marker").get()).toEqual({ value: "keep-v18" });
      expect(verify.prepare("SELECT MAX(version) AS version FROM schema_version").get()).toEqual({ version: 18 });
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
