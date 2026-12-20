import assert from "node:assert/strict";
import {chromium,webkit} from "playwright";
import {createBrowserFixture} from "./verification-fixture.mjs";

const engine=process.env.PLAYWRIGHT_ENGINE==="webkit"?webkit:chromium;
const fixture=await createBrowserFixture({prefix:"commercial-proof-",allowPaid:"0"});
try{
  const {createDashboardServer}=await import("../src/dashboard/server.ts");
  const origin=await fixture.listen(createDashboardServer());
  await fixture.launchBrowser(engine);
  const context=await fixture.newContext(origin,{reducedMotion:"reduce"});
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const at=Date.parse("2026-12-18T12:34:56.789Z");
  const scopes=["alpha","beta"].map(businessId=>({businessId,trialId:1,source:"source",deadline:at+86400000}));
  const scenario={settledCents:0,gapCents:10000,requiredOrders:2,ceilingCents:null,scenarioOrders:null,
    shortfallCents:null,limitingFactor:"unknown",unconditionalFutureCents:0,missing:["reach"],nextTest:"Check reach",
    assumptions:[],evidence:{priceUsdCents:null,conversion:null,reachableBuyers:{value:4,source:"register",observedAt:at},deliverySlots:null,settlementDelayMs:null}};
  const cohorts=scopes.map(planningScope=>({...planningScope,planningScope,scenario}));
  let reject=true,posts=0,detailReads=0,last,paged=false,failNext=false,failDetails=0,detailFailures=0,listFailures=0,
    holdPost=null,holdDetail=null,holdList=null;
  const delayPost=()=>{let release;const promise=new Promise(resolve=>{release=resolve;});holdPost=promise;return ()=>{holdPost=null;release();};};
  await page.route("**/api/commercial-proof/**",async route=>{
    const req=route.request(),url=new URL(req.url());
    let body;
    if(req.method()==="POST"){
      posts++;last=req.postDataJSON();
      if(holdPost)await holdPost;
      if(reject){await route.fulfill({status:400,json:{error:"Rejected fixture"}});return;}
      body={saved:true};
    }else if(url.pathname.endsWith("/offer")){
      if(!url.searchParams.has("experimentId"))body={items:[{experimentId:1}],total:1};
      else body={experimentId:1,observationId:"obs",observedAt:at,buyer:"Buyer",source:"source",
        reviewEvidence:{observedAt:at,buyerProblem:"Problem",urgency:"Soon",workaround:"Manual",
          price:{currency:"USD",amountMinor:100,source:"https://example.org/price"},
          cost:{cashMinor:1,labourMinutes:1,hourlyMinor:1,source:"https://example.org/cost"},
          payment:{terms:"Bank",source:"https://example.org/payment"}}};
    }else if(url.searchParams.get("detail")==="1"){
      detailReads++;
      if(holdDetail)await holdDetail;
      if(failDetails>0){failDetails--;await route.fulfill({status:503,json:{error:"Detail failure "+(++detailFailures)}});return;}
      body={availability:"available",cohort:cohorts.find(c=>c.businessId===url.searchParams.get("businessId"))};
    }else if(holdList && url.pathname.endsWith("/feasibility")){
      // Capture an older snapshot before allowing the response to complete.
      body={availability:"available",deadline:at,targetCents:999,total:2,
        cohorts:cohorts.map(({businessId,trialId,source,planningScope})=>({businessId,trialId,source,planningScope}))};
      await holdList;
    }else if(failNext && url.pathname.endsWith("/feasibility")){
      failNext=false;
      await route.fulfill({status:503,json:{error:"List failure "+(++listFailures)}});return;
    }else if(paged && url.pathname.endsWith("/feasibility")){
      const offset=Number(url.searchParams.get("offset")??0);
      body={availability:"available",deadline:scopes[0].deadline,targetCents:10000,total:42,
        cohorts:Array.from({length:Math.min(20,42-offset)},(_,i)=>({businessId:"page-"+(offset+i),trialId:1,source:"source"}))};
    }else{
      body={availability:"available",deadline:scopes[0].deadline,targetCents:10000,total:2,
        cohorts:cohorts.map(({businessId,trialId,source,planningScope})=>({businessId,trialId,source,planningScope}))};
    }
    await route.fulfill({json:body});
  });
  await page.route("**/commercial-proof-fixture",route=>route.fulfill({contentType:"text/html",body:`<!doctype html>
    <html><head><script src="/workspace-theme.js"></script>
    <link rel="stylesheet" href="/workspace-theme.css"><link rel="stylesheet" href="/workspace.css">
    <link rel="stylesheet" href="/workspace-library.css"><link rel="stylesheet" href="/cloud.css">
    <link rel="stylesheet" href="/cloud-work.css"></head><body></body></html>`}));
  await page.goto(origin+"/commercial-proof-fixture");
  await page.evaluate(async()=>{
    const {commercialProofPanels}=await import("/commercial-proof.js");
    const {offerValidationPanel}=await import("/offer-validation.js");
    const root=document.createElement("main");root.append(...commercialProofPanels(),offerValidationPanel(null));
    document.body.replaceChildren(root);
  });
  for(const theme of ["dark","light"])for(const width of [1440,390]){
    await page.setViewportSize({width,height:850});
    await page.evaluate(t=>window.archipelagoTheme.setPreference(t),theme);
    const feasibility=page.locator("details").filter({has:page.locator("summary", {hasText:"Revenue feasibility"})}).first();
    if(!await feasibility.evaluate(e=>e.open))await feasibility.locator("summary").first().click();
    const alpha=page.locator("summary").filter({hasText:/^alpha ·/}).locator("..");
    const beta=page.locator("summary").filter({hasText:/^beta ·/}).locator("..");
    assert.equal(await page.locator("form").count(),0);
    await alpha.locator("summary").click();
    await alpha.getByText("Record planning evidence",{exact:true}).waitFor();
    assert.equal(await page.locator("form").count(),0);
    await beta.locator("summary").click();
    await beta.getByText("Record planning evidence",{exact:true}).waitFor();
    const planning=alpha.locator("details").filter({has:page.locator("summary",{hasText:"Record planning evidence"})});
    await planning.locator("summary").click();
    const form=planning.locator("form"),check=form.locator('[type="checkbox"]');
    await check.check();
    const reference=form.getByLabel("Evidence reference").first();
    await reference.fill("edited register");
    assert.equal(await check.isChecked(),false);
    await check.check();
    const releasePlanning=delayPost();
    await form.getByRole("button",{name:"Record planning evidence"}).click();
    await page.waitForFunction(()=>document.querySelector("form input")?.disabled);
    assert.equal(await reference.isDisabled(),true);
    assert.equal(await check.isDisabled(),true);
    releasePlanning();
    await form.getByText("Rejected fixture").waitFor();
    assert.equal(await reference.inputValue(),"edited register");
    assert.equal(await check.isChecked(),false);
    reject=false;
    await check.check();
    await form.getByRole("button",{name:"Record planning evidence"}).click();
    await alpha.getByText(/Evidence recorded/).waitFor();
    assert.equal(last.evidence.reachableBuyers.observedAt,at);
    assert.equal(await beta.evaluate(e=>e.open),true);
    await page.waitForFunction(()=>document.activeElement?.textContent?.startsWith("alpha ·"));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await feasibility.locator("summary").first().click();
    await page.reload();
    await page.evaluate(async()=>{
      const {commercialProofPanels}=await import("/commercial-proof.js");
      const {offerValidationPanel}=await import("/offer-validation.js");
      const root=document.createElement("main");root.append(...commercialProofPanels(),offerValidationPanel(null));
      document.body.replaceChildren(root);
    });
    reject=true;
  }
  await page.getByText("Offer validation",{exact:true}).click();
  await page.getByText("Current observations",{exact:true}).click();
  await page.getByText("Experiment 1 · Review sourced evidence",{exact:true}).click();
  const offer=page.locator("form");
  const confirm=offer.locator('[type="checkbox"]');
  await confirm.check();
  await offer.getByLabel("Buyer problem").fill("Updated problem");
  assert.equal(await confirm.isChecked(),false);
  await confirm.check();
  const releaseOffer=delayPost();
  await offer.getByRole("button",{name:"Record evidence"}).click();
  await page.waitForFunction(()=>document.querySelector("form input")?.disabled);
  assert.equal(await offer.getByLabel("Buyer problem").isDisabled(),true);
  assert.equal(await offer.locator("select").isDisabled(),true);
  releaseOffer();
  await page.getByText("Rejected fixture",{exact:true}).waitFor();
  assert.equal(await offer.getByLabel("Buyer problem").inputValue(),"Updated problem");
  assert.equal(await confirm.isChecked(),false);
  reject=false;
  await confirm.check();
  await offer.getByRole("button",{name:"Record evidence"}).click();
  await page.getByText(/Evidence recorded. The next offer review/).waitFor();
  assert.equal(last.evidence.observedAt,at);
  paged=true;failNext=true;
  await page.reload();
  await page.evaluate(async()=>{
    const {commercialProofPanels}=await import("/commercial-proof.js");
    const root=document.createElement("main");root.append(...commercialProofPanels());document.body.replaceChildren(root);
  });
  const panel=page.locator("details").filter({has:page.locator("summary",{hasText:"Revenue feasibility"})}).first();
  await panel.locator("summary").first().click();
  const retry=panel.getByRole("button",{name:"Try again"});
  await retry.waitFor();await retry.focus();failNext=true;await page.keyboard.press("Enter");
  await panel.getByText("List failure 2",{exact:true}).waitFor();
  assert.equal(await retry.evaluate(e=>e===document.activeElement),true);
  await page.keyboard.press("Enter");
  await panel.getByText("1–20 of 42").waitFor();
  assert.equal(await panel.getByRole("button",{name:"Refresh"}).evaluate(e=>e===document.activeElement),true);
  const next=panel.getByRole("button",{name:"Next"}),previous=panel.getByRole("button",{name:"Previous"}),
    refresh=panel.getByRole("button",{name:"Refresh"});
  await next.focus();await page.keyboard.press("Enter");
  await panel.getByText("21–40 of 42").waitFor();
  assert.equal(await next.evaluate(e=>e===document.activeElement),true);
  await page.keyboard.press("Enter");
  await panel.getByText("41–42 of 42").waitFor();
  assert.equal(await next.isDisabled(),true);
  assert.equal(await previous.evaluate(e=>e===document.activeElement),true);
  await page.keyboard.press("Enter");
  await panel.getByText("21–40 of 42").waitFor();
  assert.equal(await previous.evaluate(e=>e===document.activeElement),true);
  await refresh.focus();
  await Promise.all([
    page.waitForResponse(r=>r.url().includes("/api/commercial-proof/feasibility?offset=20")),
    page.keyboard.press("Space")
  ]);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await panel.getByText("21–40 of 42").waitFor();
  assert.equal(await refresh.evaluate(e=>e===document.activeElement),true);
  // Detail retries retain keyboard focus through repeated errors and restore it to the summary on success.
  paged=false;
  await page.reload();
  await page.evaluate(async()=>{
    const {commercialProofPanels}=await import("/commercial-proof.js");
    const root=document.createElement("main");root.append(...commercialProofPanels());document.body.replaceChildren(root);
  });
  const feasibility=page.locator("details").filter({has:page.locator("summary",{hasText:"Revenue feasibility"})}).first();
  await feasibility.locator("summary").first().click();
  const alpha=page.locator("summary").filter({hasText:/^alpha ·/}).locator("..");
  await alpha.waitFor();failDetails=2;
  await alpha.locator("summary").click();
  const detailRetry=alpha.getByRole("button",{name:"Try again"});
  await detailRetry.waitFor();await detailRetry.focus();await page.keyboard.press("Enter");
  await alpha.getByText("Detail failure 2",{exact:true}).waitFor();
  assert.equal(await detailRetry.evaluate(e=>e===document.activeElement),true);
  await page.keyboard.press("Enter");
  await alpha.getByText("Record planning evidence",{exact:true}).waitFor();
  assert.equal(await alpha.locator("summary").first().evaluate(e=>e===document.activeElement),true);
  const planning=alpha.locator("details").filter({has:page.locator("summary",{hasText:"Record planning evidence"})});
  await planning.locator("summary").click();
  reject=false;failDetails=1;
  const form=planning.locator("form");
  await form.getByRole("checkbox").check();
  await form.getByRole("button",{name:"Record planning evidence"}).click();
  await detailRetry.waitFor();
  cohorts[0]={...cohorts[0],scenario:{...scenario,ceilingCents:12345}};
  await detailRetry.focus();await page.keyboard.press("Enter");
  await alpha.getByText(/Evidence recorded. This cohort has been refreshed/).waitFor();
  assert.match(await alpha.locator("summary").first().textContent(),/Scenario US\$123\.45/);
  assert.equal(await alpha.locator("summary").first().evaluate(e=>e===document.activeElement),true);
  // A delayed list response must preserve edits and an in-flight rejected save.
  let releaseList;
  holdList=new Promise(resolve=>{releaseList=resolve;});
  const listRefresh=feasibility.getByRole("button",{name:"Refresh"});
  await Promise.all([page.waitForRequest(r=>r.url().includes("/feasibility?offset=0")),listRefresh.click()]);
  const planningRace=alpha.locator("details").filter({has:page.locator("summary",{hasText:"Record planning evidence"})});
  await planningRace.locator("summary").click();
  const raceForm=planningRace.locator("form"),raceRef=raceForm.getByLabel("Evidence reference").first();
  await raceRef.fill("Keep this edited reference");
  await raceForm.getByRole("checkbox").check();
  reject=true;
  const releaseRacePost=delayPost();
  await Promise.all([page.waitForRequest(r=>r.method()==="POST" && r.url().endsWith("/feasibility")),
    raceForm.getByRole("button",{name:"Record planning evidence"}).click()]);
  holdList=null;releaseList();
  await feasibility.getByText(/The current view was kept/).waitFor();
  assert.equal(await raceForm.getByRole("checkbox").isDisabled(),true);
  releaseRacePost();
  await raceForm.getByText("Rejected fixture").waitFor();
  assert.equal(await raceRef.inputValue(),"Keep this edited reference");
  assert.equal(await raceForm.getByRole("checkbox").isChecked(),false);
  assert.equal(await feasibility.getByText(/Target · US\$100\.00/).count(),1);
  assert.equal(await feasibility.getByText(/Target · US\$9\.99/).count(),0);
  // Closing the form permits an intentional refresh.
  await planningRace.locator("summary").click();
  await Promise.all([page.waitForResponse(r=>r.url().includes("/feasibility?offset=0")),listRefresh.click()]);
  await feasibility.getByText("1–2 of 2").waitFor();
  // A scoped save completed after a list request must survive its stale response.
  holdList=new Promise(resolve=>{releaseList=resolve;});
  await Promise.all([page.waitForRequest(r=>r.url().includes("/feasibility?offset=0")),listRefresh.click()]);
  await alpha.locator("summary").first().click();
  await alpha.getByText("Record planning evidence",{exact:true}).waitFor();
  await planningRace.locator("summary").click();
  await raceForm.getByRole("checkbox").check();
  cohorts[0]={...cohorts[0],scenario:{...scenario,ceilingCents:67890}};
  reject=false;
  await raceForm.getByRole("button",{name:"Record planning evidence"}).click();
  await alpha.getByText(/Evidence recorded. This cohort has been refreshed/).waitFor();
  await alpha.locator("summary").first().focus();
  holdList=null;releaseList();
  await feasibility.getByText(/The current view was kept/).waitFor();
  assert.match(await alpha.locator("summary").first().textContent(),/Scenario US\$678\.90/);
  assert.equal(await alpha.locator("summary").first().evaluate(e=>e===document.activeElement),true);
  assert.equal(await feasibility.getByText(/Target · US\$100\.00/).count(),1);
  // Moving focus into the content alone also protects it from a delayed refresh.
  holdList=new Promise(resolve=>{releaseList=resolve;});
  await Promise.all([page.waitForRequest(r=>r.url().includes("/feasibility?offset=0")),listRefresh.click()]);
  await alpha.locator("summary").first().focus();
  holdList=null;releaseList();
  await feasibility.getByText(/The current view was kept/).waitFor();
  assert.equal(await alpha.locator("summary").first().evaluate(e=>e===document.activeElement),true);
  // A retry must leave focus alone if the user moves elsewhere while the read is pending.
  const beta=page.locator("summary").filter({hasText:/^beta ·/}).locator("..");
  failDetails=1;
  await beta.locator("summary").first().click();
  const betaRetry=beta.getByRole("button",{name:"Try again"});
  await betaRetry.waitFor();
  let releaseDetail;
  holdDetail=new Promise(resolve=>{releaseDetail=resolve;});
  await betaRetry.focus();
  await Promise.all([page.waitForRequest(r=>r.url().includes("businessId=beta") && r.url().includes("detail=1")),
    page.keyboard.press("Enter")]);
  await alpha.locator("summary").first().focus();
  holdDetail=null;releaseDetail();
  await beta.getByText("Record planning evidence",{exact:true}).waitFor();
  assert.equal(await alpha.locator("summary").first().evaluate(e=>e===document.activeElement),true);
  assert.ok(posts>=10 && detailReads>=8);
  assert.deepEqual(errors,[]);
  await context.close();
  console.log(engine.name()+": commercial proof checks passed");
}finally{await fixture.dispose();}
