import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { work } from "../agent/worker.js";
import { dispatchQueue } from "../supervisor.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { agentDirectory, createConfiguredAgent, setUnattended } from "../local-config.js";
import { admitObjective, chiefWork, commercialObjectives, recordObjective, setObjectiveStatus } from "../commerce/objectives.js";
import { workspaceJob } from "../jobs/workspace-reads.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { pauseFleet } from "../state/fleet-state.js";
import { connectivity, continueOnline, observePath } from "../state/connectivity.js";
import { createDashboardServer } from "../dashboard/server.js";
import { readFinanceOverview, withFinance } from "../manual-finance.js";
import { orderOperations } from "../order-operations.js";
import { agentIds } from "../fleet-paths.js";
import { queueSalesReview, restartSalesDemandTest, saveSalesSearch } from "../sales.js";
import { salesTick } from "../dashboard/sales-service.js";
import { digest } from "../sales-store.js";
import { chromium, webkit } from "playwright";

const localFetch = globalThis.fetch;
const chief = "chief-of-staff";
const plan = {
  id: "buyer-test", evidenceJobId: "initial-review", priority: 2,
  expectedOutcome: "Identify one permissioned buyer segment",
  deadline: Date.now() + 3600_000, maxCostUsdNanos: 20_000_000,
  nextAction: "Compare two buyer segments", stopCondition: "No verified demand",
};
let home: string;
let requests: object[];

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "chief-objectives-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  privateWrite("chatgpt-session.json", JSON.stringify({
    clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture",
    refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3600_000, checkedAt: Date.now(),
    refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
  }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
  requests = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/input_tokens")) return Response.json({ input_tokens: 40 });
    if (!url.endsWith("/responses")) throw new Error("Unexpected provider");
    requests.push(JSON.parse(String(init.body)));
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: crypto.randomUUID(), model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Demand remains unverified." }] }],
    } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  });
  await createConfiguredAgent({ id: chief, name: "Chief", instructions: "Review evidence.", provider: "openai" });
  expect(await work(chief, true)).toMatchObject({ state: "succeeded", jobId: "initial-review" });
  requests.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("chooses one affordable deadline across dispatchers, then continues without repeating work", async () => {
  recordObjective({ ...plan, id: "blocked", maxCostUsdNanos: 0, priority: 100 });
  recordObjective({ ...plan, id: "later", priority: 20, deadline: plan.deadline + 86_400_000 });
  recordObjective(plan);
  const tick = () => dispatchQueue([chief], "dashboard");
  expect(await Promise.all([tick(), dispatchQueue([chief], "supervisor")])).toMatchObject([
    { ids: [chief] }, { ids: [chief] },
  ]);
  expect(commercialObjectives().filter(row => row.jobId).map(row => row.id)).toEqual([plan.id]);
  expect(await work(chief, true)).toMatchObject({ jobId: "objective-buyer-test", state: "succeeded" });
  const restarted = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import { dispatchQueue } from "./src/supervisor.ts";
     process.stdout.write(JSON.stringify(await dispatchQueue(["chief-of-staff"], "dashboard")))`], { encoding: "utf8" });
  expect(JSON.parse(restarted).ids).toEqual([chief]);
  expect(await work(chief, true)).toMatchObject({ jobId: "objective-later", state: "succeeded" });
  expect((await tick()).ids).toEqual([]);
  expect(requests).toHaveLength(2);
  expect(commercialObjectives()[0]).toMatchObject({ jobId: null, blocker: "unaffordable" });
});

it("handles a customer reply and deadline before an older prospect, even after repeated ticks", async () => {
  queueSalesReview("qualified-prospect", "Prepare a prospect draft.");
  queueSalesReview("reply-customer", "Review the reply.");
  queueSalesReview("reply-customer", "Review the reply.");
  recordObjective(plan);
  const tick = () => dispatchQueue([chief], "dashboard");
  for (const jobId of [`sales-${digest("reply-customer")}`, "objective-buyer-test", `sales-${digest("qualified-prospect")}`]) {
    expect((await tick()).ids).toEqual([chief]);
    expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  }
  expect((await tick()).ids).toEqual([]);
  expect(requests).toHaveLength(3);
});

it("does not ask for an OpenAI connection for a legacy Chief's queued reply", async () => {
  vi.stubEnv("ARCHIPELAGO_HOME", path.join(home, "legacy"));
  await createConfiguredAgent({ id: chief, name: "Chief", instructions: "Review replies.", openRouterKey: "fixture" });
  setUnattended(agentDirectory(chief), {
    dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 20_000_000,
  });
  queueSalesReview("reply-legacy", "Review the reply.");
  expect(chiefWork()).toMatchObject({ action: "Review customer reply", status: "Queued" });
  expect(requests).toHaveLength(0);
});

it("defers daily discovery until the deadline review finishes, then searches once", async () => {
  saveSalesSearch({ key: "fixture-secret", market: "Australia", enabled: true });
  restartSalesDemandTest({ hypothesis: "Check supplier audit demand", approved: true });
  recordObjective(plan);
  const model = globalThis.fetch;
  let searches = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (new URL(url).hostname !== "api.search.brave.com") return model(url, init);
    searches++;
    return Response.json({ web: { results: [] } });
  });
  await salesTick();
  expect(searches).toBe(0);
  await dispatchQueue([chief], "dashboard");
  expect(await work(chief, true)).toMatchObject({ state: "succeeded" });
  await salesTick();
  await salesTick();
  expect(searches).toBe(1);
  expect(requests).toHaveLength(1);
});

it("explains a host wait and admits one review when memory and funding return", async () => {
  recordObjective(plan);
  const memory = vi.spyOn(os, "freemem").mockReturnValue(16 * 1024 ** 2);
  const tick = () => dispatchQueue([chief], "dashboard");
  expect((await tick()).ids).toEqual([]);
  expect(chiefWork()).toMatchObject({ action: plan.nextAction, status: "Waiting for free memory." });
  setUnattended(agentDirectory(chief), { monthlyLimitNanos: 1_037_125, maxRequestNanos: 1_000_000 });
  memory.mockReturnValue(2 ** 31);
  expect((await tick()).ids).toEqual([]);
  expect(chiefWork()).toMatchObject({ status: expect.stringContaining("allowance"), jobId: null });
  expect(requests).toHaveLength(0);
  setUnattended(agentDirectory(chief), { monthlyLimitNanos: 2_029_000, maxRequestNanos: 1_000_000 });
  expect((await tick()).ids).toEqual([chief]);
  expect(await work(chief, true)).toMatchObject({ jobId: "objective-buyer-test", state: "succeeded" });
  expect((await tick()).ids).toEqual([]);
  expect(requests).toHaveLength(1);
});

it("keeps paused and stopped reviews out of competing ticks and never retries an uncertain outcome", async () => {
  const tick = () => dispatchQueue([chief], "dashboard");
  recordObjective(plan);
  setObjectiveStatus(plan.id, "paused");
  expect((await tick()).ids).toEqual([]);
  expect(chiefWork()).toMatchObject({ action: plan.nextAction, status: "Objective paused" });
  recordObjective({ ...plan, id: "cancelled" });
  setObjectiveStatus("cancelled", "stopped");
  setObjectiveStatus(plan.id, "active");
  observePath(false);
  observePath(true);
  expect((await tick()).ids).toEqual([]);
  expect(chiefWork()).toMatchObject({ status: "Waiting for Continue" });
  const outage = connectivity();
  if (outage?.state !== "awaiting") throw new Error("Missing outage");
  pauseFleet(true);
  continueOnline(outage.outage, () => ({}), () => true);
  expect((await tick()).ids).toEqual([]);
  pauseFleet(false);
  expect((await tick()).ids).toEqual([chief]);
  const provider = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ input_tokens: 40 }))
    .mockRejectedValueOnce(new Error("Response lost"));
  const workers = await Promise.all([work(chief, true), work(chief, true)]);
  expect(workers.filter(result => result.state === "needs_review")).toHaveLength(1);
  recordObjective({ ...plan, id: "other" });
  await tick();
  expect(chiefWork()).toMatchObject({ jobId: "objective-buyer-test", status: expect.stringMatching(/reconcil/) });
  expect(commercialObjectives().filter(row => row.jobId)).toHaveLength(1);
  expect(provider).toHaveBeenCalledTimes(2);
});

it("shows the deadline decision, blocker and committed outcome on Home without another model call", async () => {
  recordObjective(plan);
  pauseFleet(true);
  const server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No dashboard address.");
    const origin = `http://127.0.0.1:${address.port}`;
    const page = await browser.newPage({ viewport: { width: 320, height: 760 }, reducedMotion: "reduce" });
    await page.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    await page.goto(origin);
    const choice = page.locator("#chief-work");
    await page.getByText("Chief’s next action", { exact: true }).waitFor();
    expect(await choice.innerText()).toContain(plan.nextAction);
    expect(await choice.innerText()).toContain("Fleet paused");
    expect(requests).toHaveLength(0);
    pauseFleet(false);
    await expect.poll(() => requests.length, { timeout: 15000 }).toBe(1);
    await expect.poll(() => commercialObjectives()[0].jobId && workspaceJob(chief, "objective-buyer-test")?.state).toBe("succeeded");
    await page.reload();
    await choice.getByText("Demand remains unverified.", { exact: true }).waitFor();
    expect(await choice.innerText()).toContain("Deadline");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    const link = choice.getByRole("link", { name: "View Job" });
    await link.focus();
    await page.route("**/api/chief-work", route => route.fulfill({ status: 503 }));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await choice.getByText(/last confirmed action/).waitFor();
    expect(await link.evaluate(node => node === document.activeElement)).toBe(true);
    await page.reload();
    await choice.getByText(/work unavailable/).waitFor();
    expect(requests).toHaveLength(1);
  } finally {
    await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 120000);

it("restores the Chief's evidence, target and next eligible action without running it", () => {
  recordObjective(plan);
  recordObjective(plan);
  const restored = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import { commercialObjectives } from "./src/commerce/objectives.ts";
     process.stdout.write(JSON.stringify(commercialObjectives()))`], { encoding: "utf8" });
  expect(JSON.parse(restored)).toEqual([{ ...plan, responsibleAgent: chief, status: "active",
    nextEligibleAction: plan.nextAction, jobId: null, blocker: null }]);
  expect(commercialObjectives()).toHaveLength(1);
  expect(requests).toHaveLength(0);
});

it("honours zero cost and fleet caps, including a restriction imposed after admission", async () => {
  recordObjective({ ...plan, id: "zero", maxCostUsdNanos: 0 });
  expect(commercialObjectives()[0]).toMatchObject({ maxCostUsdNanos: 0, blocker: "unaffordable", nextEligibleAction: null });
  expect(() => admitObjective("zero")).toThrow();
  recordObjective(plan);
  pauseFleet(true);
  expect(() => admitObjective(plan.id)).toThrow();
  pauseFleet(false);
  const jobId = admitObjective(plan.id);
  const { policyVersion, fields } = operatingMandate();
  const defaults = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.options[0]]));
  confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion,
    terms: { ...defaults, openAi: true, research: true, monthlyUsdCents: 0 } });
  recordObjective({ ...plan, id: "later" });
  expect(() => admitObjective("later")).toThrow();
  expect(await work(chief, true)).toMatchObject({ jobId, state: "failed" });
  expect(requests).toHaveLength(0);
  expect(operatingMandate().current?.terms).toMatchObject({ monthlyUsdCents: 0, reserveAudCents: 1000 });
});

it("rejects a one-token allowance without probing the provider or blocking other work", async () => {
  recordObjective({ ...plan, maxCostUsdNanos: 8_125 });
  const provider = vi.spyOn(globalThis, "fetch");
  expect(commercialObjectives()[0]).toMatchObject({ blocker: "unaffordable", nextEligibleAction: null });
  expect(() => admitObjective(plan.id)).toThrow(/unaffordable/);
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  expect(provider).not.toHaveBeenCalled();
  recordObjective({ ...plan, id: "other" });
  const jobId = admitObjective("other");
  expect(await work(chief, true)).toMatchObject({ state: "succeeded", jobId });
});

it("isolates a provider count above the objective cap without a paid attempt or Chief pause", async () => {
  recordObjective({ ...plan, maxCostUsdNanos: 1_000_000 });
  const jobId = admitObjective(plan.id);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ input_tokens: 8000 }));
  expect(await work(chief, true)).toMatchObject({ jobId, state: "failed" });
  expect(workspaceJob(chief, jobId)?.attempts).toEqual([]);
  expect(requests).toHaveLength(0);
  recordObjective({ ...plan, id: "other" });
  const other = admitObjective("other");
  expect(await work(chief, true)).toMatchObject({ jobId: other, state: "succeeded" });
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  expect(requests).toHaveLength(1);
});

it("resumes the same capped review after repeated token-count cooldowns", async () => {
  recordObjective({ ...plan, maxCostUsdNanos: 1_000_000 });
  const jobId = admitObjective(plan.id);
  const clock = vi.spyOn(Date, "now");
  const provider = vi.spyOn(globalThis, "fetch");
  for (let i = 0; i < 4; i++) {
    provider.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "60" } }));
    expect(await work(chief, true)).toMatchObject({ jobId, state: "queued" });
    expect(await work(chief, true)).toMatchObject({ state: "busy" });
    expect(provider).toHaveBeenCalledTimes(i + 1);
    clock.mockReturnValue(Date.now() + 61_000);
  }
  expect(workspaceJob(chief, jobId)?.attempts).toEqual([]);
  expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  expect(requests).toMatchObject([{ max_output_tokens: 1990 }]);
  expect(workspaceJob(chief, jobId)?.attempts).toMatchObject([{ reservedCostNanos: 1_000_000 }]);
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
});

it("keeps an admitted review queued below its draft minimum until funding returns", async () => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  const provider = vi.spyOn(globalThis, "fetch");
  setUnattended(agentDirectory(chief), { monthlyLimitNanos: 1_037_125, maxRequestNanos: 1_000_000 });
  expect(await work(chief, true)).toMatchObject({ jobId, state: "queued" });
  expect(workspaceJob(chief, jobId)).toMatchObject({ state: "queued", attempts: [] });
  expect(commercialObjectives()[0]).toMatchObject({ jobId, blocker: "unaffordable" });
  expect((await dispatchQueue([chief], "dashboard")).ids).toEqual([]);
  expect(provider).not.toHaveBeenCalled();

  setUnattended(agentDirectory(chief), { monthlyLimitNanos: 2_029_000, maxRequestNanos: 1_000_000 });
  expect((await dispatchQueue([chief], "dashboard")).ids).toEqual([chief]);
  expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  expect(workspaceJob(chief, jobId)?.attempts).toMatchObject([{ reservedCostNanos: 1_000_000 }]);
  expect(requests).toMatchObject([{ max_output_tokens: 1990 }]);
});

it.each(["stopped", "expired"])("ends the review when %s even while waiting for funding", async reason => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  const provider = vi.spyOn(globalThis, "fetch");
  setUnattended(agentDirectory(chief), { monthlyLimitNanos: 1_037_125, maxRequestNanos: 1_000_000 });
  expect(await work(chief, true)).toMatchObject({ jobId, state: "queued" });
  expect((await dispatchQueue([chief], "dashboard")).ids).toEqual([]);
  if (reason === "stopped") setObjectiveStatus(plan.id, "stopped");
  else vi.spyOn(Date, "now").mockReturnValue(plan.deadline);
  expect((await dispatchQueue([chief], "dashboard")).ids).toEqual([chief]);
  expect(await work(chief, true)).toMatchObject({ jobId, state: "failed" });
  expect(commercialObjectives()[0]).toMatchObject({ jobId, blocker: reason });
  expect(provider).not.toHaveBeenCalled();
});

it("recounts a review after a higher priority report leaves less than its first reservation", async () => {
  vi.spyOn(os, "freemem").mockReturnValue(2 ** 31);
  vi.spyOn(os, "loadavg").mockReturnValue([0, 0, 0]);
  vi.spyOn(fs, "statfsSync").mockReturnValue({ ...fs.statfsSync(home), bavail: 4096, bsize: 2 ** 20 });
  const { policyVersion, fields } = operatingMandate();
  const defaults = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.options[0]]));
  confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion,
    terms: { ...defaults, openAi: true, research: true, supplierAudits: true,
      manageTeams: true, customerReplies: true, monthlyUsdCents: 500 } });
  privateWrite("business-sales.json", JSON.stringify({ market: "Australia", enabled: true, allowanceMills: 5000,
    reservedMills: 4997, reportedMills: 4997, unreportedReadCalls: 0,
    mailbox: null, pending: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString() }));
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  await createConfiguredAgent({ id: "supplier", name: "Supplier", instructions: "Compare.", provider: "openai" });
  withFinance(finance => finance.saveBank({ name: "Fixture", bsb: "032001", accountNumber: "123456" }));
  const orders = orderOperations("supplier");
  const invoice = await orders.issue({ id: "priority-report", recipient: "buyer@example.net", optedIn: true,
    amountAud: "12.50", prompt: "Compare exports." });
  await orders.settle(invoice.id, { statementId: "test-bank", amountCents: 1250, receivedAt: Date.now() - 1000 });
  const queue = () => dispatchQueue([chief, "supplier"], "dashboard");
  expect((await queue()).ids).toEqual(["supplier"]);
  const count = Promise.withResolvers<Response>();
  const provider = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(count.promise);
  const report = work("supplier", true);
  try {
    await vi.waitFor(() => expect(provider).toHaveBeenCalledOnce());
    expect(await work(chief, true)).toMatchObject({ jobId, state: "queued" });
    expect(workspaceJob(chief, jobId)?.attempts).toEqual([]);
    for (let tick = 0; tick < 3; tick++) expect((await queue()).ids).not.toContain(chief);
    expect(provider).toHaveBeenCalledTimes(2);
  } finally {
    count.resolve(Response.json({ input_tokens: 40 }));
    await report;
  }
  expect(workspaceJob("supplier", invoice.invoiceId)?.state).toBe("succeeded");
  const reopened = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { dispatchQueue } from "./src/supervisor.ts";
    console.log(JSON.stringify((await dispatchQueue(["chief-of-staff", "supplier"], "dashboard")).ids));
  `], { encoding: "utf8" });
  expect(JSON.parse(reopened)).toContain(chief);
  expect((await queue()).ids).toContain(chief);
  expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  expect(workspaceJob(chief, jobId)?.attempts).toMatchObject([{ reservedCostNanos: 942_000 }]);
  expect(requests).toMatchObject([{ max_output_tokens: 2048 }, { max_output_tokens: 1874 }]);
  expect((await queue()).ids).not.toContain(chief);
  expect(provider).toHaveBeenCalledTimes(5);
});

