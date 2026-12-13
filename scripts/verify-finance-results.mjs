import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import Database from "better-sqlite3";
import { createBrowserFixture } from "./verification-fixture.mjs";
import { createConfiguredAgent, stateFile } from "../src/local-config.ts";
import { agentOperation } from "../src/dashboard/agent-operations.ts";
import { createDashboardServer } from "../src/dashboard/server.ts";
import { withFinanceDatabase, withFinance } from "../src/manual-finance.ts";
import { growthAccounting } from "../src/growth-accounting.ts";
import { growthService } from "../src/commerce/growth-service.ts";
import { privateWrite } from "../src/inference/chatgpt-session.ts";

for (const engine of [chromium, webkit]) {
  const fixture = await createBrowserFixture({ prefix: "results-", allowPaid: "0" });
  try {
    const origin = await fixture.listen(createDashboardServer());
    await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { reducedMotion: "reduce", locale: "en-AU" });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const agent = "chief-of-staff";
    const directory = await createConfiguredAgent({ id: agent, name: "Chief", instructions: "Review.", openRouterKey: "fixture" });
    const usage = new Database(stateFile(directory));
    try {
      usage.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos,job_id,billing_account)
        VALUES ('charge',?,'agent_turn','fixture','actual',1000000000,'AP1','fixture')`).run(new Date().toISOString());
    } finally { usage.close(); }
    withFinanceDatabase((db, finance) => {
      finance.saveBudget({ seedCents: 10000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
      finance.confirm({ reference: "AP1", agent, statementId: "private-transfer", amountCents: 5000, receivedAt: Date.now() });
      growthAccounting(db).accept({ reference: "AP1", customerId: "private-buyer", kind: "audit", period: null,
        evidence: "Buyer confirmed", acceptedAt: Date.now(), deliveryCostCents: 600, gstCents: 400 });
    });
    await page.goto(`${origin}/finance`);
    await page.getByText("Profit unknown", { exact: true }).waitFor();
    const review = cashExpensesCents => growthService({ action: "reconcile", approved: true, evidence: "Statement",
      usdRateCents: 150, cashExpensesCents, laborCents: 500, holdsCents: 100, otherCommitmentsCents: 300 });
    const allocateModel = amountCents => growthService({ action: "allocate-cost", approved: true,
      target: "AP1", sourceId: `provider:${agent}:charge`, category: "cash", amountCents, evidence: "Statement" });
    review(1300);
    allocateModel(150);
    await page.goto(`${origin}/finance?tab=growth`);
    for (const [target, sourceId, amountCents, category = "cash"] of [
      ["AP1", "delivery", 450], ["AP1", "time", 500, "labor"], ["acquisition:AP1", "ads", 300], ["shared", "subscription", 400],
    ]) {
      await page.getByText("Customer and agent economics", { exact: true }).press("Enter");
      const form = page.locator("form").filter({ hasText: "Allocate a reconciled cost" });
      await form.getByLabel("Unique transaction or time record ID").fill(sourceId);
      await form.getByLabel("Order or acquisition test").selectOption(target);
      await form.getByLabel("Cost type").selectOption(category);
      await form.getByLabel("Actual AUD cents").fill(String(amountCents));
      await form.getByLabel("Verified expense or labor evidence").fill("Receipt");
      await form.getByRole("checkbox").check();
      await form.getByRole("button").press("Enter");
      await form.waitFor({ state: "hidden" });
    }
    await agentOperation(agent, "reconcile", { attemptId: "charge", currency: "USD", statementLine: "private-credit",
      costNanos: 1_000_000_000, creditNanos: 200_000_000 });
    review(1270);
    allocateModel(120);
    for (const [theme, profit, contribution] of [["light", 2830, 3230], ["dark", -1770, -1370]]) {
      await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
      await page.goto(`${origin}/workspace`);
      await page.getByText("Confirmed model charges after credits.", { exact: true }).waitFor();
      const amount = cents => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", currencyDisplay: "code" }).format(cents / 100);
      await page.getByRole("img", { name: amount(profit), exact: true }).first().waitFor();
      await page.getByText("Cost details", { exact: true }).press("Enter");
      await page.getByText("Order contribution · AP1", { exact: true }).waitFor();
      await page.getByRole("img", { name: amount(contribution), exact: true }).first().waitFor();
      await page.goto(`${origin}/finance`);
      await page.getByRole("img", { name: amount(profit), exact: true }).first().waitFor();
      await page.getByText("Profit and order contribution", { exact: true }).press("Enter");
      await page.getByRole("img", { name: amount(contribution), exact: true }).first().waitFor();
      for (const width of [320, 390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 600 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      }
      const downloading = page.waitForEvent("download");
      await page.getByRole("button", { name: "Export results" }).press("Enter");
      const text = await readFile(await (await downloading).path(), "utf8");
      assert.doesNotMatch(text, /private-transfer|private-buyer/);
      const report = JSON.parse(text);
      assert.equal(report.results.profitCents, profit);
      assert.equal(report.results.thirtyDayProfitCents, null);
      assert.equal(report.providerExpenses.pending, false);
      assert.equal(report.providerExpenses.reservedMills, 0);
      assert.deepEqual(report.providerExpenses.unmatchedReservations, []);
      assert.equal(report.results.orders[0].contributionCents, contribution);
      assert.equal(report.results.orders[0].deliveryCents, 570);
      assert.equal(report.providerExpenses.models[0].audCents, 120);
      assert.equal(report.capitalCents, 10000);
      if (theme === "light") withFinance(finance => finance.reverse("AP1", agent, "Refund sent"));
    }
    privateWrite("business-sales.json", JSON.stringify({ market: "Australia", enabled: false, allowanceMills: 2000,
      reservedMills: 8, reportedMills: 0, pending: { kind: "search", query: "private-query", mills: 8 },
      mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString() }));
    await page.goto(`${origin}/finance`);
    await page.getByText("Profit unknown", { exact: true }).waitFor();
    await page.getByText("Profit and order contribution", { exact: true }).press("Enter");
    const pendingDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export results" }).press("Enter");
    const pendingText = await readFile(await (await pendingDownload).path(), "utf8");
    assert.doesNotMatch(pendingText, /private-query/);
    const pending = JSON.parse(pendingText);
    assert.equal(pending.providerExpenses.pending, true);
    assert.equal(pending.providerExpenses.toolAudCents, null);
    assert.equal(pending.providerExpenses.pendingMills, 8);
    assert.equal(pending.providerExpenses.reservedMills, 8);
    assert.equal(pending.results.profitCents, null);
    await page.route("**/api/finance-position", route => route.abort());
    await page.goto(`${origin}/workspace`);
    await page.getByText("Check reconciliation in Finance.").waitFor();
    await page.goto(`${origin}/finance`);
    await page.getByText("Couldn’t verify the financial position.").waitFor();
    assert.equal(await page.getByRole("button", { name: "Export results" }).count(), 0);
    console.log(engine.name(), "Finance results passed");
  } finally { await fixture.dispose(); }
}
