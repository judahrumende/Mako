import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
const fixture = await createBrowserFixture({ prefix: "sales-callback-", allowPaid: "0" });
try {
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine);
  const context = await fixture.newContext(origin, { reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  for (const [result, navigate] of [["connected", false], ["denied", false], ["failed", false], ["connected", true]]) {
    const requested = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route("**/api/sales?*", async route => {
      const response = await route.fetch();
      requested.resolve();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await page.goto(`${origin}/work?view=sales&gmail=${result}#gmail-connection`, { waitUntil: "domcontentloaded" });
    await requested.promise;
    assert.equal(new URL(page.url()).searchParams.has("gmail"), false);
    assert.equal(new URL(page.url()).hash, "");
    if (navigate) {
      await page.locator("#sales-add > summary").click();
      assert.equal(await page.locator("#sales-add").getAttribute("open"), "");
    }
    const before = await page.evaluate(() => ({ body: document.body.scrollTop, window: window.scrollY }));
    release.resolve();
    await page.locator('#sales-page[aria-busy="false"]').waitFor();
    if (navigate) {
      const after = await page.evaluate(() => ({ body: document.body.scrollTop, window: window.scrollY }));
      assert.ok(await page.locator("#sales-add > summary").evaluate(node => node === document.activeElement),
        `Preserve user navigation after ${result}: ${JSON.stringify({ before, after })}`);
      const target = await page.locator("#gmail-connection").evaluate(node => node.getBoundingClientRect().top);
      assert.ok(target > 100, `Do not scroll back to Gmail: ${JSON.stringify({ before, after, target })}`);
    } else {
      await page.waitForFunction(() => {
        const target = document.getElementById("gmail-connection");
        return target && target.getBoundingClientRect().top >= 0 && target.getBoundingClientRect().top < innerHeight / 2;
      });
    }
  }
  for (const target of ["gmail-connection", "brave-connection"]) {
    await page.goto(`${origin}/`);
    await page.goto(`${origin}/work?view=sales#${target}`);
    await page.locator(`#${target}`).waitFor();
    assert.equal(new URL(page.url()).hash, "");
    await page.reload();
    await page.locator(`#${target}`).waitFor();
    assert.equal(await page.locator("#legacy-sales-connections").getAttribute("open"), "");
    if (target === "gmail-connection") {
      assert.equal(await page.locator("#gmail-connection").getAttribute("open"), "");
    }
    await page.goto(`${origin}/`);
    await page.goBack();
    await page.locator(`#${target}`).waitFor();
    assert.equal(await page.locator("#legacy-sales-connections").getAttribute("open"), "");
    assert.equal(new URL(page.url()).hash, "");
  }
  console.log(engine.name(), "Sales callback passed");
} finally {
  await fixture.dispose();
}
