import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-comparison-", allowPaid: "0" });
for (const flag of ["LOCAL", "SIMULATIONS", "COMPARISONS"]) process.env["ARCHIPELAGO_COMMAND_CENTRE_" + flag] = "1";
try {
  const { initializeAgent } = await import("../src/local-config.ts");
  const { withFinance, readFinanceOverview } = await import("../src/manual-finance.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { updateWallet } = await import("../src/dashboard/pay-wallet.ts");
  await initializeAgent("chief-of-staff", "Observe only.");
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  updateWallet({ kind: "issue", holder: "Test Owner" });
  updateWallet({ kind: "deposit", id: "11111111-1111-4111-8111-111111111111", amount: "800",
    detail: "Fixture deposit", confirmed: true, settled: true, seed: 20000, version: null });
  const origin = await fixture.listen(createDashboardServer());
  const get = async path => (await fetch(origin + "/api/" + path)).json();
  const wallet = await get("pay-wallet");
  const finances = readFinanceOverview(null);
  assert.equal((await get("chief/overview")).canSend, false);
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const context = await fixture.newContext(origin, { viewport: { width: 1440, height: 900 }, timezoneId: "Australia/Perth" });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(45000);
  const errors = [], submissions = [];
  if (process.env.COMPARISON_DEBUG) {
    page.on("console", message => { if (message.type() === "error") console.log(message.text()); });
    page.on("pageerror", error => console.log(error.message));
    page.on("response", res => { if (res.request().method() === "POST") console.log(res.status(), res.url()); });
  }
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (request.method() === "POST" && request.url() === origin + "/api/chief/commands") submissions.push(request.postDataJSON());
  });
  await page.goto(origin + "/chief?new=1&theme=light");
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  const send = async text => {
    await editor.fill(text);
    await page.getByRole("button", { name: "Send message" }).click();
  };
  await send("What would happen if I gave you A$500 more?");
  const tables = page.getByRole("table", { name: "Simulation · No changes made" });
  await tables.first().getByRole("cell", { name: "A$700", exact: true }).waitFor();
  const chat = new URL(page.url()).searchParams.get("chat");
  const original = (await get("chief/conversations/" + chat)).messages[0].command;
  const edit = page.getByRole("button", { name: "Edit assumptions" }).first();
  await editor.fill("Keep this draft");
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "Edit assumptions" });
  const amount = dialog.getByRole("textbox", { name: "Additional operating funds (AUD)" });
  const reserve = dialog.getByRole("textbox", { name: "Protected reserve (AUD)" });
  const calculate = dialog.getByRole("button", { name: "Recalculate" });
  await amount.fill("750");
  assert.equal(await amount.evaluate(node => getComputedStyle(node).colorScheme), "light");
  if (process.env.COMPARISON_DEBUG) await page.screenshot({ path: "/tmp/mako-command-centre-417/478-editor.png", animations: "disabled" });
  assert.ok(await dialog.evaluate(node => node.clientHeight < 500));
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await editor.inputValue(), "Keep this draft");
  assert.equal(submissions.length, 1);
  await edit.click();
  assert.equal(await amount.inputValue(), "500");
  await amount.fill("750.001");
  assert.ok(await calculate.isDisabled());
  await amount.fill("750");
  await reserve.fill("60");
  await page.route("**/api/chief/commands", async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.abort();
  }, { times: 1 });
  await calculate.click();
  await tables.nth(1).getByRole("cell", { name: "A$950", exact: true }).waitFor();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await editor.inputValue(), "Keep this draft");
  assert.equal(submissions.length, 2);
  assert.equal(submissions[1].referenceId, original.requestId);
  await page.reload();
  await page.getByText(/Changed assumption.*A\$50 → A\$60/).waitFor();
  await send("Compare A$250, A$500 and A$1,000");
  for (const amount of ["A$450", "A$700", "A$1,200"]) await tables.nth(2).getByRole("cell", { name: amount, exact: true }).waitFor();
  await send("Compare A$250, A$500, A$750 and A$1,000");
  const full = page.getByRole("button", { name: "View full table" });
  await full.waitFor();
  assert.equal(await tables.nth(3).getByRole("cell", { name: "A$1,200", exact: true }).count(), 0);
  await page.goto(origin + "/chief?theme=dark&chat=" + chat);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [1024, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await full.click();
    const detail = page.getByRole("dialog", { name: "Comparison" });
    await detail.getByRole("cell", { name: "A$1,200", exact: true }).waitFor();
    if (process.env.COMPARISON_DEBUG) await page.screenshot({ path: "/tmp/mako-command-centre-417/478-detail-" + width + ".png" });
    assert.ok(await detail.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await detail.getByRole("button", { name: "Back" }).click();
    await detail.waitFor({ state: "hidden" });
    assert.ok(await full.evaluate(node => node === document.activeElement));
    assert.ok(await tables.nth(2).evaluate(node => node.getBoundingClientRect().right <= innerWidth + 1));
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await edit.click();
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  assert.equal(await amount.evaluate(node => getComputedStyle(node).colorScheme), "dark");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await send("What about A$750?");
  await page.getByText(/Which simulation should I use/).first().waitFor();
  assert.equal(await editor.inputValue(), "What about A$750?");
  await send("Yes, do it");
  await page.getByText(/A simulation can’t approve funding/).first().waitFor();
  const reopened = await get("chief/conversations/" + chat);
  assert.equal(reopened.messages.length, 4);
  assert.deepEqual(reopened.messages[0].command, original);
  assert.equal(submissions.length, 6);
  assert.deepEqual(await get("pay-wallet"), wallet);
  assert.deepEqual(readFinanceOverview(null), finances);
  assert.deepEqual((await get("jobs")).jobs, []);
  assert.deepEqual(errors, []);
  console.log("Chief preserved the draft, recovered one edited simulation, reopened the original and showed the full comparison without effects.");
} finally {
  await fixture.dispose();
}
