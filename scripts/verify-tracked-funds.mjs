import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-live-funds-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const origin = await fixture.listen(createDashboardServer());
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  await fixture.launchBrowser(engine, { headless: true });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(9000);
  const visit = async (width, theme) => {
    await page.setViewportSize({ width, height: 600 });
    await page.goto(`${origin}/live`);
    await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
    await page.getByRole("heading", { name: "Live", exact: true }).waitFor();
  };
  for (const [width, theme] of [[1440, "dark"], [320, "light"]]) {
    await visit(width, theme);
    await page.getByRole("link", { name: "Set up an agent" }).waitFor();
  }
  const dir = await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Coordinate.", openRouterKey: "fixture" });
  createDatabase(stateFile(dir)).close();
  await visit(1440, "dark");
  await page.getByText("No financial history yet.").waitFor();
  withFinance(finance => {
    for (const seedCents of [10000, 60000]) {
      finance.saveBudget({ seedCents, reserveCents: 1000, reinvestPercent: 50, minimumReturnPercent: 200 });
    }
    finance.confirm({ reference: "AP01", agent: "chief-of-staff", amountCents: 5000,
      statementId: "fixture", receivedAt: Date.now() - 60000 });
    finance.saveBudget({ seedCents: 58000, reserveCents: 1000, reinvestPercent: 50, minimumReturnPercent: 200 });
  });
  for (const theme of ["dark", "light"]) {
    for (const width of [1440, 1024, 768, 390, 320]) {
      await visit(width, theme);
      await page.getByRole("img", { name: /Tracked funds/ }).waitFor();
      await page.getByRole("img", { name: /^AUD\s630.00$/ }).waitFor();
      await page.getByText(/Funds performance.*AUD\s50.00.*50%/).waitFor();
      await page.getByText(/opening funds.*AUD\s100.00/i).waitFor();
      await page.getByText("How funds are calculated").click();
      await page.getByText(/Profit unavailable/).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
  }
  await page.route("**/api/tracked-funds*", route => route.abort());
  await page.getByText(/Last confirmed/).waitFor();
  await page.getByRole("img", { name: /^AUD\s630.00$/ }).waitFor();
  await page.unroute("**/api/tracked-funds*");
  await page.getByText(/Last confirmed/).waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(`${engine.name()} verified fresh setup, missing history, funds, performance and recovery.`);
} finally {
  await fixture.dispose();
}
