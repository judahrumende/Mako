import { promoteChief } from "../team-ownership.js";
import { workerRetired, activeAgentIds } from "../worker-retirement-state.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { recordWorkerRemediation } from "../worker-performance.js";
import { submitWorkerRetentionCase, ruleWorkerRetentionCase, retireReviewedWorker, startWorkerRemediation } from "../worker-retirement.js";
import { submitAutomaticAgentMessage } from "../conversations/conversation-admission.js";
import { conversationJobId, withConversationAgent } from "../conversations/conversation-records.js";
import { findDelegation } from "../conversations/delegation-records.js";
import { delegateWork, reconcileDelegations, reviseDelegatedWork } from "../conversations/delegation-service.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
import { conversationFileExecutor } from "../agent/conversation-files.js";
import { delegationTools } from "../agent/delegation-tools.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { conversationJobKind, JobStore } from "../state/jobs.js";

let home: string;
let chief = "chief-of-staff";
const worker = "qa-worker";
beforeEach(async () => {
  chief = "chief-of-staff";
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
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

function complete<T>(agent: string, id: string, output: string, act?: (db: Database.Database, scope: FileWorkScope) => T) {
  return withConversationAgent(agent, db => {
    const jobs = new JobStore(db);
    const job = jobs.get(agent === worker ? `worker-chat-${id}` : conversationJobId(agent, id))!;
    const now = Date.now();
    const claim = jobs.claimDashboardJob(id, job.prompt, now, now + 60_000, agent === worker ? "worker-chat" : conversationJobKind(agent));
    if (claim.kind !== "fresh") throw new Error("Fixture job was not admitted.");
    try {
      return act?.(db, fileWorkScope(db, job.id)!);
    } finally {
      jobs.complete(claim.job, output);
    }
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

it("offers retention tools to a managing Chief with a confirmed Team mandate", () => {
  const message = randomUUID();
  submitAutomaticAgentMessage(chief, { id: message, text: "Review this Worker.", workMode: "files" });
  complete(chief, message, "Reviewed.", (db, scope) => {
    const tools = delegationTools(db, scope, () => {});
    expect([...tools.keys()]).toEqual(expect.arrayContaining([
      "read_worker_retention_cases", "start_worker_remediation", "submit_worker_retention_case", "retire_reviewed_worker",
    ]));
    expect(tools.has("rule_worker_retention_case")).toBe(false);
  });
});

it("retains a Worker without comparable evidence and cannot retire on Business closure or a tie", () => {
  const message = randomUUID();
  submitAutomaticAgentMessage(chief, { id: message, text: "Review this Worker.", workMode: "files" });
  const result = complete(chief, message, "Reviewed.", (db, scope) =>
    submitWorkerRetentionCase(db, scope, worker, "Business closed; no evidence of poor work.", () => {}));
  expect(result).toMatchObject({ status: "retained", reason: "insufficient-evidence" });
  const another = randomUUID();
  submitAutomaticAgentMessage(chief, { id: another, text: "Retire?", workMode: "files" });
  expect(() => complete(chief, another, "Blocked.", (db, scope) =>
    retireReviewedWorker(db, scope, result!.id, () => {}))).toThrow(/adverse Principal ruling/);
});

it("requires comparable follow-up and a Principal ruling, then settles obligations before retiring", async () => {
  const original = chief;
  for (const id of ["north", "south", "beta"]) {
    await createConfiguredAgent({ id, name: id, instructions: "Fixture", openRouterKey: "fixture", teamChief: id !== "beta" });
    setUnattended(agentDirectory(id), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  }
  setUnattended(agentDirectory(original), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  promoteChief({ expectedRevision: 0, first: { managerId: "north", workers: [worker] },
    second: { managerId: "south", workers: ["beta"] } });
  const now = Date.now();
  const time = vi.spyOn(Date, "now");
  chief = "north";
  time.mockReturnValue(now - 10 * 86400000);
  for (let i = 0; i < 3; i++) {
    const row = assign();
    complete(worker, row.workerMessageId, JSON.stringify({ corrections: [] }));
    reconcileDelegations();
    complete(chief, row.resultMessageId, "Reviewed.");
  }
  const startedAt = now - 8 * 86400000;
  time.mockReturnValue(startedAt);
  recordWorkerRemediation({ managerId: chief, workerId: worker, action: "improvement",
    startedAt, reviewAfter: now - 86400000, evidenceReference: "Coaching and reassignment review" });
  time.mockReturnValue(now - 2 * 86400000);
  for (let i = 0; i < 3; i++) {
    const row = assign();
    complete(worker, row.workerMessageId, JSON.stringify({ corrections: [] }));
    reconcileDelegations();
    complete(chief, row.resultMessageId, "Reviewed.");
  }
  time.mockReturnValue(now);
  const pending = randomUUID();
  submitAutomaticAgentMessage(worker, { id: pending, text: "Outstanding work.", workMode: "files" });
  function turn<T>(agent: string, action: (db: Database.Database, scope: FileWorkScope) => T) {
    const id = randomUUID();
    submitAutomaticAgentMessage(agent, { id, text: "Review the case.", workMode: "files" });
    return complete(agent, id, "Reviewed.", action)!;
  }
  const proposal = turn(chief, (db, scope) => submitWorkerRetentionCase(db, scope, worker,
    "The Worker may improve with clearer instructions; three follow-up checks still missed the source error.", () => {}));
  expect(proposal.status).toBe("awaiting-principal");
  expect(() => turn(chief, (db, scope) => ruleWorkerRetentionCase(db, scope, proposal.id, "adverse", "Reviewed.", () => {})))
    .toThrow(/Only the Principal/);
  expect(turn(original, (db, scope) => ruleWorkerRetentionCase(db, scope, proposal.id, "adverse",
    "The retention argument was considered. Repeated verified misses continued after coaching.", () => {})))
    .toMatchObject({ status: "adverse" });
  expect(() => turn(chief, (db, scope) => retireReviewedWorker(db, scope, proposal.id, () => {})))
    .toThrow(/Jobs remain open/);
  expect(() => submitAutomaticAgentMessage(worker, { id: randomUUID(), text: "New work." })).toThrow(/unavailable/);
  complete(worker, pending, "Settled.");
  expect(turn(chief, (db, scope) => retireReviewedWorker(db, scope, proposal.id, () => {})))
    .toMatchObject({ status: "retired" });
  expect(workerRetired(worker)).toBe(true);
  expect(activeAgentIds()).not.toContain(worker);
  expect(() => submitAutomaticAgentMessage(worker, { id: randomUUID(), text: "New work." })).toThrow(/unavailable/);
});

it("defers a supported adverse case before a Principal exists", () => {
  const now = Date.now();
  const time = vi.spyOn(Date, "now");
  time.mockReturnValue(now - 10 * 86400000);
  function miss() {
    const row = assign();
    complete(worker, row.workerMessageId, JSON.stringify({ corrections: [] }));
    reconcileDelegations();
    complete(chief, row.resultMessageId, "Reviewed.");
  }
  for (let i = 0; i < 3; i++) miss();
  const startedAt = now - 8 * 86400000;
  time.mockReturnValue(startedAt);
  recordWorkerRemediation({ managerId: chief, workerId: worker, action: "reassignment",
    startedAt, reviewAfter: now - 86400000, evidenceReference: "Reassigned comparable checks" });
  time.mockReturnValue(now - 2 * 86400000);
  for (let i = 0; i < 3; i++) miss();
  time.mockReturnValue(now);
  const id = randomUUID();
  submitAutomaticAgentMessage(chief, { id, text: "Review the evidence.", workMode: "files" });
  const result = complete(chief, id, "Deferred.", (db, scope) =>
    submitWorkerRetentionCase(db, scope, worker, "Reassignment offered a chance to improve.", () => {}));
  expect(result).toMatchObject({ status: "deferred", reason: "no-principal" });
  expect(workerRetired(worker)).toBe(false);
});

it("records remediation through the current managing Chief's conversation", () => {
  const id = randomUUID();
  submitAutomaticAgentMessage(chief, { id, text: "Coach the Worker.", workMode: "files" });
  const saved = complete(chief, id, "Recorded.", (db, scope) =>
    startWorkerRemediation(db, scope, worker, "improvement", Date.now() + 86400000,
      "Review the source together and repeat comparable checks.", () => {}));
  expect(saved).toMatchObject({ action: "improvement", reviewDue: false });
});
