import assert from "node:assert/strict";
import {chromium,webkit} from "playwright";
import {createBrowserFixture} from "./verification-fixture.mjs";

const fixture=await createBrowserFixture({prefix:"service-browser-",allowPaid:"0"});
try{
  const {createDashboardServer}=await import("../src/dashboard/server.ts");
  const {allServices:services}=await import("../src/commerce/service-catalog.ts");
  const origin=await fixture.listen(createDashboardServer());
  const engine=process.env.PLAYWRIGHT_ENGINE==="webkit"?webkit:chromium;
  await fixture.launchBrowser(engine);
  const context=await fixture.newContext(origin,{reducedMotion:"reduce"});
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  page.setDefaultNavigationTimeout(20000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const serviceId="csv-cleanup";
  const reference="INVOICE-184";
  const settlementDate=new Date().toISOString().slice(0,10);
  const request={serviceId,organization:"Fixture",experimentId:1,leadId:"buyer",replyId:"reply",reply:"I accept csv-cleanup AUD $49.00"};
  const order={...request,reference,priceCents:4900,gstCents:0,costCents:null,paid:false,ready:false,review:false,reversed:false,issuedAt:Date.now()};
  await page.goto(origin+"/settings#commercial");
  const livePanel=page.locator("#commercial details").filter({hasText:"Services and orders"}).first();
  await livePanel.locator("summary").first().press("Enter");
  await livePanel.getByText("Approved services · 0").click();
  await livePanel.getByRole("checkbox",{name:"CSV cleanup"}).check();
  await livePanel.getByRole("checkbox",{name:"I approve these services"}).check();
  await livePanel.getByRole("button",{name:"Save services"}).click();
  await livePanel.getByText("Approved services · 1").waitFor();
  console.log(engine.name(),"real isolated catalogue update passed");
  // Use real isolated assignments and the Sales API. Simulate draft/reply
  // visibility only, without creating mail credentials or sending a message.
  const sales=await import("../src/sales.ts");
  const {withSales}=await import("../src/sales-store.ts");
  const lead=sales.addSalesLead({organization:"CSV buyer",sourceUrl:"https://example.invalid",evidence:"Requested CSV cleanup"}).lead;
  sales.qualifySalesLead(lead.id,"buyer@example.invalid","Requested an offer");
  await page.goto(origin+"/jobs/sales?lead="+lead.id);
  const prospect=page.locator("#sales-"+lead.id);
  await prospect.getByText(/match this enquiry/).waitFor();
  assert.equal(await page.locator("#sales-demand").getByText(/supplier|audit|299/i).count(),0);
  withSales(db=>{
    const trial=db.prepare(`INSERT INTO demand_experiments
      (automatic,parentId,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId)
      SELECT 1,id,hypothesis,market,channel,startedAt,timeLimitMinutes,? FROM demand_experiments WHERE serviceId='service-template'`).run(serviceId);
    db.prepare("INSERT INTO demand_parallel_leads(leadId,experimentId) VALUES(?,?)").run(lead.id,trial.lastInsertRowid);
  });
  assert.equal(sales.salesLead(lead.id).serviceId,serviceId);
  await page.reload();
  await prospect.getByRole("button",{name:"Prepare service offer"}).waitFor();
  assert.equal(await prospect.getByText("Prepare standard offer").count(),0);
  const {demandStore}=await import("../src/sales-demand.ts");
  withSales(db=>demandStore(db).close("Fixture complete"));
  await page.reload();
  const demand=page.locator("#sales-demand");
  await demand.getByLabel("Hypothesis").fill("Test digital services with more specific inbound requests");
  assert.equal(await demand.locator("[name=offerVersion]").count(),0);
  await demand.getByRole("checkbox",{name:/approve this 14-day test/}).check();
  await demand.getByRole("button",{name:"Approve changed test"}).click();
  await demand.getByText(/Test digital services with more specific inbound requests/).waitFor().catch(async error=>{
    console.error(await page.locator("#sales-status").textContent(),await demand.innerText(),errors);
    throw error;
  });
  assert.equal(sales.salesDemandHistory()[0].serviceId,"service-template");
  await page.route("**/api/sales?*",async route=>{
    const json=await (await route.fetch()).json();
    json.mailbox.connected=true;
    const buyer=json.leads.find(row=>row.id===lead.id);
    buyer.messages=[{id:"draft",subject:"CSV",body:request.reply,state:"draft"}];
    buyer.replies=[{id:"reply",text:request.reply,receivedAt:Date.now()}];
    await route.fulfill({json});
  });
  for (const theme of ["light","dark"]){
    await page.evaluate(value=>window.archipelagoTheme.setPreference(value),theme);
    await page.reload();
    await prospect.getByRole("button",{name:"Approve and send email"}).waitFor();
    assert.equal(await prospect.locator("[name=qualifiedQuote],[name=currency],.sales-invoice").count(),0);
    assert.equal(await prospect.getByRole("link",{name:"Services and orders"}).getAttribute("href"),"/settings#commercial");
  }
  await page.unroute("**/api/sales?*");
  console.log(engine.name(),"Sales service enquiry, assignment, acceptance controls and restart passed");
  const calls=[];
  let state;
  // Keep intentionally fabricated financial states inside browser responses only.
  await page.route("**/commercial-operation/services",async route=>{
    const cmd=route.request().postDataJSON();
    if(cmd)calls.push(cmd);
    switch(cmd?.action){
      case "select":state.ids=cmd.ids;state.version++;state.requests=[request];break;
      case "issue":state.requests=[];state.orders=[{...order}];break;
      case "confirm":state.orders[0].paid=state.orders[0].ready=true;state.orders[0].transmittedAt=Date.now();break;
      case "cost":state.orders[0].costCents=cmd.cents;break;
      case "cost-component":{
        const components=state.orders[0].costComponents??={acquisitionCents:0,feeCents:0,
          acquisitionRecorded:false,feeRecorded:false,entries:[]};
        components[cmd.category+"Cents"]+=cmd.cents;
        components[cmd.category+"Recorded"]=true;
        components.entries.push({...cmd});
        break;
      }
      case "owner-labor":state.orders[0].ownerLabor=[{...cmd,costCents:cmd.minutes*cmd.hourlyCents/60}];break;
      case "accept":state.orders[0].accepted=true;break;
      case "reverse":state.orders[0].reversed=true;break;
    }
    const result=["issue","invoice"].includes(cmd?.action)?
      {invoice:"Invoice "+reference,url:"https://example.invalid/private",token:reference+".fixture",reference}:{};
    await route.fulfill({json:{...state,...result}});
  });
  await page.route("**/commercial-operation/service-file",route=>route.fulfill({
    headers:{"Content-Disposition":'attachment; filename="cleaned.csv"'},contentType:"text/csv",body:"Name\nTest\n"}));
  for(const theme of ["light","dark"])for(const width of [320,390,768,1024,1440]){
    state={services,ids:[],version:0,catalogue:"fixture",deliveryConfigured:true,proposals:{capacity:[],drafts:[],exceptions:[]},orders:[],requests:[],ranks:[{serviceId,score:1,reason:"Fixture comparison"}]};
    calls.length=0;
    await page.setViewportSize({width,height:width===320?600:900});
    await page.goto(origin+"/settings?theme="+theme+"&width="+width+"#commercial");
    await page.evaluate(value=>window.archipelagoTheme.setPreference(value),theme);
    const panel=page.locator("#commercial details").filter({hasText:"Services and orders"}).first();
    const open=async text=>{
      const summary=panel.locator("summary").filter({hasText:text}).first();
      await summary.waitFor();
      await summary.press("Enter");
    };
    const check=async text=>panel.getByRole("checkbox",{name:text}).check();
    const click=async text=>panel.getByRole("button",{name:text,exact:true}).click();
    const fill=async(label,text,options)=>panel.getByLabel(label,options).fill(text);
    const fits=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await open("Services and orders");
    await open("Approved services");
    await check("CSV cleanup");
    assert(await panel.getByRole("button",{name:"Save services"}).isDisabled());
    await check("I approve these services");
    await fits();
    await click("Save services");
    await open("Buyer requests · 1");
    assert.deepEqual(calls[0].ids,[serviceId]);
    await open("Fixture · CSV");
    await fill("Approved source text","Name\nTest");
    await check("I verified acceptance");
    await click("Issue invoice");
    await panel.getByLabel("Buyer delivery link").waitFor();
    await fits();
    await open("Orders · 1");
    await open("Awaiting payment");
    await open("Confirm settlement");
    await fill("Bank statement ID","bank-184");
    await fill("Amount received","49.00");
    await fill("Settlement date",settlementDate);
    await check("I matched this deposit");
    await fits();
    await click("Confirm deposit");
    await panel.getByText("Saved.",{exact:true}).waitFor();
    await open("Orders · 1");
    await open("Transmitted");
    await open("Record delivery cash cost");
    await fill("Delivery cash cost (AUD)","1.25");
    await fill("Delivery cost evidence reference","receipt");
    await check("I verified the direct delivery cash cost only. Acquisition, payment fees and Owner labor are recorded separately.");
    await click("Save delivery cost");
    await panel.getByText("Saved.",{exact:true}).waitFor();
    assert.equal(calls.at(-1).cents,125);
    await open("Orders · 1");
    await open("Transmitted");
    await open("Record acquisition cost");
    await fill("Acquisition cost (AUD)","0.00");
    await fill("acquisition evidence source ID","acquisition-184");
    await fill("acquisition evidence","No acquisition cost in the fixture ledger",{exact:true});
    await check("I checked the source and exact acquisition amount. Enter 0 only when the source confirms no cost.");
    await click("Save acquisition evidence");
    await panel.getByText("Saved.",{exact:true}).waitFor();
    await open("Orders · 1");
    await open("Transmitted");
    await open("Record payment fee");
    await fill("Payment fee (AUD)","0.00");
    await fill("fee evidence source ID","fee-184");
    await fill("fee evidence","No processor fee in the fixture ledger",{exact:true});
    await check("I checked the source and exact fee amount. Enter 0 only when the source confirms no cost.");
    await click("Save fee evidence");
    await panel.getByText("Saved.",{exact:true}).waitFor();
    await open("Orders · 1");
    await open("Transmitted");
    await open("Record Owner labor");
    await fill("Owner labor minutes","30");
    await fill("Owner labor rate (AUD per hour)","60.00");
    await fill("Owner labor evidence source ID","owner-time-184");
    await fill("Owner labor evidence","Fixture delivery required 30 minutes of Owner time",{exact:true});
    await check("I recorded actual Owner time and its agreed rate. Enter 0 for both only when no Owner time was used.");
    await click("Save Owner labor");
    await panel.getByText("Saved.",{exact:true}).waitFor();
    await open("Orders · 1");
    await open("Transmitted");
    await open("Confirm acceptance");
    await fill("Buyer confirmation reference","Buyer email #184");
    await check("The buyer confirmed");
    await click("Record acceptance");
    await panel.getByText("Saved.",{exact:true}).waitFor();
    assert.equal(calls.at(-1).evidence,"Buyer email #184");
    assert.equal(calls.at(-1).approved,true);
    await open("Orders · 1");
    await open("Accepted");
    await click("View invoice");
    const downloading=page.waitForEvent("download");
    await click("Download private copy");
    assert.equal((await downloading).suggestedFilename(),"cleaned.csv");
    await open("Orders · 1");
    await open("Accepted");
    await open("Record reversal");
    await fill("Reason for reversal","Bank correction");
    await check("I verified the reversal");
    await click("Record reversal");
    await panel.getByText("Saved.",{exact:true}).waitFor();
    await open("Orders · 1");
    await open("Reversed");
    await fits();
    assert.deepEqual(calls.map(c=>c.action),["select","issue","confirm","cost","cost-component","cost-component","owner-labor","accept","invoice","reverse"]);
    if(width===1440 || width===390){
      state.orders[0].reversed=false;
      state.orders[0].checkout={provider:"stripe",mode:"live",state:"settled",paymentId:"pi_fixture",
        binding:{seller:{abn:"51824753556"}}};
      await page.reload();
      await open("Services and orders");
      await open("Orders · 1");
      await open("Accepted");
      await open("Match existing bank evidence");
      await fill("Existing bank statement ID","WESTPAC-MATCH");
      await check("I verified the bank entry");
      await click("Match bank evidence");
      await panel.getByText("Saved.",{exact:true}).waitFor();
      assert.equal(calls.at(-1).paymentId,"pi_fixture");
      assert.equal(calls.at(-1).statementId,"WESTPAC-MATCH");
    }
    console.log(engine.name(),theme,width,"passed");
  }
  assert.deepEqual(errors,[]);
}finally{await fixture.dispose();}
