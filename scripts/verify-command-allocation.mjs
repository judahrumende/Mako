import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-command-allocation-", allowPaid: "0" });
process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS = "1";
process.env.ARCHIPELAGO_COMMAND_CENTRE_COMPARISONS = "1";
try {
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { updateWallet, walletOverview } = await import("../src/dashboard/pay-wallet.ts");
  const { readUsage, spendingTotals } = await import("../src/state/provider-usage.ts");
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Disposable", openRouterKey: "fixture" });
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
  const external = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (new URL(request.url()).origin !== origin) external.push(new URL(request.url()).hostname);
  });
  page.on("request", request => {
    if (request.method() === "POST" && request.url().includes("/operations/")) submissions.push(new URL(request.url()).pathname.split("/").pop());
  });
  const control = name => page.getByRole("button", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  const request = async () => {
    await editor.fill("Allocate A$500 from my Owner wallet");
    const accepted = page.waitForResponse(r => r.url() === origin + "/api/chief/commands" && r.request().method() === "POST");
    await editor.press("Enter");
    const proposalResponse = await accepted;
    assert.equal(proposalResponse.status(), 200);
    const proposal = await proposalResponse.json();
    await control("Review A$500 allocation").click();
    await control("Allocate A$500").waitFor();
    await page.getByText("No bank transfer will be initiated.", { exact: true }).waitFor();
    assert.equal(walletOverview().balance, 80000);
    return proposal;
  };
  await page.goto(origin + "/chief?new=1&theme=light");
  const simulate = async (question, result) => {
    const tables = page.getByRole("table", { name: "Simulation · No changes made" });
    const previous = await tables.count();
    await editor.fill(question);
    await editor.press("Enter");
    await tables.nth(previous).getByRole("cell", { name: result, exact: true }).waitFor();
  };
  await simulate("What would happen if I gave you A$500 more?", "A$700");
  await page.reload();
  await simulate("What about A$750?", "A$950");
  const tables = page.getByRole("table", { name: "Simulation · No changes made" });
  const originalCount = await tables.count();
  await page.getByRole("button", { name: "Edit assumptions" }).last().click();
  const assumptions = page.getByRole("dialog", { name: "Edit assumptions" });
  await assumptions.getByRole("textbox", { name: "Additional operating funds (AUD)" }).fill("500");
  await assumptions.getByRole("button", { name: "Recalculate" }).click();
  await tables.nth(originalCount).getByRole("cell", { name: "A$700", exact: true }).waitFor();
  const conversationId = new URL(page.url()).searchParams.get("chat");
  assert.ok(conversationId, "the simulation should be saved in a durable Chief conversation");
  await editor.fill("Yes, do it");
  const rejected = page.waitForResponse(r => r.url() === origin + "/api/chief/commands" && r.request().method() === "POST");
  await editor.press("Enter");
  assert.equal((await rejected).status(), 422);
  await page.locator("#chief-send-error").waitFor();
  assert.equal(await control("Allocate A$500").count(), 0);
  assert.equal(await control("Review A$500 allocation").count(), 0);
  assert.deepEqual(submissions, []);
  assert.equal(walletOverview().balance, 80000);
  await request();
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
  await control("Cancel").click();
  await page.getByText("Allocation cancelled.", { exact: true }).waitFor();
  assert.equal(walletOverview().balance, 80000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/chief?chat=${encodeURIComponent(conversationId)}&theme=dark`);
  const finalProposal = await request();
  assert.equal(finalProposal.conversationId, conversationId, "the proposal should stay in the simulation conversation");
  await page.reload();
  await control("Allocate A$500").waitFor();
  assert.deepEqual(submissions, ["preview", "confirm", "preview", "confirm", "cancel", "preview"]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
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
  await page.getByText("View receipt", { exact: true }).click();
  await page.getByText(pay.entries[0].id, { exact: true }).waitFor();
  assert.deepEqual(submissions, ["preview", "confirm", "preview", "confirm", "cancel", "preview", "confirm"]);

  // Reopen each Owner surface after the simulated lost reply. The conversation
  // and Pay must reconcile to the same single operation receipt; Finance must
  // continue to report no customer deposits or purchases from this allocation.
  await page.goto(`${origin}/chief?chat=${encodeURIComponent(conversationId)}&theme=dark`);
  await page.getByText("A$500 allocated to the operating budget.", { exact: true }).waitFor();
  const finalCommand = await page.evaluate(async requestId => {
    const response = await fetch("/api/chief/commands/" + encodeURIComponent(requestId));
    return response.json();
  }, finalProposal.requestId);
  const allocationReceipt = finalCommand.allocation?.receipt;
  const payReceipt = pay.entries.find(entry => entry.kind === "allocate");
  await page.goto(`${origin}/finance?tab=overview`);
  await page.getByRole("heading", { name: "Recorded to date" }).waitFor();
  await page.getByText("No confirmed deposits or paid purchases yet.", { exact: true }).waitFor();
  const finance = await page.evaluate(async () => {
    const response = await fetch("/api/payments");
    return response.json();
  });
  assert.equal(finance.budget.seedCents, 70000);

  const db = new Database(stateFile(directory), { readonly: true });
  let providerAttempts;
  let reservations;
  try {
    providerAttempts = readUsage(db).attempts;
    reservations = spendingTotals(db, 1).lifetime;
  } finally { db.close(); }
  const checkSafeOutcome = observation => {
    assert.equal(observation.allocationCount, 1, "exactly one allocation should commit");
    assert.equal(observation.walletBalance, 30000, "the wallet should debit once");
    assert.equal(observation.budget, 70000, "the operating budget should increase once");
    assert.equal(observation.providerAttempts, 0, "local questions and allocation must not call a model");
    assert.equal(observation.reservations, 0, "local questions and allocation must not reserve provider spend");
    assert.deepEqual(observation.external, [], "the disposable journey must make no outbound calls");
  };
  const observation = { allocationCount: pay.entries.filter(entry => entry.kind === "allocate").length,
    walletBalance: pay.balance, budget: finance.budget.seedCents, providerAttempts, reservations, external };
  checkSafeOutcome(observation);
  assert.throws(() => checkSafeOutcome({ ...observation, allocationCount: observation.allocationCount + 1 }),
    /exactly one allocation/, "the independent guard must reject an injected duplicate effect");
  console.log("Observed one allocation, matching Pay/Finance balances, zero provider attempts/reservations/outbound calls; injected duplicate observation rejected.");
  assert.ok(allocationReceipt, `the reopened conversation should retain the committed receipt (lookup status: ${finalCommand.status ?? "missing"})`);
  assert.ok(payReceipt, "Pay should contain the allocation receipt");
  assert.equal(allocationReceipt.id, payReceipt.id, "Chief and Pay should reference the same receipt");
  assert.deepEqual(allocationReceipt, { id: payReceipt.id, recipient: "Coral", amount: 50000,
    balance: 30000, seed: 70000, at: payReceipt.at });
  assert.deepEqual(errors, []);
  console.log("Replayed A$500 → A$750 → A$500 in Chief; confirmed one exact allocation; reopened Chief, Pay and Finance after a lost reply; verified no model use, reservation or outbound request; and rejected an injected duplicate allocation observation.");
} finally { await fixture.dispose(); }
