import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { assessWorkerPerformance, recordWorkerRemediation } from "../worker-performance.js";
import { submitAutomaticAgentMessage } from "../conversations/conversation-admission.js";
import { conversationJobId, withConversationAgent } from "../conversations/conversation-records.js";
import { findDelegation } from "../conversations/delegation-records.js";
import { delegateWork, reconcileDelegations, reviseDelegatedWork } from "../conversations/delegation-service.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
import { conversationFileExecutor } from "../agent/conversation-files.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { conversationJobKind, JobStore } from "../state/jobs.js";

let home: string;
const chief = "chief-of-staff";
const worker = "qa-worker";
beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "worker-quality-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  for (const id of [chief, worker]) {
    await createConfiguredAgent({ id, name: id, instructions: "Fixture", openRouterKey: "fixture" });
    setUnattended(agentDirectory(id), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  }
  const { fields, policyVersion } = operatingMandate();
  const terms = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.options[0]]));
  confirmOperatingMandate({ policyVersion, expectedRevision: 0, confirm: true,
    terms: { ...terms, manageTeams: true, monthlyUsdCents: 500, openAi: true } });
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

function complete<T>(agent: string, id: string, output: string, act?: (db: Database.Database, scope: FileWorkScope) => T) {
  return withConversationAgent(agent, db => {
    const jobs = new JobStore(db);
    const job = jobs.get(agent === worker ? `worker-chat-${id}` : conversationJobId(agent, id))!;
    const now = Date.now();
    const claim = jobs.claimDashboardJob(id, job.prompt, now, now + 60_000, agent === worker ? "worker-chat" : conversationJobKind(agent));
    if (claim.kind !== "fresh") throw new Error("Fixture job was not admitted.");
    const result = act?.(db, fileWorkScope(db, job.id)!);
    jobs.complete(claim.job, output);
    return result;
  });
}

function assign(role = "quality-assurance", target = false) {
  const id = randomUUID();
  const source = JSON.stringify([
    { id: "wrong", amounts: [4, 6], reportedTotal: 12 },
    { id: "right", amounts: [2, 3], reportedTotal: 5 },
  ]);
  const targetBlock = target ? "\n```cost-target\n" + JSON.stringify({ role, workload: "two checks", nanos: 1000 }) + "\n```" : "";
  submitAutomaticAgentMessage(chief, { id, text: "Check the supplied records.\n```quality-source\n" + source + "\n```" + targetBlock, workMode: "files" });
  return complete(chief, id, "Assigned.", (db, scope) => {
    const write = conversationFileExecutor({ db, jobId: scope.jobId, workspace: path.join(agentDirectory(chief), "workspace"),
      readOnlyFiles: [], beforeEffect: () => {} });
    write("write_file", JSON.stringify({ path: "source.json", content: source }));
    return delegateWork(db, scope, worker, "Check the supplied records.", () => {}, {
      role, workload: "two checks", allowanceMs: 60_000, qualitySource: "source.json",
    });
  })!;
}

function assignment(corrections: { id: string; value: string }[]) {
  const row = assign();
  complete(worker, row.workerMessageId, JSON.stringify({ corrections }));
  reconcileDelegations();
  complete(chief, row.resultMessageId, "Reviewed.");
  return row;
}

it("recognises source-verified QA corrections without exposing the expected answer", () => {
  const row = assignment([{ id: "wrong", value: "10" }]);
  expect(row.task).not.toContain('"expected"');
  expect(row.task).not.toContain('"10"');
  for (let i = 0; i < 2; i++) assignment([{ id: "wrong", value: "10" }]);
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({
    status: "healthy", assignmentKind: "quality-assurance", assignmentCount: 3,
    dimensionScores: { quality: 1, completion: 1, contribution: null }, preventedErrors: 3,
  });
});

it("distinguishes repeated attributable QA misses from insufficient evidence and records remediation", () => {
  assignment([]);
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({ status: "insufficient" });
  assignment([]);
  assignment([]);
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({
    status: "needs-remediation", preventedErrors: 0, dimensionScores: { quality: 0 },
  });
  const startedAt = Date.now();
  const remediation = recordWorkerRemediation({ managerId: chief, workerId: worker, action: "improvement",
    startedAt, reviewAfter: startedAt + 86_400_000, evidenceReference: "coaching review" });
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker }).remediationHistory).toEqual([remediation]);
});

