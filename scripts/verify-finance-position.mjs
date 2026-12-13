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
    withFinanceDatabase(db => db.exec("DROP TABLE growth_worker_commitments"));
    await page.reload();
    await page.getByText("Couldn’t verify the financial position.").waitFor();
    console.log(engine.name(), "Finance position passed");
  } finally {
    await fixture.dispose();
  }
}
