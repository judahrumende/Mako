import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-business-", allowPaid: "0" });
const databases = [];
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent, saveAgentProfile, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  const pages = [];
  for (const theme of ["light", "dark"]) {
    const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
    await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
    const page = await context.newPage();
    await page.goto(origin + "/live");
    await page.getByRole("main").getByRole("link", { name: "Set up an agent" }).waitFor();
    pages.push(page);
  }
  async function agent(id, name) {
    const directory = await createConfiguredAgent({ id, name, instructions: "Review catalogs.", openRouterKey: "fixture" });
    const db = createDatabase(stateFile(directory));
    databases.push(db);
    return { directory, jobs: new JobStore(db.raw) };
  }
  const chief = await agent("chief-of-staff", "Coral");
  const worker = await agent("alpha", "Alpha");
  await agent("beta", "Beta");
  withFinance(f => {
    f.saveBudget({ seedCents: 10000, reserveCents: 100, reinvestPercent: 50, minimumReturnPercent: 200 });
    f.confirm({ reference: "AP01", agent: "alpha", amountCents: 5000, receivedAt: Date.now(), statementId: "first" });
    f.confirm({ reference: "AP02", agent: "chief-of-staff", amountCents: 2000, receivedAt: Date.now(), statementId: "second" });
  });
  for (const [index, page] of pages.entries()) {
    const claims = [worker, chief].map(({ jobs }) => {
      jobs.enqueue("Inspect catalog");
      return { jobs, claim: jobs.claim(Date.now(), Date.now() + 120000) };
    });
    saveAgentProfile(worker.directory, { name: "Alpha", avatar: "sage" });
    await page.setViewportSize({ width: index ? 320 : 1440, height: 900 });
    await page.reload();
    const watchlist = page.getByRole("region", { name: "Business watchlist" });
    const business = name => watchlist.getByRole("button", { name });
    await business(/Beta/).waitFor();
    assert.equal(await business(/Coral/).count(), 0);
    assert.match(await business(/All businesses/).innerText(), /AUD\s*170\.00/);
    assert.match(await business(/Alpha/).innerText(), /Partial history/);
    assert.match(await business(/Alpha/).innerText(), /Percentage unavailable/);
    assert.match(await business(/Alpha/).innerText(), /AUD\s*50\.00/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await business(/Alpha/).press("Enter");
    await page.waitForURL(/business=alpha/);
    const main = page.getByRole("main");
    await main.getByText(/Confirmed revenue AUD\s*50\.00/).waitFor();
    await main.getByText(/Partial history. Opening funds unavailable/).waitFor();
    await main.getByRole("button", { name: "Compare businesses" }).click();
    await main.getByRole("checkbox", { name: "Alpha" }).focus();
    saveAgentProfile(worker.directory, { name: "Atlas", avatar: "ink" });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    assert.ok(await main.getByRole("checkbox", { name: "Atlas" }).evaluate(node => document.activeElement === node));
    await main.getByRole("button", { name: "Exit comparison" }).click();
    await watchlist.getByRole("button", { name: /Atlas/, pressed: true }).waitFor();
    const working = page.getByRole("region", { name: "Working now" });
    await working.getByRole("button", { name: /Atlas/ }).waitFor();
    assert.equal(await working.getByRole("button", { name: /Coral/ }).count(), 0);
    const feed = page.getByRole("region", { name: "Activity feed" });
    await feed.getByRole("link", { name: /AUD\s*50\.00/ }).waitFor();
    assert.equal(await feed.getByRole("link", { name: /AUD\s*20\.00/ }).count(), 0);
    await working.getByRole("button", { name: /Atlas/ }).press("Enter");
    const evidence = working.getByRole("region", { name: "Atlas’s activity" });
    await evidence.waitFor();
    const release = Promise.withResolvers();
    const delayed = [];
    const deadline = AbortSignal.timeout(7000);
    for (const path of ["live/feed", "tracked-funds"]) {
      const held = Promise.withResolvers();
      deadline.addEventListener("abort", () => held.reject(new Error(`Missing Alpha refresh for ${path}`)), { once: true });
      const alpha = url => url.pathname === `/api/${path}` && url.searchParams.get("agent") === "alpha";
      await page.route(alpha, async route => {
        held.resolve(route.request());
        await release.promise;
        if (index) await route.abort();
        else await route.continue();
      }, { times: 1 });
      delayed.push(held.promise);
    }
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const requests = await Promise.all(delayed);
    await business(/Beta/).press("Enter");
    await main.getByText(/Confirmed revenue AUD\s*0\.00/).waitFor();
    await feed.getByText("No activity recorded yet.").waitFor();
    const settled = requests.map(request => page.waitForEvent(index ? "requestfailed" : "requestfinished",
      candidate => candidate === request));
    release.resolve();
    await Promise.all(settled);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await business(/Beta/).evaluate(node => document.activeElement === node));
    assert.equal(await evidence.count(), 0);
    assert.ok(await main.getByText(/Confirmed revenue AUD\s*0\.00/).isVisible());
    assert.ok(await feed.getByText("No activity recorded yet.").isVisible());
    assert.equal(await main.getByText(/Stale. Last confirmed/).count(), 0);
    await working.getByText("No agents working.").waitFor();
    assert.equal(await feed.getByRole("link", { name: /AUD/ }).count(), 0);
    await business(/All businesses/).click();
    await page.waitForURL(origin + "/live");
    await main.getByText(/Confirmed revenue AUD\s*70\.00/).waitFor();
    await working.getByRole("button", { name: /Coral/ }).waitFor();
    await feed.getByRole("link", { name: /AUD\s*20\.00/ }).waitFor();
    await page.goto(origin + "/live?business=removed");
    await main.getByText("Business unavailable", { exact: true }).waitFor();
    await working.getByText(/Activity unavailable/).waitFor();
    assert.equal(await working.getByRole("button").count(), 0);
    await business(/All businesses/).click();
    await main.getByText(/Confirmed revenue AUD\s*70\.00/).waitFor();
    for (const { jobs, claim } of claims) jobs.complete(claim, "Catalog reviewed");
  }
  withFinance(f => f.confirm({ reference: "CARD-missing", agent: "alpha", amountCents: 500,
    receivedAt: Date.now(), statementId: "unmatched" }));
  for (const page of pages) {
    await page.reload();
    const watchlist = page.getByRole("region", { name: "Business watchlist" });
    await watchlist.getByText(/Payment attribution incomplete/).waitFor();
    const atlas = watchlist.getByRole("button", { name: /Atlas/ });
    assert.match(await atlas.innerText(), /Revenue unavailable/);
    assert.match(await atlas.innerText(), /1 recorded/);
  }
} finally {
  for (const db of databases) db.close();
  await fixture.dispose();
}
