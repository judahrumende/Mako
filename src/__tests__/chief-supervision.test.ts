import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { assessChiefSupervision } from "../chief-supervision.js";
import { delegationTools } from "../agent/delegation-tools.js";
import { privateWrite } from "../private-storage.js";
import { createDashboardServer } from "../dashboard/server.js";
import { submitAgentMessage, submitAutomaticAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { conversationJobId, withConversationAgent } from "../conversations/conversation-records.js";
import { delegateWork, reconcileDelegations, reviseDelegatedWork } from "../conversations/delegation-service.js";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
import { fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { conversationJobKind, JobStore } from "../state/jobs.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { promoteChief, teamRevision, transferWorker, workerResponsibility } from "../team-ownership.js";
import type Database from "better-sqlite3";

let chief: string;
const day = 86_400_000;
const start = Date.UTC(2026, 2, 1);
let home: string;

beforeEach(async () => {
  chief = "chief-of-staff";
  home = mkdtempSync(path.join(tmpdir(), "chief-supervision-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  for (const id of [chief, "alpha", "beta", "gamma", "north"]) {
    await createConfiguredAgent({ id, name: id, instructions: "Private instructions", openRouterKey: "fixture", teamChief: id === "north" });
    setUnattended(agentDirectory(id), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  }
  vi.useFakeTimers({ toFake: ["Date"] });
});

async function formTeams() {
  await createConfiguredAgent({ id: "south", name: "south", instructions: "Manage checks", openRouterKey: "fixture", teamChief: true });
  setUnattended(agentDirectory("south"), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 100_000 });
  const { fields, policyVersion } = operatingMandate();
  const terms = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.options[0]]));
  confirmOperatingMandate({ policyVersion, expectedRevision: 0, confirm: true,
    terms: { ...terms, manageTeams: true, monthlyUsdCents: 500, openAi: true } });
  promoteChief({ expectedRevision: 0,
    first: { managerId: "south", workers: ["alpha", "beta"] },
    second: { managerId: "north", workers: ["gamma"] },
  });
  chief = "south";
}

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

function periods({ pendingLast = false, extraBaseline = false,
  corrections = new Set<number>(), measured = true, tighten = false } = {}) {
  const evidence = [];
  for (const index of [0, 1, 2, ...(extraBaseline ? [2.5] : []), 3, 4, 5, 6, 7, 8]) {
    const now = start + index * day / 3;
    const wait = 100;
    const worker = index === 2.5 ? "gamma" : index >= 3 && index % 3 === 1 ? "beta" : "alpha";
    vi.setSystemTime(now);
    const id = randomUUID();
    submitAutomaticAgentMessage(chief, { id, text: `Check batch ${index}`, workMode: "files" });
    vi.setSystemTime(now + wait);
    const review = { role: "checker", workload: "one batch", allowanceMs: tighten && index >= 3 ? 50 : 300 };
    const row = complete(chief, id, (db, scope) =>
      delegateWork(db, scope, worker, `Check batch ${index}`, () => {}, measured ? review : undefined));
    complete(worker, row.workerMessageId, () => {});
    reconcileDelegations();
    vi.setSystemTime(now + 2 * wait);
    if (!pendingLast || index < 8) {
      const revision = complete(chief, row.resultMessageId, (db, scope) => corrections.has(index)
        ? reviseDelegatedWork(db, scope, row.id, "Correct the count.", () => {}) : undefined);
      if (revision) {
        complete(worker, revision.workerMessageId, () => {});
        reconcileDelegations();
        complete(chief, revision.resultMessageId, () => {});
      }
    }
    const scope = { managerId: chief, workerId: worker, originJobId: row.originJobId, delegationId: row.id };
    const terms = { ...scope, setAt: row.createdAt, ...review };
    const sample = { ...scope, from: now, until: Date.now(), blockedMs: { funding: 0, network: 0, provider: 0, hardware: 0 } };
    const save = () => {
      privateWrite(`dispatch-delays-${row.id}.json`, JSON.stringify(sample));
    };
    evidence.push({ terms, sample, save, resultMessageId: row.resultMessageId });
  }
  vi.setSystemTime(start + 3 * day);
  return evidence;
}

