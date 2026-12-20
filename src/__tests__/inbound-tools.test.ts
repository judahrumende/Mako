import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium,webkit} from "playwright";
import {buyerDocument} from "../commerce/public-offer.js";
import {catalogueRevision,selectServices} from "../commerce/service-mandate.js";
import {restartSalesDemandTest} from "../sales.js";

async function setup(run:()=>Promise<void>){
  const home=mkdtempSync(join(tmpdir(),"mako-inbound-tools-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    restartSalesDemandTest({approved:true,hypothesis:"CSV offer",offerVersion:"standard",freeOnly:true});
    await run();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
}
it("renders localised demos, share links and source-marked quote enquiries",()=>setup(async()=>{
  for(const lang of ["","/es","/fr","/pt"]){
    const path=lang+"/services/csv-cleanup";
    const body=buyerDocument("shop@example.invalid","https://shop.example.invalid",path).body;
    expect(body).toContain("data-workload");
    expect(body).toContain("data-enquiry");
    expect(body).toContain("%5Bsource%3Abuyer-page%3A");
    expect(body).toContain("%23shared");
    expect(body).toContain('rel="canonical"');
    expect(body).toContain("script-src 'sha256-");
  }
}));
it.runIf(process.env.MAKO_BROWSER==="1")("updates workload estimates and share attribution under CSP",()=>setup(async()=>{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch();
    try{
      const page=await browser.newPage();
      await page.route("https://shop.example.invalid/**",route=>route.fulfill({
        contentType:"text/html",body:buyerDocument("shop@example.invalid","https://shop.example.invalid","/es/services/csv-cleanup").body
      }));
      await page.goto("https://shop.example.invalid/es/services/csv-cleanup#shared");
      await expect.poll(()=>page.locator("output").innerText()).toBe("0,8 h");
      await page.locator("[data-workload] input").nth(0).fill("60");
      await expect.poll(()=>page.locator("output").innerText()).toBe("5 h");
      const href=await page.locator("[data-enquiry]").getAttribute("href");
      expect(new URL(href!).searchParams.get("body")).toContain("[source:buyer-share:es:csv-cleanup]");
      await page.locator("[data-workload] input").nth(1).fill("");
      await expect.poll(()=>page.locator("output").innerText()).toBe("—");
    }finally{await browser.close();}
  }
}),120000);

it("guides buyers through approved offers only in each language",()=>setup(async()=>{
  const {buyerGuide}=await import("../commerce/buyer-guide.js");
  const {locales}=await import("../commerce/offer-translations.js");
  const {allServices}=await import("../commerce/service-catalog.js");
  for(const id of ["csv-cleanup","po-extract","inventory-app","alt-text","price-watch","apparel-mockups",
    "feedback-analysis","venue-faq","salon-posts","webvtt","sitemap","markdown-outline","calendar","meeting-actions","studio-workflows"]){
    expect(allServices.some(s=>s.id===id),id).toBe(true);
  }
  for(const lang of locales){
    const guide=buyerGuide(lang,["csv-cleanup","po-extract","inventory-app","webvtt"]);
    expect(guide).toContain('id="guide-operations"');
    expect(guide).toContain('id="guide-publishing"');
    expect(guide).toContain('/services/csv-cleanup');
    expect(guide).not.toContain('/services/sitemap');
    expect(guide).not.toContain('/services/alt-text');
    expect(buyerGuide(lang,[])).toBe("");
  }
  const catalogue=buyerDocument("shop@example.invalid","https://shop.example.invalid","/es/services").body;
  expect(catalogue).toContain('id="buyer-guide"');
  expect(catalogue).toContain('href="/es/services/csv-cleanup"');
  expect(catalogue).not.toContain('/es/services/po-extract');
}));

it.runIf(process.env.MAKO_BROWSER==="1")("navigates the catalogue guide and opens the selected offer",()=>setup(async()=>{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch();
    try{
      const page=await browser.newPage({viewport:{width:375,height:700}});
      await page.route("https://shop.example.invalid/**",route=>{
        const path=new URL(route.request().url()).pathname;
        return route.fulfill({contentType:"text/html",body:buyerDocument("shop@example.invalid","https://shop.example.invalid",path).body});
      });
      await page.goto("https://shop.example.invalid/fr/services");
      await page.locator('a[href="#buyer-guide"]').click();
      await page.locator('a[href="#guide-operations"]').click();
      expect(new URL(page.url()).hash).toBe("#guide-operations");
      await page.locator('#guide-operations a[href="/fr/services/csv-cleanup"]').click();
      expect(await page.locator("h1").innerText()).toContain("CSV");
      expect(await page.locator("#buyer-guide").count()).toBe(0);
    }finally{await browser.close();}
  }
}),120000);
