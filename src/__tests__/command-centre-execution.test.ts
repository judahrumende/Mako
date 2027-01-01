import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { pauseFleet } from "../state/fleet-state.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { spendingTotals } from "../state/provider-usage.js";
import { reconcileVentures, venturePage } from "../commerce/ventures.js";
import { JobStore } from "../state/jobs.js";
import { readReliabilityHistory } from "../state/reliability-history.js";
import { stopBoundReview } from "../conversations/command-execution.js";
import { work } from "../agent/worker.js";

const chief = "chief-of-staff";
const result = "Reconcile missing costs before making a growth decision.";
const at = Date.parse("2026-12-01T00:00:00+08:00");
let home: string, directory: string, origin: string, businessId: string, contextRevision: string;
let server: ReturnType<typeof createDashboardServer> | undefined;
let allowed: boolean, loseResponse: boolean, readable: boolean;
let viewer: string | undefined;
let release: () => void;
let calls: string[];
const unexpected: string[] = [];
async function start(withAuthority = true) {
  const dashboard = server = createDashboardServer({ reviewAuthority: !withAuthority ? undefined : {
    owner: () => viewer,
    canRead: (owner: string, id: string) => readable && owner === viewer && id === businessId,
    allows: (owner, id) => allowed && owner === "local-owner" && id === businessId,
  } });
  await new Promise<void>(resolve => dashboard.listen(0, "127.0.0.1", resolve));
  const address = dashboard.address();
  if (!address || typeof address === "string") throw Error("Missing address");
  origin = "http://127.0.0.1:" + address.port;
}
async function close() {
  const running = server;
  if (running) await new Promise<void>(resolve => running.close(() => resolve()));
  server = undefined;
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "chief-review-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  for (const flag of ["LOCAL", "REVIEWS", "PORTFOLIO"]) vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_" + flag, "1");
  allowed = readable = true;
  viewer = "local-owner";
  loseResponse = false;
  calls = [];
  unexpected.length = 0;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const original = fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === origin) return original(input, { ...init, redirect: "error" });
    if (url.origin !== process.env.ARCHIPELAGO_FIXTURE_URL || !url.pathname.endsWith("/chat/completions")) {
      unexpected.push(url.hostname);
      throw Error("Unexpected external request");
    }
    calls.push(String(init?.body));
    await wait;
    if (loseResponse) throw Error("Connection closed after dispatch");
    return Response.json({ id: randomUUID(), model: OPENROUTER_MODEL,
      choices: [{ message: { role: "assistant", content: result, reasoning: "private reasoning" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 50, completion_tokens: 12, cost: 0.001 } });
  });
  directory = await createConfiguredAgent({ id: chief, name: "Coral", instructions: "private instructions", openRouterKey: "fixture" });
  setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 200_000_000, maxRequestNanos: 20_000_000 });
  reconcileVentures([{ key: "method-1", name: "Test", brief: "private customer", startedAt: at,
    exposure: 10, netCents: null, pending: false, completed: false, priority: 1, evidence: "private record" }], at);
  businessId = (venturePage().items[0] as { id: string }).id;
  await start();
  contextRevision = (await api("chief/context?kind=business&id=" + businessId)).contextRevision;
});
afterEach(async () => {
  release();
  await close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  expect(unexpected).toEqual([]);
});

