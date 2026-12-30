import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";
import { chromium, webkit } from "playwright";
import { createDashboardServer } from "../dashboard/server.js";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const servers: ReturnType<typeof createDashboardServer>[] = [];
const browsers: Array<Awaited<ReturnType<typeof chromium.launch>>> = [];
const originalHome = process.env.ARCHIPELAGO_HOME;
const testHome = mkdtempSync(path.join(tmpdir(), "mako-owner-home-"));
process.env.ARCHIPELAGO_HOME = testHome;

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
  rmSync(path.join(testHome, "agents"), { recursive: true, force: true });
});

afterAll(async () => {
  await Promise.all(browsers.splice(0).map(browser => browser.close()));
  if (originalHome === undefined) delete process.env.ARCHIPELAGO_HOME;
  else process.env.ARCHIPELAGO_HOME = originalHome;
  rmSync(testHome, { recursive: true, force: true });
});

async function start() {
  process.env.ARCHIPELAGO_HOME = testHome;
  const server = createDashboardServer();
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local dashboard server");
  return `http://127.0.0.1:${address.port}`;
}

it("shows one scoped purchase decision when its source refresh becomes unavailable", async () => {
  const origin = await start();
  const browser = await engine.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL });
  browsers.push(browser);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  let purchaseReads = 0;
  let overviewReads = 0;
  let failPurchaseReads = false;
  let overviewPurchaseId = "purchase-1";
  let overviewPartial = false;
  const now = Date.now();
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/agents") return route.fulfill({ json: {
      agents: [{ id: "fieldnotes", name: "Fieldnotes", state: "idle", avatar: null,
        earnings: "not-earning", needsKey: false, attentionCount: 0, usageReviewCount: 0 }],
      totals: { count: 1, running: 0, queued: 0, monthTokens: 0, todayTokens: 0, callsThisMonth: 0 },
      finances: { grossCents: 0, netCents: 0, spentCents: 10000, paidCount: 1 },
    } });
    if (url.pathname === "/api/chief/overview") {
      overviewReads += 1;
      return route.fulfill({ json: {
        checkedAt: now + overviewReads, stale: false, partial: overviewPartial,
        partialAgents: overviewPartial ? ["fieldnotes"] : [], working: [], active: [], recent: [], scheduled: [],
        attention: [{ title: overviewPurchaseId === "purchase-1" ? "Purchase from First supplier" : "Purchase from Second supplier",
          action: "Review purchase", purchaseId: overviewPurchaseId,
          href: "/finance?tab=purchases&agent=fieldnotes", agentId: "fieldnotes" }],
        summary: { complete: !overviewPartial, review: 1, queued: 0, completed: 0 },
        dispatcher: { state: "manual", lastObservedAt: now }, profile: { name: "Chief of Staff" },
      } });
    }
    if (url.pathname === "/api/purchase-notifications") {
      purchaseReads += 1;
      if (failPurchaseReads) return route.abort();
      return route.fulfill({ json: { pending: [{ id: "purchase-1", agent: "fieldnotes", merchant: "First supplier",
        amountCents: 10000, reason: "Owner review required" }] } });
    }
    if (url.pathname === "/api/workspace-readiness") return route.fulfill({ json: { chief: "configured", mode: "off" } });
    if (url.pathname === "/api/fleet/pause") return route.fulfill({ json: { paused: false } });
    if (url.pathname === "/api/work") return route.fulfill({ json: { orders: [] } });
    if (url.pathname === "/api/growth") return route.fulfill({ json: { providerCosts: [], orders: [], missingTax: [] } });
    if (url.pathname === "/api/finance-receipts-trend") return route.fulfill({ json: {
      points: Array.from({ length: Number(url.searchParams.get("days")) }, (_, index) => ({ date: now - index * 86400000, cents: 0 })).reverse(),
    } });
    if (url.pathname === "/api/businesses") return route.fulfill({ json: { businesses: [], parent: null } });
    return route.fulfill({ json: {} });
  });

  try {
    await page.goto(origin + "/workspace");
    await page.getByRole("heading", { name: "Home", exact: true }).waitFor();
    const decisions = page.locator("#owner-decisions");
    await decisions.getByText("Purchase from First supplier", { exact: true }).first().waitFor();
    expect(await decisions.getByText("Purchase from First supplier", { exact: true }).count()).toBe(1);

    for (const mode of [
      { theme: "light", width: 1440 },
      { theme: "dark", width: 1440 },
      { theme: "light", width: 390 },
      { theme: "dark", width: 390 },
    ]) {
      failPurchaseReads = false;
      await page.evaluate(theme => localStorage.setItem("archipelago.theme", theme), mode.theme);
      await page.setViewportSize({ width: mode.width, height: 844 });
      await page.reload();
      await decisions.getByText("Purchase from First supplier", { exact: true }).first().waitFor();
      expect(await page.locator("html").getAttribute("data-theme")).toBe(mode.theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

      const link = decisions.getByRole("link", { name: /Purchase from First supplier/ }).first();
      await link.focus();
      expect(await link.evaluate(element => document.activeElement === element)).toBe(true);
      const waitForRefresh = async () => {
        const beforePurchase = purchaseReads;
        const beforeOverview = overviewReads;
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        for (let attempt = 0; (purchaseReads === beforePurchase || overviewReads === beforeOverview) && attempt < 30; attempt++) {
          await page.waitForTimeout(50);
        }
        expect(purchaseReads).toBeGreaterThan(beforePurchase);
        expect(overviewReads).toBeGreaterThan(beforeOverview);
        await page.waitForTimeout(100);
      };

      failPurchaseReads = true;
      overviewPurchaseId = "purchase-1";
      overviewPartial = false;
      await waitForRefresh();
      expect(await decisions.getByText("Purchase from First supplier", { exact: true }).count()).toBe(1);

      overviewPurchaseId = "purchase-2";
      overviewPartial = true;
      await waitForRefresh();
      await page.getByText("Some decisions could not be checked.", { exact: true }).waitFor();
      expect(await decisions.getByText("Purchase from First supplier", { exact: true }).count()).toBe(1);
      expect(await decisions.getByText("Purchase from Second supplier", { exact: true }).count()).toBe(1);
    }
  } finally {
    await context.close();
  }
});
