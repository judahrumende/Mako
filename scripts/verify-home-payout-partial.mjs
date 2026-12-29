import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "mako-home-payout-partial-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  await createConfiguredAgent({ id: "chief-of-staff", name: "Fixture Chief", instructions: "Fixture only.", openRouterKey: "fixture" });
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(chromium, { channel: process.env.PLAYWRIGHT_CHANNEL, headless: true });
  const context = await fixture.newContext(origin, { viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.clock.install({ time: new Date("2026-12-08T02:45:00.000Z") });
  page.setDefaultTimeout(10_000);
  const writes = [];
  page.on("request", request => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(`${request.method()} ${request.url()}`);
  });

  let requestCount = 0;
  let holdRefresh = false;
  let mode = "partial";
  let refreshStarted;
  const waiting = new Promise(resolve => { refreshStarted = resolve; });
  let releaseRefresh;
  await context.route("**/api/commercial-operation/clock", async route => {
    requestCount++;
    if (holdRefresh) {
      refreshStarted();
      await new Promise(resolve => { releaseRefresh = resolve; });
      await route.fulfill({ status: 503, json: { error: "Fixture refresh unavailable" } });
      return;
    }
    if (mode === "unknown") return route.fulfill({ json: { launch: null } });
    if (mode === "prelaunch") return route.fulfill({ json: {
      launch: Date.parse("2026-12-31T01:00:00.000Z"), now: Date.parse("2026-12-08T02:45:00.000Z"),
      progress: { available: true, clock: { paidCents: 0 } },
    } });
    await route.fulfill({ json: {
      launch: Date.parse("2026-12-03T01:00:00.000Z"), now: Date.parse("2026-12-08T02:45:00.000Z"),
      progress: { available: true, clock: { paidCents: 86_000, milestones: [
        { deadline: Date.parse("2026-12-10T01:00:00.000Z") },
        { deadline: Date.parse("2027-01-03T01:00:00.000Z") },
      ] } },
    } });
  });

  await page.goto(`${origin}/workspace`, { waitUntil: "domcontentloaded" });
  const main = page.getByRole("main");
  const section = main.locator(".home-owner-earnings");
  await section.getByRole("heading", { name: "Received by you" }).waitFor();
  await section.getByText(/A\$860\.00 verified in available bank records/).waitFor();
  await section.getByText("First 7 days").waitFor();
  await section.getByText("A$1,000.00").waitFor();
  await section.getByText("Due 10 Dec 2026, 9:00 am Perth").waitFor();
  await section.getByText("First month").waitFor();
  await section.getByText("A$30,000.00").waitFor();
  await section.getByText("Due 3 Jan 2027, 9:00 am Perth").waitFor();
  assert.equal(await section.locator("progress, [role=progressbar]").count(), 0);
  assert.equal(await section.getByText(/86%|2\.9%|A\$140\.00 remaining|A\$29,140\.00 remaining|\/day needed/).count(), 0);
  assert.equal(await section.getByText("Complete payout coverage unavailable").count(), 2);
  const finance = main.getByRole("link", { name: "Finance", exact: true }).first();
  await finance.focus();
  assert.equal(await finance.evaluate(node => node === document.activeElement), true);
  assert.equal(await finance.getAttribute("href"), "/finance");
  assert.deepEqual(writes, [], "Home observation must not issue a write request");

  holdRefresh = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await waiting;
  await page.clock.fastForward(60_001);
  await section.getByText("We couldn't verify your receipts.").waitFor();
  assert.equal(await section.getByText(/A\$860\.00 verified in available bank records/).count(), 0);
  assert.deepEqual(writes, [], "failed read and expiry must not issue a write request");

  releaseRefresh?.();
  holdRefresh = false;
  await page.close();
  const businessPage = await context.newPage();
  businessPage.setDefaultTimeout(10_000);
  businessPage.on("request", request => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(`${request.method()} ${request.url()}`);
  });
  await businessPage.goto(`${origin}/workspace?business=1`, { waitUntil: "domcontentloaded" });
  await businessPage.getByRole("main").getByText("We couldn't verify your receipts.").waitFor();
  assert.equal(await businessPage.getByRole("main").getByText(/A\$860\.00 verified in available bank records/).count(), 0);

  mode = "unknown";
  await businessPage.goto(`${origin}/workspace`, { waitUntil: "domcontentloaded" });
  await businessPage.getByRole("main").getByText("Launch date unavailable.").waitFor();
  assert.equal(await businessPage.getByRole("main").getByText(/A\$0\.00|No verified receipts yet/).count(), 0);

  mode = "prelaunch";
  await businessPage.goto(`${origin}/workspace`, { waitUntil: "domcontentloaded" });
  await businessPage.getByRole("main").getByText("Not started · Waiting for launch").first().waitFor();
  assert.equal(await businessPage.getByRole("main").getByText(/A\$0\.00/).count(), 0);
  assert.deepEqual(writes, [], "unknown and prelaunch reads must not issue a write request");

  await context.close();
  console.log("Home payout partial fixture passed: verified subset, exact Perth deadlines, suppressed progress, keyboard Finance link, 60s expiry, no writes.");
} finally {
  await fixture.dispose();
}