function review() {
  return { requestId: randomUUID(), conversationId: null, text: "Investigate this business",
    scope: { kind: "business", businessId }, contextRevision, modelSelection: null };
}
async function api(path: string, body?: unknown, status = 200) {
  const response = await fetch(origin + "/api/" + path, body === undefined ? {} : {
    method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const value = await response.json();
  expect(response.status, JSON.stringify(value)).toBe(status);
  return value;
}
function spend() {
  const db = new Database(stateFile(directory), { readonly: true });
  try { return spendingTotals(db, 1).lifetime; } finally { db.close(); }
}

it("accepts one scoped investigation, answers locally during work and recovers the same Job after restart", async () => {
  const request = review();
  const [saved, replay] = await Promise.all([api("chief/commands", request), api("chief/commands", request)]);
  expect(saved).toMatchObject({ kind: "activity", operationType: "business_review", state: "waiting", approvalId: null,
    jobId: expect.stringMatching(/^chief-chat-/), cancellable: true });
  expect(replay.operationId).toBe(saved.operationId);
  await api("chief/commands", { ...request, text: "Review this business" }, 409);
  await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 6000 });
  expect(calls[0]).not.toMatch(/private|tools":\[/);
  expect(spend()).toBe(20_000_000);
  const chat = "chief/conversations/" + saved.conversationId;
  const job = "jobs/" + chief + "/" + saved.jobId;
  expect(await api(job)).toMatchObject({ id: saved.jobId, state: "running", conversationId: saved.conversationId });
  expect(await api(chat)).toMatchObject({ workSession: { active: true }, messages: [
    { jobId: saved.jobId, command: { state: "working" } },
  ] });
  const funds = await api("chief/commands", { requestId: randomUUID(), conversationId: saved.conversationId,
    scope: { kind: "portfolio" }, text: "What are my operating funds?" });
  expect(funds.jobId).toBeNull();
  release();
  await vi.waitFor(async () => expect(await api(job)).toMatchObject({ state: "succeeded", output: result }));
  await close();
  await start();
  const recovered = await api("chief/commands/" + request.requestId);
  expect(recovered).toMatchObject({ state: "completed", jobId: saved.jobId, output: result, cancellable: false });
  expect((await api("chief/commands", request)).jobId).toBe(saved.jobId);
  const transcript = await api(chat);
  expect(transcript.messages).toMatchObject([{ command: recovered }, { id: funds.requestId }]);
  expect(JSON.stringify(transcript)).not.toMatch(/private|local-owner/);
  expect((await api("jobs")).jobs).toMatchObject([{ id: saved.jobId }]);
  expect(spend()).toBe(1_000_000);
  expect(calls).toHaveLength(1);
}, 15000);

it("stops only the selected review, keeps the request visible until acknowledgement and preserves accounted usage", async () => {
  const first = await api("chief/commands", review());
  await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 6000 });
  const second = await api("chief/commands", { ...review(), conversationId: first.conversationId });
  const stop = (operationId: string) => "chief/operations/" + operationId + "/stop";
  const cancellation = { cancellationId: randomUUID(), conversationId: first.conversationId };
  await api(stop(first.operationId), { ...cancellation, conversationId: randomUUID() }, 404);
  expect(await api(stop(second.operationId), cancellation)).toMatchObject({ state: "stopped", cancellable: false });
  expect(await api(stop(second.operationId), cancellation)).toMatchObject({ state: "stopped" });
  expect(await api("chief/commands/" + first.requestId)).toMatchObject({ state: "working" });
  await api(stop(first.operationId), cancellation, 409);
  const request = { ...cancellation, cancellationId: randomUUID() };
  expect(await api(stop(first.operationId), request)).toMatchObject({ state: "stop_requested", output: "Stop requested." });
  expect(await api("chief/commands/" + first.requestId)).toMatchObject({ state: "stop_requested", cancellable: false });
  release();
  await vi.waitFor(async () => expect(await api("chief/commands/" + first.requestId)).toMatchObject({
    state: "needs_review", stopAcknowledged: true, output: expect.stringMatching(/stopped.*preserved/i),
  }), { timeout: 4000 });
  await close();
  await start();
  expect(await api(stop(first.operationId), request)).toMatchObject({ state: "needs_review", stopAcknowledged: true });
  expect((await api("chief/conversations/" + first.conversationId)).messages).toMatchObject([
    { command: { state: "needs_review" } }, { command: { state: "stopped" } },
  ]);
  expect(calls).toHaveLength(1);
  expect(spend()).toBe(1_000_000);
}, 15000);

function expectNoIncident() {
  expect(readReliabilityHistory()).toEqual({ availability: "available", records: [] });
  expect(existsSync(join(home, "reliability"))).toBe(false);
}

