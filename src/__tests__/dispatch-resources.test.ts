import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, initializeAgent, setUnattended, stateFile } from "../local-config.js";
import { privateWrite } from "../private-storage.js";
import { jobAttempts } from "../state/provider-usage.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { recordCooldown } from "../inference/provider-cooldown.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { workspaceActivity } from "../jobs/workspace-reads.js";
import { dispatchQueue } from "../supervisor.js";
import { withRunningDispatch } from "./running-dispatch.js";
import { work } from "../agent/worker.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { agentConversation } from "../conversations/history.js";
import { withFleetLock } from "../dispatch-lock.js";
import { createDashboardServer } from "../dashboard/server.js";
import { orderOperations } from "../order-operations.js";
import { withFinance } from "../manual-finance.js";
import { pauseFleet } from "../state/fleet-state.js";
import { observePath } from "../state/connectivity.js";
import { observeDispatcher } from "../state/dispatcher-observations.js";
import { submitAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";

let home: string;
const MiB = 1024 ** 2;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-resources-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  vi.spyOn(os, "freemem").mockReturnValue(2048 * MiB);
  vi.spyOn(os, "loadavg").mockReturnValue([0, 0, 0]);
  vi.spyOn(fs, "statfsSync").mockReturnValue({ ...fs.statfsSync(home), bavail: 4096, bsize: MiB });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it.each([false, true])("shares one slot between a parent and two helpers (background=%s)", async background => {
  vi.mocked(os.freemem).mockReturnValue(256 * MiB);
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft.", openRouterKey: "fixture" });
  setUnattended(directory, { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 10_000_000, maxRequestNanos: 1_000_000 });
  const chat = randomUUID();
  updateAgentConversation("alpha", { id: chat });
  submitAgentMessage("alpha", chat, { id: randomUUID(), text: "Review both.", workMode: "files" });
  let active = 0;
  let peak = 0;
  let first = true;
  vi.stubGlobal("fetch", async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    const calls = first ? ["First", "Second"].map(task => ({ id: randomUUID(), type: "function",
      function: { name: "spawn_subagent", arguments: JSON.stringify({ title: task, task, background, fileAccess: "none" }) } })) : [];
    first = false;
    return Response.json({ id: randomUUID(), model: OPENROUTER_MODEL,
      usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.000001 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
        message: calls.length ? { tool_calls: calls } : { content: "Completed." } }] });
  });
  await dispatchAgentMessage("alpha");
  const message = agentConversation("alpha", chat).messages[0]!;
  expect(message.state).toBe("succeeded");
  expect(message.subagents.map(child => child.status)).toEqual(["succeeded", "succeeded"]);
  expect(peak).toBe(1);
});

it("keeps unfunded work queued until the mandate and the agent both have room", async () => {
  const directory = await initializeAgent("alpha", "Draft.");
  await initializeAgent("idle", "Wait.");
  const ids = ["idle", "alpha"];
  const terms = { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
    openAi: true, tavily: true, agentMail: true, inboundOnly: true,
    monthlyAudCents: 0, reserveAudCents: 0, growthPercent: 0 };
  const confirm = (expectedRevision: number, monthlyUsdCents: number) => confirmOperatingMandate({
    confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision, terms: { ...terms, monthlyUsdCents },
  });
  const limits = { dailyLimitNanos: 1_000_000, lifetimeLimitNanos: 1_000_000, maxRequestNanos: 1_000_000 };
  setUnattended(directory, limits);
  const request = vi.fn(async () => Response.json({
    id: "fixture-answer", model: OPENROUTER_MODEL, usage: { prompt_tokens: 30, completion_tokens: 8, cost: 0.001 },
    choices: [{ message: { content: "Draft complete." } }],
  }));
  vi.stubGlobal("fetch", request);
  const db = createDatabase(stateFile(directory));
  try {
    const jobs = new JobStore(db.raw);
    const id = jobs.enqueue("Draft.", Date.now());
    confirm(0, 0);
    expect((await dispatchQueue(ids, "supervisor")).ids).toEqual([]);
    expect(workspaceActivity().dispatcher.reason).toMatch(/funding/i);
    expect(jobs.get(id)).toMatchObject({ attempts: 0 });
    expect(request).not.toHaveBeenCalled();
    confirm(1, 500);
    expect((await dispatchQueue(ids, "supervisor")).ids).toEqual(["alpha"]);
    expect(await work("alpha", true)).toMatchObject({ state: "succeeded", jobId: id });
    jobs.enqueue("Next draft.", Date.now());
    expect((await dispatchQueue(ids, "supervisor")).ids).toEqual([]);
    expect(workspaceActivity().dispatcher.reason).toMatch(/funding/i);
    expect(request).toHaveBeenCalledTimes(1);
    expect(jobAttempts(db.raw, id)).toMatchObject([{ costNanos: 1_000_000 }]);
  } finally { db.close(); }
});