function assess() {
  return assessChiefSupervision({ managerId: chief, periodMs: day });
}

const standardTiming = (_period: number, _index: number) => ({ gap: 0, run: 200 });

function assignedBatches({ tighten = false, clusterAfter = 1, unlike = "",
  timing = standardTiming, reviewTiming = standardTiming } = {}) {
  for (const period of [0, 1, 2]) {
    const at = start + period * day;
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const submit = (id: string) => {
      const conversation = updateAgentConversation(chief, { id: randomUUID() });
      submitAgentMessage(chief, conversation.id, { id, text: "Check one batch", workMode: "files" });
    };
    vi.setSystemTime(at);
    const pending: string[] = [];
    const finishReview = (id: string, index: number) => {
      const { gap, run } = reviewTiming(period, index);
      vi.setSystemTime(Date.now() + gap);
      complete(chief, id, () => vi.setSystemTime(Date.now() + run));
    };
    if (period >= clusterAfter) ids.forEach(submit);
    for (const [index, id] of ids.entries()) {
      if (period < clusterAfter) submit(id);
      const { gap, run } = timing(period, index);
      vi.setSystemTime(Date.now() + gap);
      const workerId = period && index === 1 ? "beta" : "alpha";
      const assignment = complete(chief, id, (db, scope) => {
        vi.setSystemTime(Date.now() + run);
        const tool = delegationTools(db, scope, () => {}).get("delegate_work")!;
        const review = { role: "checker", workload: "one-batch", allowanceMs: period && tighten ? 100 : 300 };
        const result = JSON.parse(tool.run(JSON.stringify({ workerId, task: "Check one batch",
          review: period && unlike ? { ...review, [unlike]: "different" } : review })));
        expect(result.state).toBe("queued");
        return result.id;
      });
      complete(workerId, assignment, () => {});
      reconcileDelegations();
      const review = withConversationAgent(chief, db => db.prepare<[string], { id: string }>(
        "SELECT id FROM chief_messages WHERE delegationId=?").get(assignment)!);
      if (period >= clusterAfter) pending.push(review.id);
      else finishReview(review.id, index);
    }
    pending.forEach(finishReview);
  }
  vi.setSystemTime(start + 3 * day);
}

it.each([0, 1])("does not blame the Chief when idle time moves to short assignment %i", short => {
  assignedBatches({ clusterAfter: 3, timing: (period, index) => ({
    gap: index === (period ? short : 2) ? 500 : 0,
    run: index === 2 ? 1000 : 100,
  }) });
  expect(assess().kind).toBe("insufficient-evidence");
});

it("does not attribute missed deadlines to the Chief when review gaps and runtimes change partners", () => {
  assignedBatches({ clusterAfter: 3, reviewTiming: (period, index) => ({
    gap: index === 0 ? 0 : 200,
    run: index === (period ? 0 : 1) ? 100 : 200,
  }) });
  expect(assess().kind).toBe("insufficient-evidence");
});

it("does not attribute a longer median assignment wait to unchanged median Chief contention", () => {
  assignedBatches({ clusterAfter: 0, timing: (period, index) => ({
    gap: 0, run: index === (period ? 1 : 2) ? 1000 : 100,
  }) });
  expect(assess()).toMatchObject({ kind: "no-persistent-pressure", declines: [],
    periods: [{ assignmentWaitMs: 200 }, { assignmentWaitMs: 1100 }, { assignmentWaitMs: 1100 }] });
});

it("recognizes contention when the same assignment runtimes arrive in another order", () => {
  assignedBatches({ timing: (period, index) => ({
    gap: 0, run: index === (period ? 1 : 2) ? 1000 : 100,
  }) });
  expect(assess()).toMatchObject({ kind: "management-pressure", declines: expect.arrayContaining(["assignmentWaitMs"]) });
});

