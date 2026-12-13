import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { mock } from "node:test";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "hardware-", allowPaid: "0" });
try {
  const { initializeAgent, stateFile } = await import("../src/local-config.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { withRunningDispatch } = await import("../src/__tests__/running-dispatch.ts");
  const { pauseFleet } = await import("../src/state/fleet-state.ts");
  const { recordCooldown } = await import("../src/inference/provider-cooldown.ts");
  const ids = ["alpha", "beta"];
  for (const id of ids) {
    const db = createDatabase(stateFile(await initializeAgent(id, "Local fixture.")));
    try { new JobStore(db.raw).enqueue("Draft.", Date.now() - 420_000); } finally { db.close(); }
  }
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  os.freemem = () => 256 * 1024 ** 2;
  const space = fs.statfsSync(fixture.fleet);
  fs.statfsSync = () => ({ ...space, bavail: 4096, bsize: 1024 ** 2 });
  const end = Date.now();
  const scanClock = mock.method(performance, "now", () => 0);
  const clock = mock.method(Date, "now", () => end - 300_000);
  await withRunningDispatch(ids, async scan => {
    for (let at = end - 300_000; at <= end; at += 10_000) {
      clock.mock.mockImplementation(() => at);
      await scan();
    }
    scanClock.mock.restore();
    const origin = await fixture.listen(createDashboardServer());
    const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.clock.setFixedTime(end);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    for (const path of ["/", "/live"]) {
      await page.goto(origin + path);
      const summary = page.locator("summary", { hasText: "Compare hardware" });
      await summary.waitFor({ timeout: 5000 });
      await summary.focus();
      await page.keyboard.press("Enter");
      const report = summary.locator("..");
      const text = await report.innerText();
      for (const term of ["256 MiB", "512 MiB", "Laptop", "Mac mini", "Server", "unknown"]) assert.ok(text.includes(term), text);
      for (const theme of ["dark", "light"]) {
        await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
        for (const width of [1440, 1024, 768, 390, 320]) {
          await page.setViewportSize({ width, height: 600 });
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
      }
      const refreshed = page.waitForResponse(response => response.url().endsWith("/api/chief/overview"));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await refreshed;
      assert.ok(await summary.evaluate(el => document.activeElement === el && el.parentElement.open));
      await page.route("**/api/chief/overview", route => route.abort());
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await summary.waitFor({ state: "hidden", timeout: 5000 });
      assert.equal(await page.evaluate(() => document.activeElement.tagName), "H1");
      await page.unroute("**/api/chief/overview");
      await page.reload();
      await summary.waitFor({ timeout: 5000 });
      await summary.focus();
      await page.keyboard.press("Enter");
      await page.clock.setFixedTime(end + 20_000);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await summary.waitFor({ state: "hidden", timeout: 5000 });
      assert.equal(await page.evaluate(() => document.querySelector("main h1:focus")?.textContent), path === "/" ? "Home" : "Live");
      await page.clock.setFixedTime(end);
      console.log(path, "hardware comparison, keyboard, both themes, narrow widths, expiry and failed refresh passed");
    }
    const live = await context.newPage();
    await live.clock.setFixedTime(end);
    const pages = [[page, "/", "Home"], [live, "/live", "Live"]];
    for (const [tab, path] of pages) {
      await tab.goto(origin + path);
      const summary = tab.locator("summary", { hasText: "Compare hardware" });
      await summary.waitFor({ timeout: 5000 });
      await summary.focus();
      await tab.keyboard.press("Enter");
    }
    pauseFleet(true);
    for (const [tab, , heading] of pages) {
      await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
      await tab.locator("summary", { hasText: "Compare hardware" }).waitFor({ state: "hidden", timeout: 5000 });
      assert.equal(await tab.evaluate(() => document.querySelector("main h1:focus")?.textContent), heading);
    }
    pauseFleet(false);
    await live.close();
    recordCooldown("openrouter", "alpha", new Response(null, { status: 429 }));
    await scan();
    for (const path of ["/", "/live"]) {
      await page.goto(origin + path);
      await page.getByText(/Waiting for the provider rate limit/).first().waitFor({ timeout: 5000 });
      assert.equal(await page.locator("summary", { hasText: "Compare hardware" }).isVisible(), false);
      console.log(path, "provider cooldown suppressed advice");
    }
    assert.deepEqual(errors, []);
  });
} finally {
  mock.restoreAll();
  await fixture.dispose();
}