it("rejects caller asserted answers and invented or duplicate corrections", () => {
  const wrong = assignment([{ id: "wrong", value: "12" }]);
  const duplicate = assignment([{ id: "wrong", value: "10" }, { id: "wrong", value: "10" }, { id: "invented", value: "0" }]);
  assignment([]);
  withConversationAgent(chief, db => {
    for (const row of [wrong, duplicate]) expect(findDelegation(db, row.id)).toMatchObject({
      state: "failed", error: "Source verification rejected the proposed corrections.",
    });
  });
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({
    preventedErrors: 0,
  });
});

it("records useful learning when a verified revision fixes a missed QA error", () => {
  const root = assign();
  complete(worker, root.workerMessageId, JSON.stringify({ corrections: [] }));
  reconcileDelegations();
  const revision = complete(chief, root.resultMessageId, "Requested correction.", (db, scope) =>
    reviseDelegatedWork(db, scope, root.id, "Correct the missed value.", () => {}))!;
  complete(worker, revision.workerMessageId, JSON.stringify({ corrections: [{ id: "wrong", value: "10" }] }));
  reconcileDelegations();
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({
    status: "insufficient", assignmentCount: 1, dimensionScores: { quality: 0, usefulLearning: 1 },
  });
});

it("scores verified operational deliverables without a sales claim or duplicated reliability", () => {
  for (let i = 0; i < 3; i++) {
    const row = assign("operations");
    complete(worker, row.workerMessageId, JSON.stringify({ corrections: [{ id: "wrong", value: "10" }] }));
    reconcileDelegations();
    complete(chief, row.resultMessageId, "Reviewed.");
  }
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({
    status: "healthy", assignmentKind: "operations", assignmentCount: 3, score: 1,
    dimensionScores: { contribution: 1, quality: 1, completion: 1, reliability: null, costEfficiency: null },
  });
});

it("rejects unverified source paths and caller-asserted checks at delegation", () => {
  const id = randomUUID();
  submitAutomaticAgentMessage(chief, { id, text: "Check records.", workMode: "files" });
  complete(chief, id, "Blocked.", (db, scope) => {
    expect(() => delegateWork(db, scope, worker, "Check.", () => {}, {
      role: "quality-assurance", workload: "one", allowanceMs: 60_000, qualitySource: "unrecorded.json",
    })).toThrow();
    const legacy = { role: "quality-assurance", workload: "one", allowanceMs: 60_000,
      qualityChecks: [{ id: "wrong", actual: "12", expected: "10" }] };
    expect(() => delegateWork(db, scope, worker, "Check.", () => {}, legacy)).toThrow(/Caller-asserted/);
  });
});

it("compares attributable reported Worker cost with an owner supplied workload target", () => {
  for (let i = 0; i < 3; i++) {
    const row = assign("operations", true);
    complete(worker, row.workerMessageId, JSON.stringify({ corrections: [{ id: "wrong", value: "10" }] }));
    withConversationAgent(worker, db => {
      db.prepare(`INSERT INTO provider_usage
        (attempt_id,started_at,job_id,purpose,provider,model,status,cost_nanos,answered,reported_request_id)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), new Date().toISOString(), row.workerJobId,
          "chat", "openrouter", "fixture", "actual", 2000, 1, randomUUID());
    });
    reconcileDelegations();
    complete(chief, row.resultMessageId, "Reviewed.");
  }
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({
    status: "healthy", dimensionScores: { costEfficiency: 0.5 },
  });
});

it("rejects a Chief-created source that differs from the owner's record", () => {
  const id = randomUUID();
  submitAutomaticAgentMessage(chief, { id, text: 'Check records.\n```quality-source\n[{"id":"wrong","amounts":[4,6],"reportedTotal":12}]\n```', workMode: "files" });
  complete(chief, id, "Blocked.", (db, scope) => {
    const write = conversationFileExecutor({ db, jobId: scope.jobId, workspace: path.join(agentDirectory(chief), "workspace"),
      readOnlyFiles: [], beforeEffect: () => {} });
    write("write_file", JSON.stringify({ path: "source.json", content: '[{"id":"wrong","amounts":[4,6],"reportedTotal":13}]' }));
    expect(() => delegateWork(db, scope, worker, "Check.", () => {}, {
      role: "quality-assurance", workload: "one", allowanceMs: 60_000, qualitySource: "source.json",
    })).toThrow(/differs from the owner/);
  });
});
