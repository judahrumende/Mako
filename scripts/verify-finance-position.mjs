import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";
import { createDashboardServer } from "../src/dashboard/server.ts";
import { withFinanceDatabase } from "../src/manual-finance.ts";
import { growthAccounting } from "../src/growth-accounting.ts";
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
    withFinanceDatabase((db, finance) => {
      finance.saveBudget({ seedCents: 20000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
      growthAccounting(db).reconcile({ evidence: "Fixture", cashExpensesCents: 200, laborCents: 0, holdsCents: 400,
        otherCommitmentsCents: 300, reconciledAt: Date.now(), sourceFingerprint: growthCostFingerprint(), usdRateCents: null });
    });
    for (const [theme, width] of [["light", 320], ["dark", 1280]]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
      await page.reload();
      await page.getByRole("img", { name: "AUD 181.00" }).waitFor();
      const details = page.getByText("How cash is calculated");
      await details.press("Enter");
      await page.getByText("Tax and other holds").waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    withFinanceDatabase(db => db.exec("UPDATE growth_reconciliation SET sourceFingerprint='outdated'"));
    await page.reload();
    await page.getByText(/Review costs and tax/).waitFor();
    assert.equal(await page.getByRole("img", { name: "AUD 181.00" }).count(), 0);
    withFinanceDatabase(db => db.exec("DROP TABLE growth_worker_commitments"));
    await page.reload();
    await page.getByText("Couldn’t verify the financial position.").waitFor();
    console.log(engine.name(), "Finance position passed");
  } finally {
    await fixture.dispose();
  }
}
