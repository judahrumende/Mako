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
  const now=Date.now();
  const proposal={revision:3,currency:"AUD",recipient:"accepted@example.com",seller:{name:"Fixture seller",abn:"51824753556"},scope:"Clean the supplied CSV",
    inputs:"Approved CSV",exclusions:"No enrichment",turnaroundHours:48,acceptance:"Accept exact cleaned CSV",
    quoteEvidence:{checkedAt:now,offer:{experimentId:7,observationId:"original-7",observedAt:now,
      buyer:"Small retailers",problem:"Original CSV problem",source:"https://example.com/request",
      reviewEvidence:{current:true,observedAt:now,buyerProblem:"Sourced problem",urgency:"This month",
        workaround:"Manual cleanup",price:{currency:"AUD",amountMinor:4900,source:"Price source"},
        cost:{currency:"AUD",cashMinor:100,labourMinutes:60,hourlyMinor:2000,source:"Cost source"},
        costFloorMinor:2100,payment:{terms:"Upfront",source:"Terms source"}}},
      capacity:{revision:4,recordedAt:now,availableMinutes:120,usedMinutes:60,availableSlots:1,
        floorCents:2100,minutes:60,validUntil:now+86400000,evidence:"Measured capacity"}}};
  const order={reference:"SV-FIXTURE",experimentId:7,serviceId:"csv-cleanup",priceCents:4900,gstCents:0,
    issuedAt:now,acceptedProposal:proposal,paid:true,ready:true,transmittedAt:now,
    accepted:false,buyerAcceptance:null,recordedAcceptance:true,
    paymentState:"settled",productionState:"verified",deliveryState:"transmitted",
    deliveryAcceptanceState:"pending",saleState:"pending",costCents:null};
  const state={services:[{id:"csv-cleanup",name:"CSV cleanup",priceCents:4900,scope:"Clean CSV",inputGuide:"CSV"}],
    ids:[],version:0,catalogue:"fixture",orders:[order],requests:[],ranks:[],proposals:{capacity:[],drafts:[],exceptions:[]}};
  await page.route("**/commercial-operation/services",route=>route.fulfill({json:state}));
  await page.route("**/api/commercial-proof/offer?*",route=>{
    reads.push(route.request().url());
    return route.fulfill({json:{observationId:"replacement-7",problem:"Replacement problem"}});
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
    await panel.getByText("Buyer · accepted@example.com",{exact:true}).waitFor();
    await panel.getByText(/Earlier owner-recorded acceptance on file/).waitFor();
    await panel.getByText(/Sale · Pending/).waitFor();
    await open("Quote-time evidence");
    await panel.getByText("Market · Small retailers",{exact:true}).waitFor();
    assert.equal(await panel.getByText("Buyer · Small retailers",{exact:true}).count(),0);
    await panel.getByText(/Original CSV problem/).waitFor();
    await panel.getByText(/Cost floor · AUD 21.00/).waitFor();
    await panel.getByText(/Capacity revision 4/).waitFor();
    await panel.getByText("Total capacity · 120 min · Committed · 60 min · Remaining slots · 1",{exact:true}).waitFor();
    await panel.getByText(/Payment terms · Upfront/).waitFor();
    assert.deepEqual(reads,[]);
    assert.equal(await panel.getByRole("button",{name:"Record acceptance"}).count(),0);
    await open("Record delivery cash cost");
    assert(await panel.getByRole("button",{name:"Save delivery cost"}).isVisible());
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.waitForLoadState("networkidle");
    // A quote can retain its accepted recipient without an observation.
    state.orders=[{...order,acceptedProposal:{...proposal,quoteEvidence:{...proposal.quoteEvidence,offer:null}}}];
    await page.goto("about:blank");
    await page.goto(origin+"/settings#commercial");
    await page.waitForLoadState("networkidle");
    await open("Services and orders");
    await open("Orders · 1");
    await open("CSV cleanup");
    await open("Buyer journey evidence");
    await panel.getByText("Buyer · accepted@example.com",{exact:true}).waitFor();
    await open("Quote-time evidence");
    await panel.getByText("Market · Unconfirmed",{exact:true}).waitFor();
    await panel.getByText("Quote-time buyer observation unconfirmed.",{exact:true}).waitFor();
    assert.deepEqual(reads,[]);
    state.orders=[order];
    console.log(engine.name(),theme,width,"paid buyer evidence passed");
  }
  assert.deepEqual(errors,[]);
}finally{await fixture.dispose();}