it("does not offer the final allowance twice or clear a separate Owner pause", async () => {
  confirmOperatingMandate({ confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision: 0,
    terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
      openAi: true, tavily: true, agentMail: true, inboundOnly: true,
      monthlyAudCents: 0, monthlyUsdCents: 500, reserveAudCents: 0, growthPercent: 0 } });
  privateWrite("business-sales.json", JSON.stringify({ market: "Australia", enabled: true, allowanceMills: 5000,
    reservedMills: 4999, reportedMills: 4999, unreportedReadCalls: 0,
    mailbox: null, pending: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString() }));
  const ids = ["research", "support"];
  for (const id of ids) {
    const directory = await initializeAgent(id, "Draft.");
    setUnattended(directory, { dailyLimitNanos: 1_000_000, lifetimeLimitNanos: 1_000_000, maxRequestNanos: 1_000_000 });
    const db = createDatabase(stateFile(directory));
    try {
      const jobs = new JobStore(db.raw);
      if (id === "support") jobs.enqueueOnce("reply", "Buyer reply", undefined, "message");
      else jobs.enqueue("Research", 1);
    } finally { db.close(); }
  }
  expect((await dispatchQueue(ids, "supervisor")).ids).toEqual(["support"]);
  pauseFleet(true);
  expect(await work("support", true)).toEqual({ state: "idle" });
  expect(workspaceActivity().dispatcher.fleetPaused).toBe(true);
  expect(workspaceActivity().summary.queued).toBe(2);
});

