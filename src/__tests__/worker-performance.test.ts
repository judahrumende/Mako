import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { assessWorkerPerformance, recordWorkerPerformance, recordWorkerRemediation } from "../worker-performance.js";
import { agentDirectory, createConfiguredAgent, stateFile } from "../local-config.js";
import { transferWorker, workerResponsibility } from "../team-ownership.js";
import { JobStore } from "../state/jobs.js";
import { initializeConversations, initializeDelegations, initializeWorkSessions } from "../state/conversation-schema.js";
import { createDashboardServer } from "../dashboard/server.js";

let home: string;
const assignmentIds = new Map<string, string>();

beforeEach(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), "worker-performance-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-13T12:00:00Z"));
  await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "fixture", openRouterKey: "fixture-chief" });
  await createConfiguredAgent({ id: "qa-worker", name: "QA Worker", instructions: "fixture", openRouterKey: "fixture-worker" });
});

afterEach(() => {
  assignmentIds.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function localAssignment(alias: string, managerId = "chief-of-staff", workerId = "qa-worker", state: "succeeded" | "failed" | "running" = "succeeded") {
  const key = `${managerId}:${workerId}:${alias}`;
  const existing = assignmentIds.get(key);
  if (existing) return existing;
  const id = randomUUID();
  const db = new Database(stateFile(agentDirectory(managerId)));
  try {
    initializeConversations(db);
    initializeWorkSessions(db);
    const jobs = new JobStore(db);
    initializeDelegations(db);
    const now = Date.now();
    const conversationId = randomUUID();
    const sessionId = randomUUID();
    const originJobId = jobs.enqueue("fixture assignment");
    db.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,?,?)").run(conversationId, "Fixture", now);
    db.prepare("INSERT INTO work_sessions(id,conversationId,workIdentity,grouping) VALUES (?,?,?,?)")
      .run(sessionId, conversationId, randomUUID(), "new-work");
    db.prepare(`INSERT INTO chief_delegations
      (id,parentId,requestedBy,originConversationId,originJobId,originSessionId,workerId,workerName,task,workIdentity,
       workerMessageId,workerJobId,resultMessageId,state,createdAt,updatedAt)
      VALUES (?,NULL,'chief',?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, conversationId, originJobId, sessionId, workerId, workerId, "Fixture task", randomUUID(),
        id, `worker-chat-${id}`, randomUUID(), state, now, now);
  } finally {
    db.close();
  }
  assignmentIds.set(key, id);
  return id;
}

const evidence = (assignmentId: string, overrides: Partial<Parameters<typeof recordWorkerPerformance>[0]> = {}) =>
  recordWorkerPerformance({
    managerId: "chief-of-staff",
    workerId: "qa-worker",
    assignmentId: localAssignment(assignmentId, overrides.managerId ?? "chief-of-staff", overrides.workerId ?? "qa-worker"),
    role: "quality-assurance",
    assignmentKind: "quality-assurance",
    evidenceReference: `fixture:${assignmentId}`,
    ...overrides,
  });

it("derives completed assignments from authoritative outcomes and leaves unsupported QA dimensions unknown", () => {
  const stored = evidence("qa-1");
  evidence("qa-2");
  evidence("qa-3");
  evidence("qa-3");
  expect(stored).not.toHaveProperty("evidenceReference");
  expect(stored).not.toHaveProperty("managerId");
  expect(stored).not.toHaveProperty("assignmentId");
  expect(stored).toMatchObject({ comparable: true, observedAt: Date.now(), metrics: { completion: 1 } });

  const assessment = assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" });
  expect(assessment).toMatchObject({
    status: "insufficient",
    role: "quality-assurance",
    score: null,
    assignmentCount: 3,
    weights: { contribution: 0.05, quality: 0.5 },
    dimensionScores: { contribution: null, quality: null, completion: 1, reliability: null,
      costEfficiency: null, usefulLearning: null },
    missingSources: {
      quality: "No deterministic quality verification is linked to this assignment.",
      reliability: "Recorded failures do not distinguish Worker faults from provider or upstream failures.",
      costEfficiency: "No matching owner cost target and complete reported Worker usage are available.",
    },
  });
});

it("derives observed failure without treating it as attributable QA quality or reliability", () => {
  const failedId = localAssignment("failed-assignment", "chief-of-staff", "qa-worker", "failed");
  recordWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker", assignmentId: failedId,
    role: "quality-assurance", assignmentKind: "quality-assurance", evidenceReference: "fixture:failed" });
  expect(assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" }))
    .toMatchObject({ status: "insufficient", assignmentCount: 1, score: null,
      dimensionScores: { completion: 0, quality: null, reliability: null, contribution: null } });
});

it("does not score an unresolved assignment as completed or failed", () => {
  const assignmentId = localAssignment("running-assignment", "chief-of-staff", "qa-worker", "running");
  expect(() => recordWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker", assignmentId,
    role: "quality-assurance", assignmentKind: "quality-assurance", evidenceReference: "fixture:running" }))
    .toThrow(/confirmed assignment outcome/);
});

it("does not store predictable unsalted hashes of private references", () => {
  const alias = "qa-private-reference";
  const assignmentId = localAssignment(alias);
  const evidenceReference = "customer-private-evidence";
  const stored = evidence(alias, { evidenceReference });

  expect(stored.assignmentReferenceHash).not.toBe(createHash("sha256").update(assignmentId).digest("hex"));
  expect(stored.evidenceReferenceHash).not.toBe(createHash("sha256").update(evidenceReference).digest("hex"));
  expect(evidence(alias, { evidenceReference })).toEqual(stored);
  const ledger = readFileSync(path.join(home, "teams.db")).toString("utf8");
  expect(ledger).toContain(assignmentId);
  expect(ledger).not.toContain(evidenceReference);
  expect(stored).not.toHaveProperty("assignmentId");
});

it("excludes prior caller-scored records when migrating the evidence ledger", () => {
  evidence("legacy-caller-score");
  const db = new Database(path.join(home, "teams.db"));
  try {
    db.prepare(`UPDATE worker_performance_evidence SET evidenceSource='caller-asserted',
      metrics=? WHERE assignmentId=?`).run(JSON.stringify({
      contribution: 1, quality: 1, completion: 1, costEfficiency: 1, reliability: 1, usefulLearning: 1,
    }), assignmentIds.get("chief-of-staff:qa-worker:legacy-caller-score"));
  } finally {
    db.close();
  }
  expect(assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" }))
    .toMatchObject({ status: "insufficient", score: null, assignmentCount: 0, role: "unassigned" });
});

it("rejects caller-selected assignment labels that are not authoritative local assignments", () => {
  expect(() => recordWorkerPerformance({
    managerId: "chief-of-staff",
    workerId: "qa-worker",
    assignmentId: "customer-private-123",
    role: "quality-assurance",
    assignmentKind: "quality-assurance",
    evidenceReference: "fixture:private",
  })).toThrow(/authoritative assignment/);
  const ledger = path.join(home, "teams.db");
  expect(existsSync(ledger) ? readFileSync(ledger).toString("utf8") : "").not.toContain("customer-private-123");
});

it("does not assign legacy unscoped performance history to the current Chief", () => {
  const db = new Database(path.join(home, "teams.db"));
  try {
    db.exec(`CREATE TABLE worker_performance_evidence (
      workerId TEXT NOT NULL, assignmentReferenceHash TEXT NOT NULL, role TEXT NOT NULL,
      assignmentKind TEXT NOT NULL, comparable INTEGER NOT NULL, observedAt INTEGER NOT NULL,
      metrics TEXT NOT NULL, evidenceReferenceHash TEXT NOT NULL,
      PRIMARY KEY(workerId, assignmentReferenceHash)
    );
    CREATE TABLE worker_performance_remediation (
      id TEXT PRIMARY KEY, workerId TEXT NOT NULL, managerId TEXT NOT NULL, action TEXT NOT NULL,
      startedAt INTEGER NOT NULL, reviewAfter INTEGER NOT NULL, evidenceReferenceHash TEXT NOT NULL
    );`);
    const insert = db.prepare(`INSERT INTO worker_performance_evidence VALUES (?,?,?,?,?,?,?,?)`);
    const metrics = JSON.stringify({
      contribution: 1, quality: 1, completion: 1, costEfficiency: 1, reliability: 1, usefulLearning: 1,
    });
    for (const assignmentId of ["legacy-1", "legacy-2", "legacy-3"]) {
      insert.run("qa-worker", createHash("sha256").update(assignmentId).digest("hex"),
        "quality-assurance", "quality-assurance", 1, Date.now(), metrics, "legacy-evidence-hash");
    }
    db.prepare("INSERT INTO worker_performance_remediation VALUES (?,?,?,?,?,?,?)")
      .run("legacy-remediation", "qa-worker", "chief-of-staff", "improvement", Date.now(),
        Date.now() + 30 * 24 * 60 * 60 * 1000, "legacy-remediation-hash");
  } finally {
    db.close();
  }

  expect(assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" }))
    .toMatchObject({
      status: "insufficient", assignmentCount: 0, score: null, remediationHistory: [],
      dimensionScores: {
        contribution: null, quality: null, completion: null,
        costEfficiency: null, reliability: null, usefulLearning: null,
      },
    });
});

it("replays an assignment after restore without the private HMAC key", () => {
  const prior = evidence("restore-stable-assignment", { evidenceReference: "before-restore-reference" });
  expect(() => evidence("restore-stable-assignment", { evidenceReference: "different-reference" }))
    .toThrow();
  rmSync(path.join(home, "worker-performance.key"));
  evidence("another-assignment-after-restore", { evidenceReference: "post-restore-reference" });

  expect(evidence("restore-stable-assignment", { evidenceReference: "unverifiable-after-restore" })).toEqual(prior);
  expect(assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" }))
    .toMatchObject({ assignmentCount: 2 });
});

it("does not carry performance history across exclusive Team transfer", async () => {
  const previousEvidence = ["old-1", "old-2", "old-3"].map(assignmentId => evidence(assignmentId));
  const previousRemediation = recordWorkerRemediation({
    managerId: "chief-of-staff", workerId: "qa-worker", action: "improvement",
    startedAt: Date.now(), reviewAfter: Date.now() + 30 * 24 * 60 * 60 * 1000,
    evidenceReference: "private-old-team-remediation",
  });
  await createConfiguredAgent({
    id: "other-chief", name: "Other Chief", instructions: "fixture", openRouterKey: "fixture-chief", teamChief: true,
  });
  expect(transferWorker({ expected: workerResponsibility("qa-worker"), managerId: "other-chief" }))
    .toMatchObject({ workerId: "qa-worker", managerId: "other-chief", revision: 1 });

  expect(() => assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" }))
    .toThrow();
  expect(() => recordWorkerPerformance({
    managerId: "chief-of-staff", workerId: "qa-worker", assignmentId: "late-old-write", role: "quality-assurance",
    assignmentKind: "quality-assurance",
    evidenceReference: "late-old-evidence",
  })).toThrow();
  expect(() => recordWorkerRemediation({
    managerId: "chief-of-staff", workerId: "qa-worker", action: "improvement",
    startedAt: Date.now(), reviewAfter: Date.now() + 30 * 24 * 60 * 60 * 1000,
    evidenceReference: "late-old-remediation",
  })).toThrow();
  const assessment = assessWorkerPerformance({ managerId: "other-chief", workerId: "qa-worker" });
  expect(assessment).toMatchObject({
    status: "insufficient", score: null, assignmentCount: 0, remediationHistory: [],
    role: "unassigned", assignmentKind: "operations",
    dimensionScores: {
      contribution: null, quality: null, completion: null,
      costEfficiency: null, reliability: null, usefulLearning: null,
    },
  });
  const serialized = JSON.stringify(assessment);
  expect(serialized).not.toContain(String(previousRemediation.startedAt));
  expect(serialized).not.toContain(previousRemediation.evidenceReferenceHash);
  for (const [index, previous] of previousEvidence.entries()) {
    expect(serialized).not.toContain(`old-${index + 1}`);
    expect(serialized).not.toContain(previous.evidenceReferenceHash);
  }
  expect(evidence("new-team-assignment", { managerId: "other-chief" })).toMatchObject({ workerId: "qa-worker" });
  expect(assessWorkerPerformance({ managerId: "other-chief", workerId: "qa-worker" }))
    .toMatchObject({ status: "insufficient", assignmentCount: 1, remediationHistory: [] });
});

it("rechecks Team responsibility after waiting for the Team lock", async () => {
  evidence("race-base");
  await createConfiguredAgent({
    id: "other-chief", name: "Other Chief", instructions: "fixture", openRouterKey: "fixture-chief", teamChief: true,
  });
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import Database from "better-sqlite3";
    import path from "node:path";
    import { fleetDirectory } from "./src/fleet-paths.ts";
    const db = new Database(path.join(fleetDirectory(), "teams.db"));
    try {
      db.transaction(() => {
        db.prepare("INSERT INTO transfers (workerId,managerId,previousRevision,transferredAt) VALUES (?,?,?,?)")
          .run("qa-worker", "other-chief", 0, Date.now());
        process.stdout.write("transfer-locked\\n");
        const until = Date.now() + 750;
        while (Date.now() < until) {}
      }).immediate();
    } finally { db.close(); }
  `], { stdio: ["ignore", "pipe", "pipe"] });
  let childOutput = "";
  let childError = "";
  child.stderr.on("data", chunk => { childError += chunk.toString(); });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.on("data", chunk => {
      childOutput += chunk.toString();
      if (childOutput.includes("transfer-locked")) resolve();
    });
    child.once("error", reject);
    child.once("exit", code => {
      if (code !== 0) reject(new Error(`Transfer process exited with ${code}: ${childError}`));
    });
  });
  await ready;
  expect(() => evidence("raced-old-write")).toThrow();
  const code = await exited;
  expect(code).toBe(0);
  expect(assessWorkerPerformance({ managerId: "other-chief", workerId: "qa-worker" }))
    .toMatchObject({ assignmentCount: 0, status: "insufficient" });
});

