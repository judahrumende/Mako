import assert from "node:assert/strict";
import { mkdtemp, mkdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-owner-home-", allowPaid: "0" });
const evidence = await mkdtemp(join(tmpdir(), "owner-home-proof-"));
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent, setUnattended, stateFile } = await import("../src/local-config.ts");
  const { privateWrite } = await import("../src/inference/chatgpt-session.ts");
  const { observeDispatcher } = await import("../src/state/dispatcher-observations.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const { fleetPaused } = await import("../src/state/fleet-state.ts");
  const { withFinanceDatabase, financeStore } = await import("../src/manual-finance.ts");
  const origin = await fixture.listen(createDashboardServer());
  const launcher = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  await fixture.launchBrowser(launcher, { channel: process.env.PLAYWRIGHT_CHANNEL, headless: true });
  const context = await fixture.newContext(origin, { viewport: { width: 1268, height: 789 }, reducedMotion: "no-preference" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(12_000);

  for (const asset of ["workspace-home.js", "workspace-home.css", "workspace-receipt-chart.js"]) {
    assert.equal((await fetch(`${origin}/${asset}`)).status, 200);
  }
  assert.deepEqual(await (await fetch(`${origin}/api/fleet/pause`)).json(), { paused: false });
  const readiness = async () => {
    const { mode, chief } = await (await fetch(`${origin}/api/workspace-readiness`)).json();
    return { mode, chief };
  };
  assert.deepEqual(await readiness(), { mode: "off", chief: "missing" });
  const main = page.getByRole("main");
  const text = value => main.getByText(value, { exact: true });
  const metric = (label, amount) => main.getByRole("term").filter({ hasText: label })
    .locator("..").getByText(amount, { exact: true });
  const visit = async (path = "/") => {
    await page.goto(`${origin}${path}`);
    await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
  };
  const capture = name => page.screenshot({ path: join(evidence, `${name}.png`), fullPage: page.viewportSize().width > 390 });
  await visit("/workspace");
  await text("You don’t have any agents yet.").waitFor();
  await text("Chief not set up · Dashboard execution off").waitFor();
  const commercial = main.locator("summary").filter({ hasText: "Commercial readiness" });
  await commercial.press("Enter");
  await text("Settlement · Blocked").waitFor();
  await commercial.press("Space");
  const connectionSummary = main.locator("summary").filter({ hasText: "Connection health" });
  assert.equal(await connectionSummary.count(), 1);
  await connectionSummary.press("Enter");
  await text("ChatGPT · Not configured").waitFor();
  await connectionSummary.press("Space");
  assert.equal(await main.getByRole("link", { name: "Set up an agent" }).getAttribute("href"), "/agents/new");
  assert.equal(await main.getByRole("heading", { name: "Financial overview" }).isVisible(), false);
  assert.equal(await main.getByRole("button", { name: "Pause operations" }).isVisible(), false);
  await capture("fresh-dark");
  await page.evaluate(() => window.archipelagoTheme.setPreference("light"));
  await page.setViewportSize({ width: 320, height: 600 });
  await visit();
  await main.getByRole("link", { name: "Set up an agent" }).click();
  await page.waitForURL("**/agents/new/chief-of-staff*");
  await page.evaluate(() => window.archipelagoTheme.setPreference("dark"));
  await page.setViewportSize({ width: 1268, height: 789 });

  const chiefDir = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Coordinate the fleet.", openRouterKey: "fixture" });
  assert.deepEqual(await readiness(), { mode: "off", chief: "configured" });
  const profile = join(chiefDir, "agent.json");
  await rename(profile, `${profile}.bak`);
  assert.deepEqual(await readiness(), { mode: "off", chief: "unavailable" });
  await visit();
  await text("Chief status unavailable · Dashboard execution off").waitFor();
  assert.equal(await main.getByRole("link", { name: "Set up an agent" }).count(), 0);
  await rename(`${profile}.bak`, profile);
  process.env.ARCHIPELAGO_FIXTURE_URL = "http://127.0.0.1:1";
  await visit();
  await text("Chief configured · Simulated execution").waitFor();
  delete process.env.ARCHIPELAGO_FIXTURE_URL;
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-only", checkedAt: Date.now() }));
  setUnattended(chiefDir, { lifetimeLimitNanos: 1000, dailyLimitNanos: 1000, maxRequestNanos: 1000 });
  observeDispatcher("supervisor", true);
  assert.deepEqual(await readiness(), { mode: "real", chief: "configured" });
  await visit();
  await text("Chief configured · Real execution mode").waitFor();
  await commercial.press("Enter");
  const settlement = main.locator("summary").filter({ hasText: "Settlement ·" });
  await settlement.press("Enter");
  const bankDetails = settlement.locator("..");
  await bankDetails.getByText("Receiving bank needs confirmation.").waitFor();
  const deposit = bankDetails.getByRole("link", { name: "Review deposit details" });
  await deposit.press("Enter");
  await page.waitForURL("**/finance?tab=invoices&agent=chief-of-staff");
  const { manualPayments } = await import("../src/dashboard/manual-payments.ts");
  const bank = { action: "bank", name: "Fixture", bsb: "123456", accountNumber: "123456789" };
  const originalNow = Date.now;
  try {
    Date.now = () => originalNow() - 90 * 86_400_000;
    await manualPayments(null, bank);
  } finally { Date.now = originalNow; }
  await visit();
  await commercial.press("Enter");
  await settlement.press("Enter");
  await bankDetails.getByText("Receiving bank needs review after 90 days.").waitFor();
  await deposit.focus();
  await manualPayments(null, bank);
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await text("Settlement · Manual").waitFor();
  await bankDetails.getByText(/Receiving bank · manual check · current/).waitFor();
  assert.equal(await settlement.evaluate(item => item === document.activeElement), true);
  const unattended = main.locator("summary").filter({ hasText: "Unattended operation · Blocked" });
  await unattended.press("Enter");
  const { confirmOperatingMandate, operatingMandate } = await import("../src/operating-mandate.ts");
  confirmOperatingMandate({ policyVersion: operatingMandate().policyVersion, expectedRevision: 0, confirm: true, terms: {
    research: false, openAi: false, customerReplies: false, supplierAudits: false, manageTeams: false,
    agentMail: false, tavily: false, inboundOnly: true, monthlyAudCents: 0, monthlyUsdCents: 0,
    reserveAudCents: 1000, growthPercent: 0,
  } });
  const blockers = unattended.locator("..");
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  const audit = blockers.getByText("Supplier audits are not authorised.").locator("..").getByRole("link");
  await audit.focus();
  await manualPayments(null, { action: "budget", seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await blockers.getByText("No operating funds are configured.").waitFor({ state: "hidden" });
  assert.equal(await audit.evaluate(item => item === document.activeElement), true);
  await main.getByText(/Fleet remaining this UTC month · AUD\s+0\.00 · USD\s+0\.00/).waitFor();
  await main.getByText(/Available for purchases · AUD\s+0\.00 · Protected reserve · AUD\s+10\.00/).waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
    for (const width of [320, 1268]) {
      await page.setViewportSize({ width, height: 789 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
  }
  await unattended.press("Space");
  await commercial.press("Space");
  await connectionSummary.press("Enter");
  await text("OpenAI API · Unverified").waitFor();
  const apiRemedy = main.getByRole("link", { name: "Check the API key" });
  assert.equal(await apiRemedy.getAttribute("href"), "/settings#connections");
  await apiRemedy.focus();
  assert.equal(await apiRemedy.evaluate(link => link === document.activeElement), true);
  const { saveOpenAiKey } = await import("../src/inference/openai-session.ts");
  const guardedFetch = globalThis.fetch;
  const clock = Date.now;
  try {
    globalThis.fetch = (input, init) => input === "https://api.openai.com/v1/models/gpt-6-luna"
      ? Promise.resolve(Response.json({ id: "gpt-6-luna" })) : guardedFetch(input, init);
    Date.now = () => clock() - 16 * 60_000;
    await saveOpenAiKey("fixture-only");
  } finally {
    Date.now = clock;
    globalThis.fetch = guardedFetch;
  }
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await text("OpenAI API · Stale").waitFor();
  assert.equal(await apiRemedy.evaluate(link => link === document.activeElement), true);
  await main.getByText("Only default replies", { exact: false }).waitFor();
  await main.getByText("never use the subscription", { exact: false }).waitFor();
  await commercial.press("Enter");
  await unattended.focus();
  await page.route("**/api/workspace-readiness", route => route.abort());
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await text("Connection health unavailable. Home will check again automatically.").waitFor();
  await text("Commercial readiness unavailable. Home will check again automatically.").waitFor();
  assert.equal(await commercial.evaluate(item => item === document.activeElement), true);
  await page.unroute("**/api/workspace-readiness");
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await text("OpenAI API · Stale").waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 600 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    await capture(`connection-health-${theme}`);
  }
  await page.setViewportSize({ width: 1268, height: 789 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await text("Automation enabled").waitFor();
  const inboxRemedy = main.getByRole("link", { name: "Review the inbox in Sales" });
  await inboxRemedy.focus();
  await unlink(join(fixture.fleet, "openai-connection.json"));
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await text("OpenAI API · Not configured").waitFor();
  assert.equal(await inboxRemedy.evaluate(link => link === document.activeElement), true);
  await visit();
  await text("Chief configured · Dashboard execution off").waitFor();
  await text("Automation enabled").waitFor();
  setUnattended(chiefDir);
  await visit();
  await metric("Confirmed receipts", "AUD 0.00").waitFor();
  await text("No confirmed deposits in this period.").waitFor();
  await text("No owner decisions required right now.").waitFor();
  const { current } = operatingMandate();
  confirmOperatingMandate({ policyVersion: current.policyVersion, expectedRevision: current.revision, confirm: true,
    terms: { ...current.terms, manageTeams: true, monthlyAudCents: 2000, monthlyUsdCents: 500 } });
  const workerDir = await createConfiguredAgent({ id: "supplier-audit", name: "Supplier audit", instructions: "Compare actual supplier prices.", openRouterKey: "fixture" });
  const db = createDatabase(stateFile(workerDir));
  const chiefDb = createDatabase(stateFile(chiefDir));
  let running;
  let review;
  try {
    const jobs = new JobStore(db.raw);
    const chiefJobs = new JobStore(chiefDb.raw);
    jobs.enqueueOnce("result-fixture", "Supplier comparison delivered", "A recorded result.");
    const now = Date.now();
    running = jobs.enqueue("Inspect actual supplier catalogue", now);
    const claim = jobs.claim(now, now + 300_000);
    assert.equal(claim.id, running);
    jobs.enqueue("Next scheduled check", now + 60_000);
    review = chiefJobs.enqueue("Check an interrupted action", now);
    const reviewClaim = chiefJobs.claim(now, now + 300_000);
    chiefJobs.markEffect(reviewClaim);
    assert.equal(chiefJobs.interrupt(reviewClaim, "Interrupted", "retry"), "needs_review");
    db.raw.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, provider, model, status, cost_nanos)
      VALUES (?, ?, ?, 'job', 'openrouter', 'fixture-model', 'actual', ?)`).run("fixture-usage", new Date().toISOString(), "result-fixture", 250_000_000);
    withFinanceDatabase(db => {
      const finance = financeStore(db);
      finance.saveBudget({ seedCents: 10_000, reserveCents: 1000, reinvestPercent: 100, minimumReturnPercent: 200 });
      finance.confirm({ reference: "home-confirmed", agent: "supplier-audit", statementId: "home-statement", amountCents: 29900, receivedAt: now - 86_400_000 });
      finance.confirm({ reference: "home-reversed", agent: "supplier-audit", statementId: "home-reversed-statement", amountCents: 10000, receivedAt: now - 2 * 86_400_000 });
      finance.reverse("home-reversed", "supplier-audit", "Fixture reversal");
      finance.propose({ id: "paid-fixture", agent: "supplier-audit", merchant: "Test data shop", checkout: "https://example.com/checkout",
        reason: "Purchase for the fixture.", amountCents: 1250, expectedRevenueCents: 2500 });
      finance.decide("paid-fixture", "approved");
      finance.decide("paid-fixture", "paid", 1250);
      finance.propose({ id: "pending-fixture", agent: "supplier-audit", merchant: "Review data shop", checkout: "https://example.com/checkout",
        reason: "Needed for the next comparison.", amountCents: 100, expectedRevenueCents: 200 });
    });
    await visit();
    await metric("Confirmed receipts", "AUD 299.00").waitFor();
    await metric("Paid purchases", "AUD 12.50").waitFor();
    await metric("Model costs", "USD 0.25").waitFor();
    await metric("Profit", "Unavailable").waitFor();
    await commercial.press("Enter");
    await main.getByText(/Fleet remaining this UTC month · AUD\s+7\.50 · USD\s+4\.75/).waitFor();
    await commercial.press("Space");
    const active = main.getByRole("link", { name: "1 agent working" });
    await active.waitFor();
    const navigation = page.getByRole("navigation", { name: "Main navigation" });
    const liveIndicator = navigation.getByRole("link", { name: "Live · 1 agent working" });
    await liveIndicator.waitFor();
    const business = main.getByRole("link", { name: /Supplier audit/ }).filter({ hasText: "Confirmed receipts" });
    await business.getByText("Working", { exact: true }).waitFor();
    assert.equal(await main.getByText("Inspect actual supplier catalogue").count(), 0, "Execution details belong on Live");
    assert.equal(await main.getByRole("heading", { name: "Live operations" }).count(), 0);
    const reviewLink = main.locator(`a[href="/jobs/chief-of-staff/${review}"]`);
    await reviewLink.waitFor();
    assert.equal(await text("Purchase from Review data shop").locator("..").locator("..").getAttribute("href"), "/finance?tab=purchases&agent=supplier-audit");
    assert.equal(await main.locator('a[href="/jobs"], a[href="/jobs?group=finished"]').count(), 0);
    assert.equal(await main.getByRole("link", { name: "View all decisions" }).getAttribute("href"), "/inbox");
    await main.locator('a[href="/jobs/supplier-audit/result-fixture"]').waitFor();
    await capture("populated-dark");

    const pause = main.getByRole("button", { name: /Pause operations|Resume operations/ });
    await pause.focus();
    await pause.press("Enter");
    await text("Fleet pause saved.").waitFor();
    await text("Fleet paused").waitFor();
    assert.equal(fleetPaused(), true);
    assert.equal(await pause.evaluate(node => node === document.activeElement), true);
    assert.equal(await active.isVisible(), true, "Pausing does not rewrite a running job's evidence");
    await visit();
    await main.getByRole("button", { name: "Resume operations" }).waitFor();
    await main.getByRole("button", { name: "Resume operations" }).click();
    await text("Fleet resume saved.").waitFor();
    assert.equal(fleetPaused(), false);
    let uncertainWrites = 0;
    await page.route("**/api/fleet/pause", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      uncertainWrites++;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.fulfill({ status: 503, json: { error: "Fixture lost response after save" } });
    });
    await main.getByRole("button", { name: "Pause operations" }).click();
    await text("Saved fleet state checked. New dispatch is paused.").waitFor();
    assert.equal(uncertainWrites, 1);
    assert.equal(fleetPaused(), true);
    await page.unroute("**/api/fleet/pause");
    await main.getByRole("button", { name: "Resume operations" }).click();
    await text("Fleet resume saved.").waitFor();

    const range = main.getByRole("slider", { name: "Day on the money received chart" });
    await range.press("ArrowLeft");
    const selected = await range.getAttribute("aria-valuetext");
    await range.focus();
    await page.evaluate(() => dispatchEvent(new Event("focus")));
    assert.equal(await range.evaluate(node => node === document.activeElement), true);
    assert.equal(await range.getAttribute("aria-valuetext"), selected);
    await main.getByRole("combobox", { name: "Period" }).selectOption("30");
    await range.waitFor();
    assert.equal(await range.getAttribute("max"), "29");
    assert.equal(await text("Merchant processing fees").isVisible(), false);
    await text("Cost details").click();
    await text("Merchant processing fees").waitFor();
    await text("Cost details").click();
    assert.equal(await main.getByRole("link", { name: "Finance", exact: true }).getAttribute("href"), "/finance");

    for (const theme of ["dark", "light"]) {
      await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
      for (const width of [1268, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 600 : 789 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${theme} at ${width} px overflow`);
        if (width === 320 || width === 1268) await capture(`${theme}-${width}`);
      }
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    jobs.observe(claim, Date.now());
    await page.reload();
    await active.waitFor();
    await page.route("**/api/chief/overview", route => route.abort());
    await active.focus();
    await page.evaluate(() => dispatchEvent(new Event("focus")));
    const unavailable = main.getByRole("link", { name: "Activity unavailable" });
    await unavailable.waitFor();
    assert.equal(await business.getByText("Working", { exact: true }).count(), 0);
    assert.equal(await unavailable.evaluate(node => node === document.activeElement), true);
    await capture("unavailable-320");
    await page.setViewportSize({ width: 1268, height: 789 });
    await navigation.getByRole("link", { name: "Live", exact: true }).waitFor();
    await page.unroute("**/api/chief/overview");
    jobs.observe(claim);
    await page.evaluate(() => dispatchEvent(new Event("focus")));
    await active.waitFor();
    await liveIndicator.waitFor();
    await page.setViewportSize({ width: 320, height: 600 });
    await active.press("Enter");
    await page.waitForURL(`${origin}/live#working`);
    await main.getByRole("region", { name: "Working now" }).getByRole("button", { name: /Supplier audit/ }).press("Enter");
    await main.locator(`a[href="/jobs/supplier-audit/${running}"]`).waitFor();
    await visit();
    db.raw.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, provider, model, status, cost_nanos)
      VALUES (?, ?, ?, 'job', 'chatgpt', 'fixture-model', 'actual', NULL)`).run("unconfirmed-usage", new Date().toISOString(), "result-fixture");
    await page.route("**/api/finance-receipts-trend?*", route => route.abort());
    await page.reload();
    await text("Couldn’t load daily confirmed receipts.").waitFor();
    await metric("Confirmed receipts", "AUD 299.00").waitFor();
    await metric("Model costs", "USD 0.25").waitFor();
    await text("Reported amounts only · some charges unconfirmed.").waitFor();
    await page.unroute("**/api/finance-receipts-trend?*");
    await mkdir(join(fixture.fleet, "agents", "unreadable"));
    await page.reload();
    await text("Some agent records are unavailable.").waitFor();
    await metric("Confirmed receipts", "Unavailable").waitFor();
    assert.equal(await main.getByText("You don’t have any agents yet.", { exact: true }).count(), 0);
    await capture("partial-320");
  } finally {
    db.close();
    chiefDb.close();
  }
  assert.deepEqual(errors, []);
  console.log(`Home verified. Evidence: ${evidence}`);
} finally {
  await fixture.dispose();
}
