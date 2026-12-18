import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {chromium,webkit} from "playwright";
import {createBrowserFixture} from "./verification-fixture.mjs";
const fixture=await createBrowserFixture({prefix:"verify-editions-",allowPaid:"0"});
try{
  const {createConfiguredAgent,setUnattended}=await import("../src/local-config.ts");
  const {privateWrite}=await import("../src/inference/chatgpt-session.ts");
  const {withFinance}=await import("../src/manual-finance.ts");
  const {catalogueRevision,selectServices}=await import("../src/commerce/service-mandate.ts");
  const {decideOperation}=await import("../src/commerce/commercial-mandate.ts");
  const {productServices}=await import("../src/commerce/products/index.ts");
  const {restartSalesDemandTest}=await import("../src/sales.ts");
  const {buyerDocument}=await import("../src/commerce/public-offer.ts");
  const {editionReview,setEditionPublishing,publishEditions,publishedEditions}=await import("../src/commerce/edition-publication.ts");
  const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Draft",openRouterKey:"fixture"});
  const file=join(dir,"agent.json");
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
  setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
  privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
  });
  selectServices(productServices.map(s=>s.id),0,catalogueRevision,true);
  restartSalesDemandTest({approved:true,hypothesis:"Private preview",channel:"inbound",serviceOnly:true,freeOnly:true});
  decideOperation(true,0,true);
  setEditionPublishing(editionReview().binding);
  // Local release-policy inputs only. No real lead, order or ledger writes.
  const evidence=productServices.map(s=>({serviceId:s.id,requests:2,qualified:2,offers:2,completed:2,netCents:100}));
  for(let d=0;d<3;d++)assert.equal(publishEditions(evidence,Date.now()+d*86400000),50);
  const releases=publishedEditions();
  assert.equal(releases.length,150);
  const engine=process.env.PLAYWRIGHT_ENGINE==="webkit"?webkit:chromium;
  const browser=await fixture.launchBrowser(engine);
  const origin="https://buyer.example.invalid",email="seller@example.invalid";
  const get=path=>buyerDocument(email,origin,path).body;
  const pages=releases.map(e=>[e,get(e.path)]);
  for(const [width,colorScheme] of [[360,"dark"],[1280,"light"]]){
    const page=await browser.newPage({colorScheme,viewport:{width,height:800}});
    await page.route(/^https?:/,route=>route.abort());
    await page.setContent(get("/services"));
    assert.equal(await page.locator('a[href*="/editions/"]').count(),150);
    assert.equal(await page.evaluate(xml=>new DOMParser().parseFromString(xml,"application/xml").querySelectorAll("item").length,get("/products.rss")),150);
    for(const [e,html] of pages){
      await page.setContent(html);
      const info=await page.evaluate(()=>({
        title:document.querySelector("h1").textContent,
        subject:new URL(document.querySelector("aside a").href).searchParams.get("subject"),
        fits:document.documentElement.scrollWidth<=innerWidth,
        canonical:document.querySelector('link[rel="canonical"]').href
      }));
      assert(info.title.includes(e.title)&&info.fits&&info.canonical===origin+e.path,e.path);
      assert(info.subject.endsWith("[edition:"+e.serviceId+":"+e.idx+"]"));
    }
    await page.close();
    console.log(engine.name(),width,colorScheme,"150 edition pages and RSS passed");
  }
}finally{await fixture.dispose();}