function connectFixture() {
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  privateWrite("chatgpt-session.json", JSON.stringify({
    clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture-plan",
    refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3_600_000, checkedAt: Date.now(),
    refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
  }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
}

it("keeps the longest concurrent provider cooldown after both writers exit", async () => {
  const entry = ["--import", "tsx", "--input-type=module", "-e"];
  const child = spawn(process.execPath, [...entry, `
    import fs from "node:fs";
    import { recordCooldown } from "./src/inference/provider-cooldown.ts";
    const rename = fs.renameSync;
    fs.renameSync = (...args) => {
      process.send("writing");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      rename(...args);
    };
    recordCooldown("openai", "alpha", new Response(null, { headers: { "Retry-After": "30" } }));
  `], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exit = once(child, "exit");
  await once(child, "message");
  const minimum = Date.now() + 120_000;
  recordCooldown("openai", "beta", new Response(null, { headers: { "Retry-After": "120" } }));
  expect(await exit).toEqual([0, null]);
  const reopened = execFileSync(process.execPath, [...entry, `
    import { cooldownUntil } from "./src/inference/provider-cooldown.ts";
    console.log(cooldownUntil("openai", "gamma"));
  `], { encoding: "utf8" });
  expect(Number(reopened)).toBeGreaterThanOrEqual(minimum);
});

it("starts a settled report before a chat when the dashboard regains one slot", async () => {
  connectFixture();
  const id = "supplier";
  const directory = await createConfiguredAgent({ id, name: "Supplier", instructions: "Draft.", provider: "openai" });
  const conversation = "55783b6a-69ac-4acd-b171-52dd577155ff";
  updateAgentConversation(id, { id: conversation });
  submitAgentMessage(id, conversation, { id: "846a192e-d2e8-4505-bc38-9c70920742cf", text: "Review" });
  withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  const orders = orderOperations(id);
  const invoice = await orders.issue({ id: "test-report", recipient: "buyer@example.net", optedIn: true,
    amountAud: "12.50", prompt: "Compare exports." });
  await orders.settle(invoice.id, { statementId: "test-bank", amountCents: 1250, receivedAt: Date.now() - 1000 });
  const request = vi.fn(async (url: string) => url.endsWith("/input_tokens")
    ? Response.json({ input_tokens: 40 })
    : new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: "api-answer", model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Report complete." }] }],
    } })}\n\n`));
  vi.stubGlobal("fetch", request);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const server = createDashboardServer();
  const db = createDatabase(stateFile(directory));
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    vi.mocked(os.freemem).mockReturnValue(32 * MiB);
    await vi.advanceTimersByTimeAsync(2000);
    expect(workspaceActivity().dispatcher.reason).toMatch(/memory/i);
    expect(request).not.toHaveBeenCalled();
    vi.mocked(os.freemem).mockReturnValue(256 * MiB);
    await vi.advanceTimersByTimeAsync(2000);
    const jobs = new JobStore(db.raw);
    await expect.poll(() => jobs.get(invoice.invoiceId)?.state).toBe("succeeded");
    expect(jobAttempts(db.raw, invoice.invoiceId)).toMatchObject([{ provider: "openai", status: "actual" }]);
    expect(workspaceActivity().summary.queued).toBe(2);
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});

it("protects a slow report count from faster research and resumes after funding returns", async () => {
  connectFixture();
  const confirm = (expectedRevision: number, monthlyUsdCents: number) => confirmOperatingMandate({
    confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision,
    terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
      openAi: true, tavily: true, agentMail: true, inboundOnly: true,
      monthlyAudCents: 0, monthlyUsdCents, reserveAudCents: 0, growthPercent: 0 },
  });
  confirm(0, 500);
  privateWrite("business-sales.json", JSON.stringify({ market: "Australia", enabled: true, allowanceMills: 5000,
    reservedMills: 4998, reportedMills: 4998, unreportedReadCalls: 0,
    mailbox: null, pending: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString() }));
  const ids = ["research", "supplier"];
  for (const id of ids) await createConfiguredAgent({ id, name: id, instructions: id, provider: "openai" });
  withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  const orders = orderOperations("supplier");
  const invoice = await orders.issue({ id: "test-report", recipient: "buyer@example.net", optedIn: true,
    amountAud: "12.50", prompt: "Compare unique exports." });
  await orders.settle(invoice.id, { statementId: "test-bank", amountCents: 1250, receivedAt: Date.now() - 1000 });
  const generated: string[] = [];
  let release!: () => void;
  const slowCount = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const report = String(init.body).includes("Compare unique exports.");
    if (url.endsWith("/input_tokens")) {
      if (report) await slowCount;
      return Response.json({ input_tokens: 40 });
    }
    generated.push(report ? "report" : "research");
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: randomUUID(), model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Complete." }] }],
    } })}\n\n`);
  });
  const queue = () => dispatchQueue(ids, "dashboard");
  const runs = (await queue()).ids.map(id => work(id, true));
  let next;
  let staleDispatch;
  try {
    await new Promise(resolve => setImmediate(resolve));
    next = await queue();
    staleDispatch = await work("research", true);
  } finally { release(); }
  await Promise.all(runs);
  expect(generated).toEqual(["report"]);
  expect(next.ids).not.toContain("research");
  expect(staleDispatch).toMatchObject({ state: "queued", jobId: "initial-review" });
  const db = createDatabase(stateFile(path.join(home, "agents", "research")));
  try {
    expect(new JobStore(db.raw).pauseReason()).toBeUndefined();
    expect(jobAttempts(db.raw, "initial-review")).toEqual([]);
  } finally { db.close(); }
  expect((await queue()).ids).not.toContain("research");
  expect(workspaceActivity().dispatcher.reason).toMatch(/funding/i);
  confirm(1, 1000);
  expect((await queue()).ids).toContain("research");
  expect(await work("research", true)).toMatchObject({ state: "succeeded", jobId: "initial-review" });
  expect(generated).toEqual(["report", "research"]);
});