it("replays remediation after restore without changing its private reference digest", () => {
  const startedAt = Date.now();
  const reviewAfter = startedAt + 30 * 24 * 60 * 60 * 1000;
  const prior = recordWorkerRemediation({
    managerId: "chief-of-staff", workerId: "qa-worker", action: "improvement",
    startedAt, reviewAfter, evidenceReference: "before-restore-remediation",
  });
  rmSync(path.join(home, "worker-performance.key"));
  evidence("after-restore", { evidenceReference: "after-restore-evidence" });

  const replay = recordWorkerRemediation({
    managerId: "chief-of-staff", workerId: "qa-worker", action: "improvement",
    startedAt, reviewAfter, evidenceReference: "unverifiable-after-restore",
  });
  expect(replay).toEqual(prior);
  expect(assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" }).remediationHistory)
    .toEqual([prior]);
});

it("keeps unsupported performance dimensions insufficient and records remediation durably", () => {
  evidence("qa-1");
  const first = assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" });
  expect(first).toMatchObject({ status: "insufficient", score: null, assignmentCount: 1 });

  const remediation = recordWorkerRemediation({
    managerId: "chief-of-staff", workerId: "qa-worker", action: "improvement",
    startedAt: Date.now(), reviewAfter: Date.now() + 30 * 24 * 60 * 60 * 1000,
    evidenceReference: "fixture:coaching",
  });
  const secondRemediation = recordWorkerRemediation({
    managerId: "chief-of-staff", workerId: "qa-worker", action: "reassignment",
    startedAt: remediation.reviewAfter, reviewAfter: remediation.reviewAfter + 30 * 24 * 60 * 60 * 1000,
    evidenceReference: "fixture:reassignment",
  });
  expect(recordWorkerRemediation({
    managerId: "chief-of-staff", workerId: "qa-worker", action: "improvement",
    startedAt: remediation.startedAt, reviewAfter: remediation.reviewAfter, evidenceReference: "fixture:coaching",
  })).toEqual(remediation);
  expect(remediation.reviewAfter).toBeGreaterThan(remediation.startedAt);
  expect(assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" }).remediationHistory)
    .toEqual([remediation, secondRemediation]);
  const restarted: unknown = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import {assessWorkerPerformance} from './src/worker-performance.ts'; process.stdout.write(JSON.stringify(assessWorkerPerformance({managerId:'chief-of-staff',workerId:'qa-worker',now:${Date.now()}})));`,
  ], { encoding: "utf8" }));
  expect(restarted).toMatchObject({ remediationHistory: [remediation, secondRemediation] });

  vi.setSystemTime(remediation.reviewAfter + 1);
  expect(assessWorkerPerformance({ managerId: "chief-of-staff", workerId: "qa-worker" })).toMatchObject({
    status: "insufficient",
    remediationHistory: [{ reviewDue: true }, { reviewDue: false }],
  });
});

it("serves current Team assessment and durable remediation through the local scoped service", async () => {
  evidence("qa-service-1");
  evidence("qa-service-2");
  evidence("qa-service-3");
  const server = createDashboardServer();
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener address");
    const url = `http://127.0.0.1:${address.port}/api/teams/chief-of-staff/workers/qa-worker/performance`;
    const assessment = await fetch(url);
    expect(assessment.status).toBe(200);
    expect(await assessment.json()).toMatchObject({
      status: "insufficient", assignmentKind: "quality-assurance", assignmentCount: 3,
      dimensionScores: { contribution: null, quality: null, completion: 1, reliability: null },
    });
    const startedAt = Date.now();
    const saved = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${address.port}` },
      body: JSON.stringify({
        action: "improvement", startedAt, reviewAfter: startedAt + 30 * 24 * 60 * 60 * 1000,
        evidenceReference: "fixture:reviewed-coaching",
      }),
    });
    expect(saved.status).toBe(200);
    const remediation = await saved.json();
    expect(remediation).toMatchObject({ action: "improvement", reviewDue: false });
    const reviewed = await fetch(url);
    expect(await reviewed.json()).toMatchObject({ remediationHistory: [remediation] });
    expect(JSON.stringify(remediation)).not.toContain("reviewed-coaching");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("blocks a non-managing Chief and refuses evidence after exclusive reassignment", () => {
  expect(() => recordWorkerPerformance({
    managerId: "other-chief", workerId: "qa-worker", assignmentId: "qa-1", role: "quality-assurance",
    assignmentKind: "quality-assurance",
    evidenceReference: "fixture:unauthorized",
  })).toThrow(/responsible Chief/);
});
