import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { assessWorkerPerformance, recordWorkerRemediation } from "../worker-performance.js";
import { submitAutomaticAgentMessage } from "../conversations/conversation-admission.js";
import { conversationJobId, withConversationAgent } from "../conversations/conversation-records.js";
import { delegateWork, reconcileDelegations, reviseDelegatedWork } from "../conversations/delegation-service.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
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

function assignment(corrections: { id: string; value: string }[]) {
  const id = randomUUID();
  submitAutomaticAgentMessage(chief, { id, text: "Check the supplied records.", workMode: "files" });
  const row = complete(chief, id, "Assigned.", (db, scope) => delegateWork(db, scope, worker, "Check the supplied records.", () => {}, {
    role: "quality-assurance", workload: "two checks", allowanceMs: 60_000,
    qualityChecks: [{ id: "wrong", actual: "12", expected: "10" }, { id: "right", actual: "5", expected: "5" }],
  }))!;
  complete(worker, row.workerMessageId, JSON.stringify({ corrections }));
  reconcileDelegations();
  complete(chief, row.resultMessageId, "Reviewed.");
  return row;
}

it("recognises verified QA corrections without requiring sales", () => {
  for (let i = 0; i < 3; i++) assignment([{ id: "wrong", value: "10" }]);
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({
    status: "healthy", assignmentKind: "quality-assurance", assignmentCount: 3,
    dimensionScores: { quality: 1, completion: 1, contribution: null },
    preventedErrors: 3,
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
  expect(() => assessWorkerPerformance({ managerId: "other-chief", workerId: worker })).toThrow(/responsible Chief/);
});

it("monitors isolated misses and rejects invented or duplicate corrections", () => {
  assignment([{ id: "wrong", value: "10" }]);
  assignment([]);
  assignment([]);
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({
    status: "monitoring", preventedErrors: 1,
  });
  assignment([{ id: "wrong", value: "10" }, { id: "wrong", value: "10" }, { id: "invented", value: "0" }]);
  expect(assessWorkerPerformance({ managerId: chief, workerId: worker })).toMatchObject({ preventedErrors: 2 });
});

it("records useful learning when a verified revision fixes a missed QA error", () => {
  const id = randomUUID();
  submitAutomaticAgentMessage(chief, { id, text: "Check the records.", workMode: "files" });
  const root = complete(chief, id, "Assigned.", (db, scope) => delegateWork(db, scope, worker, "Check records.", () => {}, {
    role: "quality-assurance", workload: "one check", allowanceMs: 60_000,
    qualityChecks: [{ id: "wrong", actual: "12", expected: "10" }],
  }))!;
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