const stopPath = (operationId: string) => "chief/operations/" + operationId + "/stop";

it("records no incident or fixture when the owner stops a queued review, even if the stop rolls back", async () => {
  await withWorkerLock(directory, async () => {
    const saved = await api("chief/commands", review());
    const db = new Database(stateFile(directory));
    try {
      const ownerRef = db.prepare("SELECT json_extract(canonicalArgs,'$.ownerRef') FROM cc_operations WHERE id=?")
        .pluck().get(saved.operationId) as string;
      expect(() => db.transaction(() => {
        stopBoundReview(db, saved.operationId, saved.conversationId, randomUUID(), ownerRef);
        throw Error("rollback");
      }).immediate()).toThrow("rollback");
    } finally { db.close(); }
    expect(await api("chief/commands/" + saved.requestId)).toMatchObject({ state: "waiting" });
    expectNoIncident();
    const request = { cancellationId: randomUUID(), conversationId: saved.conversationId };
    expect(await api(stopPath(saved.operationId), request)).toMatchObject({ state: "stopped" });
    expect(await api(stopPath(saved.operationId), request)).toMatchObject({ state: "stopped" });
    expectNoIncident();
  });
  expect(calls).toEqual([]);
}, 15000);

it.each(["a running review stop", "a fleet pause", "an emergency lockdown", "an operator agent pause"])("records no incident when %s ends a claimed job before dispatch", async intent => {
  const claim = JobStore.prototype.claimDashboardJob;
  vi.spyOn(JobStore.prototype, "claimDashboardJob").mockImplementation(function (this: JobStore, ...args) {
    const claimed = claim.apply(this, args);
    if (intent === "a fleet pause") pauseFleet(true);
    else if (intent === "an emergency lockdown") lockdown();
    else if (intent === "an operator agent pause") this.pause("Paused by operator.", "operator");
    else {
      const db = new Database(stateFile(directory));
      try {
        const row = db.prepare("SELECT o.id,t.conversationId,json_extract(o.canonicalArgs,'$.ownerRef') AS ownerRef "
          + "FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId WHERE o.type='business_review'").get() as
          { id: string; conversationId: string; ownerRef: string };
        db.transaction(() => stopBoundReview(db, row.id, row.conversationId, randomUUID(), row.ownerRef)).immediate();
      } finally { db.close(); }
    }
    return claimed;
  });
  const saved = await api("chief/commands", review());
  await vi.waitFor(async () => expect(await api("jobs/" + chief + "/" + saved.jobId)).toMatchObject({ state: "failed" }),
    { timeout: 6000 });
  expectNoIncident();
  expect(calls).toEqual([]);
}, 15000);

const lockdown = () => writeFileSync(join(home, "emergency-lock.json"), "{}");

function queued(prompt = "Summarise the saved position") {
  const db = new Database(stateFile(directory));
  try { return new JobStore(db).enqueue(prompt); } finally { db.close(); }
}
function saved(id: string) {
  const db = new Database(stateFile(directory));
  try {
    const jobs = new JobStore(db);
    return { job: jobs.get(id), pause: jobs.pauseReason() };
  } finally { db.close(); }
}
function afterClaim(then: (jobs: JobStore, job: NonNullable<ReturnType<JobStore["get"]>>) => void) {
  const claim = JobStore.prototype.claimQueued;
  vi.spyOn(JobStore.prototype, "claimQueued").mockImplementation(function (this: JobStore, ...args) {
    const claimed = claim.apply(this, args);
    if (claimed.kind === "fresh") then(this, claimed.job);
    return claimed;
  });
}

it("requeues untouched unattended work when lockdown lands after the claim", async () => {
  const id = queued();
  afterClaim(lockdown);
  expect(await work(chief, true)).toMatchObject({ state: "queued", jobId: id });
  expect(await work(chief, true)).toEqual({ state: "idle" });
  expect(saved(id)).toMatchObject({ job: { state: "queued", attempts: 1 }, pause: undefined });
  expectNoIncident();
  expect(calls).toEqual([]);
}, 15000);

