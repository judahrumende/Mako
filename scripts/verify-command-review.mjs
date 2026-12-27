import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium, webkit } from "playwright";
import { createBrowserFixture, sendChatCompletion } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-review-", allowPaid: "0" });
for (const flag of ["LOCAL", "PORTFOLIO", "REVIEWS"]) process.env["ARCHIPELAGO_COMMAND_CENTRE_" + flag] = "1";
let release;
const waiting = new Promise(resolve => { release = resolve; });
let attempts = 0;
try {
  const { createConfiguredAgent, setUnattended } = await import("../src/local-config.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { reconcileVentures, venturePage } = await import("../src/commerce/ventures.ts");
  const { OPENROUTER_MODEL } = await import("../src/inference/openrouter.ts");
  await fixture.startProvider(createServer(async (request, response) => {
    assert.ok(request.url.endsWith("/chat/completions"));
    attempts++;
    await waiting;
    sendChatCompletion(response, { id: crypto.randomUUID(), model: OPENROUTER_MODEL,
      message: { role: "assistant", content: "Late result" }, usage: { prompt_tokens: 50, completion_tokens: 10, cost: 0.001 } });
  }));
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 200_000_000, maxRequestNanos: 20_000_000 });
  const at = Date.parse("2026-12-01T00:00:00+08:00");
  reconcileVentures([{ key: "method-1", name: "Test", brief: "private", startedAt: at, exposure: 10,
    netCents: null, pending: false, completed: false, priority: 1, evidence: "private" }], at);
  const businessId = venturePage().items[0].id;
  const origin = await fixture.listen(createDashboardServer({ reviewAuthority: {
    owner: () => "fixture", canRead: (ref, id) => ref === "fixture" && id === businessId,
    allows: (ref, id) => ref === "fixture" && id === businessId,
  } }));
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium, { headless: true });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const link = page.getByRole("link", { name: "View Job", exact: true }).first();
  const stop = page.getByRole("button", { name: "Stop review", exact: true });
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  await page.goto(origin + "/chief?new=1&theme=light");
  const scope = page.getByRole("combobox", { name: "Question scope" });
  for (const text of ["Stop this job now", "Cancel the task now"]) {
    await editor.fill(text);
    const submission = page.waitForResponse(r => r.request().method() === "POST" &&
      /\/(commands|messages)$/.test(new URL(r.url()).pathname));
    await editor.press("Enter");
    const response = await submission;
    assert.equal(response.url(), origin + "/api/chief/commands");
    assert.equal(response.status(), 422);
    assert.match((await response.json()).message, /Stop .*review/i);
    assert.equal(attempts, 0);
    assert.deepEqual((await (await context.request.get(origin + "/api/jobs")).json()).jobs, []);
  }
  await scope.selectOption({ label: "Test" });
  await editor.fill("Investigate this business");
  const admission = page.waitForResponse(r => r.url() === origin + "/api/chief/commands");
  await editor.press("Enter");
  const saved = await (await admission).json();
  assert.equal(saved.scope?.businessId, businessId, JSON.stringify(saved));
  const url = origin + "/chief?chat=" + saved.conversationId;
  await stop.waitFor();
  assert.equal(await link.getAttribute("href"), "/jobs/chief-of-staff/" + saved.jobId);
  await page.getByText("Working", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Remove context" }).click();
  await editor.fill("What are my operating funds?");
  await editor.press("Enter");
  await page.getByText(/Your operating funds are/).first().waitFor();
  await page.goto(url + "&theme=dark");
  await stop.waitFor();
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await stop.scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await stop.focus();
  await stop.press("Enter");
  await page.getByText("Stop requested.", { exact: true }).first().waitFor();
  await editor.fill("Keep this draft");
  const before = await link.elementHandle();
  release();
  await page.getByText(/Review stopped. Completed work is preserved/).first().waitFor();
  assert.equal(await editor.inputValue(), "Keep this draft");
  assert.ok(await editor.evaluate(element => element === document.activeElement));
  assert.ok(await before.evaluate(element => element.isConnected));
  await page.reload();
  await page.getByText(/Review stopped. Completed work is preserved/).first().waitFor();
  assert.equal(await stop.count(), 0);
  assert.equal(attempts, 1);
  assert.deepEqual(errors, []);
  console.log("One review, local answer, keyboard Stop, stable Job link and focused draft through acknowledgement and reload.");
} finally {
  release();
  await fixture.dispose();
}
