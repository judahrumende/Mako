import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { moneyPreview } from "./money-preview.mjs";

for (const engine of [chromium, webkit]) {
  const { origin, fixture } = await moneyPreview();
  const api = origin + "/api/portfolio-lab";
  const clock = api + "/clock";
  try {
    const post = (url, source, cmd) => fetch(url, {
      method: "POST", headers: {origin: source,"content-type": "application/json"}, body: JSON.stringify(cmd)
    });
    assert.equal((await post(api, "http://127.0.0.1:1", {action:"open"})).status,403);
    assert.equal((await post(clock, origin, {action:"open"})).status,409);
    assert.equal((await post(api, origin, null)).status,409);
    assert.equal((await (await fetch(api)).json()).open,false);
    await fixture.launchBrowser(engine);
    const context = await fixture.newContext(origin, {viewport:{width:1360,height:840}, reducedMotion:"reduce"});
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(origin+"/portfolio");
    const timer=page.locator("[data-lab-clock]");
    await page.locator("[data-lab=launch]").click();
    await timer.filter({hasText:"left"}).waitFor();
    await page.locator("#ws-collapse").click();
    await page.locator("#ws-rail [data-lab-clock]").waitFor();
    await timer.focus();
    await page.keyboard.press("Enter");
    await page.waitForURL("**/portfolio#goals");
    await page.waitForLoadState("networkidle");
    await page.goto(origin+"/finance");
    await timer.filter({hasText:"left"}).waitFor();
    await page.route(clock, route=>route.fulfill({status:503,json:{error:"Practice unavailable"}}));
    const update=()=>page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await update();
    await timer.filter({hasText:"Last known"}).waitFor();
    await page.unroute(clock);
    await update();
    await timer.filter({hasText:"left"}).waitFor();
    await page.waitForLoadState("networkidle");
    await page.goto(origin+"/portfolio");
    await page.getByRole("button",{name:"Hide clock on other pages"}).click();
    await page.waitForLoadState("networkidle");
    await page.goto(origin+"/finance");
    await page.waitForLoadState("networkidle");
    assert.equal(await timer.count(),0);
    console.log(engine.name(),"clock, stale recovery, keyboard, preference and denied writes passed");
  } finally { await fixture.dispose(); }
}
