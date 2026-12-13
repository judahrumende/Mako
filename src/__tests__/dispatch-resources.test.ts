import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, initializeAgent, setUnattended, stateFile } from "../local-config.js";
import { privateWrite } from "../private-storage.js";
import { jobAttempts } from "../state/provider-usage.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { workspaceActivity } from "../jobs/workspace-reads.js";
import { dispatchQueue } from "../supervisor.js";
import { work } from "../agent/worker.js";
import { withFleetLock } from "../dispatch-lock.js";
import { createDashboardServer } from "../dashboard/server.js";
import { orderOperations } from "../order-operations.js";
import { withFinance } from "../manual-finance.js";
import { pauseFleet } from "../state/fleet-state.js";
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