it("compares normal assignments queued behind other Chief work without supplied telemetry", () => {
  assignedBatches();
  const report = assess();
  expect(report).toMatchObject({ kind: "management-pressure", declines: ["assignmentWaitMs", "reviewWaitMs", "missedDeadlines"],
    periods: [
      { reports: 1, assignmentWaitMs: 200, reviewWaitMs: 0, corrections: 0, missedDeadlines: 0 },
      { reports: 2, assignmentWaitMs: 400, reviewWaitMs: 400, corrections: 0, missedDeadlines: 3 },
      { reports: 2, assignmentWaitMs: 400, reviewWaitMs: 400, corrections: 0, missedDeadlines: 3 },
    ] });
  expect(assess()).toEqual(report);
  expect(teamRevision()).toBe(0);
});

it("rejects unobserved waits", () => {
  assignedBatches({ timing: period => ({ gap: period ? 500 : 0, run: 200 }) });
  expect(assess().kind).toBe("insufficient-evidence");
});

it.each([{ tighten: true }, { unlike: "role" }, { unlike: "workload" }])("rejects changed terms %j", options => {
  assignedBatches(options);
  expect(assess().kind).toBe("insufficient-evidence");
});

it.each([false, true])("dates a Worker throttle before next-day reconciliation, pending Owner review %s", async pending => {
  await formTeams();
  vi.setSystemTime(start);
  const id = randomUUID();
  submitAutomaticAgentMessage(chief, { id, text: "Check the batch", workMode: "files" });
  const row = complete(chief, id, (db, scope) => delegateWork(db, scope, "alpha", "Check the batch", () => {}));
  const now = start + 100;
  vi.setSystemTime(now);
  withConversationAgent("alpha", db => {
    const jobs = new JobStore(db);
    const job = jobs.get(row.workerJobId)!;
    const claim = jobs.claimDashboardJob(row.workerMessageId, job.prompt, now, now + 60_000, conversationJobKind("alpha"));
    if (claim.kind !== "fresh") throw new Error("Worker unavailable.");
    if (pending) jobs.markEffect(claim.job);
    jobs.interrupt(claim.job, { kind: "definitive-throttle", description: "Private reason" }, "fail");
  });
  vi.setSystemTime(start + day);
  reconcileDelegations();
  if (pending) {
    expect(assess().kind).toBe("resource-constrained");
    withConversationAgent("alpha", db => new JobStore(db).review(row.workerJobId, "failed"));
    reconcileDelegations();
  }
  transferWorker({ expected: workerResponsibility("alpha"), managerId: "north" });
  vi.setSystemTime(start + 3 * day);
  expect(assess()).toEqual({ kind: "resource-constrained",
    constraints: [{ delegationId: row.id, resource: "provider", source: row.workerJobId, observedAt: now }] });
  expect(assessChiefSupervision({ managerId: "north", periodMs: day }).kind).toBe("insufficient-evidence");
});

it("does not shrink a four-assignment baseline when its second Worker transfers out", async () => {
  await formTeams();
  transferWorker({ expected: workerResponsibility("gamma"), managerId: chief });
  const evidence = periods({ extraBaseline: true });
  evidence[3].sample.blockedMs.provider = 100;
  evidence[3].save();
  expect(assess().kind).toBe("resource-constrained");
  transferWorker({ expected: workerResponsibility("gamma"), managerId: "north" });
  expect(assess()).toMatchObject({ kind: "resource-constrained",
    constraints: [{ resource: "provider", delegationId: evidence[3].sample.delegationId }] });
  expect(assessChiefSupervision({ managerId: "north", periodMs: day }).kind).toBe("insufficient-evidence");
  evidence[3].sample.blockedMs.provider = 0;
  evidence[3].save();
  expect(assess().kind).toBe("insufficient-evidence");
});

it("does not blame identical review times on growth when deadlines tighten", () => {
  periods({ tighten: true });
  expect(assess().kind).toBe("insufficient-evidence");
});

it("excludes a legacy Worker outcome resolved by the Owner", () => {
  const evidence = periods();
  withConversationAgent(chief, db => db.prepare(
    "UPDATE chief_delegations SET error='Resolved by operator.' WHERE id=?").run(evidence[0].terms.delegationId));
  expect(assess().kind).toBe("insufficient-evidence");
});

