import assert from "node:assert/strict";
import { rename } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-live-view-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const { agentDirectory } = await import("../src/fleet-paths.ts");
  const origin = await fixture.listen(createDashboardServer());
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  await fixture.launchBrowser(engine);
  const now = Date.now;
  const start = now();
  try {
    Date.now = () => start - 10 * 86400000;
    withFinance(f => f.saveBudget({ seedCents: 50000, reserveCents: 100, reinvestPercent: 50, minimumReturnPercent: 200 }));
    for (const id of ["chief-of-staff", "alpha", "beta"]) {
      const dir = await createConfiguredAgent({ id, name: id, instructions: "Review catalogs.", openRouterKey: "fixture" });
      createDatabase(stateFile(dir)).close();
    }
  } finally {
    Date.now = now;
  }
  withFinance(f => f.confirm({ agent: "alpha", reference: "AP01", amountCents: 5000,
    statementId: "AP01", receivedAt: Date.now() }));
  for (const theme of ["light", "dark"]) {
    for (const width of [320, 1440]) {
      const context = await fixture.newContext(origin, { viewport: { width, height: 900 }, hasTouch: width === 320, reducedMotion: "reduce" });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.setDefaultTimeout(5000);
      const main = page.getByRole("main");
      const button = (name, pressed) => main.getByRole("button", { name, pressed, exact: true });
      const live = origin + "/live";
      const bell = page.getByRole("button", { name: /^Notifications,/ });
      const sounds = page.getByRole("switch", { name: "Notification sounds" });
      await page.goto(live);
      await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
      await button("1D", true).waitFor();
      await button("Tracked funds", true).waitFor();
      await button(/All businesses/, true).waitFor();
      const slider = main.getByRole("slider", { name: /Tracked funds.*1D/ });
      await slider.press("End");
      assert.match(await slider.getAttribute("aria-valuetext"), /AUD\s*550\.00/);
      if (width === 320) {
        await slider.tap({ position: { x: 45, y: 80 } });
        await main.getByText(/:\d\d.*AUD\s*500\.00/).waitFor();
      }
      const marker = button(/Payment.*50\.00/);
      if (width === 320) await marker.tap();
      else await marker.press("Enter");
      const preview = main.getByRole("region", { name: "Event details" });
      await preview.getByText("Financial record").click();
      await preview.getByText("AP01", { exact: true }).waitFor();
      if (theme === "dark" && width === 1440) {
        const summary = preview.getByText("Financial record");
        await summary.focus();
        withFinance(f => f.confirm({ agent: "alpha", reference: "AP02", amountCents: 700,
          statementId: "AP02", receivedAt: Date.now() }));
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await button(/Payment.*7\.00/).waitFor({ timeout: 12000 });
        assert.ok(await summary.evaluate(node => document.activeElement === node));
        assert.ok(await preview.getByText("AP01", { exact: true }).isVisible());
      }
      if (process.env.EVIDENCE) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: `${process.env.EVIDENCE}/${engine.name()}-${theme}-${width}.png`, fullPage: true });
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (width === 320) {
        const order = [main.getByText(/Funds performance \+/), slider, button("1D"),
          ...["Working now", "Business watchlist", "Activity feed"].map(name => main.getByRole("heading", { name }))];
        const positions = await Promise.all(order.map(async item => (await item.boundingBox()).y));
        assert.deepEqual(positions, positions.toSorted((a, b) => a - b));
        for (const target of [marker, button("Money"), button("1W")]) {
          const box = await target.boundingBox();
          assert.ok(box.width >= 44 && box.height >= 44, `${target} ${box.width} × ${box.height}`);
        }
        await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Overflow at 200% text");
        await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
      }
      await button("1W").press("Enter");
      await button("Confirmed revenue").press("Space");
      await button("Money").click();
      await bell.click();
      assert.equal(await sounds.isChecked(), false);
      await sounds.check();
      await page.keyboard.press("Escape");
      await page.reload();
      await bell.click();
      assert.equal(await sounds.isChecked(), true);
      await page.keyboard.press("Escape");
      await button("1W", true).waitFor();
      await button("Confirmed revenue", true).waitFor();
      await button("Money", true).waitFor();
      await button(/alpha/).press("Enter");
      await button("Compare businesses").press("Enter");
      const compared = name => main.getByRole("checkbox", { name, exact: true });
      await compared("beta").check();
      await page.goto(origin + "/settings");
      await page.goto(live);
      await button(/alpha/, true).waitFor();
      assert.equal(await compared("alpha").isChecked(), true);
      assert.equal(await compared("beta").isChecked(), true);
      await main.getByRole("link", { name: /AUD\s*50\.00/ }).waitFor();
      await page.goto(live + "#working");
      await button(/All businesses/, true).waitFor();
      await button("Compare businesses").waitFor();
      await page.goto(live + "?business=beta");
      await button(/beta/, true).waitFor();
      await button("Compare businesses").waitFor();
      await main.getByText("No money activity recorded yet.").waitFor();
      await page.goto(live + "?compare=beta");
      await button(/All businesses/, true).waitFor();
      assert.equal(await compared("alpha").isChecked(), false);
      assert.equal(await compared("beta").isChecked(), true);
      const worker = agentDirectory("alpha");
      const removed = `${fixture.fleet}/removed`;
      await button(/alpha/).focus();
      await rename(worker, removed);
      try {
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await button(/alpha/).waitFor({ state: "hidden", timeout: 12000 });
        assert.ok(await button(/All businesses/).evaluate(node => document.activeElement === node));
        await page.goto(live);
        await button(/All businesses/, true).waitFor();
        assert.equal(await compared("beta").isChecked(), true);
        assert.equal(await compared("alpha").count(), 0);
        assert.equal(page.url(), live + "?compare=beta");
      } finally {
        await rename(removed, worker);
      }
      await page.goto(live);
      await button(/All businesses/, true).waitFor();
      assert.equal(await compared("alpha").isChecked(), false);
      await page.evaluate(() => {
        localStorage.setItem("archipelago.live.period", "constructor");
        localStorage.setItem("archipelago.live.metric", "invalid");
        localStorage.setItem("archipelago.live.filter", "__proto__");
        localStorage.setItem("archipelago.live.scope", "business=../&compare=chief-of-staff");
      });
      await page.goto(live);
      await button("1D", true).waitFor();
      await button("Tracked funds", true).waitFor();
      await button("All", true).waitFor();
      await button(/All businesses/, true).waitFor();
      await page.addInitScript(() => Object.defineProperty(window, "localStorage", {
        get() { throw new DOMException("Storage denied", "SecurityError"); },
      }));
      await page.reload();
      await button("1H").click();
      await button("Confirmed revenue").click();
      await button(/alpha/).press("Enter");
      await main.getByRole("slider", { name: /Confirmed revenue.*1H/ }).waitFor();
      await button(/alpha/, true).waitFor();
      const absent = [];
      async function removeAgent(id) {
        await rename(agentDirectory(id), `${fixture.fleet}/${id}`);
        absent.push(id);
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      }
      try {
        await button(/All businesses/).press("Enter");
        await removeAgent("alpha");
        await button(/alpha/).waitFor({ state: "hidden", timeout: 12000 });
        await button("Compare businesses").press("Enter");
        await compared("beta").press("Space");
        assert.ok(await compared("beta").isChecked());
        await removeAgent("beta");
        await button("Exit comparison").waitFor({ state: "hidden", timeout: 12000 });
        assert.ok(await button(/All businesses/).evaluate(node => document.activeElement === node));
        await removeAgent("chief-of-staff");
        const setup = main.getByRole("link", { name: "Set up an agent" });
        await setup.waitFor({ timeout: 12000 });
        assert.ok(await setup.evaluate(node => document.activeElement === node));
      } finally {
        for (const id of absent) await rename(`${fixture.fleet}/${id}`, agentDirectory(id));
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
  }
} finally {
  await fixture.dispose();
}
