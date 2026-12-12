import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-live-" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  const browser = await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const pages = [];
  for (const theme of ["light", "dark"]) {
    const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
    await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    pages.push(page);
    await page.goto(origin + "/");
    const main = page.getByRole("main");
    await main.getByRole("link", { name: "Set up an agent" }).waitFor();
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    assert.deepEqual((await nav.getByRole("link").allTextContents()).map(text => text.trim()),
      ["Home", "Live", "Chief of Staff", "Agents", "Finance", "Settings"]);
    await nav.getByRole("link", { name: "Live" }).click();
    await main.getByRole("link", { name: "Set up an agent" }).click();
    await page.waitForURL("**/agents/new/chief-of-staff*");
    await page.goto(origin + "/live#working");
    await page.getByRole("button", { name: "Search workspace" }).click();
    await page.getByRole("combobox").fill("Live");
    await page.getByRole("dialog").getByRole("option", { name: "Live", exact: true }).click();
    await page.waitForURL(origin + "/live");
  }
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const { recordChiefActivity } = await import("../src/state/chief-activity.ts");
  const directory = await createConfiguredAgent({
    id: "chief-of-staff", name: "Coral", instructions: "Coordinate the fleet.", openRouterKey: "fixture",
  });
  const db = createDatabase(stateFile(directory));
  const workerDb = createDatabase(stateFile(await createConfiguredAgent({
    id: "alpha", name: "Alpha", instructions: "Review catalogs.", openRouterKey: "fixture",
  })));
  try {
    const jobs = new JobStore(db.raw);
    const worker = new JobStore(workerDb.raw);
    for (const page of pages) {
      const nav = page.getByRole("navigation", { name: "Main navigation" });
      const working = page.getByRole("region", { name: "Working now" });
      const action = "Preparing the approved catalog report";
      const row = working.getByRole("link", { name: new RegExp(action) });
      const live = nav.getByRole("link", { name: "Live · 1 agent working" });
      const now = Date.now();
      const id = jobs.enqueue("Inspect catalog", now - 30_000);
      await page.reload();
      await working.getByText("No agents working.").waitFor();
      assert.equal(await live.count(), 0);
      assert.equal(jobs.get(id).state, "queued");
      const claim = jobs.claim(now - 30_000, now + 300_000);
      recordChiefActivity(db.raw, id, "catalog");
      await page.reload();
      await working.getByText(/Execution unconfirmed/).waitFor();
      assert.equal(await live.count(), 0);
      jobs.observe(claim);
      await page.goto(origin + "/workspace");
      await live.waitFor();
      await page.getByRole("main").getByRole("link", { name: "1 agent working" }).click();
      await page.waitForURL(origin + "/live#working");
      await row.waitFor();
      await row.getByText(/^\d+s$/).waitFor();
      assert.equal(await row.getAttribute("href"), `/jobs/chief-of-staff/${id}`);
      for (const width of [1440, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 600 });
        const lines = await row.getByText(action).evaluate(node => node.offsetHeight / parseFloat(getComputedStyle(node).lineHeight));
        assert.ok(lines <= 1.1, `${width}: ${lines} lines`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      worker.enqueue("Review catalog");
      const task = worker.claim(Date.now(), Date.now() + 300_000);
      await nav.getByRole("link", { name: "Live · 2 agents working" }).waitFor();
      assert.match(await working.getByRole("link").first().innerText(), /Alpha/);
      worker.interrupt(task, "Unavailable", "fail");
      await live.waitFor();
      assert.equal(await working.getByRole("link").count(), 1);
      jobs.pause("Owner paused");
      worker.pause("Owner paused");
      await working.getByText("Automation paused.").waitFor();
      assert.equal(await live.count(), 0);
      jobs.resume();
      worker.resume();
      await row.waitFor();
      jobs.complete(claim, "Done");
      await working.getByText("No agents working.").waitFor();
      assert.equal(await live.count(), 0);
      jobs.enqueue("Later", Date.now() + 600_000);
      await page.reload();
      await working.getByText(/Next scheduled job in/).waitFor();
      assert.equal(await row.count(), 0);
      await page.route("**/api/chief/overview", route => route.abort());
      await page.reload();
      await working.getByText(/Activity unavailable/).waitFor();
      await page.unroute("**/api/chief/overview");
    }
  } finally {
    db.close();
    workerDb.close();
  }
  await browser.close();
} finally {
  await fixture.dispose();
}
