import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture=await createBrowserFixture({prefix:"product-preview-",allowPaid:"0"});
try{
  const {productServices,products}=await import("../src/commerce/products/index.ts");
  const {verifyService}=await import("../src/commerce/service-catalog.ts");
  const {catalogueRevision,selectServices}=await import("../src/commerce/service-mandate.ts");
  const {publicOffer}=await import("../src/commerce/public-offer.ts");
  const {restartSalesDemandTest}=await import("../src/sales.ts");
  selectServices(productServices.map(s=>s.id),0,catalogueRevision,true);
  restartSalesDemandTest({approved:true,hypothesis:"Isolated product preview",channel:"inbound",serviceOnly:true,freeOnly:true});
  const engine=process.env.PLAYWRIGHT_ENGINE==="webkit"?webkit:chromium;
  const browser=await fixture.launchBrowser(engine);
  const planner=new URL("../docs/business-templates.html",import.meta.url);
  const errors=[];
  for(const [width,colorScheme] of [[360,"dark"],[1280,"light"]]){
    const page=await browser.newPage({colorScheme,viewport:{width,height:840},acceptDownloads:true});
    page.setDefaultTimeout(5000);
    page.on("pageerror",e=>errors.push(e.message));
    await page.route(/^https?:/,r=>{errors.push(r.request().url());return r.abort()});
    const fits=async id=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),id);
    await page.goto(planner.href);
    assert.equal(await page.locator("option").count(),57);
    await page.fill("#query","no-match-here");
    assert(await page.isDisabled("#copy"));
    await page.fill("#query","");
    await page.fill("#brand","Reef & Ink");
    await page.locator("summary").first().click();
    await page.fill("#market","Perth");
    for(const s of productServices){
      await page.selectOption("#choice",s.id);
      assert.equal(await page.locator("section").count(),4);
      assert.match(await page.innerText("article"),/Reef & Ink offers .* in Perth/);
      assert((await page.innerText("article")).includes(s.scope));
      await fits(s.id);
      if(width===360){
        // Use a fresh download session per product. Chromium throttles a
        // burst of downloads from one origin after the first ten files.
        const sample=await browser.newPage({acceptDownloads:true,viewport:{width,height:840}});
        await sample.route(/^https?:/,r=>{errors.push(r.request().url());return r.abort()});
        await sample.goto(planner.href);
        await sample.selectOption("#choice",s.id);
        const [event]=await Promise.all([sample.waitForEvent("download",{timeout:10000}),sample.click("#example")]);
        const p=products.get(s.id),name=event.suggestedFilename();
        assert(name.startsWith("sample-"));
        assert(verifyService(s.id,p.example,{mime:p.build(p.example).mime,filename:name.slice(7),content:readFileSync(await event.path(),"utf8")}),s.id);
        await sample.close();
      }
    }
    const email="sales@example.invalid";
    await page.goto("about:blank");
    for(const s of productServices){
      await page.setContent(publicOffer(email,true,s.id));
      assert.equal(await page.innerText("h1"),s.name);
      await page.locator("summary").press("Enter");
      await fits(s.id);
      const link=new URL(await page.locator("a").getAttribute("href"));
      assert.equal(link.protocol,"mailto:");
      assert.equal(link.pathname,email);
      assert.equal(link.searchParams.get("subject"),s.name+" enquiry");
    }
    await page.close();
    console.log(engine.name(),width,colorScheme,"all 50 plans and buyer listings passed");
  }
  assert.deepEqual(errors,[]);
}finally{await fixture.dispose();}
