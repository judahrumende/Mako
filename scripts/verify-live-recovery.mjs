import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-recovery-", allowPaid: "0" });
let db;
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const pages = [];
  for (const [theme, width] of [["dark", 1440], ["light", 390]]) {
    const context = await fixture.newContext(origin, { viewport: { width, height: 800 }, reducedMotion: "reduce" });
    await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    await page.goto(origin + "/live");
    await page.getByRole("main").getByRole("link", { name: "Set up an agent" }).waitFor();
    pages.push(page);
  }
  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review catalogs.", openRouterKey: "fixture" });
  db = createDatabase(stateFile(directory));
  const jobs = new JobStore(db.raw);
  jobs.enqueue("Review catalog");
  const claim = jobs.claim(Date.now(), Date.now() + 300_000);
  let serial = 0;
  function payments(count) {
    withFinance(finance => {
      for (let i = 0; i < count; i++) {
        const reference = `REC${++serial}`;
        finance.confirm({ reference, agent: "alpha", amountCents: 100, statementId: reference, receivedAt: Date.now() });
      }
    });
  }
  for (const page of pages) {
    jobs.observe(claim);
    payments(60);
    await page.goto(origin + "/live?business=alpha");
    const working = page.getByRole("region", { name: "Working now" });
    const row = working.getByRole("button", { name: /Alpha/ });
    const indicator = page.getByRole("link", { name: "Live · 1 agent working", includeHidden: true }).first();
    await row.press("Enter");
    const evidence = working.getByRole("region", { name: "Alpha’s activity" });
    await evidence.focus();
    const focused = node => node === document.activeElement;
    await page.getByText(new RegExp(`Confirmed revenue AUD\\s*${serial}\\.00`)).first().waitFor();
    assert.equal(await indicator.count(), 1);
    await page.context().setOffline(true);
    await working.getByText(/Activity unavailable.*Last checked/).waitFor();
    await page.getByText(/Stale. Last confirmed/).first().waitFor();
    assert.ok(await evidence.isVisible(), "expanded evidence must survive disconnect");
    assert.equal(await indicator.count(), 0);
    assert.ok(await evidence.evaluate(focused));
    await working.getByText(/Execution unconfirmed/).first().waitFor();
    await page.route("**/api/tracked-funds*", route => route.abort());
    await page.context().setOffline(false);
    await working.getByText(/Activity unavailable/).waitFor({ state: "hidden" });
    assert.equal(await row.count(), 1);
    assert.equal(await indicator.count(), 1);
    assert.ok(await evidence.evaluate(focused));
    assert.match(page.url(), /business=alpha/);
    await page.getByText(/Stale. Last confirmed/).first().waitFor();
    await page.getByText(new RegExp(`Confirmed revenue AUD\\s*${serial}\\.00`)).first().waitFor();
    await page.unroute("**/api/tracked-funds*");
    await page.getByText(/Stale. Last confirmed/).first().waitFor({ state: "hidden" });
    const hide = hidden => page.evaluate(value => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await hide(true);
    jobs.observe(claim, Date.now() - 30_000);
    payments(1);
    const receipt = page.getByRole("link", { name: new RegExp(`REC${serial} `) });
    await receipt.waitFor({ timeout: 3500 }).then(() => assert.fail("hidden feed kept updating"), error => {
      assert.equal(error.name, "TimeoutError");
    });
    await hide(false);
    await receipt.waitFor();
    await working.getByText(/Recent evidence is missing/).waitFor();
    assert.equal(await indicator.count(), 0);
    assert.ok(await evidence.evaluate(focused));
    jobs.observe(claim);
    await working.getByText(/Recent evidence is missing/).waitFor({ state: "hidden" });
    assert.equal(await indicator.count(), 1);
    assert.ok(await evidence.evaluate(focused));
    const feed = page.getByRole("region", { name: "Activity feed" });
    await feed.getByRole("button", { name: "Money", exact: true }).click();
    const links = feed.getByRole("link");
    const invoice = new URL(await links.last().getAttribute("href"), origin).searchParams.get("invoice");
    const oldest = feed.getByRole("link", { name: new RegExp(`${invoice} `) });
    await oldest.focus();
    const position = () => oldest.evaluate(node => node.getBoundingClientRect().top - node.closest("ol").getBoundingClientRect().top);
    const top = await position();
    await page.route("**/api/live/feed*", async route => {
      const data = await (await route.fetch()).json();
      data.events.unshift(data.events[0]);
      await route.fulfill({ json: data });
    });
    for (let round = 0; round < 4; round++) {
      payments(16);
      await feed.getByRole("link", { name: new RegExp(`REC${serial} `) }).first().waitFor();
      const labels = await links.allTextContents();
      assert.equal(labels.length, 60);
      assert.equal(new Set(labels).size, 60);
      assert.ok(await oldest.isVisible(), "retain the focused receipt as older events roll off");
      assert.ok(await oldest.evaluate(focused));
      assert.ok(Math.abs(await position() - top) < 2, "focused receipt moved while reading");
    }
  }
  assert.equal(db.raw.prepare("SELECT count(*) FROM agent_jobs").pluck().get(), 1);
  assert.equal(db.raw.prepare("SELECT count(*) FROM provider_usage").pluck().get(), 0);
} finally {
  db?.close();
  await fixture.dispose();
}
