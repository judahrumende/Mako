import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-home-outcomes-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { growthService } = await import("../src/commerce/growth-service.ts");
  await createConfiguredAgent({ id: "chief-of-staff", name: "Fixture Chief", instructions: "Coordinate.", openRouterKey: "fixture" });
  withFinance(finance => finance.saveBudget({ seedCents: 10000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  growthService({ action: "reconcile", approved: true, evidence: "Fixture statement",
    cashExpensesCents: 100, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium, { headless: true });
  const context = await fixture.newContext(origin, { viewport: { width: 1200, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin);
  const main = page.getByRole("main");
  const exact = text => main.getByText(text, { exact: true });
  await exact("Owner payouts").waitFor();
  await exact("Minimum still due").waitFor();
  await main.getByRole("link", { name: "Review costs in Growth" }).waitFor();
  assert.equal(await main.getByRole("link", { name: "Review payouts in Finance" }).getAttribute("href"), "/finance?tab=overview");
  growthService({ action: "allocate-cost", approved: true, target: "shared", sourceId: "fixture",
    amountCents: 100, category: "cash", evidence: "Fixture receipt" });
  await page.reload();
  await main.getByText(/All-time evidence checked/).waitFor();
  for (const theme of ["light", "dark"]) {
    await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
    await page.setViewportSize({ width: theme === "light" ? 320 : 1200, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await exact("Verified Owner payouts").waitFor();
  }
  // Simulate a failed financial observation, then restore it without changing records.
  await page.clock.install();
  await page.route("**/api/finance-position", route => route.abort());
  await page.clock.fastForward(31000);
  await main.getByText(/Payout refresh unavailable/).waitFor();
  await page.unroute("**/api/finance-position");
  await page.clock.fastForward(31000);
  await main.getByText(/All-time evidence checked/).waitFor();
  assert.deepEqual(errors, []);
  console.log("Home outcomes verified: missing costs, recorded loss, payout gaps, themes, narrow layout, failed read and recovery.");
} finally {
  await fixture.dispose();
}