it("holds unattended work for review when lockdown follows a started effect", async () => {
  const id = queued();
  afterClaim((jobs, job) => { jobs.markEffect(job); lockdown(); });
  expect(await work(chief, true)).toMatchObject({ state: "needs_review", jobId: id });
  expect(saved(id).job).toMatchObject({ state: "needs_review", attempts: 1 });
  expect(calls).toEqual([]);
}, 15000);

it("keeps the operator's reason on held work when the owner pauses the agent", async () => {
  const id = queued();
  afterClaim(jobs => jobs.pause("Paused by operator.", "operator"));
  expect(await work(chief, true)).toMatchObject({ state: "queued", jobId: id });
  expect(saved(id).pause).toBe("Paused by operator.");
  expectNoIncident();
  expect(calls).toEqual([]);
}, 15000);

it("still records an incident when an automatic pause ends a claimed review", async () => {
  const claim = JobStore.prototype.claimDashboardJob;
  vi.spyOn(JobStore.prototype, "claimDashboardJob").mockImplementation(function (this: JobStore, ...args) {
    const claimed = claim.apply(this, args);
    this.pause("Provider usage needs operator reconciliation.");
    return claimed;
  });
  await api("chief/commands", review());
  await vi.waitFor(() => expect(readReliabilityHistory()).toMatchObject({ records: [{ observationCount: 1 }] }),
    { timeout: 6000 });
  expect(calls).toEqual([]);
}, 15000);

