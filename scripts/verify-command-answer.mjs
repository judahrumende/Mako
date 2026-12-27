import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const fixture = await createBrowserFixture({ prefix: "mako-command-answer-", allowPaid: "0" });
const conversationId = crypto.randomUUID();
const observedAt = Date.parse("2026-12-27T10:42:00+08:00");
const simulation = {
  version: 1, requestId: crypto.randomUUID(), conversationId, operationId: crypto.randomUUID(),
  kind: "simulation", state: "completed", observedAt, currency: "AUD", scope: { kind: "portfolio" },
  text: "What would happen if I gave you A$500 more?",
  output: "I'd keep the A$500 available for now. We don't have evidence that extra funding would increase sales.",
  assumptions: { additionalOperatingCents: 50000, preservePermissions: true },
  rows: [
    { key: "seed", recorded: 20000, calculated: 70000, source: "budget" },
    { key: "reserve", recorded: 5000, calculated: 5000, source: "budget" },
    { key: "pilotCeiling", recorded: 10000, calculated: 10000, source: "pilot" },
    { key: "additionalProfit", calculated: null, reason: "insufficient_demand_evidence", source: "demand" },
  ],
  sources: [
    { id: "budget", kind: "finance", revision: "b17", observedAt, availability: "current" },
    { id: "pilot", kind: "policy", revision: "p3", observedAt, availability: "current" },
    { id: "demand", kind: "cohort", revision: null, observedAt: null, availability: "missing" },
  ],
  next: ["edit_assumptions", "prepare_proposal"],
};
let commands = [simulation];
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Review orders.", openRouterKey: "fixture" });
  const origin = await fixture.listen(createDashboardServer());
  const chat = "/api/chief/conversations";
  const response = await fetch(origin + chat, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ id: conversationId, title: "Operating funds" }),
  });
  assert.ok(response.ok, await response.text());
  const history = await (await fetch(origin + chat + "/" + conversationId)).json();
  await fixture.launchBrowser(engine);
  const context = await fixture.newContext(origin, { viewport: { width: 1440, height: 900 }, timezoneId: "Australia/Perth" });
  const page = await context.newPage();
  const errors = [], writes = [];
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(45000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
  // Keep the actual workspace, navigation, composer and chat. Supply only representative
  // versioned history while the independent command producers are capability gated.
  await page.route(origin + chat + "/" + conversationId, route => route.fulfill({ json: {
    ...history, messages: commands.map(command => ({
      id: command.requestId, text: command.text, sender: "You", createdAt: observedAt, activity: [],
      jobExists: false, jobId: null, state: "succeeded", output: command.output, command,
    })),
  } }));
  const capture = async name => {
    if (!process.env.COMMAND_EVIDENCE) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.COMMAND_EVIDENCE, engine.name() + "-" + name + ".png"), animations: "disabled" });
  };
  await page.route(origin + "/api/chief/overview", async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), canSend: false, localCommands: true } });
  });
  await page.goto(origin + "/chief?chat=" + conversationId);
  await page.getByText(simulation.output, { exact: true }).first().waitFor();
  await capture("answer");
  const table = page.getByRole("table", { name: "Simulation · No changes made" });
  assert.equal(await table.count(), 1);
  const funds = table.getByRole("row", { name: /Operating funds/ });
  assert.match(await funds.innerText(), /A\$200[\s\S]*A\$700/);
  assert.match(await table.getByRole("row", { name: /Additional profit/ }).innerText(), /Unknown/);
  assert.equal(await page.getByRole("button", { name: /Allocate/ }).count(), 0);
  const source = funds.getByRole("button", { name: "Evidence for Operating funds" });
  assert.equal(await source.count(), 1);
  await source.focus();
  await page.keyboard.press("Enter");
  await page.getByText("Evidence is unavailable here.").waitFor();
  assert.ok(await source.evaluate(node => node === document.activeElement));
  await page.getByText("Assumes A$500 in additional operating funds. Existing permissions stay the same.").waitFor();
  await page.getByText("Simulation ready. No changes made.").waitFor({ state: "attached" });
  await page.getByRole("button", { name: "Prepare funding proposal" }).click();
  await page.getByText("This action is unavailable here.").waitFor();
  await page.reload();
  await table.waitFor();
  for (const theme of ["light", "dark"]) {
    await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
    for (const [width, height] of [[1440, 900], [1100, 800], [1099, 800], [1024, 768], [390, 844], [320, 600]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if ([1440, 1024, 390].includes(width)) await capture(theme + "-" + width);
      const sidebar = page.getByRole("complementary", { name: "Workspace shortcuts" });
      assert.equal(await sidebar.isVisible(), width >= 1100, "sidebar at " + width);
      if (width >= 1100) assert.equal((await sidebar.boundingBox()).width, 222);
      if (width >= 1024) assert.equal(Math.round((await table.boundingBox()).width), 660);
      if (width <= 390) assert.match(await funds.innerText(), /Recorded[\s\S]*A\$200[\s\S]*With A\$500[\s\S]*A\$700/i);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.ok(await table.evaluate(node => node.scrollWidth <= node.clientWidth + 1), "table at " + width);
    }
  }
  const activity = page.getByRole("button", { name: "Team activity" });
  const panel = page.getByRole("dialog", { name: "Team activity" });
  for (const width of [1200, 1279, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    await activity.click();
    await panel.waitFor();
    assert.equal(await panel.evaluate(el => el.matches(":modal")), width < 1280, "Chief panel at " + width);
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Team activity."));
  }
  for (const width of [991, 992]) {
    await page.evaluate(width => document.getElementById("chief-layout").style.width = width + "px", width);
    await activity.click();
    assert.equal(await panel.evaluate(el => el.matches(":modal")), width < 992, "available layout width " + width);
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/chief?new=1");
  await capture("welcome");
  await page.getByText("What would you like to know?").waitFor();
  const suggestion = page.getByRole("button", { name: "What are my operating funds?" });
  await suggestion.click();
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  assert.equal(await editor.inputValue(), "What are my operating funds?");
  await editor.press("Shift+Enter");
  await editor.pressSequentially("This week");
  assert.match(await editor.inputValue(), /\nThis week/);
  await editor.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  const review = {
    version: 1, requestId: crypto.randomUUID(), conversationId, operationId: crypto.randomUUID(),
    kind: "action_preview", state: "ready", observedAt, currency: "AUD", scope: { kind: "portfolio" },
    text: "Review allocating A$500 from my wallet.", output: "Review budget allocation",
    preview: { amountCents: 50000, recipientName: "Coral", expiresAt: observedAt + 900000 },
    rows: [
      { key: "wallet", label: "Owner wallet", recorded: 80000, calculated: 30000 },
      { key: "seed", label: "Operating budget", recorded: 20000, calculated: 70000 },
      { key: "reserve", recorded: 5000, calculated: 5000 },
    ],
    warnings: ["Purchase and model limits unchanged.", "No bank transfer will be initiated."],
    next: ["confirm", "open_pay", "https://invalid.invalid"],
  };
  commands = [simulation, review];
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(origin + "/chief?chat=" + conversationId);
  await page.getByText(review.output, { exact: true }).first().waitFor();
  const preview = page.getByRole("region", { name: review.output });
  assert.equal(await preview.count(), 1);
  await preview.getByText("Allocate A$500 to Coral").waitFor();
  assert.match(await preview.innerText(), /A\$800[\s\S]*A\$300/);
  assert.match(await preview.innerText(), /10:57 am AWST/i);
  assert.equal(await preview.getByRole("button", { name: /Allocate/ }).count(), 0, "a saved preview has no authority");
  assert.equal(await preview.getByRole("link", { name: "Open Pay" }).getAttribute("href"), "/pay");
  assert.deepEqual(writes, []);
  const rejection = page.waitForResponse(response =>
    response.url() === origin + "/api/chief/commands" && response.request().method() === "POST");
  await editor.fill("Yes, do it");
  await editor.press("Enter");
  const result = await rejection;
  assert.equal(result.status(), 403, "this fixture has no local writer");
  assert.equal((await result.json()).code, "disabled");
  assert.equal(result.request().postDataJSON().text, "Yes, do it");
  assert.deepEqual(writes.splice(0), [origin + "/api/chief/commands"]);
  await page.locator("#chief-send-error").waitFor();
  assert.equal(await editor.inputValue(), "Yes, do it", "unavailable provider cannot confirm or clear a draft");
  await page.evaluate(() => document.documentElement.style.setProperty("font-size", "200%", "important"));
  await preview.getByText("No bank transfer will be initiated.").scrollIntoViewIfNeeded();
  for (const label of ["Allocate A$500 to Coral", "No bank transfer will be initiated."]) {
    const node = preview.getByText(label);
    assert.ok(await node.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
  }
  await capture("review-200");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await preview.waitFor();
  assert.ok((await preview.getByText("Allocate A$500 to Coral").boundingBox()).y >= 0, "open at the review, not below its terms");
  await capture("review");
  const states = [
    ["empty", "No verified Owner payouts have been recorded yet.", "view_finance"],
    ["working", "Reviewing delivery costs…", "view_jobs"],
    ["stale", "These figures need checking.", "refresh"],
    ["offline", "Your Mac is offline. Showing saved records.", "check_status"],
    ["blocked", "Review on your Mac.", "open_pay"],
    ["conflict", "Your balance has changed. Nothing was allocated from this proposal.", "review_updated"],
    ["expired", "Review expired. Check the latest figures.", "refresh_review"],
    ["failed", "I couldn’t complete this review.", "retry"],
    ["cancelled", "Review stopped. Completed work is preserved.", "view_jobs"],
    ["unconfirmed", "I couldn’t establish whether the allocation completed.", "retry"],
    ["completed", "A$500 allocated.", "open_pay"],
  ];
  commands = states.map(([state, output, action]) => ({
    version: 1, requestId: crypto.randomUUID(), conversationId, kind: "answer", text: "Review this", state,
    output, observedAt, retryable: state === "failed", next: [action],
  }));
  commands.push({
    version: 1, requestId: crypto.randomUUID(), conversationId, kind: "answer", text: "Show the portfolio trend",
    state: "partial", operationType: "portfolio", coverage: { assessed: 97, total: 100, missing: 3 },
    output: "Some records are incomplete.", observedAt, currency: "AUD", next: ["view_missing"],
    trend: { label: "Net earnings", points: [
      { label: "Monday", recorded: -110 }, { label: "Tuesday", recorded: 0 }, { label: "Wednesday", estimated: 230 },
    ] },
  });
  await page.reload();
  await page.getByText("Some records are incomplete.").waitFor();
  for (const [, output] of states) await page.getByText(output, { exact: true }).first().waitFor();
  assert.equal(await page.getByRole("alert").filter({ hasText: "Your balance has changed" }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "Retry", exact: true }).count(), 1);
  await page.getByText("Results are available for 97 of 100 businesses.").waitFor();
  const view = page.getByRole("button", { name: "View full table" });
  await view.focus();
  await page.keyboard.press("Enter");
  const detail = page.getByRole("dialog", { name: "Net earnings" });
  await detail.waitFor();
  const values = await detail.getByRole("table").innerText();
  assert.match(values, /Monday[\s\S]*−A\$1.10[\s\S]*Tuesday[\s\S]*A\$0[\s\S]*Wednesday[\s\S]*A\$2.30/);
  assert.match(values, /Estimated/);
  await page.keyboard.press("Escape");
  await detail.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.textContent === "View full table");
  const originTop = (await view.boundingBox()).y;
  await view.click();
  await detail.waitFor();
  await page.goBack();
  await detail.waitFor({ state: "hidden" });
  assert.ok(await view.evaluate(el => el === document.activeElement));
  assert.ok(Math.abs(originTop - (await view.boundingBox()).y) < 2);
  assert.equal(await editor.inputValue(), "Yes, do it");
  // Use the real Finance projection and specialist route. An absent cost is never zero.
  const { withFinanceDatabase } = await import("../src/manual-finance.ts");
  const { answerCommandRead } = await import("../src/conversations/command-reads.ts");
  withFinanceDatabase((_, store) => store.saveBudget({
    seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200,
  }));
  process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
  process.env.ARCHIPELAGO_COMMAND_CENTRE_FINANCE = "1";
  const request = {
    text: "What have I earned, what can I spend and what have I actually received?",
    scope: { kind: "portfolio" }, workMode: "text", modelSelection: null,
  };
  const finance = answerCommandRead(request, observedAt);
  assert.equal(finance?.operationType, "finance");
  commands = [{ ...finance, ...request, requestId: crypto.randomUUID(), conversationId }];
  await page.reload();
  await view.click();
  const comparison = page.getByRole("dialog", { name: "Comparison" });
  await comparison.waitFor();
  assert.match(await comparison.getByRole("row", { name: /Spendable funds/ }).innerText(), /A\$150/);
  assert.match(await comparison.getByRole("row", { name: /Profit/ }).innerText(), /Unknown/);
  await comparison.getByRole("button", { name: "Evidence for Profit" }).click();
  assert.equal(await comparison.getByText("Evidence is unavailable here.").count(), 1);
  await comparison.getByRole("button", { name: "Back" }).click();
  await comparison.waitFor({ state: "hidden" });
  await page.getByRole("link", { name: "View Finance", exact: true }).click();
  await page.waitForURL(origin + "/finance");
  await page.goBack();
  await view.waitFor();
  commands = [{ ...review, kind: "proposal", operationType: "wallet_allocation", preview: undefined, rows: [], warnings: [], next: [] }];
  await page.reload();
  await page.getByText(review.output, { exact: true }).first().waitFor();
  assert.equal(await page.getByText("This proposal needs a current review on your Mac.").count(), 1);
  assert.equal(await page.getByRole("button", { name: /Allocate/ }).count(), 0);
  await page.setViewportSize({ width: 1199, height: 810 });
  await page.goto(origin + "/agents?bot=chief-of-staff&chat=" + conversationId);
  const contextButton = page.getByRole("button", { name: "Open agent context" });
  await contextButton.click();
  const contextDrawer = page.getByRole("dialog", { name: "Agent context" });
  await contextDrawer.waitFor();
  await page.keyboard.press("Escape");
  await contextDrawer.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1200, height: 810 });
  await contextButton.click();
  await page.getByRole("complementary", { name: "Agent context" }).waitFor();
  assert.equal(await contextDrawer.isVisible(), false);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  console.log(engine.name(), "Chief answer journey passed");
} finally {
  await fixture.dispose();
}
