import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { mock } from "node:test";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

async function checkContinuation(page) {
  const home = new URL(page.url()).pathname === "/";
  const control = home ? page.locator("summary", { hasText: "Connection health" })
    : page.getByRole("button", { name: "Enter fullscreen" });
  const scroll = await page.evaluate(() => {
    document.body.scrollTop = 24;
    return document.body.scrollTop;
  });
  assert.ok(scroll > 0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.locator("summary", { hasText: "Compare hardware" }).waitFor({ state: "hidden", timeout: 5000 });
  assert.equal(await page.evaluate(() => document.body.scrollTop), scroll);
  assert.ok(await control.isVisible() && await control.isEnabled());
  assert.ok(await control.evaluate(el => el === document.activeElement), `${page.url()} lost keyboard focus`);
  await page.keyboard.press("Enter");
  if (home) {
    assert.ok(await control.evaluate(el => el.parentElement.open));
  } else {
    await page.getByRole("button", { name: "Exit fullscreen" }).waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await control.waitFor({ timeout: 5000 });
  }
}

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
      await checkContinuation(page);
      await page.unroute("**/api/chief/overview");
      await page.reload();
      await summary.waitFor({ timeout: 5000 });
      await summary.focus();
      await page.keyboard.press("Enter");
      await page.clock.setFixedTime(end + 20_000);
      await checkContinuation(page);
      await page.clock.setFixedTime(end);
      await page.reload();
      await summary.waitFor({ timeout: 5000 });
      const unrelated = path === "/" ? page.locator('main a[href="/live#working"]').first()
        : page.getByRole("button", { name: "Tracked funds", exact: true });
      await unrelated.focus();
      await page.clock.setFixedTime(end + 20_000);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await summary.waitFor({ state: "hidden", timeout: 5000 });
      assert.ok(await unrelated.evaluate(el => el === document.activeElement));
      await page.clock.setFixedTime(end);
      console.log(path, "hardware comparison, keyboard, both themes, narrow widths, expiry and failed refresh passed");
    }
    const live = await context.newPage();
    live.on("pageerror", error => errors.push(error.message));
    await live.clock.setFixedTime(end);
    const pages = [[page, "/"], [live, "/live"]];
    for (const [tab, path] of pages) {
      await tab.goto(origin + path);
      const summary = tab.locator("summary", { hasText: "Compare hardware" });
      await summary.waitFor({ timeout: 5000 });
      await summary.focus();
      await tab.keyboard.press("Enter");
    }
    pauseFleet(true);
    for (const [tab] of pages) await checkContinuation(tab);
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
