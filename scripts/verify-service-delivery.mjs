// Disposable, loopback-only buyer exercise. No provider or dashboard timers.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createBrowserFixture,closeLoopback } from "./verification-fixture.mjs";

const fixture=await createBrowserFixture({prefix:"buyer-delivery-",allowPaid:"0"});
let gateway;
try{
  delete process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN;
  const {createConfiguredAgent,setUnattended}=await import("../src/local-config.ts");
  const {privateWrite}=await import("../src/inference/chatgpt-session.ts");
  const {withFinance}=await import("../src/manual-finance.ts");
  const {products}=await import("../src/commerce/products/index.ts");
  const {allServices:services,verifyService}=await import("../src/commerce/service-catalog.ts");
  const {createDeliveryServer}=await import("../src/dashboard/service-delivery.ts");
  const {commercialTick}=await import("../src/dashboard/commercial-operation.ts");
  const {decideOperation}=await import("../src/commerce/commercial-mandate.ts");
  const {selectServices,catalogueRevision}=await import("../src/commerce/service-mandate.ts");
  const {publicOffer}=await import("../src/commerce/public-offer.ts");
  const sales=await import("../src/sales.ts");
  const orders=await import("../src/commerce/service-orders.ts");
  const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review",openRouterKey:"fixture"});
  const file=join(dir,"agent.json");
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
  setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
  privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
  });
  const inputs={
    ...Object.fromEntries([...products.values()].map(p=>[p.id,p.example])),
    "csv-cleanup":"name,city\nTest,Perth\nTest,Perth",
    "feedback-analysis":"rating,feedback\n4,Clear instructions\n3,Good",
    webvtt:"1\n00:00:00,000 --> 00:00:03,000\nWelcome",
    calendar:"title,start,end,location\nClass,2027-04-01T09:00:00Z,2027-04-01T10:00:00Z,Perth",
    sitemap:"https://example.org/start\nhttps://example.org/help",
    "markdown-outline":"# Chapter\n## Heading",
  };
  selectServices(services.map(s=>s.id),0,catalogueRevision,true);
  sales.restartSalesDemandTest({approved:true,hypothesis:"Inbound service requests",channel:"inbound",serviceOnly:true,freeOnly:true});
  decideOperation(true,0,true);
  const account="seller@example.invalid";
  const links=Array.from(publicOffer(account,true).matchAll(/href="(mailto:[^"]+)"/g));
  assert.equal(links.length,services.length);
  for(const [index,link] of links.entries()){
    const p=new URL(link[1].replace("&amp;","&")).searchParams;
    const from="buyer"+index+"@example.invalid";
    sales.recordBusinessInbound(account,{from,subject:p.get("subject"),text:p.get("body"),id:"mail"+index,
      threadId:"thread"+index,receivedAt:Date.now()});
    const lead=sales.salesLeads().find(l=>l.enquiry.from===from);
    sales.qualifySalesLead(lead.id,from,"Direct buyer request for a quote");
  }
  for(let start=0;start<services.length;start+=20)await commercialTick();
  const tickets=[];
  for(const lead of sales.salesLeads()){
    const service=services.find(s=>s.id===lead.serviceId);
    assert.ok(service,lead.enquiry.subject);
    const draft=lead.messages[0];
    const claim=sales.claimSalesMail(draft.id,account,true,true);
    sales.finishSalesMail(claim.id,{id:"sent"+lead.id,threadId:lead.enquiry.threadId});
    const replyId="reply"+lead.id;
    sales.recordSalesReply(lead.id,{id:replyId,from:lead.email,text:draft.body.match(/^I accept .*$/m)[0],receivedAt:Date.now()});
    const {withSales}=await import("../src/sales-store.ts");
    const experimentId=withSales(db=>db.prepare("SELECT experimentId FROM service_quotes WHERE messageId=?").pluck().get(draft.id));
    const input=inputs[service.id];
    const ticket=orders.issueServiceOrder({leadId:lead.id,experimentId,replyId,serviceId:service.id,input,approved:true,inputApproved:true});
    assert.throws(()=>orders.downloadServiceOrder(ticket.token));
    orders.confirmServicePayment({reference:ticket.reference,approved:true,statementId:"stmt-"+service.id,
      amountAud:(service.priceCents/100).toFixed(2),date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())});
    tickets.push({...ticket,input,id:service.id});
  }
  assert.equal(new Set(tickets.map(t=>t.id)).size,services.length);
  for(let start=0;start<services.length;start+=20)await commercialTick();
  assert.equal(orders.serviceOrders().filter(o=>o.ready).length,services.length);
  const probe=createServer();
  const origin=await fixture.listen(probe);
  const port=probe.address().port;
  await closeLoopback(probe);
  gateway=createDeliveryServer(origin);
  await new Promise((resolve,reject)=>gateway.once("error",reject).listen(port,"127.0.0.1",resolve));
  const engine=process.env.PLAYWRIGHT_ENGINE==="webkit"?webkit:chromium;
  await fixture.launchBrowser(engine);
  // Each ticket belongs to a separate buyer. Use independent browser storage
  // and exercise a single user-initiated download in each session.
  for(const t of tickets){
    const context=await fixture.newContext(origin,{acceptDownloads:true});
    const page=await context.newPage();
    await page.goto(origin+"/download#"+t.token);
    const [download]=await Promise.all([page.waitForEvent("download",{timeout:10000}),page.getByRole("button").click()]);
    const copy=orders.previewServiceOrder(t.token);
    assert(verifyService(t.id,t.input,{mime:copy.mime,filename:download.suggestedFilename(),content:readFileSync(await download.path(),"utf8")}));
    console.log(engine.name(),t.id,"verified");
    await context.close();
  }
  assert(orders.serviceOrders().every(o=>o.downloadedAt && !o.accepted));
}finally{
  if(gateway)await closeLoopback(gateway);
  await fixture.dispose();
}
