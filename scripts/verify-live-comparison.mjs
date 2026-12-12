import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-comparison-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const now = Date.now;
  const start = now();
  const hour = 3600000;
  try {
    Date.now = () => start - 60 * hour;
    withFinance(f => f.saveBudget({ seedCents: 50000, reserveCents: 100, reinvestPercent: 50, minimumReturnPercent: 200 }));
    Date.now = () => start - 48 * hour;
    for (const id of ["chief-of-staff", "alpha", "beta", "idle"]) {
      await createConfiguredAgent({ id, name: id, instructions: "Review catalogs.", openRouterKey: "fixture" });
    }
    function payment(agent, reference, amountCents, hours) {
      Date.now = () => start - hours * hour;
      withFinance(f => f.confirm({ agent, reference, amountCents, statementId: reference, receivedAt: Date.now() }));
    }
    payment("alpha", "AP01", 10000, 36);
    payment("beta", "AP02", 50000, 35);
    payment("alpha", "AP03", 1000, 3);
    payment("beta", "AP04", 5000, 2);
  } finally {
    Date.now = now;
  }
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  for (const theme of ["light", "dark"]) {
    for (const width of [1440, 320]) {
      const context = await fixture.newContext(origin, { reducedMotion: "reduce", viewport: { width, height: 900 } });
      await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.setDefaultTimeout(6000);
      const scope = width === 320 ? "alpha" : "All businesses";
      const url = origin + "/live" + (width === 320 ? "?business=alpha" : "");
      await page.goto(url);
      const main = page.getByRole("main");
      const button = name => main.getByRole("button", { name, exact: true });
      const values = main.getByText("View values", { exact: true }).filter({ visible: true });
      await values.press("Enter");
      await main.getByRole("table", { name: /Tracked funds/ }).getByText(width === 320 ? /AUD\s*110.00/ : /AUD\s*1,160.00/).first().waitFor();
      await values.press("Enter");
      await button("Compare businesses").press("Enter");
      await main.getByText(`Totals, Working now and activity feed: ${scope}`).waitFor();
      const choice = name => main.getByRole("checkbox", { name, exact: true });
      await choice("alpha").check();
      await choice("beta").check();
      await choice("idle").check();
      await main.getByText(/idle · Percentage unavailable/).waitFor();
      await values.press("Enter");
      await main.getByRole("table", { name: /Funds performance/ }).getByText("10%", { exact: true }).first().waitFor();
      await page.reload();
      await main.getByText(/idle · Percentage unavailable/).waitFor();
      const slider = main.getByRole("slider", { name: /Funds performance/ });
      await slider.press("End");
      assert.match(await slider.getAttribute("aria-valuetext"), /alpha 10%.*beta 10%/);
      await slider.press("Home");
      await slider.press("ArrowRight");
      assert.match(await slider.getAttribute("aria-valuetext"), /alpha 10%.*beta 0%/);
      if (theme === "dark" && width === 320) {
        withFinance(f => f.confirm({ agent: "beta", reference: "AP05", amountCents: 5000,
          statementId: "AP05", receivedAt: Date.now() }));
        await main.getByText(/beta · 20%/).waitFor({ timeout: 15000 });
        assert.match(await slider.getAttribute("aria-valuetext"), /alpha 10%.*beta 0%/);
        assert.ok(await slider.evaluate(node => document.activeElement === node));
        await slider.press("End");
        assert.match(await slider.getAttribute("aria-valuetext"), /alpha 10%.*beta 20%/);
      }
      await button("1W").click();
      await main.getByText(/alpha · Percentage unavailable/).waitFor();
      await main.getByRole("button", { name: /alpha.*Partial history.*since/i }).waitFor();
      assert.equal(await slider.count(), 0);
      await button("1H").click();
      await slider.press("End");
      assert.match(await slider.getAttribute("aria-valuetext"), /alpha 0%.*beta /);
      await choice("alpha").uncheck();
      assert.doesNotMatch(await slider.getAttribute("aria-valuetext"), /alpha/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await button("Exit comparison").press("Enter");
      assert.equal(page.url(), url);
      await main.getByRole("slider", { name: /Tracked funds · 1H/ }).waitFor();
      assert.equal(await button("Compare businesses").evaluate(node => document.activeElement === node), true);
      assert.deepEqual(errors, []);
      await context.close();
    }
  }
} finally {
  await fixture.dispose();
}