it("keeps the same queued job through a shared API cooldown, restart and an independent pause", async () => {
  connectFixture();
  const request = vi.fn(async () => new Response(null, { status: 429, headers: { "Retry-After": "60" } }));
  vi.stubGlobal("fetch", request);
  const ids = ["alpha", "beta", "idle"];
  await initializeAgent("idle", "Wait.");
  for (const id of ["alpha", "beta"]) {
    await createConfiguredAgent({ id, name: id, instructions: "Draft.", provider: "openai" });
  }
  expect(await work("alpha", true)).toMatchObject({ state: "queued", jobId: "initial-review" });
  const conversation = "55783b6a-69ac-4acd-b171-52dd577155ff";
  updateAgentConversation("beta", { id: conversation });
  submitAgentMessage("beta", conversation, { id: "846a192e-d2e8-4505-bc38-9c70920742cf", text: "Review", workMode: "files" });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10_000);
  expect(await dispatchQueue(ids, "dashboard")).toMatchObject({ ids: [], chatIds: [] });
  expect(workspaceActivity().dispatcher.reason).toMatch(/rate limit/i);
  expect(await work("beta", true)).toMatchObject({ state: "busy" });
  expect(await dispatchAgentMessage("beta")).toBe(false);
  expect(await work("beta", false, { requestId: "846a192e-d2e8-4505-bc38-9c70920742cd", prompt: "Review." })).toMatchObject({ state: "busy" });
  expect(request).toHaveBeenCalledTimes(1);
  const db = createDatabase(stateFile(path.join(home, "agents", "alpha")));
  try {
    const jobs = new JobStore(db.raw);
    jobs.pause("Owner paused");
    clock.mockReturnValue(Date.now() + 60_000);
    expect((await dispatchQueue(ids, "dashboard")).chatIds).toEqual(["beta"]);
    expect((await dispatchQueue(ids, "supervisor")).ids).toEqual(["beta"]);
    expect(jobs.get("initial-review")).toMatchObject({ state: "queued", attempts: 1 });
    expect(jobAttempts(db.raw, "initial-review")).toEqual([]);
    jobs.resume();
    expect((await dispatchQueue(ids, "supervisor")).ids).toEqual(["beta", "alpha"]);
  } finally { db.close(); }
});

it.each(["cooldown", "funding"])("resumes only the authorized fallback after a %s wait and restart", async reason => {
  connectFixture();
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft.", provider: "openai" });
  const confirm = (expectedRevision: number, monthlyUsdCents: number) => confirmOperatingMandate({
    confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision,
    terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
      openAi: true, tavily: true, agentMail: true, inboundOnly: true,
      monthlyAudCents: 0, monthlyUsdCents, reserveAudCents: 0, growthPercent: 0 },
  });
  if (reason === "cooldown") {
    recordCooldown("openai", "beta", new Response(null, { headers: { "Retry-After": "60" } }));
  } else {
    confirm(0, 500);
    privateWrite("business-sales.json", JSON.stringify({ market: "Australia", enabled: true, allowanceMills: 5000,
      reservedMills: 4999, reportedMills: 4999, unreportedReadCalls: 0,
      mailbox: null, pending: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString() }));
  }
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (new Headers(init.headers).get("Authorization") === "Bearer fixture-plan") {
      requests.push("plan");
      return new Response(null, { status: 403 });
    }
    if (url.endsWith("/input_tokens")) {
      requests.push("count");
      return Response.json({ input_tokens: 9000 });
    }
    requests.push("api");
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: randomUUID(), model: "gpt-6-luna", usage: { input_tokens: 9000, output_tokens: 5 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Complete." }] }],
    } })}\n\n`);
  });
  const chat = randomUUID();
  updateAgentConversation("alpha", { id: chat });
  submitAgentMessage("alpha", chat, { id: randomUUID(), text: "Review" });
  const tick = async () => {
    for (const id of (await dispatchQueue(["alpha"], "dashboard", true)).chatIds) await dispatchAgentMessage(id);
  };
  for (let i = 0; i < 10; i++) await tick();
  const waiting = reason === "cooldown" ? ["plan"] : ["plan", "count"];
  expect(requests).toEqual(waiting);
  const message = () => agentConversation("alpha", chat).messages[0]!;
  expect(message().state).toBe("queued");
  const reopened = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { dispatchQueue } from "./src/supervisor.ts";
    console.log(JSON.stringify((await dispatchQueue(["alpha"], "dashboard", true)).chatIds));
  `], { encoding: "utf8" });
  expect(JSON.parse(reopened)).toEqual([]);
  if (reason === "funding") confirm(1, 1000);
  else vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  await tick();
  await tick();
  expect(message().state).toBe("succeeded");
  expect(requests).toEqual([...waiting, "count", "api"]);
  const db = createDatabase(stateFile(directory));
  try {
    expect(jobAttempts(db.raw, message().jobId!)).toMatchObject([
      { provider: "chatgpt", status: "rejected" },
      { provider: "openai", status: "actual", fallbackReason: "ChatGPT returned HTTP 403." },
    ]);
  } finally { db.close(); }
}, 15_000);