it("recounts a deferred review under the smaller remaining allowance", async () => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
    setUnattended(agentDirectory(chief), { monthlyLimitNanos: 2_029_000, maxRequestNanos: 2_000_000 });
    return Response.json({ input_tokens: 40 });
  });
  expect(await work(chief, true)).toMatchObject({ jobId, state: "queued" });
  expect(workspaceJob(chief, jobId)?.attempts).toEqual([]);
  expect(requests).toHaveLength(0);
  expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  expect(workspaceJob(chief, jobId)?.attempts).toMatchObject([{ reservedCostNanos: 1_000_000 }]);
  expect(requests).toMatchObject([{ max_output_tokens: 1990 }]);
});

it("does not grant a second generation after a throttled objective request", async () => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  const provider = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ input_tokens: 40 }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "60" } }));
  expect(await work(chief, true)).toMatchObject({ jobId, state: "failed" });
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  expect(provider).toHaveBeenCalledTimes(2);
  expect(workspaceJob(chief, jobId)?.attempts).toMatchObject([{ status: "rejected" }]);
});

it("limits the actual request to the tighter objective ceiling", async () => {
  recordObjective({ ...plan, maxCostUsdNanos: 1_000_000 });
  const jobId = admitObjective(plan.id);
  expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  expect(requests).toMatchObject([{ max_output_tokens: 1990 }]);
  expect(workspaceJob(chief, jobId)?.attempts).toMatchObject([{ reservedCostNanos: 1_000_000 }]);
});

