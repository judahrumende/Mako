import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { moneyPreview } from "./money-preview.mjs";

const { fixture, origin } = await moneyPreview();
try {
  const { withFinance } = await import("../src/manual-finance.ts");
  let total = 204700;
  for (const engine of [chromium, webkit]) {
    const browser = await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, { reducedMotion: "no-preference", locale: "en-AU" });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    for (const route of ["/workspace", "/finance"]) {
      const response = await page.goto(origin + route);
      assert.equal(response.headers()["cache-control"], "no-store");
      const ticker = page.locator(".money-ticker");
      await ticker.waitFor();
      await page.waitForFunction(() => !document.querySelector(".money-ticker .ws-roll"));
      assert.equal(await page.locator('#ws-sidebar a[href="/work"]').count(), 0);
      const slider = page.locator(".money-selected input");
      await slider.press("Home");
      const day = await slider.inputValue();
      await ticker.evaluate(element => {
        window.rolled = false;
        new MutationObserver(() => {
          if (element.querySelector(".ws-wheel")) window.rolled = true;
        }).observe(element, { subtree:true, childList:true });
      });
      const ref = "TEST" + total;
      withFinance(f => f.confirm({reference:ref, agent:"avery", amountCents:1234, receivedAt:Date.now(), statementId:ref}));
      total += 1234;
      const amount = (total / 100).toLocaleString("en-AU", {minimumFractionDigits:2});
      await page.waitForFunction(amount => document.querySelector(".money-ticker")?.textContent.includes(amount), amount);
      await page.waitForFunction(() => window.rolled && !document.querySelector(".money-ticker .ws-roll"));
      assert.equal(await slider.inputValue(),day);
      assert.ok(await slider.evaluate(el => el === document.activeElement));
      const samples = await page.evaluate(() => performance.getEntriesByType("resource")
        .filter(e => e.name.includes("/api/finance-receipts-trend?")).map(e => e.startTime));
      assert.ok(samples.length >= 2 && Math.abs(samples[1]-samples[0]-2500) < 800, String(samples));
      console.log(engine.name(), route, amount, Math.round(samples[1]-samples[0]), "ms");
    }
    await page.goto(origin + "/finance?tab=purchases");
    const reserve = page.locator('#payment-budget-form input[name="reserve"]');
    await page.waitForFunction(() => document.querySelector('#payment-budget-form input[name="reserve"]')?.value);
    await reserve.evaluate(field => { field.value = "79.15"; });
    await page.waitForResponse(response => response.url().endsWith("/api/payments"));
    assert.equal(await reserve.inputValue(), "79.15");
    assert.deepEqual(errors, []);
    await browser.close();
  }
} finally {
  await fixture.dispose();
}
