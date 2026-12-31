import { chromium, webkit } from "playwright";
import { cataloguePreview, renderPrivateStorefront } from "../src/commerce/private-storefront.ts";
import assert from "node:assert/strict";
const engines = process.env.PLAYWRIGHT_ENGINE === "chromium" ? [chromium]
  : process.env.PLAYWRIGHT_ENGINE === "webkit" ? [webkit] : [chromium, webkit];
for (const engine of engines) {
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
      const enquiry=page.locator("[data-enquiry]").first();
      await enquiry.evaluate(e=>{for(let p=e.parentElement;p;p=p.parentElement)if(p.tagName==="DETAILS")p.open=true;});
      await enquiry.click();
      assert.equal(await page.locator("#bound-enquiry").evaluate(e=>e.open),true);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true, "horizontal overflow "+slot);
      assert.deepEqual(errors,[]);
      await page.close();
    }
    const businesses = [
      {slot:0,brand:"North Studio",id:"north-business"},
      {slot:1,brand:"South Studio",id:"south-business"}
    ];
    assert.notEqual(businesses[0].id,businesses[1].id);
    for (const width of [390,1440]) for (const {slot,brand,id} of businesses) {
      const page=await browser.newPage({viewport:{width,height:900},reducedMotion:"reduce"});
      const errors=[]; page.on("pageerror",e=>errors.push(e.message));
      await page.route("**/*",r=>r.abort());
      await page.setContent(renderPrivateStorefront({slot,brand,seller:brand+" Pty Ltd",priceCents:29900,
        offer:"Catalog review",sample:"A sample result",faq:"Provide a CSV",terms:"Accepted quote",
        support:"help@example.com",enquiry:`/buyer/${id}/enquiry`,checkout:`/buyer/${id}/checkout`,
        revision:"r1",channel:"direct",sellerAccepted:true}));
      assert.equal(await page.locator(".brand").first().textContent(),brand);
      await page.locator("[data-order]").first().click();
      assert.equal(await page.locator("#bound-order a").getAttribute("href"),`/buyer/${id}/checkout`);
      await page.locator("#bound-order button").click();
      const enquiry=page.locator("[data-enquiry]").first();
      await enquiry.evaluate(e=>{for(let p=e.parentElement;p;p=p.parentElement)if(p.tagName==="DETAILS")p.open=true;});
      await enquiry.click();
      assert.equal(await page.locator("#bound-enquiry a").getAttribute("href"),`/buyer/${id}/enquiry`);
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally { await browser.close(); }
}
