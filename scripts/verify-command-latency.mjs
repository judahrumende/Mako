import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-command-latency-", allowPaid: "0" });
const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
try {
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { submitChiefCommand } = await import("../src/conversations/command-records.ts");
  const { answerChiefCommand } = await import("../src/conversations/command-reads.ts");
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Fixture", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  const question = "What are my operating funds?";
  const seed = conversationId => submitChiefCommand({ requestId: crypto.randomUUID(), conversationId,
    text: question, scope: { kind: "portfolio" }, modelSelection: null }, answerChiefCommand);
  const first = seed(null);
  const id = first.conversationId;
  const origin = await fixture.listen(createDashboardServer());
  const url = origin + "/api/chief/conversations/" + id;
  await fixture.launchBrowser(engine, { headless: true });
  const context = await fixture.newContext(origin, { viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/chief?chat=" + id + "&theme=light");
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  const answer = requestId => page.locator('[data-command-turn="' + requestId + '"]');
  await answer(first.requestId).waitFor();
  async function submit() {
    await editor.fill(question);
    const reply = page.waitForResponse(r => r.url() === origin + "/api/chief/commands" && r.request().method() === "POST");
    await editor.press("Enter");
    const response = await reply;
    assert.equal(response.status(), 200);
    const receipt = await response.json();
    assert.equal(receipt.requestId, response.request().postDataJSON().requestId);
    return receipt.requestId;
  }

  // A successful local response already carries the saved answer. Hold every
  // subsequent history read until the Owner has seen that exact turn.
  const history = Promise.withResolvers();
  await page.route(url, async route => { await history.promise; await route.continue(); });
  let saved;
  const evidence = answer(first.id).getByRole("button", { name: "Evidence for Operating funds" });
  try {
    saved = await submit();
    await answer(saved).waitFor({ timeout: 3000 });
    assert.match(await answer(saved).innerText(), /A\$200/);
    assert.equal(await editor.evaluate(node => document.activeElement === node), true);
    await editor.fill(question);
    await evidence.focus();
  } finally {
    history.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  await page.waitForFunction(() => !document.querySelector("#chief-send").disabled);
  assert.equal(await evidence.evaluate(node => document.activeElement === node), true,
    "Finishing the send must preserve an Owner's subsequent focus on existing evidence");
  await editor.fill("");
  await page.reload();
  await answer(saved).waitFor();
  assert.deepEqual((await fetch(url).then(r => r.json())).messages.map(m => m.id), [first.id, saved]);
  // Filling the latest page should not silently opt the Owner in to
  // loading the entire archive. An explicit page request must survive sends.
  const ids = [first.id, saved];
  while (ids.length < 50) ids.push(seed(id).id);
  await page.goto(origin + "/chief?chat=" + id + "&theme=dark");
  await answer(ids.at(-1)).waitFor();
  const displayed = () => page.locator("[data-command-turn]").evaluateAll(items => items.map(node => node.dataset.commandTurn));
  assert.deepEqual(await displayed(), ids);
  async function sendAndReconcile() {
    const refreshed = page.waitForResponse(r => r.url() === url && r.request().method() === "GET");
    ids.push(await submit());
    await refreshed;
    await answer(ids.at(-1)).waitFor();
    await editor.fill(question);
    await page.waitForFunction(() => !document.querySelector("#chief-send").disabled);
  }
  const jump = page.getByRole("button", { name: "Jump to latest" });
  if (await jump.isVisible()) await jump.click();
  await jump.waitFor({ state: "hidden" });
  await sendAndReconcile();
  const earlier = page.getByRole("button", { name: "Load earlier messages" });
  assert.equal(await earlier.isVisible(), true, "Oldest turn should be available through the real history cursor");
  assert.deepEqual(await displayed(), ids.slice(-50));
  await earlier.click();
  await answer(first.id).waitFor();
  assert.deepEqual(await displayed(), ids);
  assert.equal(await editor.inputValue(), question);
  await jump.click();
  await jump.waitFor({ state: "hidden" });
  await sendAndReconcile();
  assert.deepEqual(await displayed(), ids);
  assert.deepEqual(errors, []);
  console.log(engine.name(), "showed the saved answer during a delayed history read and reopened it exactly once.");
} finally {
  await fixture.dispose();
}