it("spends only the balance after an unmatched OpenAI reservation, not the smaller estimate", async () => {
  const initial = workspaceJob(chief, "initial-review")?.attempts[0];
  expect(initial).toMatchObject({ reservedCostNanos: 1_029_000, costNanos: 7_500 });
  setUnattended(agentDirectory(chief), { monthlyLimitNanos: 2_029_000, maxRequestNanos: 2_000_000 });
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  expect(workspaceJob(chief, jobId)?.attempts).toMatchObject([{ reservedCostNanos: 1_000_000 }]);
  recordObjective({ ...plan, id: "later" });
  expect(() => admitObjective("later")).toThrow(/unaffordable/);
  expect(requests).toMatchObject([{ max_output_tokens: 1990 }]);
});

it("records a local target without inventing receipts, staffing or operating authority", async () => {
  pauseFleet(true);
  const server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No dashboard address.");
    const origin = `http://127.0.0.1:${address.port}`;
    const url = `${origin}/api/commercial-objectives`;
    const post = (body: object, from = origin) => localFetch(url, {
      method: "POST", headers: { Origin: from, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const before = readFinanceOverview(null);
    const target = { ...plan, expectedOutcome: "AUD 10 million revenue, AUD 10,000 payout and 5,000 agents" };
    expect((await post({ action: "record", plan: target }, "https://example.org")).status).toBe(403);
    expect((await post({ action: "record", plan: { ...plan, evidenceJobId: "missing" } })).status).toBe(400);
    expect((await post({ action: "record", plan: target })).status).toBe(200);
    expect((await post({ action: "record", plan })).status).toBe(400);
    expect((await post({ action: "admit", id: plan.id })).status).toBe(400);
    expect(await (await localFetch(url)).json()).toMatchObject([{ ...target, blocker: "paused", jobId: null }]);
    expect(readFinanceOverview(null)).toEqual(before);
    expect(agentIds()).toEqual([chief]);
    expect(operatingMandate().current).toBeNull();
    expect(requests).toHaveLength(0);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("admits one evidence review without giving the objective tools or authority", async () => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  expect(admitObjective(plan.id)).toBe(jobId);
  expect(workspaceJob(chief, jobId)).toMatchObject({ state: "queued", prompt: expect.stringContaining(plan.nextAction) });
  expect(await work(chief, true)).toMatchObject({ state: "succeeded", jobId });
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toHaveProperty("tools");
  expect(workspaceJob(chief, jobId)?.output).toBe("Demand remains unverified.");
  expect(commercialObjectives()[0]).toMatchObject({ jobId, nextEligibleAction: null });
  expect(admitObjective(plan.id)).toBe(jobId);
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
});

it("skips a paused review and resumes the same pending Job once after restart", async () => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  setObjectiveStatus(plan.id, "paused");
  expect((await dispatchQueue([chief], "dashboard")).ids).toEqual([]);
  recordObjective({ ...plan, id: "other" });
  const other = admitObjective("other");
  expect((await dispatchQueue([chief], "dashboard")).ids).toEqual([chief]);
  expect(await work(chief, true)).toMatchObject({ jobId: other, state: "succeeded" });
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  expect(workspaceJob(chief, jobId)).toMatchObject({ state: "queued", attempts: [] });
  const resumed = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import { setObjectiveStatus, admitObjective } from "./src/commerce/objectives.ts";
     setObjectiveStatus("buyer-test", "active");
     process.stdout.write(admitObjective("buyer-test"))`], { encoding: "utf8" });
  expect(resumed).toBe(jobId);
  expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  expect(workspaceJob(chief, jobId)?.attempts).toHaveLength(1);
  expect(requests).toHaveLength(2);
});

it("holds a review paused during token counting until the Owner resumes it", async () => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
    setObjectiveStatus(plan.id, "paused");
    return Response.json({ input_tokens: 40 });
  });
  expect(await work(chief, true)).toMatchObject({ jobId, state: "queued" });
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  expect(requests).toHaveLength(0);
  setObjectiveStatus(plan.id, "active");
  expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  expect(requests).toHaveLength(1);
});

it("holds a disconnected review and fences new admission until Continue", async () => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
    observePath(false);
    return Response.json({ input_tokens: 40 });
  });
  expect(await work(chief, true)).toMatchObject({ jobId, state: "queued" });
  recordObjective({ ...plan, id: "later" });
  for (const online of [false, true]) {
    observePath(online);
    expect(commercialObjectives().find(row => row.id === "later")).toMatchObject({ nextEligibleAction: null });
    expect(() => admitObjective("later")).toThrow();
    expect(await work(chief, true)).toMatchObject({ state: "idle" });
  }
  expect(requests).toHaveLength(0);
  const saved = connectivity();
  if (saved?.state !== "awaiting") throw new Error("Missing outage");
  setObjectiveStatus(plan.id, "paused");
  const resume = () => continueOnline(saved.outage, () => ({}), () => true);
  expect(resume()).toEqual({});
  expect(resume()).toBe(false);
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  setObjectiveStatus(plan.id, "active");
  expect(await work(chief, true)).toMatchObject({ jobId, state: "succeeded" });
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  expect(requests).toHaveLength(1);
});

it("never resends an uncertain review after pause and resume", async () => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  const provider = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ input_tokens: 40 }))
    .mockRejectedValueOnce(new Error("Response lost"));
  expect(await work(chief, true)).toMatchObject({ jobId, state: "needs_review" });
  setObjectiveStatus(plan.id, "paused");
  setObjectiveStatus(plan.id, "active");
  expect(admitObjective(plan.id)).toBe(jobId);
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  expect(workspaceJob(chief, jobId)?.state).toBe("needs_review");
  expect(provider).toHaveBeenCalledTimes(2);
});

it("does not dispatch a review that expired while paused", async () => {
  recordObjective(plan);
  const jobId = admitObjective(plan.id);
  setObjectiveStatus(plan.id, "paused");
  vi.spyOn(Date, "now").mockReturnValue(plan.deadline);
  setObjectiveStatus(plan.id, "active");
  expect(commercialObjectives()[0]).toMatchObject({ jobId, blocker: "expired" });
  expect(await work(chief, true)).toMatchObject({ jobId, state: "failed" });
  expect(requests).toHaveLength(0);
});

it("withholds paused, stopped and expired work and rechecks queued reviews", async () => {
  recordObjective({ ...plan, id: "late", deadline: Date.now() });
  expect(commercialObjectives()[0]).toMatchObject({ blocker: "expired", nextEligibleAction: null });
  expect(() => admitObjective("late")).toThrow();
  recordObjective(plan);
  setObjectiveStatus(plan.id, "paused");
  recordObjective(plan);
  expect(() => admitObjective(plan.id)).toThrow();
  expect(await work(chief, true)).toMatchObject({ state: "idle" });
  setObjectiveStatus(plan.id, "active");
  const jobId = admitObjective(plan.id);
  setObjectiveStatus(plan.id, "stopped");
  expect(() => setObjectiveStatus(plan.id, "active")).toThrow();
  expect(await work(chief, true)).toMatchObject({ jobId, state: "failed" });
  expect(requests).toHaveLength(0);
});