it("does not diagnose pressure from caller claims without local source records", () => {
  const evidence = new Map(periods({ measured: false }).map(({ terms }) => [terms.delegationId, {
    source: "unverified", role: terms.role, workload: terms.workload,
    reviewDeadline: terms.setAt + terms.allowanceMs, quality: "accepted",
    resources: { funding: "clear", network: "clear", provider: "clear", hardware: "clear" },
  }]));
  const input = { managerId: chief, periodMs: day, evidence };
  expect(assessChiefSupervision(input).kind).toBe("insufficient-evidence");
});

it("exposes the diagnosis on the local Chief route only for comparable evidence", async () => {
  await formTeams();
  assignedBatches();
  const server = createDashboardServer();
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener address");
    const url = `http://127.0.0.1:${address.port}/api/agents/${chief}/supervision`;
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: "management-pressure" });
    transferWorker({ expected: workerResponsibility("beta"), managerId: "north" });
    expect(await (await fetch(url)).json()).toMatchObject({ kind: "insufficient-evidence" });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("rejects sparse periods, including a Worker transferred away and back", async () => {
  await formTeams();
  assignedBatches();
  expect(assess().kind).toBe("management-pressure");
  expect(assessChiefSupervision({ managerId: chief, periodMs: day / 3 }).kind).toBe("insufficient-evidence");
  const expected = transferWorker({ expected: workerResponsibility("beta"), managerId: "north" });
  expect(assess().kind).toBe("insufficient-evidence");
  transferWorker({ expected, managerId: chief });
  expect(assess().kind).toBe("insufficient-evidence");
  expect(assessChiefSupervision({ managerId: "north", periodMs: day }).kind).toBe("insufficient-evidence");
});

it("does not attribute one slow period to a larger Team", () => {
  assignedBatches({ clusterAfter: 2 });
  expect(assess()).toMatchObject({ kind: "no-persistent-pressure", declines: [] });
});

it("counts actual Chief revisions even when waiting times are unchanged", () => {
  periods({ corrections: new Set([3, 4, 6, 7]) });
  expect(assess()).toMatchObject({ kind: "management-pressure", declines: ["corrections"],
    periods: [{ corrections: 0 }, { corrections: 2 }, { corrections: 2 }] });
});

it("identifies even a single constrained assignment and never treats unknown resources as clear", () => {
  const evidence = periods();
  const { sample, save } = evidence[4];
  const { delegationId } = sample;
  for (const resource of ["funding", "network", "hardware", "provider"] as const) {
    sample.blockedMs[resource] = 100;
    save();
    expect(assess()).toMatchObject({
      kind: "resource-constrained",
      constraints: [{ delegationId, resource, ms: 100, from: sample.from, until: sample.until }],
    });
    sample.blockedMs[resource] = -1;
    save();
    expect(assess().kind).toBe("insufficient-evidence");
    sample.blockedMs[resource] = 0;
  }
  sample.managerId = "north";
  sample.blockedMs.provider = 100;
  save();
  expect(assess().kind).toBe("insufficient-evidence");
  expect(teamRevision()).toBe(0);
});

it("shows a recorded provider outage even when the last review has not run", () => {
  const { sample, save } = periods({ pendingLast: true })[8];
  expect(assess().kind).toBe("insufficient-evidence");
  sample.blockedMs.provider = 100;
  save();
  expect(assess()).toMatchObject({
    kind: "resource-constrained", constraints: [{ delegationId: sample.delegationId, resource: "provider" }],
  });
});

it("reports a recorded provider throttle without a capacity collector", () => {
  const { sample, resultMessageId } = periods({ pendingLast: true, measured: false })[8];
  const now = sample.until;
  vi.setSystemTime(now);
  const reviewId = conversationJobId(chief, resultMessageId);
  withConversationAgent(chief, db => {
    const jobs = new JobStore(db);
    const review = jobs.get(reviewId)!;
    const claim = jobs.claimDashboardJob(resultMessageId, review.prompt, now, now + 60_000, conversationJobKind(chief));
    if (claim.kind !== "fresh") throw new Error("Review unavailable.");
    jobs.interrupt(claim.job, { kind: "definitive-throttle", description: "Rate limit." }, "fail");
  });
  vi.setSystemTime(start + 3 * day);
  expect(assess()).toMatchObject({
    kind: "resource-constrained",
    constraints: [{ delegationId: sample.delegationId, resource: "provider", source: reviewId, observedAt: now }],
  });
});
