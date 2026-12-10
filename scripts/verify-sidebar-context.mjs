import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const fleet = await mkdtemp(join(tmpdir(), "archipelago-sidebar-fleet-"));
const evidence = await mkdtemp(join(tmpdir(), "archipelago-sidebar-proof-"));
console.log(`Evidence: ${evidence}`);
process.env.ARCHIPELAGO_HOME = fleet;
process.env.ARCHIPELAGO_ALLOW_PAID = "1";
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.href === "https://openrouter.ai/api/v1/key") {
    return Promise.resolve(Response.json({ data: { limit: 0.5, is_management_key: false } }));
  }
  assert.equal(url.hostname, "127.0.0.1");
  return realFetch(input, { ...init, redirect: "error" });
};
const servers = [];
const listen = async server => {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
};
const arrived = Promise.withResolvers();
const release = Promise.withResolvers();
let calls = 0;
let browser;
try {
  process.env.ARCHIPELAGO_FIXTURE_URL = await listen(createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    const call = ++calls;
    if (call === 1) {
      arrived.resolve();
      await release.promise;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      id: `sidebar-fixture-${call}`, model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: `Recorded result ${call}` } }],
    }));
  }));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const { agentDirectory, stateFile } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const origin = await listen(createDashboardServer());
  const get = async path => {
    const response = await fetch(origin + path);
    assert.ok(response.ok, `${path}: ${response.status}`);
    return response.json();
  };
  const post = async (path, body) => {
    const response = await fetch(origin + path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
    return response.json();
  };
  for (const [id, name] of [["chief-of-staff", "Chief"], ["alpha", "Alpha"], ["beta", "Beta"]]) {
    await post("/api/agents", { id, name, instructions: "Prepare a draft.", openRouterKey: `${id}-fixture` });
  }
  const seed = (id, action) => {
    const db = createDatabase(stateFile(agentDirectory(id)));
    try { return action(new JobStore(db.raw)); } finally { db.close(); }
  };
  const old = seed("alpha", jobs => {
    const id = jobs.enqueueOnce("historical-alpha", "Earlier Alpha result", "Historical recorded output");
    for (let index = 0; index < 21; index++) jobs.enqueueOnce(`historical-${index}`, `Saved Alpha result ${index}`, "Prior output");
    jobs.enqueue("Future Alpha task", Date.now() + 3600_000);
    jobs.schedule("alpha-daily", "Daily Alpha report", 300_000, Date.now() + 3600_000);
    jobs.schedule("alpha-stopped", "Stopped Alpha report", 300_000, Date.now() + 3600_000);
    jobs.stopSchedule("alpha-stopped");
    return id;
  });
  seed("beta", jobs => {
    jobs.enqueue("Blocked Beta task", Date.now() - 60_000);
    jobs.enqueueOnce("historical-beta", "Earlier Beta result", "Beta output");
  });
  await post("/api/agents/beta/pause", {});
  const wrongAgent = await get(`/api/agents/beta/context?job=${old}`);
  assert.equal(wrongAgent.available, false);
  assert.ok(wrongAgent.groups.every(group => group.jobs.length === 0));
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
  const context = await browser.newContext({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const inspector = page.locator(".agents-inspector");
  const group = name => inspector.locator(`.agents-group[data-agents-key="${name}"]`);
  const scope = inspector.getByLabel("Work context");
  const visit = path => page.goto(origin + path);
  const capture = name => page.screenshot({ path: join(evidence, `${name}.png`) });
  await visit("/agents?bot=alpha");
  await scope.waitFor();
  assert.equal(await scope.inputValue(), "agent");
  await group("Closed").getByText("Earlier Alpha result", { exact: true }).waitFor();
  await group("Planned").getByText("Future Alpha task", { exact: true }).waitFor();
  await group("Automations").getByText("Daily Alpha report", { exact: true }).waitFor();
  await group("Automations").getByText("Stopped Alpha report", { exact: true }).waitFor();
  assert.doesNotMatch(await inspector.innerText(), /Earlier Beta result/);
  const runRequest = post("/api/agents/alpha/run", { requestId: crypto.randomUUID(), prompt: "Live Alpha task" });
  await arrived.promise;
  const live = group("In progress").getByRole("link", { name: /Live Alpha task/ });
  await live.waitFor();
  assert.match(await live.innerText(), /Waiting|Working/i);
  await live.focus();
  await capture("running");
  release.resolve();
  const run = await runRequest;
  const completed = group("Closed").getByRole("link", { name: /Live Alpha task/ });
  await completed.waitFor();
  assert.match(await completed.innerText(), /\b\d+s\b/);
  assert.equal(await completed.evaluate(node => node === document.activeElement), true);
  withFinance(finance => {
    for (const [id, merchant] of [[run.id, "Live Alpha purchase"], [old, "Earlier Alpha purchase"]]) {
      finance.propose({ id: `alpha:${id}`, agent: "alpha", merchant, checkout: "https://example.invalid/checkout",
        reason: "Fixture purchase request", amountCents: 100, expectedRevenueCents: 0 });
    }
    for (let index = 0; index < 11; index++) finance.propose({
      id: `beta:purchase-${index}`, agent: "beta", merchant: `Unrelated Beta purchase ${index}`,
      checkout: "https://example.invalid/checkout", reason: "Fixture purchase request", amountCents: 100, expectedRevenueCents: 0,
    });
  });
  await visit(`/agents?bot=alpha&run=${run.id}`);
  await scope.waitFor();
  assert.equal(await scope.inputValue(), "work");
  await page.locator(".agents-job-answer").getByText("Recorded result 1", { exact: true }).waitFor();
  await group("Closed").getByText("Live Alpha task", { exact: true }).waitFor();
  await group("Needs you").getByText("Live Alpha purchase", { exact: true }).waitFor();
  assert.doesNotMatch(await inspector.innerText(), /Earlier Alpha result|Earlier Alpha purchase|Future Alpha task|Daily Alpha report/);
  await inspector.getByRole("tab", { name: "Files" }).click();
  assert.doesNotMatch(await inspector.innerText(), /Earlier Alpha result/);
  await inspector.getByRole("tab", { name: "Sources" }).click();
  assert.doesNotMatch(await inspector.innerText(), /Earlier Alpha result/);
  await inspector.getByRole("tab", { name: "Connectors" }).click();
  assert.match(await inspector.innerText(), /Fleet-wide connection settings/);
  await inspector.getByRole("tab", { name: "Chats" }).click();
  await inspector.getByRole("tab", { name: "Home" }).click();
  const draft = page.getByRole("textbox", { name: "Draft a job for Alpha" });
  await draft.fill("Keep this draft");
  await scope.focus();
  await scope.selectOption("agent");
  await group("Closed").getByText("Earlier Alpha result", { exact: true }).waitFor();
  await group("Needs you").getByText("Earlier Alpha purchase", { exact: true }).waitFor();
  assert.equal(await draft.inputValue(), "Keep this draft");
  assert.equal(await scope.evaluate(node => node === document.activeElement), true);
  assert.doesNotMatch(await inspector.innerText(), /Unrelated Beta purchase/);
  const financeFile = join(fleet, "manual-finance.db");
  await rename(financeFile, `${financeFile}.hidden`);
  await mkdir(financeFile);
  try {
    await inspector.getByText("Some decision records unavailable.").waitFor();
    await group("Needs you").getByText("Earlier Alpha purchase", { exact: true }).waitFor();
    await group("Closed").getByRole("link", { name: /Live Alpha task/ }).waitFor();
    assert.equal(await inspector.getByText(/Current status unconfirmed/).count(), 0);
  } finally {
    await rm(financeFile, { recursive: true });
    await rename(`${financeFile}.hidden`, financeFile);
  }
  await inspector.getByText("Some decision records unavailable.").waitFor({ state: "hidden" });
  const body = inspector.locator(".agents-context-body");
  await body.evaluate(node => { node.scrollTop = 180; });
  const scrollTop = await body.evaluate(node => node.scrollTop);
  assert.ok(scrollTop > 0);
  await inspector.getByRole("tab", { name: "Files" }).click();
  await inspector.getByRole("tab", { name: "Home" }).click();
  assert.equal(await body.evaluate(node => node.scrollTop), scrollTop);
  seed("alpha", jobs => {
    const failedId = jobs.enqueue("Failed Alpha task");
    jobs.interrupt(jobs.claim(Date.now(), Date.now() + 300_000, false, failedId), "The task failed.", "fail");
    const reviewId = jobs.enqueue("Interrupted Alpha task");
    const claim = jobs.claim(Date.now(), Date.now() + 300_000, false, reviewId);
    jobs.markEffect(claim);
    jobs.interrupt(claim, "Review the interrupted effect.", "retry");
  });
  await group("Needs you").getByText("Interrupted Alpha task", { exact: true }).waitFor();
  await group("Closed").getByText("Failed Alpha task", { exact: true }).waitFor();
  assert.match(await group("Closed").getByRole("link", { name: /Failed Alpha task/ }).innerText(), /Failed/);
  await capture("agent-wide");
  await visit(`/agents?bot=alpha&run=${old}`);
  await group("Closed").getByText("Earlier Alpha result", { exact: true }).waitFor();
  await group("Needs you").getByText("Earlier Alpha purchase", { exact: true }).waitFor();
  assert.doesNotMatch(await inspector.innerText(), /Live Alpha task/);
  await visit("/agents?bot=beta");
  await group("Planned").getByText("Blocked Beta task", { exact: true }).waitFor();
  assert.match(await group("Planned").innerText(), /Blocked|Paused/);
  assert.doesNotMatch(await inspector.innerText(), /Earlier Alpha result/);
  const file = stateFile(agentDirectory("beta"));
  await rename(file, `${file}.hidden`);
  await mkdir(file);
  try {
    await inspector.getByText(/current status unconfirmed/i).waitFor();
    assert.match(await group("Planned").innerText(), /Blocked|Paused/);
  } finally {
    await rm(file, { recursive: true });
    await rename(`${file}.hidden`, file);
  }
  await inspector.getByText(/current status unconfirmed/i).waitFor({ state: "hidden" });
  // Advance an actual, persisted claim beyond its observation window.
  await post("/api/agents/beta/resume", {});
  seed("beta", jobs => {
    const time = Date.now() - 25_000;
    jobs.claim(time, Date.now() + 300_000);
  });
  await group("In progress").getByText("Blocked Beta task", { exact: true }).waitFor();
  assert.match(await group("In progress").innerText(), /unavailable/i);
  assert.equal(await group("In progress").locator(".ac-spinner").count(), 0);
  // Cause a real failed read of the selected persisted state, not a mocked response.
  await rename(file, `${file}.hidden`);
  await mkdir(file);
  try {
    await inspector.getByText(/current status unconfirmed/i).waitFor();
    await group("In progress").getByText("Blocked Beta task", { exact: true }).waitFor();
    assert.equal(await group("In progress").locator(".ac-spinner").count(), 0);
    await capture("unavailable");
  } finally {
    await rm(file, { recursive: true });
    await rename(`${file}.hidden`, file);
  }
  await inspector.getByText(/current status unconfirmed/i).waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 390, height: 789 });
  const trigger = page.getByRole("button", { name: "Open agent context" });
  await trigger.click();
  await scope.waitFor();
  await capture("drawer");
  await page.keyboard.press("Escape");
  assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const chats = await Promise.all(["First Chief conversation", "Second Chief conversation"].map(async title => {
    const id = crypto.randomUUID();
    const message = crypto.randomUUID();
    await post("/api/chief/conversations", { id, title });
    await post(`/api/chief/conversations/${id}/messages`, { id: message, text: title });
    return { id, message, title };
  }));
  await page.setViewportSize({ width: 1268, height: 789 });
  await visit(`/agents?bot=chief-of-staff&chat=${chats[0].id}`);
  const first = group("Closed").getByText(chats[0].title, { exact: true });
  await first.waitFor({ timeout: 25000 });
  assert.equal(await scope.inputValue(), "work");
  assert.doesNotMatch(await inspector.innerText(), /Second Chief conversation|Alpha task/);
  assert.equal((await get(`/api/jobs/chief-of-staff/chief-chat-${chats[0].message}`)).conversationId, chats[0].id);
  await page.locator("#chief-message").fill("Chief draft");
  await inspector.getByRole("tab", { name: "Chats" }).click();
  await inspector.getByRole("link", { name: new RegExp(chats[0].title) }).waitFor();
  assert.doesNotMatch(await inspector.innerText(), /Second Chief conversation/);
  await scope.focus();
  await scope.selectOption("agent");
  await inspector.getByRole("link", { name: new RegExp(chats[1].title) }).waitFor();
  assert.equal(await page.locator("#chief-message").inputValue(), "Chief draft");
  const overviewPath = `${origin}/api/chief/overview`;
  await page.route(overviewPath, route => route.abort());
  await inspector.getByText("Last confirmed conversations. Current status unconfirmed.").waitFor();
  await inspector.getByRole("link", { name: new RegExp(chats[1].title) }).waitFor();
  await page.unroute(overviewPath);
  await inspector.getByText("Last confirmed conversations. Current status unconfirmed.").waitFor({ state: "hidden" });
  await inspector.getByRole("tab", { name: "Home", exact: true }).click();
  await group("Closed").getByText(chats[1].title, { exact: true }).waitFor({ timeout: 25000 });
  await capture("chief-wide");
  await scope.selectOption("work");
  await first.waitFor();
  assert.doesNotMatch(await inspector.innerText(), /Second Chief conversation/);
  assert.equal(await page.locator("#chief-message").inputValue(), "Chief draft");
  assert.equal((await get(`/api/jobs/alpha/${run.id}`)).output, "Recorded result 1");
  seed("chief-of-staff", jobs => {
    const id = jobs.enqueue("Chief review required");
    const claim = jobs.claim(Date.now(), Date.now() + 300_000, false, id);
    jobs.markEffect(claim);
    jobs.interrupt(claim, "Review required", "retry");
  });
  const blockedChat = crypto.randomUUID();
  await post("/api/chief/conversations", { id: blockedChat, title: "Blocked Chief request" });
  await post(`/api/chief/conversations/${blockedChat}/messages`, { id: crypto.randomUUID(), text: "Blocked Chief request" });
  await visit(`/agents?bot=chief-of-staff&chat=${blockedChat}`);
  const blocked = group("Planned").getByRole("link", { name: /Blocked Chief request/ });
  await blocked.waitFor();
  assert.match(await blocked.innerText(), /Blocked/);
  assert.deepEqual(errors, []);
  console.log("Live sidebar context verified with real dashboard and job records.");
} finally {
  release.resolve();
  await browser?.close();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await rm(fleet, { recursive: true, force: true });
}
