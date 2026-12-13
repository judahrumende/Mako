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

it("installs every agent domain once and upgrades a version 11 subset without losing work", () => {
  const connection = createDatabase(":memory:");
  try {
    const db = connection.raw;
    const schema = () => db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
    const initial = schema();
    expect(agentSchemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(initial.map(row => row.name)).toEqual(expect.arrayContaining([
      "agent_jobs", "provider_usage", "chief_conversations", "work_sessions", "chief_delegations", "commercial_objectives",
      "delegation_observations",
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

it.each([
  { version: 12, layout: "original", teams: false, billing: false },
  { version: 13, layout: "teams", teams: true, billing: false },
  { version: 14, layout: "billing", teams: false, billing: true },
  { version: 14, layout: "objectives", teams: true, billing: false },
  { version: 14, layout: "supervision", teams: true, billing: false },
  { version: 15, layout: "objectives", teams: true, billing: false },
  { version: 15, layout: "billing", teams: true, billing: true },
  { version: 16, layout: "objectives", teams: true, billing: true },
  { version: 16, layout: "supervision", teams: true, billing: true },
  { version: 16, layout: "supervision from v14", teams: true, billing: false },
  { version: 16, layout: "objectives then supervision", teams: true, billing: false },
])("retains work and charges across repeated v$version $layout upgrades", ({ version, layout, teams, billing }) => {
  const connection = createDatabase(":memory:");
  try {
    const db = connection.raw;
    db.prepare("DELETE FROM schema_version WHERE version>?").run(version);
    const objectives = layout.includes("objectives");
    const supervision = layout.includes("supervision");
    if (objectives) {
      const jobs = new JobStore(db, false);
      jobs.enqueueOnce("evidence", "Check", "Result");
      jobs.enqueueOnce("objective-review", "Review");
      db.exec(`INSERT INTO commercial_objectives VALUES
        ('review','evidence','Outcome',1,100,5000,'Review','Stop','paused','objective-review')`);
    } else db.exec("DROP TABLE IF EXISTS commercial_objectives");
    db.exec(`INSERT INTO chief_conversations(id,title,updatedAt) VALUES ('conversation','Fixture',1);
      INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,delegationId,managerId,teamRevision)
        VALUES ('message','conversation','Review','Review',1,'assignment','north',4);
      INSERT INTO provider_usage(attempt_id,started_at,purpose,model,status,cost_nanos,request_id,billing_account)
        VALUES ('attempt','2026-01-01','review','fixture','actual',4000,'request',printf('%064d',1));
      INSERT INTO usage_reconciliations(attempt_id,reconciled_at,cost_nanos,estimated_nanos,credit_nanos)
        VALUES ('attempt','2026-01-02',4000,5000,1000);`);
    if (supervision) {
      new JobStore(db, false).enqueueOnce("origin", "Assign", "Assigned");
      db.exec(`INSERT INTO work_sessions(id,conversationId,grouping) VALUES ('session','conversation','new-work');
        INSERT INTO chief_delegations
          (id,originConversationId,originJobId,originSessionId,workerId,workerName,task,workIdentity,
           workerMessageId,workerJobId,resultMessageId,state,createdAt,updatedAt)
          VALUES ('assignment','conversation','origin','session','alpha','Alpha','Review','review',
            'message','job','result','succeeded',1,20);
        INSERT INTO delegation_observations VALUES ('assignment','audit','review',100,20,2,10);`);
    } else db.exec("DROP TABLE IF EXISTS delegation_observations");
    if (!teams) db.exec(`ALTER TABLE chief_messages DROP COLUMN managerId;
      ALTER TABLE chief_messages DROP COLUMN teamRevision;`);
    if (!billing && version < 15) db.exec("ALTER TABLE provider_usage DROP COLUMN billing_account");
    if (!billing) db.exec(`ALTER TABLE usage_reconciliations DROP COLUMN estimated_nanos;
      ALTER TABLE usage_reconciliations DROP COLUMN credit_nanos;`);
    ensureAgentSchema(db);
    ensureAgentSchema(db);
    expect(agentSchemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(db.prepare("SELECT * FROM delegation_observations").all()).toEqual(supervision ? [{
      delegationId: "assignment", role: "audit", workload: "review", allowanceMs: 100,
      workerEventAt: 20, workerAttempts: 2, workerThrottleAt: 10,
    }] : []);
    expect(db.prepare("SELECT status,jobId FROM commercial_objectives").all())
      .toEqual(objectives ? [{ status: "paused", jobId: "objective-review" }] : []);
    expect(db.prepare("SELECT delegationId,managerId,teamRevision FROM chief_messages").get())
      .toEqual({ delegationId: "assignment", managerId: teams ? "north" : null, teamRevision: teams ? 4 : 0 });
    expect(db.prepare(`SELECT request_id,billing_account,u.cost_nanos,estimated_nanos,credit_nanos
      FROM provider_usage u JOIN usage_reconciliations USING(attempt_id)`).get()).toEqual({
      request_id: "request", billing_account: billing || version >= 15 ? "1".padStart(64, "0") : null,
      cost_nanos: 4000, estimated_nanos: billing ? 5000 : null, credit_nanos: billing ? 1000 : 0,
    });
  } finally { connection.close(); }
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
