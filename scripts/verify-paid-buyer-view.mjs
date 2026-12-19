import assert from "node:assert/strict";
import {chromium,webkit} from "playwright";
import {createBrowserFixture} from "./verification-fixture.mjs";

const fixture=await createBrowserFixture({prefix:"paid-buyer-view-",allowPaid:"0"});
try{
  const {createDashboardServer}=await import("../src/dashboard/server.ts");
  const origin=await fixture.listen(createDashboardServer());
  const engine=process.env.PLAYWRIGHT_ENGINE==="webkit"?webkit:chromium;
  await fixture.launchBrowser(engine);
  const context=await fixture.newContext(origin,{reducedMotion:"reduce"});
  const page=await context.newPage();
  const errors=[],reads=[];
  page.on("pageerror",error=>errors.push(error.message));
  const proposal={revision:3,currency:"AUD",seller:{name:"Fixture seller"},scope:"Clean the supplied CSV",
    inputs:"Approved CSV",exclusions:"No enrichment",turnaroundHours:48,acceptance:"Accept exact cleaned CSV"};
  const order={reference:"SV-FIXTURE",experimentId:7,serviceId:"csv-cleanup",priceCents:4900,gstCents:0,
    issuedAt:Date.now(),acceptedProposal:proposal,paid:true,ready:true,transmittedAt:Date.now(),
    accepted:true,buyerAcceptance:{version:2,at:Date.now()},recordedAcceptance:false,
    paymentState:"settled",productionState:"verified",deliveryState:"transmitted",
    deliveryAcceptanceState:"accepted",saleState:"accepted",costCents:null};
  const state={services:[{id:"csv-cleanup",name:"CSV cleanup",priceCents:4900,scope:"Clean CSV",inputGuide:"CSV"}],
    ids:[],version:0,catalogue:"fixture",orders:[order],requests:[],ranks:[],proposals:{capacity:[],drafts:[],exceptions:[]}};
  await page.route("**/commercial-operation/services",route=>route.fulfill({json:state}));
  await page.route("**/api/commercial-proof/offer?*",route=>{
    reads.push(new URL(route.request().url()).searchParams.get("experimentId"));
    return route.fulfill({json:{experimentId:7,observationId:"current-7",observedAt:Date.now(),
      buyer:"Current buyer",problem:"Current CSV problem",source:"Fixture source",reviewEvidence:{
        current:false,observedAt:Date.now()-40*86400000,buyerProblem:"Sourced problem",urgency:"This month",
        workaround:"Manual cleanup",price:{currency:"AUD",amountMinor:4900,source:"Price source"},
        cost:{currency:"AUD",cashMinor:100,labourMinutes:60,hourlyMinor:2000,source:"Cost source"},
        costFloorMinor:2100,payment:{terms:"Upfront",source:"Terms source"}}}});
  });
  for(const theme of ["light","dark"])for(const width of [320,1440]){
    reads.length=0;
    await page.setViewportSize({width,height:900});
    await page.goto("about:blank");
    await page.goto(origin+"/settings#commercial");
    await page.evaluate(value=>window.archipelagoTheme.setPreference(value),theme);
    await page.waitForLoadState("networkidle");
    const panel=page.locator("#commercial details").filter({hasText:"Services and orders"}).first();
    const open=async text=>panel.locator("summary").filter({hasText:text}).first().press("Enter");
    await open("Services and orders");
    await open("Orders · 1");
    assert.deepEqual(reads,[]);
    await open("CSV cleanup");
    await open("Buyer journey evidence");
    await panel.getByText(/Buyer acceptance · Version 2/).waitFor();
    await panel.getByText(/Sale · Accepted/).waitFor();
    await open("Current offer evidence");
    await panel.getByText(/Current CSV problem/).waitFor();
    await panel.getByText(/Cost floor · AUD 21.00/).waitFor();
    await panel.getByText(/Sourced evidence · Stale/).waitFor();
    assert.deepEqual(reads,["7"]);
    await open("Current offer evidence");
    await panel.getByText(/Current CSV problem/).waitFor({state:"hidden"});
    await open("Current offer evidence");
    await panel.getByText(/Current CSV problem/).waitFor();
    assert.deepEqual(reads,["7","7"]);
    assert.equal(await panel.getByRole("button",{name:"Record acceptance"}).count(),0);
    await open("Record costs");
    assert(await panel.getByRole("button",{name:"Save costs"}).isVisible());
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.waitForLoadState("networkidle");
    console.log(engine.name(),theme,width,"paid buyer evidence passed");
  }
  assert.deepEqual(errors,[]);
}finally{await fixture.dispose();}