it("does not fall back to a cooling API after a subscription rejection", async () => {
  connectFixture();
  const request = vi.fn(async () => new Response(null, { status: 429, headers: { "Retry-After": "60" } }));
  vi.stubGlobal("fetch", request);
  await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft.", provider: "openai" });
  await work("alpha", true);
  const chat = "55783b6a-69ac-4acd-b171-52dd577155ff";
  updateAgentConversation("alpha", { id: chat });
  submitAgentMessage("alpha", chat, { id: "846a192e-d2e8-4505-bc38-9c70920742cf", text: "Review" });
  await dispatchAgentMessage("alpha");
  expect(request).toHaveBeenCalledTimes(2);
  expect(agentConversation("alpha", chat).messages[0]?.state).toBe("queued");
});

it("holds a counted request if capacity disappears and still pauses for invalid credentials", async () => {
  connectFixture();
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft.", provider: "openai" });
  const request = vi.fn(async () => new Response(null, { status: 401 }));
  request.mockImplementationOnce(async () => {
    vi.mocked(os.freemem).mockReturnValue(32 * MiB);
    return Response.json({ input_tokens: 40 });
  });
  vi.stubGlobal("fetch", request);
  expect(await work("alpha", true)).toMatchObject({ state: "queued" });
  expect(request).toHaveBeenCalledOnce();
  vi.mocked(os.freemem).mockReturnValue(2048 * MiB);
  expect((await dispatchQueue(["alpha"], "dashboard")).ids).toEqual(["alpha"]);
  expect(await work("alpha", true)).toMatchObject({ state: "queued" });
  const db = createDatabase(stateFile(directory));
  try {
    expect(new JobStore(db.raw).pauseReason()).toContain("401");
    expect(jobAttempts(db.raw, "initial-review")).toEqual([]);
  } finally { db.close(); }
});

it("reserves scarce capacity for due reports before older research, even within one queue", async () => {
  const ids = ["idle", "research", "supplier"];
  for (const id of ids) {
    const db = createDatabase(stateFile(await initializeAgent(id, "Prepare drafts.")));
    try {
      const jobs = new JobStore(db.raw);
      if (id !== "idle") jobs.enqueue("Research", 1);
      if (id === "supplier") jobs.enqueueOnce("AP1234567890ABCD", "Prepare report");
    } finally { db.close(); }
  }
  vi.mocked(os.loadavg).mockReturnValue([100, 0, 0]);
  expect(await dispatchQueue(ids, "supervisor")).toMatchObject({ ids: ["supplier", "research"], limit: 1 });
  expect(workspaceActivity().dispatcher.reason).toMatch(/CPU/);
  vi.mocked(os.loadavg).mockReturnValue([0, 0, 0]);
  vi.mocked(os.freemem).mockReturnValue(256 * MiB);
  await withFleetLock(home, "execution-3", async () => {
    expect(await dispatchQueue(ids, "supervisor")).toMatchObject({ limit: 1 });
    expect(workspaceActivity().dispatcher.reason).toMatch(/memory/);
    expect(await work("supplier", true)).toMatchObject({ state: "busy" });
  });
  expect(await work("supplier", true)).toMatchObject({ jobId: "AP1234567890ABCD", state: "failed", error: expect.stringMatching(/payment/i) });
  expect(workspaceActivity().summary).toMatchObject({ running: 0, queued: 2 });
});

async function delayedWork() {
  const ids = ["alpha", "beta"];
  const start = Date.now();
  for (const id of ids) {
    const db = createDatabase(stateFile(await initializeAgent(id, "Draft.")));
    try { new JobStore(db.raw).enqueue("Draft.", start - 60_000); } finally { db.close(); }
  }
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  vi.spyOn(performance, "now").mockReturnValue(0);
  return { ids, start };
}