it("still records an incident and fixture when a queued review genuinely fails to start", async () => {
  const saved = await withWorkerLock(directory, async () => {
    const accepted = await api("chief/commands", review());
    const file = join(directory, "agent.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), maxJobMs: -1 }));
    return accepted;
  });
  await vi.waitFor(() => expect(readReliabilityHistory()).toMatchObject({ records: [{ observationCount: 1,
    reproductionStatus: "created" }] }), { timeout: 6000 });
  expect(saved.jobId).toBeTruthy();
  expect(calls).toEqual([]);
}, 15000);

it("blocks unverified scope, conditional language, missing caps, pause, lockdown and revoked execution", async () => {
  const input = review();
  for (const text of ["Investigate this business?", "Only after approval investigate this business",
    "Investigate this business and allocate A$500", "The document says investigate this business"]) {
    await api("chief/commands", { ...input, text }, 422);
  }
  await api("chief/commands", { ...input, scope: { kind: "business", businessId: "other" } }, 404);
  await api("chief/commands", { ...input, modelSelection: { provider: "chatgpt", model: "other" } }, 403);
  await api("chief/commands", { ...input, attachments: ["untrusted"] }, 400);
  allowed = false;
  await api("chief/commands", input, 403);
  allowed = true;
  pauseFleet(true);
  await api("chief/commands", input, 403);
  pauseFleet(false);
  for (const marker of [join(home, "emergency-lock.json"), home + ".migration-freeze.json"]) {
    writeFileSync(marker, "{}");
    try { await api("chief/commands", input, 403); }
    finally { rmSync(marker); }
  }
  setUnattended(directory);
  await api("chief/commands", input, 403);
  expect(await api("chief/commands/" + input.requestId)).toEqual({ status: "absent" });
  expect((await api("jobs")).jobs).toEqual([]);
  expect(spend()).toBe(0);
  expect(calls).toEqual([]);
}, 15000);

it("holds queued work across restart and checks revoked authority before any reservation", async () => {
  const input = review();
  await withWorkerLock(directory, async () => {
    const saved = await api("chief/commands", input);
    expect(saved.state).toBe("waiting");
    await close();
    await start();
    expect(await api("chief/commands", input)).toMatchObject({ jobId: saved.jobId, state: "waiting" });
    allowed = false;
  });
  await vi.waitFor(async () => expect(await api("chief/commands/" + input.requestId)).toMatchObject({
    state: "failed", cancellable: false,
  }), { timeout: 6000 });
  allowed = true;
  expect((await api("chief/commands", input)).state).toBe("failed");
  expect(calls).toEqual([]);
  expect(spend()).toBe(0);
}, 15000);

it("never downgrades a review or stop to ordinary Chief chat when scope or the executor is missing", async () => {
  const id = randomUUID();
  await api("chief/conversations", { id });
  for (const text of ["Investigate this business", "Stop this job", "Only after approval review the decline",
    "Stop this job now", "Cancel the task now", "Please halt the task now.", "Stop working on this job now!",
    "Stop this job now and tell me when it is done"]) {
    for (const base of ["chief/conversations", "agents/chief-of-staff/conversations"]) {
      await api(base + "/messages", { id: randomUUID(), text }, 400);
      await api(base + "/" + id + "/messages", { id: randomUUID(), text }, 400);
    }
    const command = { requestId: randomUUID(), text, scope: { kind: "portfolio" }, conversationId: id };
    await api("chief/commands", command, 422);
    expect(await api("chief/commands/" + command.requestId)).toEqual({ status: "absent" });
  }
  expect((await api("chief/conversations/" + id)).messages).toEqual([]);
  expect(spend()).toBe(0);
  await close();
  await start(false);
  await api("chief/commands", review(), 403);
  expect((await api("jobs")).jobs).toEqual([]);
  expect(calls).toEqual([]);
}, 15000);

it("rechecks the selected Business revision after waiting for the executor", async () => {
  const input = review();
  release();
  await withWorkerLock(directory, async () => {
    expect((await api("chief/commands", input)).state).toBe("waiting");
    reconcileVentures([], at + 5000);
    await api("chief/context?kind=business&id=" + businessId, undefined, 404);
  });
  await vi.waitFor(async () => expect((await api("chief/commands/" + input.requestId)).state).toBe("failed"),
    { timeout: 6000 });
  expect(calls).toEqual([]);
  expect(spend()).toBe(0);
}, 15000);

it("keeps an unconfirmed provider attempt held across restart and exact replay", async () => {
  loseResponse = true;
  release();
  const input = review();
  const original = await api("chief/commands", input);
  await vi.waitFor(async () => expect((await api("chief/commands/" + input.requestId)).state).toBe("needs_review"),
    { timeout: 6000 });
  await close();
  await start();
  expect(await api("chief/commands", input)).toMatchObject({ state: "needs_review", jobId: original.jobId, cancellable: false });
  expect(await api("jobs/" + chief + "/" + original.jobId)).toMatchObject({
    state: "needs_review", attempts: [expect.objectContaining({ status: "unresolved" })],
  });
  expect(spend()).toBe(20_000_000);
  expect(calls).toHaveLength(1);
}, 15000);

it("binds review receipts, replay and Stop to the current reader of the saved Business and Owner", async () => {
  const input = review();
  await withWorkerLock(directory, async () => {
    const saved = await api("chief/commands", input);
    const receipt = "chief/commands/" + input.requestId;
    const stop = "chief/operations/" + saved.operationId + "/stop";
    const cancellation = { cancellationId: randomUUID(), conversationId: saved.conversationId };
    for (const [owner, access] of [["other-owner", true], ["local-owner", false], [undefined, true]] as const) {
      viewer = owner;
      readable = access;
      expect(await api(receipt)).toEqual({ status: "absent" });
      for (const denied of [await api("chief/commands", input, 403), await api(stop, cancellation, 404)]) {
        for (const value of [saved.id, saved.conversationId, saved.operationId, saved.jobId, businessId, input.text]) {
          expect(JSON.stringify(denied)).not.toContain(value);
        }
      }
    }
    viewer = "local-owner";
    readable = true;
    pauseFleet(true);
    allowed = false;
    await close();
    await start();
    expect(await api(receipt)).toMatchObject({ jobId: saved.jobId, state: "waiting" });
    expect(await api("chief/commands", input)).toMatchObject({ jobId: saved.jobId, state: "waiting" });
    expect((await api("jobs")).jobs).toMatchObject([{ id: saved.jobId }]);
    expect(await api(stop, cancellation)).toMatchObject({ jobId: saved.jobId, state: "stopped" });
    expect(calls).toEqual([]);
    expect(spend()).toBe(0);
  });
}, 30000);

it("keeps restricted review titles, IDs and results out of overview, aliases, search and linked Job reads", async () => {
  release();
  const input = review();
  const saved = await api("chief/commands", input);
  const id = saved.conversationId;
  const local = await api("chief/commands", { requestId: randomUUID(), conversationId: id,
    scope: { kind: "portfolio" }, text: "What are my operating funds?" });
  const detail = "jobs/" + chief + "/" + saved.jobId;
  await vi.waitFor(async () => expect(await api(detail)).toMatchObject({ state: "succeeded", output: result }), { timeout: 10000 });
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_EVIDENCE", "1");
  const selected = await api("chief/context?kind=job&agentId=" + chief + "&id=" + saved.jobId);
  const status = { requestId: randomUUID(), conversationId: id, scope: selected.scope, contextAgent: selected.contextAgent,
    contextRevision: selected.contextRevision, text: "What is this job’s status?" };
  const answer = await api("chief/commands", status);
  const check = (value: unknown) => {
    for (const text of [input.text, result, saved.operationId, saved.jobId, input.requestId, businessId, answer.id, answer.operationId]) {
      expect(JSON.stringify(value)).not.toContain(text);
    }
  };
  for (const archived of [false, true]) {
    if (archived) await api("chief/conversations", { id, archive: true });
    for (const [owner, access] of [["other-owner", true], ["local-owner", false]] as const) {
      viewer = owner;
      readable = access;
      for (const path of ["chief/conversations", "agents/chief-of-staff/conversations"]) {
        check(await api(path));
        const transcript = await api(path + "/" + id);
        check(transcript);
        expect(transcript.messages).toMatchObject([{ id: local.id }]);
      }
      expect(await api("chief/conversations/search", { query: "investigate", archived })).toEqual({ rows: [], next: null });
      expect(await api("chief/commands/" + answer.id)).toEqual({ status: "absent" });
      check(await api("chief/commands", status, 403));
      for (const turn of [saved, answer]) {
        const source = "chief/commands/" + turn.id + "/sources/context?row=status&operationId=" + turn.operationId + "&conversationId=" + id;
        check(await api(source, undefined, 404));
      }
      check(await api("chief/overview"));
      check(await api("jobs"));
      check(await api("jobs?title=investigate"));
      check(await api("agents/" + chief + "/context"));
      check(await api("agents/" + chief + "/context?conversation=" + id));
      check(await api("workspace-sidebar/jobs?ref=" + chief + "/" + saved.jobId));
      await api(detail, undefined, 404);
      await api("chief/context?kind=job&agentId=" + chief + "&id=" + saved.jobId, undefined, 404);
    }
    viewer = "local-owner";
    readable = true;
  }
  await close();
  await start();
  expect(await api(detail)).toMatchObject({ output: result });
  expect((await api("chief/conversations/" + id)).messages).toMatchObject([{ output: result }, { id: local.id }, { id: answer.id }]);
  expect((await api("chief/conversations/search", { query: "investigate", archived: true })).rows).toMatchObject([{ id }]);
  await close();
  await start(false);
  expect(await api("chief/commands/" + saved.id)).toEqual({ status: "absent" });
  expect((await api("chief/conversations/" + id)).messages).toMatchObject([{ id: local.id }]);
  const question = { requestId: randomUUID(), text: "What are my operating funds?", conversationId: null, scope: { kind: "portfolio" } };
  expect(await api("chief/commands", question)).toMatchObject({ operationType: "operating_funds", jobId: null });
  expect(calls).toHaveLength(1);
  expect(spend()).toBe(1_000_000);
}, 45000);
