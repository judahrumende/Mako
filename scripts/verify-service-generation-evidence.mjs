import assert from "node:assert/strict";
import {chromium,webkit} from "playwright";
import {createBrowserFixture} from "./verification-fixture.mjs";

const engine=process.env.PLAYWRIGHT_ENGINE==="webkit"?webkit:chromium;
const fixture=await createBrowserFixture({prefix:"service-generation-evidence-",allowPaid:"0"});
try{
  const {createDashboardServer}=await import("../src/dashboard/server.ts");
  const origin=await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine);
  const context=await fixture.newContext(origin,{reducedMotion:"reduce"});
  const page=await context.newPage();
  const errors=[],reads=[];
  page.on("pageerror",error=>errors.push(error.message));
  const now=Date.now();
  const proposal={revision:3,currency:"AUD",recipient:"accepted@example.com",seller:{name:"Fixture seller",abn:"51824753556"},
    scope:"Clean the supplied CSV",inputs:"Approved CSV",exclusions:"No enrichment",turnaroundHours:48,
    deliveryBy:"2027-06-30",acceptance:"Accept exact cleaned CSV"};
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
        deadline:{deliveryBy:"2027-06-30",turnaroundHours:48,startsAfter:"confirmed_payment_and_approved_input"},
        limits:{currency:"AUD",acceptedPriceCents:4900,maxDeliverables:1,maxInputBytes:65536,
          maxOutputBytes:262144,proposalCapacityRevision:4,proposalMinutes:60,providerSpendReservedCents:0},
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
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),theme);
    const panel=page.locator("#commercial details").filter({hasText:"Services and orders"}).first();
    const open=async text=>panel.locator("summary").filter({hasText:text}).first().press("Enter");
    await open("Services and orders");
    await open("Orders · 1");
    await open("CSV cleanup");
    await open("Buyer journey evidence");
    await page.evaluate(()=>{
      const existing=document.querySelector("style[nonce]");
      const style=document.createElement("style");style.nonce=existing?.nonce??"";
      style.textContent=".service-generation-evidence{font-size:200%!important}";document.head.append(style);
    });
    await panel.getByText(/Service Job · SJA{24} · Under review/).waitFor();
    await panel.getByText(/Objective · csv-cleanup · Trim edges, remove empty rows and duplicate rows\./).waitFor();
    await panel.getByText(/Accepted contract SHA-256 · c{64}/).waitFor();
    await panel.getByText(/Accepted input SHA-256 · a{64}/).waitFor();
    await panel.getByText(/Required output · service-delivery-v1 · filename, mime, content · verifyService/).waitFor();
    await panel.getByText(/Accepted deadline · Delivery by 2027-06-30 \(UTC\) · within 48 hours after confirmed payment and approved input/).waitFor();
    await panel.getByText(/Saved limits · AUD 49\.00 · one deliverable · input ≤ 65536 bytes · output ≤ 262144 bytes · provider spend reserved 0/).waitFor();
    await panel.getByText(/Approved local handler · csv-cleanup · catalogue catalogue-revision-fixture/).waitFor();
    await panel.getByText(/Attempt 2 · generation-attempt-fixture · Under review · version 2 · approved service unavailable · service decision 5 · commercial revision 8 · local execution; provider dispatch none/).waitFor();
    const reasonNote=panel.locator(".service-generation-evidence").filter({
      hasText:/validation\/hold reason: Use unique headers and consistent column counts\./});
    await reasonNote.first().waitFor();
    assert.equal(await reasonNote.count(),1);
    assert(await panel.locator(".service-generation-evidence").evaluateAll(items=>items.every(item=>item.scrollWidth<=item.clientWidth)));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(reads,[]);
    console.log(engine.name(),theme,width,"service generation evidence passed");
  }
  assert.deepEqual(errors,[]);
}finally{await fixture.dispose();}