it("does not recommend hardware for overdue work with idle execution slots", async () => {
  const { ids, start } = await delayedWork();
  vi.mocked(os.freemem).mockReturnValue(256 * MiB);
  for (let seconds = 0; seconds <= 300; seconds += 10) {
    vi.setSystemTime(start + seconds * 1000);
    await dispatchQueue(ids, "supervisor");
  }
  expect(workspaceActivity().summary).toMatchObject({ running: 0, queued: 2 });
  expect(workspaceActivity().dispatcher.hardware).toBeNull();
});

it("shows sustained memory pressure only while eligible jobs keep missing dispatch after throttling", async () => {
  const { ids, start } = await delayedWork();
  vi.mocked(os.freemem).mockReturnValue(256 * MiB);
  await withRunningDispatch(ids, async scan => {
    for (let seconds = 0; seconds <= 300; seconds += 10) {
      vi.setSystemTime(start + seconds * 1000);
      expect(await scan()).toMatchObject({ limit: 1, ids: expect.arrayContaining(ids) });
      if (seconds < 300) expect(workspaceActivity().dispatcher.hardware).toBeNull();
    }
    expect(workspaceActivity().dispatcher.hardware).toMatchObject({
      resource: "memory", value: 256, threshold: 512, since: start, checks: 31, overdue: 2, oldestMs: 360_000,
    });
    expect(await work("alpha", true)).toMatchObject({ state: "busy" });
    expect(workspaceActivity().summary).toMatchObject({ running: 1, queued: 2 });
    vi.mocked(os.freemem).mockReturnValue(2048 * MiB);
    await scan();
    expect(workspaceActivity().dispatcher.hardware).toBeNull();
  });
});

it.each(["provider", "network", "stale", "slow scan", "one queue", "no pressure", "budget", "gap", "brief pause", "brief relief", "restart"])(
  "withholds hardware advice for %s", async blocker => {
    const { ids, start } = await delayedWork();
    if (blocker !== "no pressure") vi.mocked(os.loadavg).mockReturnValue([1000, 0, 0]);
    if (blocker === "one queue") ids.pop();
    if (blocker === "budget") {
      confirmOperatingMandate({ confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision: 0,
        terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
          openAi: true, tavily: true, agentMail: true, inboundOnly: true,
          monthlyAudCents: 0, monthlyUsdCents: 0, reserveAudCents: 0, growthPercent: 0 } });
    }
    if (blocker === "slow scan") {
      let elapsed = 0;
      vi.spyOn(performance, "now").mockImplementation(() => elapsed += 101);
    }
    await withRunningDispatch(ids, async scan => {
      let dispatch = dispatchQueue;
      for (let seconds = 0; seconds <= 300; seconds += 10) {
        if (blocker === "gap" && seconds === 150) continue;
        vi.setSystemTime(start + seconds * 1000);
        if (seconds === 150) {
          if (blocker === "brief pause") {
            pauseFleet(true);
            pauseFleet(false);
          }
          if (blocker === "brief relief") vi.mocked(os.loadavg).mockReturnValue([0, 0, 0]);
          if (blocker === "restart") {
            vi.resetModules();
            dispatch = (await import("../supervisor.js")).dispatchQueue;
          }
        }
        await scan(dispatch);
        if (blocker === "brief relief") vi.mocked(os.loadavg).mockReturnValue([1000, 0, 0]);
      }
      if (blocker === "budget") expect(workspaceActivity().dispatcher.reason).toContain("funding");
      if (blocker === "slow scan") expect(workspaceActivity().dispatcher.reason).toContain("queue scan");
      if (blocker === "stale" || blocker === "network" || blocker === "provider") {
        expect(workspaceActivity().dispatcher.hardware?.resource).toBe("cpu");
        if (blocker === "stale") {
          vi.setSystemTime(start + 320_000);
          observeDispatcher("supervisor", true);
          expect(workspaceActivity().dispatcher.reason).toBeUndefined();
        } else if (blocker === "network") observePath(false);
        else {
          recordCooldown("openrouter", "alpha", new Response(null, { status: 429 }));
          await scan();
          expect(workspaceActivity().dispatcher.reason).toContain("provider");
        }
      }
      expect(workspaceActivity().dispatcher.hardware).toBeNull();
    });
  },
);

