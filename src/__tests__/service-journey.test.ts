import {confirmFixtureReadiness} from "./fixtures/commercial-readiness-fixture.js";
import { it,expect,vi } from "vitest";
import { type Server } from "node:http";
import { fork,type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfiguredAgent,setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { ownerProgress,recordOwnerReceipt } from "../commerce/owner-progress.js";
import { serviceOrders } from "../commerce/service-orders.js";
import { serviceTrialFacts } from "../commerce/commercial-evidence.js";
import { recordServiceLabor, serviceCostComponents } from "../commerce/service-mandate.js";
import { withFinance,withFinanceDatabase } from "../manual-finance.js";
import { createDashboardServer } from "../dashboard/server.js";
import { commercialTick } from "../dashboard/commercial-operation.js";
import { createDeliveryServer,runningDeliveryOrigin,startDeliveryServer } from "../dashboard/service-delivery.js";
import * as sales from "../sales.js";
import {withSales} from "../sales-store.js";
import {decideCommunication} from "../commerce/communication-mandate.js";
import {decideCommunicationChannel} from "../commerce/communication-channel.js";
import {recordScopedInbound,runScopedInbound,scopedInboundReviews} from "../commerce/scoped-inbound.js";
import {withSalesLock} from "../dispatch-lock.js";
import * as business from "../integrations/business-sales.js";
import {communicationEffects} from "../commerce/communication-effects.js";
import {copySchema} from "../commerce/business-copies.js";
import {recordProposalCapacity} from "../commerce/service-proposals.js";
import * as mail from "../sales-mail.js";
import { chromium, type Browser, type Page } from "playwright";

// Keep real HTTP handlers, SQLite records and commercialTick, but never start
// provider workers, background timers or real mail polling in this fixture.
vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
async function listen(server:Server){
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();
  if(!address||typeof address==="string")throw Error("Missing listener");
  return address.port;
}
async function stop(server:Server){
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
}
async function startDetachedDashboard(home:string,buyer:string){
  const probe=(await import("node:http")).createServer();
  const deliveryPort=await listen(probe);
  await stop(probe);
  const child=fork(fileURLToPath(new URL("../dashboard/server.ts",import.meta.url)),[],{
    execArgv:["--import","tsx"],silent:true,
    env:{...process.env,ARCHIPELAGO_HOME:home,ARCHIPELAGO_DELIVERY_ORIGIN:buyer,
      ARCHIPELAGO_DELIVERY_PORT:String(deliveryPort),ARCHIPELAGO_PORTFOLIO_ORIGIN:"",ARCHIPELAGO_OPEN_BROWSER:"0",
      ARCHIPELAGO_ALLOW_PAID:"0",PORT:"0"}
  });
  // A silent fork exposes stdout and stderr as pipes. Drain stderr as well as
  // stdout so a noisy runtime cannot block the real dashboard process.
  child.stderr?.resume();
  const owner=await new Promise<string>((resolve,reject)=>{
    let output="";
    const timeout=setTimeout(()=>reject(new Error("Second dashboard did not become ready.")),15000);
    child.stdout?.on("data",chunk=>{
      output+=chunk.toString();
      const match=/Mako dashboard ready at (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if(match){clearTimeout(timeout);resolve(match[1]);}
    });
    child.once("error",error=>{clearTimeout(timeout);reject(error);});
    child.once("exit",code=>{clearTimeout(timeout);reject(new Error("Second dashboard exited before ready: "+code));});
  });
  return {child,owner,deliveryOrigin:"http://127.0.0.1:"+deliveryPort};
}
async function stopChild(child:ChildProcess){
  if(child.exitCode!==null)return;
  await new Promise<void>(resolve=>{child.once("exit",()=>resolve());child.kill("SIGTERM");});
}

it("runs an authorised service through the dashboard and isolated buyer download listener",async()=>{
  const home=mkdtempSync(join(tmpdir(),"service-journey-"));
  const buyer="https://buyer.example.invalid";
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN",buyer);
  const server=createDashboardServer();
  let browser:Browser|undefined;
  let buyerPage:Page|undefined;
  let ownerPage:Page|undefined;
  let buyerUpstream="";
  let secondProcess:ChildProcess|undefined;
  let secondHome="";
  let restarted:Server|undefined;
  try{
    const gateway=startDeliveryServer(server,0);
    if(!gateway)throw Error("No delivery listener");
    const owner="http://127.0.0.1:"+await listen(server);
    const url=owner+"/api/commercial-operation";
    const services=url+"/services";
    await expect.poll(()=>runningDeliveryOrigin()).toBe(buyer);
    const address=gateway.address();
    if(!address || typeof address==="string")throw Error("No delivery address");
    const isolated="http://127.0.0.1:"+address.port;
    const post=(endpoint:string,body:object,origin=owner)=>fetch(endpoint,{
      method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify(body)
    });
    const read=async(endpoint=services)=>(await fetch(endpoint)).json();
    const action=async(body:object)=>{
      const result=await post(services,body);
      expect(result.status).toBe(200);
      return result.json();
    };
    expect((await fetch(isolated+"/api/commercial-operation/services")).status).toBe(404);
    expect((await fetch(isolated+"/download")).status).toBe(200);
    expect((await post(services,{action:"select"},buyer)).status).toBe(403);
    const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review sales.",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>{
      f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
      f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
      f.saveBudget({seedCents:10_000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    });
    const state=await read();
    expect(state.error).toBeUndefined();
    expect(state.deliveryConfigured).toBe(true);
    expect(state.ids).toEqual([]);
    const serviceId="csv-cleanup";
    const selection={action:"select",version:state.version,catalogue:state.catalogue,ids:[serviceId,"sitemap"],confirmed:true};
    expect((await action(selection)).ids).toContain(serviceId);
    expect((await post(services,selection)).status).toBe(409);
    for(const id of [serviceId,"sitemap"]){
      recordProposalCapacity({serviceId:id,minutes:30,hourlyCents:6000,otherCents:100,
        availableMinutes:600,turnaroundHours:48,validUntil:Date.now()+30*86400000,
        evidence:"Measured fixture capacity",approved:true});
    }

    const account="owner@example.invalid";
    vi.spyOn(mail,"mailStatus").mockReturnValue({connected:true,email:account});
    confirmFixtureReadiness();
    const setup=await read(url);
    expect(setup.blockers).toEqual([]);
    expect(setup.channels).toEqual([]);
    const started=await post(url,{action:"start",revision:setup.revision,confirmation:setup.confirmation,confirmed:true});
    expect(started.status).toBe(200);
    const storefront=()=>fetch(isolated+"/services");
    vi.stubEnv("ARCHIPELAGO_PUBLIC_SALES_EMAIL",undefined);
    expect((await storefront()).status).toBe(404);
    vi.stubEnv("ARCHIPELAGO_PUBLIC_SALES_EMAIL","unapproved@example.invalid");
    expect((await storefront()).status).toBe(404);
    vi.stubEnv("ARCHIPELAGO_PUBLIC_SALES_EMAIL",account);
    const page=await (await storefront()).text();
    expect(page).toContain("XML sitemap");
    expect(page).toContain("mailto:"+account);
    expect(page).not.toContain("032001");
    const offer=await (await post(url,{action:"offer"})).json();
    expect(offer.html).toContain("CSV cleanup");
    expect(offer.html).toContain("XML sitemap");
    expect(offer.html).not.toContain("Supplier price audit");
    expect(offer.html).not.toContain("Subtitle conversion");
    const from="editor@example.invalid";
    sales.recordBusinessInbound(account,{id:"website",threadId:"web",from,subject:"XML sitemap enquiry",
      text:"Please send me a quote for XML sitemap. You may reply about this enquiry only.",receivedAt:Date.now()});
    const inbound=sales.salesLeads()[0];
    await commercialTick();
    expect(sales.salesLead(inbound.id).messages).toHaveLength(0);
    sales.qualifySalesLead(inbound.id,from,"Direct request to quote");
    const {lead}=sales.addSalesLead({organization:"Fixture",sourceUrl:"https://example.invalid",evidence:"Requested CSV cleanup"});
    const email="buyer@example.invalid";
    sales.qualifySalesLead(lead.id,email,"Buyer requested this offer");
    sales.recordDemandEvidence({leadId:lead.id,approved:true,kind:"conversation",evidence:"Please clean up our CSV and remove duplicate rows."});
    await commercialTick();
    const review=(await read(url)).report;
    expect(review.error).toBeUndefined();
    expect(review.parallel).toMatchObject({created:2,assigned:2,drafts:2});
    const other=sales.salesLead(inbound.id).messages[0];
    expect(other.body).toContain("I accept sitemap AUD $49.00");
    await action({...selection,version:1,ids:[serviceId]});
    expect(await (await storefront()).text()).not.toContain("XML sitemap");
    expect(()=>sales.claimSalesMail(other.id,account,true,true)).toThrow();
    const original=sales.salesLead(lead.id).messages[0];
    sales.recordSalesReply(lead.id,{id:"question",from:email,text:"Please confirm the scope",receivedAt:Date.now()});
    expect(()=>sales.claimSalesMail(original.id,account,true,true)).toThrow(/replace/i);
    const replacement=await post(owner+"/api/sales",{action:"replace-draft",id:lead.id,draftId:original.id});
    expect(replacement.status).toBe(200);
    const draft=await replacement.json();
    expect(draft).toMatchObject({replyId:"question",actions:["send"]});
    const line=draft.body.split("\n").find((s:string)=>s.startsWith("I accept csv-cleanup AUD $49.00 proposal "));
    expect(line).toBeTruthy();
    expect(draft.body).toContain(line);
    // Simulate a successful connector receipt without dispatching any message.
    sales.claimSalesMail(draft.id,account,true,true);
    sales.finishSalesMail(draft.id,{id:"sent",threadId:"fixture"});
    sales.recordSalesReply(lead.id,{id:"accepted",from:email,text:line,receivedAt:Date.now()});
    const requests=(await read()).requests;
    expect(requests).toHaveLength(1);
    const issue={action:"issue",...requests[0],input:"city,count\nPerth,2\nPerth,2\nSydney,3",approved:true,inputApproved:true};
    const hostileInputs=[
      {input:"",inputApproved:true},
      {input:"not a CSV input",inputApproved:true},
      {input:"x".repeat(65_537),inputApproved:true},
      {input:issue.input,inputApproved:false},
    ];
    for(const hostile of hostileInputs){
      const rejected=await post(services,{...issue,...hostile});
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toEqual({error:"Check the service, accepted terms, input format and payment records. Refresh before retrying."});
      expect((await read()).orders).toEqual([]);
    }
    browser=await chromium.launch({headless:true});
    const buyerContext=await browser.newContext({acceptDownloads:true});
    buyerUpstream=isolated;
    await buyerContext.route(buyer+"/**",route=>{
      const requested=new URL(route.request().url());
      void (async()=>{
        const response=await route.fetch({url:buyerUpstream+requested.pathname+requested.search});
        await route.fulfill({response});
      })();
    });
    buyerPage=await buyerContext.newPage();
    ownerPage=await buyerContext.newPage();
    await ownerPage.goto(owner+"/settings#commercial");
    for(const theme of ["light","dark"]){
      await ownerPage.evaluate(value=>(window as any).archipelagoTheme.setPreference(value),theme);
      await expect.poll(()=>ownerPage!.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
      await ownerPage.setViewportSize({width:390,height:820});
      expect(await ownerPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await ownerPage.setViewportSize({width:1440,height:900});
      const servicesDisclosure=ownerPage.locator("details").filter({has:ownerPage.locator("summary",{hasText:"Services and orders"})});
      if(!await servicesDisclosure.evaluate(node=>(node as HTMLDetailsElement).open))
        await servicesDisclosure.locator("summary").click();
      expect(await ownerPage.getByText("Services and orders",{exact:true}).count()).toBeGreaterThan(0);
    }
    await expect.poll(()=>ownerPage!.locator("details").allTextContents().then(rows=>rows.join(" | "))).toContain("Buyer requests · 1");
    await ownerPage.getByText("Buyer requests · 1",{exact:true}).click();
    await ownerPage.locator("summary").filter({hasText:/Fixture.*CSV cleanup/}).click();
    await ownerPage.getByLabel("Approved source text").fill(issue.input);
    await ownerPage.getByLabel("I verified acceptance and the buyer’s permission to use this input.").check();
    await ownerPage.getByRole("button",{name:"Issue invoice"}).click();
    await expect.poll(async()=>(await read()).orders.length).toBe(1);
    const order=await action(issue);
    const {token,reference}=order;
    expect(order.url).toBe(buyer+"/download#"+token);
    expect((await action(issue)).token).toBe(token);
    await buyerPage.goto(buyer+"/order#"+token);
    await expect.poll(()=>buyerPage!.getByRole("button",{name:"Download file"}).isDisabled()).toBe(true);
    await expect.poll(()=>buyerPage!.getByRole("button",{name:"Accept delivery"}).isDisabled()).toBe(true);
    const download=(origin=buyer)=>post(isolated+"/download",{token},origin);
    const preview=()=>post(url+"/service-file",{token});
    expect((await download()).status).toBe(404);
    expect((await preview()).status).toBe(409);
    const bank={action:"confirm",approved:true,reference,statementId:"stmt-1",amountAud:"49.00",
      date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())};
    expect((await post(services,{...bank,amountAud:"48.99"})).status).toBe(409);
    await ownerPage.getByText("Orders · 1",{exact:true}).click();
    await ownerPage.locator("summary").filter({hasText:/CSV cleanup.*Awaiting payment/}).click();
    await ownerPage.getByText("Confirm settlement",{exact:true}).click();
    await ownerPage.getByLabel("Bank statement ID").fill(bank.statementId);
    await ownerPage.getByLabel("Amount received (AUD)").fill(bank.amountAud);
    await ownerPage.getByLabel("Settlement date").fill(bank.date);
    await ownerPage.getByLabel("I matched this deposit to the invoice in the bank statement.").check();
    await ownerPage.getByRole("button",{name:"Confirm deposit"}).click();
    await expect.poll(async()=>((await read()).orders[0] as {paid:boolean}).paid).toBe(true);
    expect((await read()).orders[0]).toMatchObject({paid:true,ready:true,downloadedAt:null});
    await buyerPage.reload();
    await expect.poll(()=>buyerPage!.getByRole("button",{name:"Download file"}).isEnabled()).toBe(true);
    await expect.poll(()=>buyerPage!.getByRole("button",{name:"Accept delivery"}).isEnabled()).toBe(true);
    const artifact=await preview();
    expect(artifact.status).toBe(200);
    expect((await download(owner)).status).toBe(404);
    expect((await read()).orders[0]).toMatchObject({downloadAttempts:0,downloadedAt:null});
    const cost={action:"cost",reference,cents:1000,evidence:"Verified cost for this fixture",approved:true};
    expect((await post(services,cost)).status).toBe(409);
    const accept={action:"accept",reference,approved:true,evidence:"Buyer confirmed the cleaned spreadsheet was accepted by email"};
    expect((await post(services,accept)).status).toBe(409);
    // Drop the connection after the entire authorised POST arrives, before
    // the listener can flush the file. A small response otherwise races abort().
    const interrupted=createDeliveryServer(buyer);
    interrupted.once("request",req=>req.once("end",()=>req.socket.destroy()));
    try{
      const endpoint="http://127.0.0.1:"+await listen(interrupted)+"/download";
      await expect(post(endpoint,{token},buyer)).rejects.toThrow();
    }finally{await stop(interrupted);}
    expect((await read()).orders[0]).toMatchObject({paid:true,ready:true,downloadAttempts:1,downloadedAt:null,accepted:false});
    expect((await post(services,cost)).status).toBe(409);
    expect((await post(services,accept)).status).toBe(409);
    const decision=async()=>{
      await commercialTick();
      expect((await read(url)).report.error).toBeUndefined();
      const page=await read(url+"/ventures");
      return page.items.find((v:{name:string})=>v.name.endsWith("#"+requests[0].experimentId));
    };
    expect(await decision()).toMatchObject({state:"active",netCents:null,
      reason:expect.stringContaining("Download attempts: 1. Orders transmitted: 0.")});
    const browserDownload=buyerPage.waitForEvent("download");
    await buyerPage.getByRole("button",{name:"Download file"}).click();
    const downloadEvent=await browserDownload;
    const browserFile=join(home,"buyer-download.csv");
    await downloadEvent.saveAs(browserFile);
    const contents=readFileSync(browserFile,"utf8");
    expect(contents).toBe(await artifact.text());
    expect((await read()).orders[0]).toMatchObject({downloadAttempts:2,downloadedAt:expect.any(Number),accepted:false});
    expect(contents.match(/Perth/g)).toHaveLength(1);
    expect((await post(services,accept)).status).toBe(409);
    expect(await decision()).toMatchObject({state:"active",netCents:null,
      reason:expect.stringContaining("Orders transmitted: 1. Customer acceptances on active payments: 0.")});
    const labor={action:"owner-labor",reference,minutes:30,hourlyCents:6000,
      sourceId:"owner-time-1",evidence:"Owner completed 30 minutes of CSV cleanup delivery work",approved:true};
    const acquisition={action:"cost-component",reference,category:"acquisition",cents:0,
      sourceId:"acquisition-website-1",evidence:"Owner reviewed synthetic website inbound website; no paid acquisition spend was incurred",approved:true};
    const fee={action:"cost-component",reference,category:"fee",cents:0,
      sourceId:"fee-bank-statement-1",evidence:"Owner matched synthetic bank statement stmt-1 for the exact AUD 49.00 transfer; no processor fee applied",approved:true};
    const openOwnerOrder=async()=>{
      await ownerPage!.getByRole("button",{name:"Refresh services"}).click();
      await ownerPage!.getByText("Orders · 1",{exact:true}).click();
      await ownerPage!.locator("summary").filter({hasText:/CSV cleanup · AUD\s49\.00 · Transmitted/}).click();
    };
    await openOwnerOrder();
    await ownerPage.getByText("Record delivery cash cost",{exact:true}).click();
    await ownerPage.getByLabel("Delivery cash cost (AUD)").fill("10.00");
    await ownerPage.getByLabel("Delivery cost evidence reference").fill(cost.evidence);
    await ownerPage.getByLabel("I verified the direct delivery cash cost only. Acquisition, payment fees and Owner labor are recorded separately.").check();
    await ownerPage.getByRole("button",{name:"Save delivery cost"}).click();
    await expect.poll(async()=>((await read()).orders[0] as {costCents:number|null}).costCents).toBe(1000);
    await openOwnerOrder();
    await ownerPage.getByText("Record acquisition cost",{exact:true}).click();
    await ownerPage.getByLabel("Acquisition cost (AUD)").fill("0.00");
    await ownerPage.getByLabel("acquisition evidence source ID",{exact:true}).fill("acquisition-website-1");
    await ownerPage.getByLabel("acquisition evidence",{exact:true}).fill(acquisition.evidence);
    await ownerPage.getByLabel("I checked the source and exact acquisition amount. Enter 0 only when the source confirms no cost.").check();
    await ownerPage.getByRole("button",{name:"Save acquisition evidence"}).click();
    await expect.poll(async()=>((await read()).orders[0] as {costComponents:{acquisitionRecorded:boolean}|null}).costComponents?.acquisitionRecorded).toBe(true);
    await openOwnerOrder();
    await ownerPage.getByText("Record payment fee",{exact:true}).click();
    await ownerPage.getByLabel("Payment fee (AUD)").fill("0.00");
    await ownerPage.getByLabel("fee evidence source ID",{exact:true}).fill("fee-bank-statement-1");
    await ownerPage.getByLabel("fee evidence",{exact:true}).fill(fee.evidence);
    await ownerPage.getByLabel("I checked the source and exact fee amount. Enter 0 only when the source confirms no cost.").check();
    await ownerPage.getByRole("button",{name:"Save fee evidence"}).click();
    await expect.poll(async()=>((await read()).orders[0] as {costComponents:{feeRecorded:boolean}|null}).costComponents?.feeRecorded).toBe(true);
    await openOwnerOrder();
    await ownerPage.getByText("Record Owner labor",{exact:true}).click();
    await ownerPage.getByLabel("Owner labor minutes").fill("30");
    await ownerPage.getByLabel("Owner labor rate (AUD per hour)").fill("60.00");
    await ownerPage.getByLabel("Owner labor evidence source ID",{exact:true}).fill("owner-time-1");
    await ownerPage.getByLabel("Owner labor evidence",{exact:true}).fill(labor.evidence);
    await ownerPage.getByLabel("I recorded actual Owner time and its agreed rate. Enter 0 for both only when no Owner time was used.").check();
    await ownerPage.getByRole("button",{name:"Save Owner labor"}).click();
    await expect.poll(async()=>((await read()).orders[0] as {ownerMinutes:number}).ownerMinutes).toBe(30);
    await openOwnerOrder();
    await expect.poll(()=>ownerPage!.getByText(/acquisition · .*acquisition-website-1/).count()).toBe(1);
    await expect.poll(()=>ownerPage!.getByText(/fee · .*fee-bank-statement-1/).count()).toBe(1);
    await expect.poll(()=>ownerPage!.getByText(/30 min · .*owner-time-1/).count()).toBe(1);
    const result=await read();
    expect(result.orders[0].accepted).toBe(false);
    expect(result.ranks.find((rank:{serviceId:string})=>rank.serviceId===serviceId).score).toBeLessThan(0);
    expect((await post(services,acquisition)).status).toBe(200);
    expect((await post(services,fee)).status).toBe(200);
    expect((await post(services,acquisition)).status).toBe(200);
    expect((await post(services,{...acquisition,cents:1})).status).toBe(409);
    const laborResult=await action(labor);
    expect(laborResult.orders[0]).toMatchObject({ownerMinutes:30,laborCostCents:3000});
    expect((await action(labor)).orders[0]).toMatchObject({ownerMinutes:30,laborCostCents:3000});
    expect((await post(services,{...labor,minutes:31})).status).toBe(409);
    for(const invalid of [{approved:false},{evidence:" "},{evidence:line},{evidence:"accepted"}]){
      expect((await post(services,{...accept,...invalid})).status).toBe(409);
    }
    await buyerPage.getByRole("button",{name:"Accept delivery"}).click();
    await expect.poll(()=>buyerPage!.locator("#notice").textContent()).toContain("Delivery acceptance recorded.");
    const accepted=await action(accept);
    expect(accepted.orders[0].accepted).toBe(true);
    expect(accepted.ranks.find((rank:{serviceId:string})=>rank.serviceId===serviceId))
      .toMatchObject({score:-2,reason:"Check delivery, buyer acceptance, costs and reversals."});
    expect((await action(accept)).orders[0].accepted).toBe(true);
    expect((await post(services,{...accept,evidence:"Changed evidence"})).status).toBe(409);
    expect((await action(labor)).orders[0]).toMatchObject({ownerMinutes:30,laborCostCents:3000});
    expect((await post(services,{...labor,sourceId:"owner-time-after-sale",minutes:1,
      evidence:"New Owner work after acceptance"})).status).toBe(409);
    expect((await post(services,{...fee,sourceId:"fee-after-sale",evidence:"Late fee"})).status).toBe(409);
    expect((await post(services,{...cost,cents:0})).status).toBe(409);
    // Shared accounting must be reconciled before the generic trial can be ranked.
    const launch=Date.now()-86400000;
    expect(ownerProgress(launch)).toMatchObject({revenueCents:4900,profitCents:null,paidCents:0});
    withFinanceDatabase(db=>{
      const ledger=growthAccounting(db);
      expect(ledger.accepted()).toMatchObject([{reference,deliveryCostCents:4000,gstCents:0,amountCents:4900}]);
      ledger.reconcile({evidence:"Fixture direct cost, included once",cashExpensesCents:1000,laborCents:0,
        holdsCents:0,otherCommitmentsCents:0,reconciledAt:Date.now(),sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
      ledger.allocateCost({sourceId:"fixture-delivery",target:reference,category:"cash",purpose:"delivery",
        amountCents:1000,evidence:"Fixture direct cost, included once"});
    });
    expect(ownerProgress(launch)).toMatchObject({revenueCents:4900,profitCents:900,paidCents:0});
    expect((await read()).ranks.find((rank:{serviceId:string})=>rank.serviceId===serviceId))
      .toMatchObject({reason:expect.stringContaining("9.00")});
    expect(serviceTrialFacts(Date.now()).byTrial.get(requests[0].experimentId))
      .toMatchObject({completed:1,contribution:900});
    expect(serviceCostComponents().get(reference)).toMatchObject({acquisitionCents:0,feeCents:0,entries:[
      expect.objectContaining({category:"acquisition",sourceId:"acquisition-website-1",cents:0}),
      expect.objectContaining({category:"fee",sourceId:"fee-bank-statement-1",cents:0})]});
    // Bind this fixture's manually created experiment to its Business copy.
    withSales(db=>{
      copySchema(db);
      db.prepare("INSERT INTO business_copies(id,template,brand,identity,snapshot,experimentId) VALUES(?,?,?,?,?,?)")
        .run("fixture-business",serviceId,"Fixture","fixture","{}",requests[0].experimentId);
    });
    // A delivered order is eligible for a repeat suggestion only after the
    // buyer has been independently verified. Permission is still separate.
    expect((await read()).retention.candidates).toEqual([]);
    const independence=await post(owner+"/api/portfolio-scoreboard/independence",{reference,buyerIdentity:"Fixture buyer",
      evidence:"Verified independent fixture buyer",independent:true,approved:true,supersedes:null});
    expect(independence.status).toBe(200);
    expect((await read()).retention.candidates).toMatchObject([{reference,serviceId,permission:"unknown"}]);
    // An authenticated dated request authorises one follow-up on the original
    // thread. The isolated adapter records the effect without sending mail.
    const mailboxStatus=vi.spyOn(business,"businessSalesStatus").mockReturnValue({mailboxActive:true,email:account,
      pending:null,reservedMills:0,allowanceMills:100,costs:{send:2}} as ReturnType<typeof business.businessSalesStatus>);
    const expiresAt=Date.now()+86400000;
    decideCommunication({businessId:"fixture-business",seller:account,offerId:serviceId,
      recipients:[email],channel:"email",classes:["follow-up"],maxPerRecipient:10,windowHours:24,maxPerWindow:20,expiresAt},0,true);
    decideCommunicationChannel({businessId:"fixture-business",seller:account,offerId:serviceId,revision:1,
      lawfulBasis:"Buyer requested follow-up",platformBasis:"Fixture mailbox",expiresAt,approved:true});
    const request={id:"repeat-request",threadId:"fixture",from:email,subject:"CSV cleanup",
      text:"Please follow up on "+new Date().toISOString().slice(0,10),receivedAt:Date.now()};
    recordScopedInbound(account,request);
    const adapter={readThread:vi.fn(async()=>{}),send:vi.fn(async(_lease:unknown,spec:{threadId:string|null})=>({
      id:"fixture-followup",threadId:spec.threadId!})),confirm:vi.fn(async()=>null)};
    await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
    await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
    expect(scopedInboundReviews().find(r=>r.id===request.id)?.reason).toBe("Sent the scoped response.");
    expect(adapter.send).toHaveBeenCalledTimes(1);
    expect(communicationEffects().find(e=>e.spec.slot.startsWith("retention:"))).toMatchObject({
      state:"sent",spec:{threadId:"fixture",recipient:email,messageClass:"follow-up"}});
    expect(communicationEffects().find(e=>e.spec.slot.startsWith("retention:"))?.spec.body).toContain("another CSV cleanup");
    recordScopedInbound(account,{...request,id:"repeat-request-again",receivedAt:Date.now()});
    await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
    expect(adapter.send).toHaveBeenCalledTimes(1);
    recordScopedInbound(account,{...request,id:"withdrawal",text:"Please stop emailing",receivedAt:Date.now()});
    expect((await read()).retention.candidates).toEqual([]);
    await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
    expect(adapter.send).toHaveBeenCalledTimes(1);
    mailboxStatus.mockRestore();
    expect(recordOwnerReceipt(launch,{reference,statementId:"owner-1",cents:500,confirmed:true}).paidCents).toBe(500);
    expect(result.orders[0].costCents).toBe(1000);
    await commercialTick();
    expect((await read(url)).report.error).toBeUndefined();
    const reversed=await action({action:"reverse",reference,approved:true,reason:"Fixture reversal"});
    // Reversing one order suspends its file; the catalogue remains public.
    expect((await storefront()).status).toBe(200);
    expect(reversed.orders[0]).toMatchObject({reversed:true,paid:false,ready:false,accepted:false});
    expect((await post(services,accept)).status).toBe(409);
    expect(ownerProgress(launch)).toMatchObject({revenueCents:0,profitCents:-4000,paidCents:0});
    expect((await download()).status).toBe(404);
    expect((await read()).orders[0].downloadAttempts).toBe(2);
    expect((await preview()).status).toBe(409);
    expect((await post(services,cost)).status).toBe(409);
    expect(reversed.orders[0].buyerAcceptance).toMatchObject({version:expect.any(Number)});
    // Restart both listeners against the same disposable home and reopen the
    // buyer URL. Reversal remains effective and the earlier acceptance stays
    // in the retained order record.
    await stop(server);
    restarted=createDashboardServer();
    const restartedGateway=startDeliveryServer(restarted,0);
    if(!restartedGateway)throw Error("No restarted delivery listener");
    const restartedOwner="http://127.0.0.1:"+await listen(restarted);
    const restartedAddress=restartedGateway.address();
    if(!restartedAddress||typeof restartedAddress==="string")throw Error("No restarted delivery address");
    const restartedIsolated="http://127.0.0.1:"+restartedAddress.port;
    buyerUpstream=restartedIsolated;
    await buyerPage.goto(buyer+"/order#"+token);
    await expect.poll(()=>buyerPage!.locator("#details").textContent()).toContain("Accepted");
    expect((await fetch(restartedOwner+"/api/commercial-operation/services")).status).toBe(200);
    expect((await fetch(restartedIsolated+"/download",{method:"POST",headers:{"content-type":"application/json",origin:buyer},
      body:JSON.stringify({token})})).status).toBe(404);
    const retained=serviceOrders()[0];
    expect(retained).toMatchObject({reference,reversed:true,accepted:false,buyerAcceptance:{version:expect.any(Number)}});
    const secondResponse=await post(restartedOwner+"/api/businesses",{name:"Second seller fixture"},restartedOwner);
    expect(secondResponse.status).toBe(201);
    const second=await secondResponse.json() as {name:string;origin:string};
    const secondDirectory=await (await fetch(second.origin+"/api/businesses")).json() as {current:string;parent:string};
    expect(secondDirectory).toMatchObject({current:"Second seller fixture",parent:restartedOwner});
    const secondService=await (await fetch(second.origin+"/api/commercial-operation/services")).json() as {ids:string[];version:number;catalogue:string;orders:unknown[];deliveryConfigured:boolean};
    expect(secondService.orders).toEqual([]);
    expect(secondService.deliveryConfigured).toBe(false);
    const secondSelection={action:"select",version:secondService.version,catalogue:secondService.catalogue,ids:["sitemap"],confirmed:true};
    expect((await post(second.origin+"/api/commercial-operation/services",secondSelection,second.origin)).status).toBe(200);
    expect((await (await fetch(second.origin+"/api/commercial-operation/services")).json()).ids).toEqual(["sitemap"]);
    expect((await read(restartedOwner+"/api/commercial-operation/services")).ids).toEqual([serviceId]);
    // The second seller runs in a separate disposable fleet, not a portfolio
    // child, so it can have its own isolated Buyer delivery listener.
    secondHome=mkdtempSync(join(tmpdir(),"service-second-seller-"));
    vi.stubEnv("ARCHIPELAGO_HOME",secondHome);
    vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
    vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN",buyer);
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
    const detached=await startDetachedDashboard(secondHome,buyer);
    secondProcess=detached.child;
    const secondOwner=detached.owner;
    const secondIsolated=detached.deliveryOrigin;
    const secondServices=secondOwner+"/api/commercial-operation/services";
    const secondUrl=secondOwner+"/api/commercial-operation";
    const secondPost=(endpoint:string,body:object)=>post(endpoint,body,secondOwner);
    const secondRead=async()=>await (await fetch(secondServices)).json() as any;
    const secondAction=async(body:object)=>{
      const response=await secondPost(secondServices,body);
      expect(response.status).toBe(200);
      return response.json();
    };
    const secondDir=await createConfiguredAgent({id:"chief-of-staff",name:"Second Chief",instructions:"Review sales.",openRouterKey:"fixture"});
    const secondAgentFile=join(secondDir,"agent.json");
    writeFileSync(secondAgentFile,JSON.stringify({...JSON.parse(readFileSync(secondAgentFile,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(secondDir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>{
      f.saveBank({name:"Second Fixture",bsb:"032001",accountNumber:"654321"});
      f.saveBusinessIdentity({name:"Second Fixture Services",abn:"12345678012",contact:"seller-two@example.invalid",gst:"not-registered",approved:true});
      f.saveBudget({seedCents:4000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    });
    const secondState=await secondRead();
    expect(secondState.deliveryConfigured).toBe(true);
    const secondServiceId="csv-cleanup";
    await secondAction({action:"select",version:secondState.version,catalogue:secondState.catalogue,ids:[secondServiceId],confirmed:true});
    recordProposalCapacity({serviceId:secondServiceId,minutes:30,hourlyCents:6000,otherCents:100,
      availableMinutes:600,turnaroundHours:48,validUntil:Date.now()+30*86400000,
      evidence:"Second seller measured fixture capacity",approved:true});
    const secondAccount="owner-two@example.invalid";
    privateWrite("sales-mail-session.json",JSON.stringify({clientId:"fixture",clientSecret:"fixture",accessToken:"fixture",
      refreshToken:"fixture",expiresAt:Date.now()+86400000,email:secondAccount,check:{state:"connected",at:Date.now()}}));
    vi.spyOn(mail,"mailStatus").mockReturnValue({connected:true,email:secondAccount});
    confirmFixtureReadiness();
    const secondSetup=await (await fetch(secondUrl)).json() as {blockers:unknown[];channels:unknown[];revision:number;confirmation:string;readiness:{ready:boolean};progress:{available:boolean}};
    expect(secondSetup.blockers).toEqual([]);
    expect(secondSetup.channels).toEqual([]);
    expect(secondSetup.readiness.ready).toBe(true);
    expect(secondSetup.progress.available).toBe(true);
    const secondStart=await secondPost(secondUrl,{action:"start",revision:secondSetup.revision,confirmation:secondSetup.confirmation,confirmed:true});
    expect(secondStart.status,await secondStart.clone().text()).toBe(200);
    const secondBuyerEmail="buyer-two@example.invalid";
    const secondFrom="editor-two@example.invalid";
    sales.recordBusinessInbound(secondAccount,{id:"second-website",threadId:"second-web",from:secondFrom,
      subject:"CSV cleanup",text:"Please quote CSV cleanup. You may reply about this enquiry only.",receivedAt:Date.now()});
    const secondInbound=sales.salesLeads()[0];
    await commercialTick();
    sales.qualifySalesLead(secondInbound.id,secondFrom,"Second buyer requested this offer");
    const {lead:secondLead}=sales.addSalesLead({organization:"Second Buyer Co",sourceUrl:"https://second.example.invalid",evidence:"Requested CSV cleanup"});
    sales.qualifySalesLead(secondLead.id,secondBuyerEmail,"Second buyer requested this offer");
    sales.recordDemandEvidence({leadId:secondLead.id,approved:true,kind:"conversation",evidence:"Clean our CSV and remove duplicates."});
    await commercialTick();
    const secondOriginal=sales.salesLead(secondLead.id).messages[0];
    expect(secondOriginal).toBeTruthy();
    sales.recordSalesReply(secondLead.id,{id:"second-question",from:secondBuyerEmail,text:"Please confirm the scope",receivedAt:Date.now()});
    const secondDraftResponse=await secondPost(secondOwner+"/api/sales",{action:"replace-draft",id:secondLead.id,draftId:secondOriginal.id});
    expect(secondDraftResponse.status).toBe(200);
    const secondDraft=await secondDraftResponse.json();
    const secondLine=secondDraft.body.split("\n").find((line:string)=>line.startsWith("I accept csv-cleanup AUD $49.00 proposal "));
    expect(secondLine).toBeTruthy();
    sales.claimSalesMail(secondDraft.id,secondAccount,true,true);
    sales.finishSalesMail(secondDraft.id,{id:"second-sent",threadId:"second-thread"});
    sales.recordSalesReply(secondLead.id,{id:"second-accepted",from:secondBuyerEmail,text:secondLine,receivedAt:Date.now()});
    const secondRequest=(await secondRead()).requests[0];
    const foreignRequest={action:"issue",...requests[0],input:issue.input,approved:true,inputApproved:true};
    const foreignRejected=await secondPost(secondServices,foreignRequest);
    expect(foreignRejected.status).toBe(409);
    expect(await foreignRejected.json()).toEqual({error:"Check the service, accepted terms, input format and payment records. Refresh before retrying."});
    expect((await secondRead()).orders).toEqual([]);
    vi.stubEnv("ARCHIPELAGO_HOME",home);
    expect(serviceOrders()).toHaveLength(1);
    vi.stubEnv("ARCHIPELAGO_HOME",secondHome);
    const secondOrder=await secondAction({action:"issue",...secondRequest,input:"city,count\nAdelaide,2\nAdelaide,2\nHobart,1",approved:true,inputApproved:true});
    expect(secondOrder.invoice).toContain("Second Fixture Services");
    expect((await secondRead()).orders).toHaveLength(1);
    const secondToken=secondOrder.token as string;
    buyerUpstream=secondIsolated;
    await buyerPage.goto(buyer+"/order#"+secondToken);
    await buyerPage.reload();
    await expect.poll(()=>buyerPage!.getByRole("button",{name:"Download file"}).isDisabled()).toBe(true);
    const secondDate=new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now());
    const settled=await secondAction({action:"confirm",reference:secondOrder.reference,approved:true,
      statementId:"second-fixture-bank-1",amountAud:"49.00",date:secondDate});
    expect(settled.orders[0]).toMatchObject({paid:true,ready:true,reversed:false});
    await buyerPage.reload();
    await expect.poll(()=>buyerPage!.getByRole("button",{name:"Download file"}).isEnabled()).toBe(true);
    vi.stubEnv("ARCHIPELAGO_HOME",home);
    expect((await post(restartedIsolated+"/download",{token:secondToken},buyer)).status).toBe(404);
    expect((await fetch(restartedOwner+"/api/commercial-operation/services")).status).toBe(200);
    expect((await secondRead()).orders).toMatchObject([{reference:secondOrder.reference,paid:true,reversed:false}]);
    expect((await post(secondIsolated+"/download",{token},buyer)).status).toBe(404);
    // Reverse the synthetic cleared settlement before Buyer release. The Buyer
    // route must hide its download action and refuse this order's token.
    const preRelease=await secondAction({action:"reverse",reference:secondOrder.reference,approved:true,reason:"Synthetic pre-release reversal"});
    expect(preRelease.orders[0]).toMatchObject({reversed:true,paid:false,ready:false});
    await buyerPage.reload();
    await expect.poll(()=>buyerPage!.getByRole("button",{name:"Download file"}).isDisabled()).toBe(true);
    expect((await post(secondIsolated+"/download",{token:secondToken},buyer)).status).toBe(404);
    // The first seller's order remains unchanged after the denied cross-home
    // requests and the second seller's reversal.
    expect(serviceOrders()).toMatchObject([{reference,reversed:true,accepted:false}]);
    expect((await fetch(restartedOwner+"/api/commercial-operation/services")).status).toBe(200);
    expect((await secondRead()).orders).toMatchObject([{reference:secondOrder.reference,reversed:true}]);
  }finally{
    await browser?.close();
    if(secondProcess)await stopChild(secondProcess);
    if(restarted)await stop(restarted);
    await stop(server);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
    if(secondHome)rmSync(secondHome,{recursive:true,force:true});
  }
},120_000);
