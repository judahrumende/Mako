import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture = await createBrowserFixture({ prefix: "archipelago-live-evidence-", allowPaid: "0" });
const databases = [];
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const { createConfiguredAgent, stateFile } = await import("../src/local-config.ts");
  const { createDatabase } = await import("../src/state/database.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const { withFinance } = await import("../src/manual-finance.ts");
  const now = Date.now();
  for (const id of ["chief-of-staff", "alpha", "beta"]) {
    const directory = await createConfiguredAgent({ id, name: id, instructions: "Review catalogs.", openRouterKey: "fixture" });
    const database = createDatabase(stateFile(directory));
    databases.push(database);
    if (id === "chief-of-staff") continue;
    const jobs = new JobStore(database.raw);
    const jobId = jobs.enqueue("Review catalog");
    jobs.interrupt(jobs.claim(Date.now() + 1000, now + 60000), "Interrupted", "retry", 2, true);
    if (id === "alpha") jobs.changePause(id, "pause", "business");
    database.raw.prepare(`INSERT INTO provider_usage
      (attempt_id,started_at,job_id,purpose,provider,model,status,cost_nanos)
      VALUES (?,?,?,'job','openai','gpt-6-luna','actual',12000000)`).run(id, new Date(now).toISOString(), jobId);
  }
  withFinance(finance => {
    finance.confirm({ reference: "ALPHA", agent: "alpha", amountCents: 5000, receivedAt: now, statementId: "alpha-proof" });
    finance.confirm({ reference: "BETA", agent: "beta", amountCents: 7000, receivedAt: now, statementId: "beta-proof" });
    finance.reverse("ALPHA", "alpha", "Correction");
  });
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium);
  for (const theme of ["light", "dark"]) for (const width of [320, 1440]) {
    const context = await fixture.newContext(origin, { viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await context.addInitScript(value => localStorage.setItem("archipelago.theme", value), theme);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/live?business=alpha");
    const feed = page.getByRole("region", { name: "Activity feed" });
    await feed.getByText(/alpha · Business paused/).waitFor();
    await feed.getByRole("button", { name: "Costs", exact: true }).click();
    await feed.getByRole("link", { name: /alpha · Model cost/ }).waitFor();
    assert.equal(await feed.getByRole("link", { name: /beta · Model cost/ }).count(), 0);
    await feed.getByRole("button", { name: "Money", exact: true }).click();
    await feed.getByRole("link", { name: /Payment reversed.*50\.00/ }).waitFor();
    assert.equal(await feed.getByRole("link", { name: /70\.00/ }).count(), 0);
    const review = feed.getByRole("link", { name: "Review pause" });
    await review.focus();
    if (theme === "dark" && width === 1440) {
      let replayed;
      const replay = new Promise(resolve => { replayed = resolve; });
      const pattern = "**/api/live/feed?agent=alpha";
      await page.route(pattern, async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.checkedAt -= 3600000;
        data.events.push({ id: "stale", at: Date.now(), category: "Money", kind: "payment",
          label: "Stale replay", currency: "AUD", amountCents: 999, href: "/finance" });
        await route.fulfill({ json: data });
        replayed();
      });
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await Promise.race([replay, new Promise((_, reject) => setTimeout(() => reject(Error("No replay")), 12000))]);
      await page.waitForTimeout(250);
      assert.equal(await feed.getByRole("link", { name: /Stale replay/ }).count(), 0);
      assert.ok(await review.evaluate(node => document.activeElement === node));
      await page.unroute(pattern);
    }
    let release;
    let intercepted;
    const received = new Promise(resolve => { intercepted = resolve; });
    const proceed = new Promise(resolve => { release = resolve; });
    await page.route("**/api/live/feed?agent=alpha", async route => {
      const response = await route.fetch();
      intercepted();
      await proceed;
      await route.fulfill({ response });
    });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await Promise.race([received, new Promise((_, reject) => setTimeout(() => reject(Error("No scoped refresh")), 12000))]);
    await page.getByRole("region", { name: "Business watchlist" }).getByRole("button", { name: /beta/i }).click();
    await feed.getByRole("link", { name: /70\.00/ }).waitFor();
    release();
    await page.waitForTimeout(250);
    assert.equal(await feed.getByRole("link", { name: /50\.00/ }).count(), 0);
    assert.equal(await feed.getByRole("link", { name: "Review pause" }).count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("Live evidence passed in both themes at 320 and 1440 px.");
} finally {
  for (const db of databases) db.close();
  await fixture.dispose();
}
