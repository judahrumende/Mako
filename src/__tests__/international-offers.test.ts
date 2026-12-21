import {it,expect,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium,webkit} from "playwright";
import {buyerDocument,buyerDocumentPath} from "../commerce/public-offer.js";
import {allServices} from "../commerce/service-catalog.js";
import {matchService} from "../commerce/service-match.js";
import {catalogueRevision,selectServices} from "../commerce/service-mandate.js";
import {restartSalesDemandTest} from "../sales.js";

const origin="https://shop.example.invalid";
const ids=allServices.map(s=>s.id);
const html=(p:string)=>buyerDocument("shop@example.invalid",origin,p).body;
async function setup(run:()=>Promise<void>){
  const home=mkdtempSync(join(tmpdir(),"international-offers-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    selectServices(ids,0,catalogueRevision,true);
    restartSalesDemandTest({approved:true,hypothesis:"Private buyer assumption",offerVersion:"standard",freeOnly:true});
    await run();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
}
it("serves every translated service with exact routing, reciprocal links and the authorised AUD price",()=>setup(async()=>{
  const sitemap=html("/sitemap.xml");
  for(const code of ["es","fr","pt"]){
    const root="/"+code+"/services";
    const catalog=html(root);
    for(const s of allServices){
      const path=root+"/"+s.id;
      expect(buyerDocumentPath.test(path)).toBe(true);
      expect(sitemap).toContain(origin+path+'"');
      expect(catalog).toContain('href="'+path+'"');
      const page=html(path);
      expect(page).toContain('<html lang="'+code+'">');
      expect(page).toContain('rel="canonical" href="'+origin+path+'"');
      expect(page.match(/hreflang=/g)).toHaveLength(5);
      const item=JSON.parse(page.match(/application\/ld\+json">(.*?)<\/script>/)![1]);
      expect(item.name).not.toBe(s.name);
      expect(item.description).not.toBe(s.scope);
      expect(item.offers).toMatchObject({priceCurrency:"AUD",price:(s.priceCents/100).toFixed(2)});
      const query=new URL(page.match(/href="(mailto:[^"]+)"/)![1].replaceAll("&amp;","&")).searchParams;
      expect(matchService(query.get("subject")+" "+query.get("body"),ids),s.id).toBe(s.id);
    }
  }
  for(const p of ["/xx/services","/es/api","/pt/download","/fr/products.rss","/es/services/../services"])expect(buyerDocumentPath.test(p)).toBe(false);
}),90000);

it.runIf(process.env.MAKO_BROWSER==="1")("navigates translated offers in Chromium and WebKit",()=>setup(async()=>{
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch();
    try{
      const page=await browser.newPage();
      await page.route("**/*",async route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin || !buyerDocumentPath.test(url.pathname))return route.abort();
        await route.fulfill({contentType:"text/html; charset=utf-8",body:html(url.pathname)});
      });
      for(const width of [320,768,1024,1440])for(const colorScheme of ["light","dark"] as const){
        await page.setViewportSize({width,height:600});
        await page.emulateMedia({colorScheme});
        await page.goto(origin+"/services");
        await page.locator('nav a[lang="es"]').click();
        await page.locator('a[href="/es/services/csv-cleanup"]').first().click();
        await page.locator('nav a[lang="fr"]').click();
        expect(await page.locator("h1").innerText()).toContain("CSV");
        expect(await page.locator("aside a").innerText()).toContain("devis");
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
        if(width===320 && colorScheme==="light")await page.screenshot({path:join(tmpdir(),"mako-buyer-"+engine.name()+".png")});
      }
    }finally{await browser.close();}
  }
}),120000);

it("routes translated names to the right offer without widening quote or mandate scope",async()=>{
  const {translated}=await import("../commerce/offer-translations.js");
  const {researchMatch}=await import("../commerce/research-match.js");
  for(const s of allServices)for(const l of ["es","fr","pt"] as const){
    const name=translated(s,l).name;
    expect(researchMatch(name,ids),name).toBe(s.id);
    expect(researchMatch(name,[])).toBeUndefined();
  }
  expect(researchMatch("No necesito limpieza de CSV",ids)).toBeUndefined();
  expect(researchMatch("Limpieza de CSV y análisis de encuestas",ids)).toBeUndefined();
});

it("selects worldwide research for an open assigned offer only and respects explicit exclusions",()=>setup(async()=>{
  const {renderBusinessPlan}=await import("../commerce/business-templates.js");
  const {operationStore}=await import("../commerce/commercial-mandate.js");
  const {resolveProfiles}=await import("../commerce/global-source.js");
  const {withSales}=await import("../sales-store.js");
  const {writeFileSync}=await import("node:fs");
  expect(renderBusinessPlan({template:"csv-cleanup",brand:"Globe"}).market).toBe("Worldwide");
  expect(renderBusinessPlan({template:"csv-cleanup",brand:"Test",market:"Brazil"}).market).toBe("Brazil");
  const id=withSales(db=>{
    db.exec("UPDATE demand_experiments SET serviceId='csv-cleanup'");
    return db.prepare("SELECT id FROM demand_experiments LIMIT 1").pluck().get();
  });
  operationStore(true,db=>{
    db.exec("CREATE TABLE ventures(id TEXT,key TEXT,state TEXT)");
    db.prepare("INSERT INTO ventures VALUES('b',?,'active')").run("demand:"+id);
  });
  expect([...resolveProfiles(["b","other"])]).toEqual([["b",{offers:["csv-cleanup"],countries:["*"]}]]);
  writeFileSync(join(process.env.ARCHIPELAGO_HOME!,"global-discovery.json"),'{"b":null}');
  expect(resolveProfiles(["b"]).size).toBe(0);
}));

it("shows dated estimates and digital delivery details in each language",()=>setup(async()=>{
  const {buyerDocument}=await import("../commerce/public-offer.js");
  const rates={date:"2026-12-18",perEuro:{EUR:1,AUD:2,USD:1.2}};
  for(const lang of ["","/es","/fr","/pt"]){
    const page=buyerDocument("shop@example.invalid",origin,lang+"/services/csv-cleanup",rates).body;
    expect(page).toContain("2026-12-18");
    expect(page).toContain("USD");
    expect(page).toContain("AUD");
    expect(page).toContain("mailto:shop@example.invalid");
  }
}));

it("specialises a funded method by its active trial and stops matching closed trials",()=>setup(async()=>{
  const {operationStore}=await import("../commerce/commercial-mandate.js");
  const {resolveProfiles}=await import("../commerce/global-source.js");
  const {withSales}=await import("../sales-store.js");
  const trial=withSales(db=>{
    db.exec("UPDATE demand_experiments SET serviceId='csv-cleanup'");
    return db.prepare("SELECT id FROM demand_experiments LIMIT 1").pluck().get();
  });
  operationStore(true,db=>{
    db.exec("CREATE TABLE ventures(id TEXT,key TEXT,state TEXT); INSERT INTO ventures VALUES('biz','method-1-plan-2-v1','active'); CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER)");
    db.prepare("INSERT INTO discovery_trial_bindings VALUES('biz',?,'csv-cleanup',1)").run(trial);
  });
  expect(resolveProfiles(["biz"]).get("biz")?.offers).toEqual(["csv-cleanup"]);
  for(const start of [Date.now()+86400000,Date.now()-15*86400000]){
    withSales(db=>db.prepare("UPDATE demand_experiments SET startedAt=?").run(start));
    expect(resolveProfiles(["biz"]).size).toBe(0);
  }
  withSales(db=>db.prepare("UPDATE demand_experiments SET startedAt=?,closedAt=?").run(Date.now()-1000,Date.now()));
  expect(resolveProfiles(["biz"]).size).toBe(0);
}));
