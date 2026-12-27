import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-chief-scope-", allowPaid: "0" });
process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
try {
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { submitAutomaticAgentMessage } = await import("../src/conversations/conversation-admission.ts");
  const chief = "chief-of-staff";
  await createConfiguredAgent({ id: chief, name: "Coral", instructions: "Local fixture", openRouterKey: "fixture" });
  const { withFinance } = await import("../src/manual-finance.ts");
  const { reconcileVentures } = await import("../src/commerce/ventures.ts");
  const venture = { key: "harbour", name: "Harbour Analytics", brief: "Private plan", startedAt: Date.now() - 3000,
    exposure: 1, netCents: null, pending: false, completed: false, priority: 1, evidence: "Private evidence" };
  reconcileVentures([venture], Date.now());
  const decision = "private-recipient-reference";
  withFinance(store => {
    store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 });
    store.propose({ id: decision, agent: chief, merchant: "Sensitive merchant", checkout: "https://example.com/checkout",
      reason: "Approve a supplier", amountCents: 2000, expectedRevenueCents: 5000 });
  });
  const message = crypto.randomUUID();
  submitAutomaticAgentMessage(chief, { id: message, text: "Check the confidential brief" });
  const job = "/jobs/" + chief + "/chief-chat-" + message;
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine, { headless: true });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(30000);
  const writes = [], errors = [];
  page.on("request", r => { if (r.method() !== "GET") writes.push(new URL(r.url()).pathname); });
  page.on("pageerror", e => errors.push(e.message));
  const goto = path => page.goto(origin + path);
  const ask = page.getByRole("link", { name: "Ask Chief", exact: true });
  const scope = page.getByRole("combobox", { name: "Question scope" });
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  await goto("/chief?new=1&theme=light");
  await editor.waitFor();
  await editor.fill("Keep my unrelated new draft separate");
  if (process.env.SCOPE_SCREEN) await page.screenshot({ path: process.env.SCOPE_SCREEN });
  await goto(job);
  await ask.click();
  assert.equal(new URL(page.url()).pathname, "/chief");
  assert.ok(!page.url().includes("confidential"));
  await scope.waitFor();
  await page.getByText(/Job · Coral/).first().waitFor({ state: "attached" });
  assert.equal(await editor.inputValue(), "");
  await page.getByRole("button", { name: "What is the status?", exact: true }).click();
  assert.equal(await editor.inputValue(), "What is the status?");
  assert.deepEqual(writes, []);
  const backToJob = page.url();
  await page.goBack();
  await ask.waitFor();
  assert.equal(new URL(page.url()).pathname, job);
  await page.waitForFunction(() => document.activeElement?.textContent === "Ask Chief");
  await page.goto(backToJob);
  let lostAcknowledgements = 0;
  await page.route("**/api/chief/commands", async route => {
    const receipt = await route.fetch();
    assert.equal(receipt.status(), 200);
    lostAcknowledgements++;
    await route.abort();
  }, { times: 1 });
  await editor.fill("What is the status?");
  await editor.press("Enter");
  await page.getByText("This job is queued.", { exact: false }).first().waitFor();
  const chat = new URL(page.url()).searchParams.get("chat");
  assert.ok(chat);
  assert.equal(lostAcknowledgements, 1);
  const remove = page.getByRole("button", { name: "Remove context" });
  const selectedScope = () => scope.evaluate(s => s.selectedOptions[0].text);
  await editor.fill("An unsent follow-up");
  await editor.focus();
  await page.reload();
  if (process.env.SCOPE_SCREEN) {
    await page.getByText("This job is queued.", { exact: false }).first().waitFor();
    await page.screenshot({ path: process.env.SCOPE_SCREEN.replace(".png", "-reopened.png") });
  }
  await page.waitForFunction(() => document.activeElement?.id === "chief-message");
  assert.equal(await editor.inputValue(), "An unsent follow-up");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await editor.evaluate(el => el === document.activeElement), true);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.SCOPE_SCREEN) await page.screenshot({ path: process.env.SCOPE_SCREEN.replace(".png", "-phone.png") });
  await page.locator("a[data-profile-key=header]").click();
  await page.waitForURL("**/profile?**");
  await page.locator('main a[href^="/chief?chat="]').first().click();
  await page.waitForURL("**/chief?chat=**");
  await page.waitForFunction(() => Boolean(document.activeElement?.dataset.profileKey));
  await page.waitForFunction(() => document.querySelector('[aria-label="Question scope"]')?.selectedOptions[0]?.text.includes("Job · Coral"));
  assert.equal(await editor.inputValue(), "An unsent follow-up");
  await page.setViewportSize({ width: 1024, height: 768 });
  await remove.click();
  assert.equal(await selectedScope(), "Main business");
  await remove.click();
  assert.equal(await selectedScope(), "All businesses");
  await page.goBack();
  await page.waitForFunction(() => document.querySelector("#chief-command-scope")?.selectedOptions[0]?.text === "Main business");
  assert.equal(await editor.inputValue(), "An unsent follow-up");
  await page.goForward();
  await page.waitForFunction(() => document.querySelector("#chief-command-scope")?.selectedOptions[0]?.text === "All businesses");
  await editor.fill("What are my operating funds?");
  await editor.press("Enter");
  await page.getByText(/configured starting capital/).first().waitFor();
  assert.equal(new URL(page.url()).searchParams.get("chat"), chat);
  await page.locator("#chief-history .command-note").filter({ hasText: "Job · Coral" }).first().waitFor();
  const history = await fetch(origin + "/api/chief/conversations/" + chat).then(r => r.json());
  assert.deepEqual(history.messages.map(m => m.command.scope.kind), ["record", "portfolio"]);
  assert.equal(history.messages[0].command.scope.recordId, "chief-chat-" + message);
  assert.equal(history.messages[0].command.jobId, null);
  // Populate a long transcript through the same local Owner endpoint, then
  // check a non-bottom reading position with a real pending draft.
  for (let index = 0; index < 8; index++) {
    const response = await fetch(origin + "/api/chief/commands", {
      method: "POST", headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: crypto.randomUUID(), conversationId: chat,
        scope: { kind: "portfolio" }, text: "What are my operating funds?", modelSelection: null }),
    });
    assert.equal(response.status, 200);
  }
  await page.reload();
  const scroll = page.getByLabel("Conversation", { exact: true }).first();
  const anchor = page.getByText("What are my operating funds?", { exact: true }).nth(2);
  await anchor.waitFor();
  await anchor.evaluate(el => el.scrollIntoView({ block: "start" }));
  await scroll.focus();
  const offset = async () => (await anchor.boundingBox()).y - (await scroll.boundingBox()).y;
  const before = await offset();
  assert.ok(await scroll.evaluate(el => el.scrollTop > 0 && el.scrollHeight - el.scrollTop > el.clientHeight + 100));
  await page.reload();
  await page.waitForFunction(() => document.activeElement?.id === "chief-scroll");
  assert.ok(Math.abs(await offset() - before) < 8, "The reading anchor moved on reload");
  const priorWrites = [...writes];
  const chooseFrom = async (path, label) => {
    await goto(path);
    await ask.first().click();
    await page.waitForURL("**/chief?**");
    await page.waitForFunction(label => document.querySelector('[aria-label="Question scope"]')?.selectedOptions[0]?.text.includes(label), label);
    assert.doesNotMatch(page.url(), /Sensitive|recipient|merchant|=2000(?:&|$)|Harbour/i);
    assert.equal(await editor.inputValue(), "");
    assert.deepEqual(writes, priorWrites);
    const url = page.url();
    await page.goBack();
    await ask.first().waitFor();
    assert.equal(new URL(page.url()).pathname, path.split("?")[0]);
    return url;
  };
  const decisionUrl = await chooseFrom("/inbox?group=purchases", "Purchase");
  await chooseFrom("/workspace", "Purchase");
  await chooseFrom("/finance?tab=purchases", "Purchase");
  await chooseFrom("/finance", "Operating budget");
  await chooseFrom("/workspace?business=1", "Main business");
  await goto("/chief?new=1&theme=dark");
  await page.waitForFunction(() => document.querySelector("#chief-message")?.value === "Keep my unrelated new draft separate");
  await scope.selectOption({ label: "Harbour Analytics" });
  await editor.fill("What is the status?");
  await editor.press("Enter");
  await page.getByText("This business is active.", { exact: false }).first().waitFor();
  const answered = page.url();
  // The first accepted turn assigns an ID after the scope history was created.
  // Going back a level must not turn its restored URL into an unrelated blank chat.
  await editor.fill("Keep this draft with the business chat");
  await page.goBack();
  await page.waitForFunction(() => document.querySelector("#chief-command-scope")?.selectedOptions[0]?.text === "All businesses");
  assert.equal(new URL(page.url()).searchParams.get("chat"), new URL(answered).searchParams.get("chat"));
  await page.reload();
  await page.getByText("This business is active.", { exact: false }).first().waitFor();
  assert.equal(await editor.inputValue(), "Keep this draft with the business chat");
  await page.goForward();
  await page.waitForFunction(() => document.querySelector("#chief-command-scope")?.selectedOptions[0]?.text === "Harbour Analytics");
  assert.equal(await editor.inputValue(), "Keep this draft with the business chat");
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await page.waitForURL(next => next.href !== answered);
  await scope.waitFor();
  assert.equal(await selectedScope(), "All businesses");
  assert.equal(await editor.inputValue(), "");
  await page.goBack();
  await page.getByText("This business is active.", { exact: false }).first().waitFor();
  const jobPage = await fetch(origin + "/api/jobs").then(r => r.json());
  assert.deepEqual(jobPage.jobs.map(row => row.id), ["chief-chat-" + message]);
  await page.goto(decisionUrl);
  await page.waitForFunction(() => document.querySelector("#chief-command-scope")?.selectedOptions[0]?.text.includes("Purchase"));
  const beforeStale = [...writes];
  await editor.fill("What is the status?");
  withFinance(store => store.decide(decision, "declined"));
  await editor.press("Enter");
  await page.getByText(/record is unavailable/).first().waitFor();
  assert.equal(await editor.inputValue(), "What is the status?");
  assert.equal(await page.getByRole("button", { name: "Send message" }).isDisabled(), true);
  assert.deepEqual(writes, beforeStale);
  assert.deepEqual(errors, []);
  console.log("Passed Job, Inbox, Home, Finance and Business entry, scope history, Back, profile, drafts, New chat, no navigation writes and stale rejection.");
} finally {
  await fixture.dispose();
}