it("requires a fresh five minutes of pressure after a failed relief publication", async () => {
  const { ids, start } = await delayedWork();
  vi.mocked(os.freemem).mockReturnValue(256 * MiB);
  await withRunningDispatch(ids, async scan => {
    for (let seconds = 0; seconds <= 140; seconds += 10) {
      vi.setSystemTime(start + seconds * 1000);
      await scan();
    }
    vi.setSystemTime(start + 145_000);
    vi.mocked(os.freemem).mockReturnValue(2048 * MiB);
    const rename = fs.renameSync;
    const failure = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (to === path.join(home, "supervisor.observation.json")) throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
      rename(from, to);
    });
    await scan();
    failure.mockRestore();
    vi.mocked(os.freemem).mockReturnValue(256 * MiB);
    for (let seconds = 150; seconds <= 450; seconds += 10) {
      vi.setSystemTime(start + seconds * 1000);
      await scan();
      if (seconds < 450) expect(workspaceActivity().dispatcher.hardware).toBeNull();
    }
    expect(workspaceActivity().dispatcher.hardware).toMatchObject({ resource: "memory", since: start + 150_000 });
  });
});

it.each(["memory", "provider"])("expires %s limits even while dispatcher heartbeats continue", async reason => {
  const { ids, start } = await delayedWork();
  if (reason === "memory") vi.mocked(os.freemem).mockReturnValue(256 * MiB);
  else recordCooldown("openrouter", "alpha", new Response(null, { status: 429 }));
  await dispatchQueue(ids, "supervisor");
  expect(workspaceActivity().dispatcher.reason).toContain(reason);
  for (let seconds = 5; seconds <= 20; seconds += 5) {
    vi.setSystemTime(start + seconds * 1000);
    observeDispatcher("supervisor", true);
    const { dispatcher } = workspaceActivity();
    expect(dispatcher.state).toBe("available");
    expect(dispatcher.limitExpiresAt).toBe(seconds < 20 ? start + 20_000 : null);
    if (seconds === 20) expect(dispatcher.reason).toBeUndefined();
  }
});

it("withdraws a storage comparison if the network state cannot be verified", async () => {
  const { ids, start } = await delayedWork();
  vi.mocked(fs.statfsSync).mockReturnValue({ ...fs.statfsSync(home), bavail: 768 });
  await withRunningDispatch(ids, async scan => {
    for (let seconds = 0; seconds <= 300; seconds += 10) {
      vi.setSystemTime(start + seconds * 1000);
      await scan();
    }
    expect(workspaceActivity().dispatcher.hardware).toMatchObject({ resource: "storage", value: 768, threshold: 1024 });
    fs.writeFileSync(path.join(home, "connectivity.db"), "unavailable");
    expect(workspaceActivity().dispatcher.hardware).toBeNull();
    expect(workspaceActivity().summary.queued).toBe(2);
  });
});

it("leaves work unclaimed on a full disk and clears the explanation when space returns", async () => {
  const directory = await initializeAgent("alpha", "Prepare drafts.");
  const db = createDatabase(stateFile(directory));
  try {
    const jobs = new JobStore(db.raw);
    const id = jobs.enqueue("Prepare a draft", Date.now());
    const healthy = fs.statfsSync(home);
    vi.mocked(fs.statfsSync).mockReturnValue({ ...healthy, bavail: 1 });
    expect(await dispatchQueue(["alpha"], "supervisor")).toMatchObject({ ids: [], limit: 0 });
    expect(workspaceActivity().dispatcher.reason).toMatch(/storage/i);
    expect(await work("alpha", true)).toMatchObject({ state: "busy" });
    expect(jobs.get(id)).toMatchObject({ state: "queued", attempts: 0 });
    vi.mocked(fs.statfsSync).mockReturnValue(healthy);
    expect(await dispatchQueue(["alpha"], "supervisor")).toMatchObject({ ids: ["alpha"], limit: 4 });
    expect(workspaceActivity().dispatcher.reason).toBeUndefined();
  } finally { db.close(); }
});
