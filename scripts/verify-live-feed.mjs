import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-feed-", allowPaid: "0" });
const databases = [];
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const { withSales, readSales } = await import("../src/sales-store.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const origin = await fixture.listen(createDashboardServer());
  const browser = await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const pages = [];
  for (const theme of ["light", "dark"]) {
    const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
    await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    await page.goto(origin + "/live");
    await page.getByRole("main").getByRole("link", { name: "Set up an agent" }).waitFor();
    pages.push(page);
  }
  async function agent(id, name) {
    const directory = await createConfiguredAgent({ id, name, instructions: "Review catalogs.", openRouterKey: "fixture" });
    const db = createDatabase(stateFile(directory));
    databases.push(db);
    return new JobStore(db.raw);
  }
  const chief = await agent("chief-of-staff", "Coral");
  const worker = await agent("alpha", "Alpha");
  await agent("beta", "Beta");
  const now = Date.now();
  withSales(db => {
    db.prepare(`INSERT INTO sales_leads (id,organization,sourceUrl,evidence,discoveredAt,stage)
      VALUES ('buyer','Northwind','https://fixture.invalid','Agreed audit',?,'qualified')`).run(now);
    db.prepare(`INSERT INTO sales_replies VALUES ('reply','buyer','buyer@fixture.invalid','approved',?)`).run(now);
    db.prepare(`INSERT INTO sales_orders (orderId,leadId,replyId,offer,acceptedAt,amountCents,scope)
      VALUES ('audit','buyer','reply','audit',?,29900,'Supplier audit')`).run(now);
  });
  withFinance(finance => finance.confirm({ reference: "AP01", agent: "alpha", amountCents: 5000,
    receivedAt: now, statementId: "fixture" }));
  const id = worker.enqueue("Review catalog");
  worker.interrupt(worker.claim(Date.now(), Date.now() + 60_000), "Unavailable", "fail");
  const simultaneous = Date.now();
  for (let i = 0; i < 16; i++) {
    const task = chief.enqueue("Inspect catalogs");
    chief.complete(chief.claim(Date.now(), Date.now() + 60_000), `Catalog ${i} checked`);
    databases[0].raw.prepare("UPDATE agent_jobs SET finished_at = ? WHERE id = ?").run(simultaneous, task);
  }
  for (const [index, page] of pages.entries()) {
    const feed = page.getByRole("region", { name: "Activity feed" });
    const filter = name => feed.getByRole("button", { name, exact: true }).click();
    const failed = feed.getByRole("link", { name: /Alpha · Job failed/ });
    await page.reload();
    await failed.waitFor();
    assert.equal(await failed.getAttribute("href"), `/jobs/alpha/${id}`);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 720 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    }
    await filter("Customers");
    assert.equal(await feed.getByRole("link", { name: /Northwind/ }).getAttribute("href"), "/work?view=sales&lead=buyer");
    assert.equal(await failed.count(), 0);
    await filter("Money");
    const payment = feed.getByRole("link", { name: /Payment confirmed.*AUD\s*50\.00/ });
    await payment.waitFor();
    const finance = join(fixture.fleet, "manual-finance.db");
    renameSync(finance, `${finance}.saved`);
    try {
      mkdirSync(finance);
      await feed.getByText(/Money activity unavailable/).waitFor();
      assert.equal(await payment.count(), 1);
    } finally {
      rmdirSync(finance);
      renameSync(`${finance}.saved`, finance);
    }
    await filter("Agents");
    await failed.waitFor();
    const catalogs = feed.getByRole("link", { name: /Catalog \d+ checked/ });
    const before = await catalogs.allTextContents();
    assert.equal(before.length, 16);
    const result = `Reviewed catalog ${index + 1}`;
    chief.enqueue(result);
    const claim = chief.claim(Date.now(), Date.now() + 60_000);
    await page.getByRole("region", { name: "Working now" }).getByRole("button", { name: /Coral/ }).waitFor();
    const reading = catalogs.nth(8);
    await reading.focus();
    const position = () => reading.evaluate(node => node.getBoundingClientRect().top - node.closest("ol").getBoundingClientRect().top);
    const top = await position();
    await page.route("**/api/live/feed*", route => route.abort());
    await feed.getByText(/unavailable/i).waitFor();
    assert.equal(await failed.count(), 1);
    chief.complete(claim, result);
    await page.unroute("**/api/live/feed*");
    await feed.getByRole("link", { name: new RegExp(result) }).waitFor();
    assert.equal(await failed.count(), 1);
    assert.deepEqual(await catalogs.allTextContents(), before);
    assert.ok(await reading.evaluate(node => node === document.activeElement));
    assert.ok(Math.abs(await position() - top) < 2);
    await page.goto(origin + "/live?agent=alpha");
    await filter("All");
    await failed.waitFor();
    assert.equal(await feed.getByRole("link", { name: /Coral|Northwind/ }).count(), 0);
    await filter("Customers");
    await feed.getByText(/No customer activity/).waitFor();
    await filter("Agents");
    await failed.click();
    await page.waitForURL(origin + `/jobs/alpha/${id}`);
    await page.getByRole("main").getByText(/Review catalog/).first().waitFor();
  }
  assert.deepEqual(databases.map(db => db.raw.prepare("SELECT count(*) FROM agent_jobs").pluck().get()), [18, 1, 0]);
  assert.deepEqual(databases.map(db => db.raw.prepare("SELECT count(*) FROM provider_usage").pluck().get()), [0, 0, 0]);
  assert.equal(readSales(db => db.prepare("SELECT count(*) FROM sales_messages").pluck().get()), 0);
} finally {
  for (const db of databases) db.close();
  await fixture.dispose();
}
