import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { assessChiefSupervision, type ReviewEvidence } from "../chief-supervision.js";
import { submitAutomaticAgentMessage } from "../conversations/conversation-admission.js";
import { conversationJobId, withConversationAgent } from "../conversations/conversation-records.js";
import { delegateWork, reconcileDelegations } from "../conversations/delegation-service.js";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { conversationJobKind, JobStore } from "../state/jobs.js";
import { teamRevision, transferWorker, workerResponsibility } from "../team-ownership.js";
import type Database from "better-sqlite3";

const chief = "chief-of-staff";
const day = 86_400_000;
const start = Date.UTC(2026, 2, 1);
let home: string;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "chief-supervision-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  for (const id of [chief, "alpha", "beta", "north"]) {
    await createConfiguredAgent({ id, name: id, instructions: "Private instructions", openRouterKey: "fixture", teamChief: id === "north" });
    setUnattended(agentDirectory(id), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  }
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function complete<T>(agent: string, id: string, act: (db: Database.Database, scope: FileWorkScope) => T) {
  return withConversationAgent(agent, db => {
    const jobs = new JobStore(db);
    const job = jobs.get(conversationJobId(agent, id))!;
    const now = Date.now();
    const claim = jobs.claimDashboardJob(id, job.prompt, now, now + 60_000, conversationJobKind(agent));
    if (claim.kind !== "fresh") throw new Error("Fixture Job was not admitted.");
    const result = act(db, fileWorkScope(db, job.id)!);
    jobs.complete(claim.job, "Recorded result.");
    return result;
  });
}

function periods(delayed = (index: number) => index >= 3, pendingLast = false) {
  const evidence = new Map<string, ReviewEvidence>();
  for (let index = 0; index < 9; index++) {
    const now = start + index * day / 3;
    const wait = delayed(index) ? 500 : 100;
    const worker = index >= 3 && index % 3 === 1 ? "beta" : "alpha";
    vi.setSystemTime(now);
    const id = randomUUID();
    submitAutomaticAgentMessage(chief, { id, text: `Check batch ${index}`, workMode: "files" });
    vi.setSystemTime(now + wait);
    const row = complete(chief, id, (db, scope) =>
      delegateWork(db, scope, worker, `Check batch ${index}`, () => {}));
    complete(worker, row.workerMessageId, () => {});
    reconcileDelegations();
    vi.setSystemTime(now + 2 * wait);
    if (!pendingLast || index < 8) complete(chief, row.resultMessageId, () => {});
    evidence.set(row.id, {
      source: `observations-${index}`, role: "checker", workload: "one batch",
      reviewDeadline: now + wait + 300,
      quality: pendingLast && index === 8 ? null : delayed(index) ? "correction" : "accepted",
      resources: { funding: "clear", network: "clear", provider: "clear", hardware: "clear" },
    });
  }
  vi.setSystemTime(start + 3 * day);
  return evidence;
}

function assess(evidence: Map<string, ReviewEvidence>) {
  return assessChiefSupervision({ managerId: chief, periodMs: day, evidence });
}

it("compares two periods of slower supervision of more direct reports without changing responsibility", () => {
  const evidence = periods();
  const report = assess(evidence);
  expect(report).toMatchObject({
    kind: "management-pressure",
    periods: [
      { reports: 1, assignmentWaitMs: 100, reviewWaitMs: 100, corrections: 0, missedDeadlines: 0 },
      { reports: 2, assignmentWaitMs: 500, reviewWaitMs: 500, corrections: 3, missedDeadlines: 3 },
      { reports: 2, assignmentWaitMs: 500, reviewWaitMs: 500, corrections: 3, missedDeadlines: 3 },
    ],
  });
  expect(assess(evidence)).toEqual(report);
  expect(teamRevision()).toBe(0);
});

it("rejects unlike or sparse periods, including a Worker transferred away and back", () => {
  const evidence = periods();
  const observation = [...evidence.values()][5];
  observation.reviewDeadline = null;
  expect(assess(evidence).kind).toBe("insufficient-evidence");
  observation.reviewDeadline = start + 5 * day / 3 + 800;
  for (const key of ["role", "workload", "source"] as const) {
    const original = observation[key];
    observation[key] = key === "source" ? "" : "unlike";
    expect(assess(evidence).kind).toBe("insufficient-evidence");
    observation[key] = original;
  }
  const expected = transferWorker({ expected: workerResponsibility("beta"), managerId: "north" });
  expect(assess(evidence).kind).toBe("insufficient-evidence");
  transferWorker({ expected, managerId: chief });
  expect(assess(evidence).kind).toBe("insufficient-evidence");
  expect(assessChiefSupervision({ managerId: "north", periodMs: day, evidence }).kind).toBe("insufficient-evidence");
  expect(assessChiefSupervision({ managerId: chief, periodMs: day / 3, evidence }).kind).toBe("insufficient-evidence");
});

it("does not attribute one slow period or isolated misses to a larger Team", () => {
  const evidence = periods(index => index >= 6 || index === 4);
  expect(assess(evidence)).toMatchObject({ kind: "no-persistent-pressure", declines: [] });
  const observation = [...evidence.values()][3];
  observation.quality = "correction";
  expect(assess(evidence)).toMatchObject({ kind: "management-pressure", declines: ["corrections"] });
});

it("identifies even a single constrained assignment and never treats unknown resources as clear", () => {
  const evidence = periods();
  const [delegationId, observation] = [...evidence][4];
  for (const resource of ["funding", "network", "hardware", "provider"] as const) {
    observation.resources[resource] = "constrained";
    expect(assess(evidence)).toMatchObject({
      kind: "resource-constrained",
      constraints: [{ delegationId, source: "observations-4", resource }],
    });
    observation.resources[resource] = "unknown";
    expect(assess(evidence).kind).toBe("insufficient-evidence");
    observation.resources[resource] = "clear";
  }
  evidence.delete(delegationId);
  expect(assess(evidence).kind).toBe("insufficient-evidence");
  expect(teamRevision()).toBe(0);
});

it("shows a recorded provider outage even when the last review has not run", () => {
  const evidence = periods(undefined, true);
  expect(assess(evidence).kind).toBe("insufficient-evidence");
  const [delegationId, observation] = [...evidence][8];
  observation.resources.provider = "constrained";
  expect(assess(evidence)).toMatchObject({
    kind: "resource-constrained", constraints: [{ delegationId, source: "observations-8", resource: "provider" }],
  });
});
