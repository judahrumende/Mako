import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "./verification-fixture.mjs";

const fixture=await createBrowserFixture({prefix:"opportunity-sniper-live-",allowPaid:"0"});
let browser;
try{
  const {createDashboardServer}=await import("../src/dashboard/server.ts");
  const {createConfiguredAgent}=await import("../src/local-config.ts");
  const {operationStore}=await import("../src/commerce/commercial-mandate.ts");
  const {selectServices,catalogueRevision}=await import("../src/commerce/service-mandate.ts");
  const {importPublicRequest}=await import("../src/commerce/discovery-source-requests.ts");
  const {recordOpportunityShadowDecisions}=await import("../src/commerce/opportunity-sniper.ts");
  const origin=await fixture.listen(createDashboardServer());
  await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review permitted work.",openRouterKey:"fixture"});
  const now=Date.now();
  operationStore(true,db=>{
    db.exec(`CREATE TABLE customer_finders(businessId TEXT PRIMARY KEY,id TEXT,managerId TEXT,generation INTEGER,paused INTEGER);`);
    db.prepare("INSERT INTO customer_finders VALUES(?,?,?,?,?)").run("shadow-business","finder-shadow","missing-manager",1,0);
  });
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  importPublicRequest({businessId:"shadow-business",serviceId:"csv-cleanup",url:"https://buyer.example/requests/42",
    organizationUrl:"https://buyer.example",window:"RFQ-42",observedAt:now-1000,
    deadline:new Date(now+86400000).toISOString(),text:"Looking for help to clean our CSV file.",
    permission:"Public source permits research only",status:"open",confirmed:true},now);
  recordOpportunityShadowDecisions(now);
  browser=await fixture.launchBrowser(process.env.PLAYWRIGHT_ENGINE==="webkit"?webkit:chromium);
  for(const theme of ["light","dark"]){
    const context=await fixture.newContext(origin,{reducedMotion:"reduce"});
    await context.addInitScript(value=>localStorage.setItem("archipelago.theme",value),theme);
    const page=await context.newPage();
    page.setDefaultTimeout(9000);
    await page.goto(origin+"/live?business=shadow-business");
    const main=page.getByRole("main");
    const panel=main.getByRole("region",{name:"Opportunity decisions"});
    await panel.getByRole("heading",{name:"Opportunity decisions"}).waitFor();
    await panel.getByText(/Some evidence is unavailable/).waitFor();
    const record=panel.getByRole("button",{name:/Held/}).first();
    await record.focus();
    await record.press("Enter");
    assert.equal(await record.getAttribute("aria-pressed"),"true");
    const evidence=main.getByRole("region",{name:"Selected opportunity decision evidence"});
    await evidence.getByText(/Buyer resolution/).waitFor();
    await evidence.getByText("Opportunity Radar",{exact:true}).waitFor();
    await evidence.getByText(/no capacity was reserved/i).waitFor();
    for(const width of [1440,390,320]){
      await page.setViewportSize({width,height:760});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Overflow in ${theme} at ${width}px`);
      assert.equal(await record.getAttribute("aria-pressed"),"true");
    }
    await context.close();
  }
}finally{
  await browser?.close();
  await fixture.dispose();
}
