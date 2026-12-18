import { createConfiguredAgent, stateFile } from "../src/local-config.ts";
import Database from "better-sqlite3";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";
import { createDashboardServer } from "../src/dashboard/server.ts";
import { withFinanceDatabase } from "../src/manual-finance.ts";
import { growthAccounting } from "../src/growth-accounting.ts";
import { privateWrite } from "../src/private-storage.ts";
import { growthCostFingerprint } from "../src/growth-cost-sources.ts";

for (const engine of [chromium, webkit]) {
  const fixture = await createBrowserFixture({ prefix: "finance-position-", allowPaid: "0" });
  try {
    const origin = await fixture.listen(createDashboardServer());
    await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { reducedMotion: "reduce", locale: "en-AU" });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(`${origin}/finance`);
    await page.getByText("No starting funds recorded.").waitFor();
    const tools = { market: "Australia", enabled: false, allowanceMills: 2000, reservedMills: 12, reportedMills: 7, statementMills: 2,
      research: { reservedMills: 8, reportedMills: 6 }, email: { reservedMills: 4, reportedMills: 1 }, creditMills: 1,
      pending: null, mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date().toISOString() };
    privateWrite("business-sales.json", JSON.stringify(tools));
    withFinanceDatabase((db, finance) => {
      finance.saveBudget({ seedCents: 20000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
      growthAccounting(db).reconcile({ evidence: "Fixture", cashExpensesCents: 200, laborCents: 0, holdsCents: 400,
        otherCommitmentsCents: 300, reconciledAt: Date.now(), sourceFingerprint: growthCostFingerprint(), usdRateCents: 150 });
    });
    for (const [theme, width] of [["light", 320], ["dark", 1280]]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
      await page.reload();
      await page.getByRole("img", { name: "AUD 181.00" }).waitFor();
      const details = page.getByText("How cash is calculated");
      await details.press("Enter");
      await page.getByText("Tax and other holds").waitFor();
      await page.getByText("Provider expenses", { exact: true }).press("Enter");
      await page.getByText("Research charges").waitFor();
      await page.getByText("USD 0.006", { exact: true }).waitFor();
      await page.getByText("Tool credits").waitFor();
      assert.equal(await page.getByText("Unavailable", { exact: true }).count(), 4);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    withFinanceDatabase(db => db.exec("UPDATE growth_reconciliation SET sourceFingerprint='outdated'"));
    await page.reload();
    await page.getByText(/Review costs and tax/).waitFor();
    assert.equal(await page.getByRole("img", { name: "AUD 181.00" }).count(), 0);
    privateWrite("business-sales.json", JSON.stringify({ ...tools, unreportedCalls: 1 }));
    await page.reload();
    await page.getByText("Provider expenses", { exact: true }).press("Enter");
    await page.getByText("1 unmatched charge").waitFor();
    await page.getByText("AUD total unknown").waitFor();
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review.", openRouterKey: "fixture" });
    const db = new Database(stateFile(directory));
    try {
      db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,provider,model,status,reserved_cost_nanos,cost_nanos,billing_account)
        VALUES ('attempt',?,'agent_turn','openai','fixture','actual',20000,7500,?)`).run(new Date().toISOString(), "a".repeat(64));
      db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,provider,model,status,reserved_cost_nanos,cost_nanos)
        VALUES ('overrun',?,'agent_turn','openrouter','fixture','actual',8000000,10000000)`).run(new Date().toISOString());
    } finally { db.close(); }
    privateWrite("business-sales.json", JSON.stringify({ ...tools, unmatchedReservations: [{
      reference: crypto.randomUUID(), category: "research", reservedMills: 8, started: Date.parse("2026-04-03T02:01:00.456Z"),
    }] }));
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`${origin}/finance?tab=overview#provider-expenses`);
    for (const [label, amount, credit] of [["Review OpenAI API", "0.01", "0.002"], ["Review OpenRouter", "0.01", "0"],
      ["Match research", "0.008", "0.001"]]) {
      await page.getByText(label, { exact: false }).first().press("Enter");
      const form = page.locator("form:visible").filter({ hasText: "Statement line ID" });
      await form.getByLabel("Statement line ID").fill(`fixture-${label}`);
      if (label === "Review OpenRouter") {
        const gross = form.getByLabel("Gross charge (USD)");
        await page.getByText(/Reported USD 0\.01 exceeds the reservation/).waitFor();
        assert.equal(await gross.inputValue(), "0.010000000");
        assert.notEqual(await gross.getAttribute("readonly"), null);
      }
      if (label !== "Review OpenRouter") await form.getByLabel("Gross charge (USD)").fill(amount);
      await form.getByLabel("Credit (USD)").fill(credit);
      await form.getByRole("checkbox").check();
      if (label === "Match research") {
        const time = form.getByLabel("Statement time (UTC)");
        await time.fill("2026-04-03T02:01:01Z");
        await form.getByRole("button", { name: "Confirm charge" }).press("Enter");
        await form.getByText(/must identify one reservation/).waitFor();
        await time.fill("2026-04-03T02:01:00Z");
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await form.getByRole("button", { name: "Confirm charge" }).press("Enter");
      await page.getByText("Charge saved.", { exact: true }).waitFor();
      await page.reload();
    }
    await page.getByText("Research statement charges").waitFor();
    await page.getByText("USD 0.01", { exact: true }).first().waitFor();
    const expenses = (await (await context.request.get(`${origin}/api/finance-position`)).json()).providerExpenses;
    assert.equal(expenses.unmatched, 0);
    assert.equal(expenses.models[0].creditNanos, 2000000);
    assert.equal(expenses.tools.statementMills, 10);
    assert.equal(expenses.tools.creditMills, 2);
    assert.equal(expenses.tools.research.creditMills, null);
    withFinanceDatabase(db => db.exec("DROP TABLE growth_worker_commitments"));
    await page.reload();
    await page.getByText("Couldn’t verify the financial position.").waitFor();
    console.log(engine.name(), "Finance position passed");
  } finally {
    await fixture.dispose();
  }
}
