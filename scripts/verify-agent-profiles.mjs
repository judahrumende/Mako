import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import Database from "better-sqlite3";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "profile-fleet-", openRouterKeyProbe: true });
const evidence = await mkdtemp(join(tmpdir(), "profile-audit-"));
console.log("Evidence:", evidence);
try {
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { BUSINESS_PLAYBOOKS } = await import("../src/business-playbook-catalog.ts");
  const { PLAYBOOK_REVISION, renderBusinessPlaybook } = await import("../src/business-playbook.ts");
  const plan = BUSINESS_PLAYBOOKS[0];
  await createConfiguredAgent({ id: "chief-of-staff", name: "Coral", instructions: "Coordinate.", openRouterKey: "fixture" });
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium,
    { channel: process.env.PLAYWRIGHT_CHANNEL });
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const main = page.getByRole("main");
  const heading = name => main.getByRole("heading", { name, exact: true }).waitFor();
  const chief = origin + "/agents/chief-of-staff/profile";
  assert.equal((await page.goto(chief)).status(), 200);
  await heading("Coral");
  await main.getByText("No Workers yet.", { exact: true }).waitFor();
  const directory = await createConfiguredAgent({ id: "atlas", name: "Atlas", instructions: "Research.", openRouterKey: "fixture",
    businessAssignment: { method: plan.method, plan: plan.plan, revision: PLAYBOOK_REVISION,
      procedure: renderBusinessPlaybook(plan), lessons: [], workerCapUsdCents: 100 } });
  const db = new Database(stateFile(directory));
  const insert = db.prepare(`INSERT INTO provider_usage
    (attempt_id, started_at, purpose, provider, model, status, input_tokens, output_tokens)
    VALUES (?, ?, 'agent_turn', 'chatgpt', 'recorded-model', 'actual', ?, 10)`);
  const now = Date.now();
  const totals = [];
  for (let day = 0; day < 140; day += 1) {
    totals.push(day % 5 === 2 ? 0 : 31 + day % 41);
    if (day % 5 !== 2) insert.run(`fixture-${day}`, new Date(now - day * 86400000).toISOString(), 21 + day % 41);
  }
  db.close();
  await page.reload();
  await main.getByText("How I operate", { exact: true }).press("Enter");
  await main.getByRole("button", { name: "Manage Workers" }).click();
  const matrix = async role => {
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1440, 1268, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 600 : 900 });
      await page.evaluate(() => new Promise(resolve => {
        window.scrollTo(0, 0);
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }));
      for (const theme of ["light", "dark"]) {
        await page.evaluate(theme => window.archipelagoTheme.setPreference(theme), theme);
        const extent = await page.evaluate(() => ({
          width: document.documentElement.scrollWidth, viewport: innerWidth,
          outside: [...document.querySelectorAll("main *")].filter(el => el.getBoundingClientRect().right > innerWidth + 1 && !el.closest(".pu-scroll")).slice(0, 5).map(el => el.id || el.className),
        }));
        assert.ok(extent.width <= extent.viewport, `${role} ${theme} ${JSON.stringify(extent)}`);
        if ([1440, 390].includes(width)) {
          await page.screenshot({ fullPage: true, path: join(evidence, `${role}-${theme}-${width}.png`) });
        }
      }
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${role} 200%`);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.setViewportSize({ width: 1268, height: 789 });
  };
  await matrix("chief");
  const endpoint = "**/api/agents/chief-of-staff/profile";
  const decision = { id: "fixture", kind: "proposal", title: "Check proposal", action: "Review", href: "/inbox" };
  let partial = false;
  await page.route(endpoint, async route => {
    const data = await (await route.fetch()).json();
    data.fleet.decisions = partial ? null : { rows: [decision], unavailable: [] };
    if (partial) data.fleet.workers = [{ id: "atlas", name: "atlas", state: "unavailable" }];
    await route.fulfill({ json: data });
  });
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await refresh();
  await main.getByText("Needs your decision").click();
  const review = main.getByRole("link", { name: /Check proposal/ });
  await review.focus();
  partial = true;
  await refresh();
  await main.getByText(/Last confirmed values/).waitFor();
  assert.ok(await review.evaluate(node => document.activeElement === node));
  await main.getByRole("link", { name: /Atlas.*Subscription tools/ }).waitFor();
  await page.unroute(endpoint);
  await page.route(endpoint, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await refresh();
  await main.getByText(/Refresh unavailable\. Last checked/).waitFor();
  assert.ok(await review.evaluate(node => document.activeElement === node));
  await refresh();
  await review.waitFor({ state: "detached" });
  await main.getByRole("link", { name: /Atlas/ }).first().click();
  assert.equal(page.url(), origin + "/agents/atlas/profile");
  await heading("Atlas");
  await main.getByText("How it earns", { exact: true }).press("Enter");
  await main.getByRole("button", { name: "Offer an export" }).click();
  await main.getByText(/owner sets a price/).waitFor();
  await matrix("worker");
  const sum = days => totals.slice(0, days).reduce((a, b) => a + b, 0).toLocaleString("en-US");
  assert.deepEqual(await main.locator(".pu-stats dd:first-of-type").allTextContents(), [sum(140), sum(30), "71"]);
  await main.getByRole("button", { name: /UTC · 31 tokens$/ }).first().press("Enter");
  const detail = main.getByRole("group", { name: "Token details" });
  await detail.getByText("Input 21 · Output 10").waitFor();
  await detail.getByText("recorded-model").waitFor();
  await page.keyboard.press("Escape");
  for (const view of ["Weekly", "Cumulative", "Daily"]) {
    const option = main.getByRole("button", { name: view, exact: true });
    await option.click();
    assert.equal(await option.getAttribute("aria-pressed"), "true");
    if (view !== "Daily") {
      const days = view === "Weekly" ? new Date(now).getUTCDay() + 1 : 140;
      assert.ok((await main.locator(".pu-cell").last().getAttribute("aria-label")).includes(`· ${sum(days)} tokens`));
    }
  }
  await main.getByRole("button", { name: "Edit profile" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit profile" });
  await dialog.getByLabel("Name", { exact: true }).fill("Atlas Books");
  await dialog.getByRole("button", { name: "Sage avatar" }).click();
  await page.route("**/api/agents/atlas/profile", async route => {
    if (route.request().method() !== "POST") return route.continue();
    assert.ok((await route.fetch()).ok());
    await route.abort();
  });
  await dialog.getByRole("button", { name: "Save profile" }).click();
  await heading("Atlas Books");
  await page.reload();
  await heading("Atlas Books");
  await main.getByRole("link", { name: "Open chat" }).click();
  const editor = page.getByPlaceholder("Message Atlas Books…");
  await editor.fill("Unsaved question");
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await heading("Atlas Books");
  await main.getByRole("link", { name: "Open chat" }).click();
  await page.waitForFunction(() => document.querySelector(".worker-chat-scroll") && document.querySelector("main textarea")?.value === "Unsaved question");
  await page.waitForFunction(() => document.activeElement?.textContent === "Profile");
  await page.goto(origin + "/chief");
  await page.locator("#chief-message").fill("Unsaved Chief draft");
  await page.locator(".chief-identity[href]").click();
  await heading("Coral");
  await main.getByRole("link", { name: "Open chat" }).click();
  await page.waitForFunction(() => document.getElementById("chief-message")?.value === "Unsaved Chief draft");
  const phone = await fixture.newContext(origin, { hasTouch: true, viewport: { width: 390, height: 844 } });
  const touch = await phone.newPage();
  touch.setDefaultTimeout(5000);
  await touch.goto(origin + "/agents/atlas/profile");
  const today = touch.getByRole("button", { name: /UTC · 31 tokens$/ }).last();
  await today.tap();
  const box = await today.boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44);
  await touch.getByRole("group", { name: "Token details" }).getByText("Input 21 · Output 10").waitFor();
  await phone.close();
  assert.deepEqual(errors, []);
} finally {
  await fixture.dispose();
}
