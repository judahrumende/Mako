import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-command-allocation-", allowPaid: "0" });
process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_COMPARISONS = "1";
try {
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { readFinanceDatabase, readFinanceOverview, withFinance } = await import("../src/manual-finance.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { updateWallet, walletOverview } = await import("../src/dashboard/pay-wallet.ts");
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Disposable", openRouterKey: "fixture" });
  withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  updateWallet({ kind: "issue", holder: "Alex Chen" });
  updateWallet({ kind: "deposit", amount: "800", version: null, seed: 20000, confirmed: true, settled: true,
    id: randomUUID(), detail: "Fixture deposit" });
  const token = randomUUID();
  const access = { ownerRef: randomUUID(), sessionRef: randomUUID(), localOwner: true, sessionValid: true,
    activeExecutor: true, lockdownClear: true, enabled: true, authorityRevision: "fixture-policy",
    limitCents: 50000, scope: { kind: "portfolio" }, validUntil: Date.now() + 3600000 };
  // This runtime exists only for this disposable fleet. No production authority is inferred from loopback.
  let held = false;
  const origin = await fixture.listen(createDashboardServer({ allocationAuthority: {
    read: request => request.headers.cookie === "fixture=" + token ? access : undefined,
    withExecutor(run) {
      assert.equal(held, false);
      held = true;
      try { return run(); } finally { held = false; }
    },
  } }));
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium, { headless: true });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  await context.addCookies([{ name: "fixture", value: token, url: origin, httpOnly: true, sameSite: "Strict" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  const submissions = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (request.method() === "POST" && request.url().includes("/operations/")) submissions.push(new URL(request.url()).pathname.split("/").pop());
  });
  const control = name => page.getByRole("button", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  const request = async () => {
    await editor.fill("Allocate A$500 from my Owner wallet");
    await editor.press("Enter");
    await control("Review A$500 allocation").click();
    await control("Allocate A$500").waitFor();
    await page.getByText("No bank transfer will be initiated.", { exact: true }).waitFor();
    assert.equal(walletOverview().balance, 80000);
  };
  const submitProposal = async text => {
    const accepted = page.waitForResponse(response => response.url() === origin + "/api/chief/commands" &&
      response.request().method() === "POST");
    await editor.fill(text);
    await editor.press("Enter");
    const response = await accepted;
    assert.equal(response.status(), 200);
    return response.json();
  };
  await page.goto(origin + "/chief?new=1&theme=light");
  const simulate = async (question, result) => {
    await editor.fill(question);
    await editor.press("Enter");
    await page.getByRole("table", { name: "Simulation · No changes made" })
      .getByRole("cell", { name: result, exact: true }).waitFor();
  };
  await simulate("What would happen if I gave you A$500 more?", "A$700");
  await page.reload();
  await simulate("What about A$750?", "A$950");
  await page.getByRole("cell", { name: "A$700", exact: true }).scrollIntoViewIfNeeded();
  await editor.fill("Yes, do it");
  const rejected = page.waitForResponse(r => r.url() === origin + "/api/chief/commands" && r.request().method() === "POST");
  await editor.press("Enter");
  assert.equal((await rejected).status(), 422);
  await page.locator("#chief-send-error").waitFor();
  assert.equal(await control("Allocate A$500").count(), 0);
  assert.equal(await control("Review A$500 allocation").count(), 0);
  assert.deepEqual(submissions, []);
  assert.equal(walletOverview().balance, 80000);
  const shortfall = await submitProposal("Allocate A$900 from my Owner wallet");
  await control("Review A$900 allocation").click();
  await page.getByText("A$100 more is needed.", { exact: true }).waitFor();
  assert.equal(await control("Allocate A$900").count(), 0);
  assert.equal(await page.getByRole("link", { name: "Open Pay", exact: true }).getAttribute("href"), "/pay");
  assert.equal(walletOverview().balance, 80000);
  assert.equal(walletOverview().seedCents, 20000);
  assert.equal(walletOverview().entries.length, 1);
  const smaller = await submitProposal("Allocate A$500 from my Owner wallet");
  assert.notEqual(smaller.operationId, shortfall.operationId);
  await control("Review A$500 allocation").click();
  const reviewed = page.getByRole("table", { name: "Balance before and after" });
  await reviewed.getByRole("cell", { name: "A$800", exact: true }).waitFor();
  await reviewed.getByRole("cell", { name: "A$300", exact: true }).waitFor();
  await reviewed.getByRole("cell", { name: "A$200", exact: true }).waitFor();
  await reviewed.getByRole("cell", { name: "A$700", exact: true }).waitFor();
  await page.getByText("Protected reserve stays at A$50. Purchase and model permissions stay the same.", { exact: true }).waitFor();
  await page.getByText("No bank transfer will be initiated.", { exact: true }).waitFor();
  await page.getByText(/^Expires .+ AWST$/).waitFor();
  assert.equal(walletOverview().balance, 80000);
  const yesResponse = page.waitForResponse(response => response.url() === origin + "/api/chief/commands" &&
    response.request().method() === "POST");
  await editor.fill("Yes, do it");
  await editor.press("Enter");
  assert.equal((await yesResponse).status(), 422);
  await control("Allocate A$500").waitFor();
  assert.equal(walletOverview().balance, 80000);
  await page.reload();
  await control("Allocate A$500").waitFor();
  assert.deepEqual(submissions, ["preview", "preview"]);
  assert.equal(walletOverview().balance, 80000);
  const confirmation = "**/operations/*/confirm";
  // Change a material commitment between the displayed review and the server's final check.
  await page.route(confirmation, async route => {
    withFinance(store => store.saveBudget({ ...store.budget(), reserveCents: 5001 }));
    await route.continue();
  }, { times: 1 });
  await control("Allocate A$500").click();
  await control("Review updated allocation").click();
  await page.getByText(/Protected reserve stays at A\$50\.01/).waitFor();
  assert.equal(walletOverview().balance, 80000);
  await page.route(confirmation, async route => {
    access.sessionValid = false;
    await route.continue();
  }, { times: 1 });
  await control("Allocate A$500").click();
  await page.getByText(/This allocation requires local Owner access/).waitFor();
  assert.equal(await control("Allocate A$500").count(), 0);
  assert.equal(walletOverview().balance, 80000);
  access.sessionValid = true;
  access.authorityRevision = "renewed";
  await page.reload();
  await page.locator(".chief-allocation").last().getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByText("Allocation cancelled.", { exact: true }).waitFor();
  assert.equal(walletOverview().balance, 80000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/chief?new=1&theme=dark");
  await request();
  await page.reload();
  await control("Allocate A$500").waitFor();
  assert.deepEqual(submissions, ["preview", "preview", "confirm", "preview", "confirm", "cancel", "preview"]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const authorityBeforeEffect = structuredClone(access);
  await page.route("**/operations/*/confirm", async route => {
    const result = await route.fetch();
    assert.equal(result.status(), 200);
    await route.abort();
  });
  await control("Allocate A$500").focus();
  await page.keyboard.press("Space");
  await page.getByText("A$500 allocated to the operating budget.", { exact: true }).waitFor();
  await page.reload();
  await page.getByText("A$500 allocated to the operating budget.", { exact: true }).waitFor();
  assert.equal(await control("Allocate A$500").count(), 0);
  const pay = walletOverview();
  assert.equal(pay.entries.length, 2);
  assert.equal(pay.balance, 30000);
  assert.equal(pay.seedCents, 70000);
  const finance = readFinanceOverview(null);
  assert.equal(finance.bank, null);
  assert.deepEqual(finance.purchases, []);
  assert.equal(finance.budget.seedCents, 70000);
  assert.equal(finance.budget.reserveCents, 5001);
  assert.equal(finance.budget.reinvestPercent, 25);
  assert.equal(finance.budget.minimumReturnPercent, 200);
  assert.equal(finance.budget.revenueCents, 0);
  assert.equal(finance.budget.spentCents, 0);
  assert.equal(readFinanceDatabase(db => Boolean(db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='owner_earnings'").get())), false);
  assert.deepEqual(access, authorityBeforeEffect);
  await page.getByText("View receipt", { exact: true }).click();
  await page.getByText(pay.entries[0].id, { exact: true }).waitFor();
  assert.deepEqual(submissions, ["preview", "preview", "confirm", "preview", "confirm", "cancel", "preview", "confirm"]);
  assert.deepEqual(errors, []);
  console.log("Rejected stale terms and revoked access, cancelled in light mode, reopened at 390px in dark mode, confirmed once by keyboard and recovered Pay receipt after lost response.");
} finally { await fixture.dispose(); }
