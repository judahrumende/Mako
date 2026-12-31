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
    deliveryAcceptanceState:"pending",saleState:"pending",costCents:null,
    generation:{jobId:"SJ"+"A".repeat(24),state:"needs_review",contractHash:"c".repeat(64),intentHash:"i".repeat(64),
      acceptedInputHash:"a".repeat(64),attemptCount:2,artifactChecksum:null,
      objective:{serviceId:"csv-cleanup",scope:"Trim edges, remove empty rows and duplicate rows."},
      contract:{serviceId:"csv-cleanup",scope:"Trim edges, remove empty rows and duplicate rows.",
        output:{schema:"service-delivery-v1",requiredFields:["filename","mime","content"],verifiedBy:"verifyService"},
        deadline:null,limits:{currency:"AUD",acceptedPriceCents:4900,maxDeliverables:1,maxInputBytes:65536,
          maxOutputBytes:262144,proposalCapacityRevision:null,proposalMinutes:null,providerSpendReservedCents:0},
        executor:{kind:"local-service-catalog",serviceId:"csv-cleanup",catalogueRevision:"catalogue-revision-fixture"}},
      failureReason:"Use unique headers and consistent column counts.",
      attempts:[{id:"generation-attempt-fixture",number:2,version:2,state:"failed",serviceApproved:null,
        approval:{serviceApproved:null,serviceDecisionVersion:5,commercialEnabled:null,commercialRevision:8,
          providerDispatch:"none",providerSpendReservedCents:0},serviceDecisionVersion:5,commercialRevision:8,
        artifactChecksum:null,failureReason:"Use unique headers and consistent column counts."}]}};
  const state={services:[{id:"csv-cleanup",name:"CSV cleanup",priceCents:4900,scope:"Clean CSV",inputGuide:"CSV"}],
    ids:[],version:0,catalogue:"fixture",orders:[order],requests:[],ranks:[],proposals:{capacity:[],drafts:[],exceptions:[]}};
  await page.route("**/commercial-operation/services",route=>route.fulfill({json:state}));
  await page.route("**/api/commercial-proof/offer?*",route=>{
    reads.push(route.request().url());
    return route.fulfill({json:{observationId:"replacement-7",problem:"Replacement problem"}});
  });
  for(const theme of ["light","dark"])for(const width of [320,390,1280]){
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
    await page.evaluate(()=>{
      const existing=document.querySelector("style[nonce]");
      const style=document.createElement("style");style.nonce=existing?.nonce??"";
      style.textContent=".service-generation-evidence{font-size:200%!important}";document.head.append(style);
    });
    await panel.getByText(/Required output · service-delivery-v1/).waitFor();
    await panel.getByText(/Saved limits · AUD 49.00/).waitFor();
    await panel.getByText(/approved service unavailable/).waitFor();
    const reasonNote=panel.locator(".service-generation-evidence").filter({
      hasText:/validation\/hold reason: Use unique headers and consistent column counts\./});
    await reasonNote.first().waitFor();
    assert.equal(await reasonNote.count(),1);
    assert(await panel.locator(".service-generation-evidence").evaluateAll(items=>items.every(item=>item.scrollWidth<=item.clientWidth)));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.waitForLoadState("networkidle");
    console.log(engine.name(),theme,width,"paid buyer evidence passed");
  }
  assert.deepEqual(errors,[]);
}finally{await fixture.dispose();}
