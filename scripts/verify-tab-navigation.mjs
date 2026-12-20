import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { moneyPreview } from "./money-preview.mjs";

const { fixture, origin } = await moneyPreview({ multiBusiness: true });
try {
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { viewport: { width: 1360, height: 860 } });
    const page = await context.newPage();
    const errors = [], writes = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (request.method() !== "GET") writes.push(request.url());
    });
    const documents = [];
    page.on("request", req => { if (req.isNavigationRequest()) documents.push(req.url()); });
    // Interrupt a cold navigation before the Finance document arrives.
    let unblock;
    const held = new Promise(resolve => { unblock = resolve; });
    await page.route(origin + "/finance", async route => {
      await held;
      await route.continue();
    });
    await page.goto(origin + "/workspace");
    const finished = page.waitForResponse(origin + "/finance");
    await page.evaluate(() => {
      for (const path of ["/finance", "/jobs", "/workspace"]) {
        document.querySelector('#ws-sidebar a[href="' + path + '"]').click();
      }
    });
    unblock();
    await finished;
    await page.waitForFunction(() => performance.getEntriesByName(location.origin + "/workspace-job-pages.js").length);
    assert.equal(page.url(), origin + "/workspace");
    const originalSidebar = await page.locator("#ws-sidebar").elementHandle();
    await page.locator(".money-selected input").press("Home");
    assert.equal(await page.locator(':is(#ws-sidebar, #ws-rail) a[href="/work"]').count(), 0);
    const tab = path => page.locator('#ws-sidebar a[href="' + path + '"]').first();
    assert.equal(await page.locator(".ws-finance").count(), 0);
    for (const [path, ready] of [
      ["/pay", ".pay-wallet"], ["/finance", ".ws-finance-ledger"], ["/agents?view=teams", ".coast-team"],
      ["/chief", "#chief-layout:not([data-screen-starting])"], ["/workspace", ".money-ticker"],
      ["/jobs", ".ws-tabs"], ["/settings", ".ws-settings-layout"],
    ]) {
      await tab(path).click();
      await page.waitForURL(url => url.pathname + url.search === path || (path === "/chief" && url.pathname === path));
      assert.ok(await originalSidebar.evaluate(node => node === document.querySelector("#ws-sidebar")));
      if (path === "/workspace") assert.equal(await page.locator(".money-selected input").inputValue(), "0");
      await page.locator(ready).first().waitFor();
      assert.equal(await page.locator("body.ws-sidebar-docked").count(), 1);
    }
    await page.goBack();
    await page.locator(".ws-tabs").first().waitFor();
    await page.goForward();
    await page.locator(".ws-settings-layout").waitFor();
    await page.locator("#ws-collapse").click();
    await page.locator('#ws-rail a[href="/finance"]').click();
    await page.locator(".money-ticker").waitFor();
    assert.ok(await page.locator("#ws-rail").isVisible());
    assert.deepEqual(documents, [origin + "/workspace"]);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log(engine.name(), "background assets, tab navigation, history, rail and read-only checks passed");
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
