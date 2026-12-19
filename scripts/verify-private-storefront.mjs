import { chromium, webkit } from "playwright";
import { cataloguePreview } from "../src/commerce/private-storefront.ts";
import assert from "node:assert/strict";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    for (const width of [390,1440]) for(let slot=0;slot<10;slot++) {
      const page=await browser.newPage({viewport:{width,height:900},reducedMotion:"reduce"});
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      await page.route("**/*",r=>r.abort());
      await page.setContent(cataloguePreview(slot));
      await page.locator("[data-order]").first().click();
      assert.equal(await page.locator("#bound-order").evaluate(e=>e.open),true);
      await page.locator("#bound-order button").click();
      await page.locator("[data-enquiry]:visible").first().click();
      assert.equal(await page.locator("#bound-enquiry").evaluate(e=>e.open),true);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true, "horizontal overflow "+slot);
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally { await browser.close(); }
}
