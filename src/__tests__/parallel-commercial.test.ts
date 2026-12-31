import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent,setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinance } from "../manual-finance.js";
import { commercialMandate,decideOperation,operationStore } from "../commerce/commercial-mandate.js";
import { commercialTick } from "../dashboard/commercial-operation.js";
import { venturePage } from "../commerce/ventures.js";
import { growthService } from "../commerce/growth-service.js";
import { withSales } from "../sales-store.js";
import { addSalesLead, qualifySalesLead, recordDemandEvidence } from "../sales.js";
import { demandStore } from "../sales-demand.js";


async function withScheduler(run:(tick:()=>Promise<any>,now:number,start:number)=>Promise<void>){
  const home=mkdtempSync(join(tmpdir(),"venture-runtime-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const chief="chief-of-staff";
  const now=Date.now(),start=now-4*86400000;
  try{
    const dir=await createConfiguredAgent({id:chief,name:"Chief",instructions:"Draft",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"}));
    withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
    const open=(at:number)=>withSales(db=>{
      demandStore(db);
      db.prepare(`INSERT INTO demand_experiments
        (hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES ('private','private','inbound',?,60)`).run(at);
    });
    open(start);
    decideOperation(true,0,true,start+1);
    const tick=async()=>{
      await commercialTick();
      const result=JSON.parse(commercialMandate()!.report!);
      expect(result.error).toBeUndefined();
      return result;
    };
    await run(tick,now,start);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
}

it("opens 3000 concurrent scopes through commercialTick and replaces a failed one without a second approval",()=>withScheduler(async(tick,now,start)=>{
    withSales(db=>db.transaction(()=>{
      const add=db.prepare(`INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details)
        VALUES (?,1,'buyer-request',?,?,?,?)`);
      for(let n=0;n<3001;n++)add.run("request-"+n,"https://example.invalid/"+n,
        "Private supplier inventory integration for product group "+n,now-4000+n,
        JSON.stringify({fit:"supported",responseRoute:"Permitted reply"}));
      add.run("duplicate","https://example.invalid/duplicate",
        "  PRIVATE supplier inventory integration for product group 0 ",now-3950,
        JSON.stringify({fit:"supported",responseRoute:"Permitted reply"}));
      add.run("bad","https://example.invalid/no","unsupported",now-5000,
        JSON.stringify({fit:"unsupported",responseRoute:"Permitted reply"}));
    })());
    const first=await tick();
    expect(first.ventures.active).toBe(3000);
    expect(first.parallel).toMatchObject({created:2999,reviewed:3000,assigned:0,drafts:0});
    const count=()=>withSales(db=>db.prepare("SELECT count(*) FROM demand_experiments WHERE closedAt IS NULL").pluck().get());
    expect(count()).toBe(3000);
    expect((await tick()).parallel.created).toBe(0);
    expect(withSales(db=>db.prepare("SELECT count(*) FROM parallel_sources WHERE sourceId='bad'").pluck().get())).toBe(0);
    expect(operationStore(false,db=>db.prepare(
      "SELECT count(distinct managerId) FROM ventures WHERE state!='retired'").pluck().get())).toBe(3000);
    expect(JSON.stringify(venturePage())).not.toContain("Private supplier");
    withSales(db=>db.transaction(()=>{
      db.prepare("UPDATE demand_experiments SET startedAt=? WHERE id=2").run(start+500);
      db.prepare("INSERT INTO demand_time VALUES ('observed',2,20,'measured')").run();
      for(let n=0;n<10;n++){
        const id=String(n);
        db.prepare(`INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage)
          VALUES (?,'fixture',?,'observed',?,'qualified')`).run(id,"https://example.invalid/org"+n,start);
        db.prepare("INSERT INTO demand_parallel_leads VALUES (?,2)").run(id);
        db.prepare(`INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt)
          VALUES (?,?,'fixture','fixture','sent',?,?)`).run(id,id,start+600,start+700);
        db.prepare("INSERT INTO demand_quotes VALUES (?,2,?,29900,'fixture',?)").run(id,id,now-500);
      }
    })());
    growthService({action:"reconcile",approved:true,evidence:"Fixture cost review",cashExpensesCents:0,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    const after=await tick();
    expect(after.ventures).toMatchObject({active:3000,retired:1});
    expect(after.parallel.created).toBe(1);
    expect(count()).toBe(3000);
    expect(venturePage("retired").items[0]).toMatchObject({successor:expect.any(String)});
    expect(commercialMandate()?.revision).toBe(1);
    expect((await tick()).parallel.created).toBe(0);
    decideOperation(false,1,false);
    await commercialTick();
    expect(count()).toBe(3000);
}));

it("turns actual qualified conversations into scoped drafts without sending or duplicating buyers",()=>withScheduler(async(tick,now)=>{
  const names=["Supplier price changes for auto parts","Reconcile duplicate SKU listings","Reconcile duplicate SKU listings","Wholesale catalogue changes"];
  for(const [n,need] of names.entries()){
    const {lead}=addSalesLead({organization:"Fixture "+n,sourceUrl:"https://buyer"+n+".example",evidence:"Requested assistance"});
    if(n<3)qualifySalesLead(lead.id,"buyer@buyer"+n+".example","Buyer asked for supplier audit pricing");
    recordDemandEvidence({leadId:lead.id,approved:true,evidence:need,kind:"conversation"});
  }
  withSales(db=>db.prepare("INSERT INTO demand_observations(id,experimentId,kind,evidence,sourceUrl,recordedAt) VALUES ('source',1,'research',?,?,?)")
    .run("RFQ to compare supplier price lists","https://public.example/request",now));
  expect((await tick()).parallel).toMatchObject({created:3,assigned:3,reviewed:4,drafts:3});
  expect((await tick()).parallel).toMatchObject({created:0,assigned:0,drafts:0});
  withSales(db=>{
    expect(db.prepare("SELECT COUNT(*) n,COUNT(DISTINCT experimentId) scopes FROM demand_parallel_leads").get()).toEqual({n:3,scopes:2});
    expect(db.prepare("SELECT state,count(*) n FROM sales_messages GROUP BY state").all()).toEqual([{state:"draft",n:3}]);
    demandStore(db).close("Withdraw permission.");
    db.prepare("INSERT INTO demand_observations(id,experimentId,kind,evidence,sourceUrl,recordedAt) VALUES ('new',1,'research',?,?,?)")
      .run("Looking for a supplier catalogue comparison","https://public.example/new",now);
  });
  expect((await tick()).parallel.created).toBe(0);
}));

it("screens 3000 cross-industry opportunities and quotes only six qualified matching buyers",async()=>{
  const {services}=await import("../commerce/service-catalog.js");
  const {catalogueRevision,selectServices}=await import("../commerce/service-mandate.js");
  const {salesLead}=await import("../sales.js");
  await withScheduler(async(tick,now)=>{
    selectServices(services.map(s=>s.id),0,catalogueRevision,true);
    const industries=["construction","hospitality","education","festivals","tourism","publishing"];
    const buyers=services.map((s,i)=>({
      need:industries[i]+" buyer looking for help with "+s.keywords[0],
      service:s.id,
    }));
    const ids:string[]=[];
    withSales(db=>db.transaction(()=>{
      db.prepare("UPDATE demand_experiments SET serviceId='service-template' WHERE id=1").run();
      const insert=db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt) VALUES(?,1,'research',?,?,?)");
      for(let i=0;i<2994;i++)insert.run("source"+i,"https://example.invalid/"+i,buyers[i%6].need+" job "+i,now-1000);
    })());
    for(const [i,buyer] of [...buyers,{need:"Medical diagnosis from CSV cleanup",service:"blocked"},
      {need:"I need both CSV cleanup and XML sitemap",service:"blocked"}].entries()){
      const {lead}=addSalesLead({organization:"Buyer "+i,sourceUrl:"https://buyer"+i+".example.invalid/",evidence:buyer.need});
      qualifySalesLead(lead.id,"buyer"+i+"@example.invalid","Asked for a quote");
      recordDemandEvidence({kind:"conversation",evidence:buyer.need,leadId:lead.id,approved:true});
      ids.push(lead.id);
    }
    const first=await tick();
    expect(first.parallel).toMatchObject({created:3000,assigned:6,drafts:6,reviewed:3000});
    expect(first.ventures.active).toBe(3000);
    expect(first.focus.name).toBeTruthy();
    for(const [i,id] of ids.entries()){
      const lead=salesLead(id);
      if(i>=6)expect(lead.messages).toHaveLength(0);
      else {
        expect(lead.serviceId).toBe(buyers[i].service);
        expect(lead.messages[0]).toMatchObject({state:"draft",body:expect.stringContaining("I accept "+buyers[i].service+" AUD")});
      }
    }
    expect((await tick()).parallel).toMatchObject({created:0,assigned:0,drafts:0,reviewed:3000});
  });
},60000);

import {planCommand,saveBusinessCopy} from "../commerce/business-copies.js";
import {businessTemplates,renderBusinessPlan} from "../commerce/business-templates.js";
import {catalogueRevision,selectServices,recordServiceCost,recordServiceCostComponent,recordServiceLabor} from "../commerce/service-mandate.js";
import {salesLead,salesLeads,salesMailAccount,recordBusinessInbound,claimSalesMail,finishSalesMail,recordSalesReply} from "../sales.js";
import {recordProposalCapacity} from "../commerce/service-proposals.js";
import {issueServiceOrder,confirmServicePayment,downloadServiceOrder,fulfilServiceOrders,acceptServiceDelivery,reverseServicePayment} from "../commerce/service-orders.js";
import {ventureEvidence} from "../commerce/venture-evidence.js";
import {businessSellerView,configureBusinessInbox,recordBusinessSupport} from "../commerce/business-sellers.js";

it("renders each distinct plan with all fallback stages and no implied authority",()=>{
  expect(new Set(businessTemplates.map(t=>t.id)).size).toBe(57);
  const plans=businessTemplates.map(t=>renderBusinessPlan({template:t.id,brand:"Reef & Ink"}));
  expect(plans.filter(p=>p.mode.startsWith("Private"))).toHaveLength(50);
  for(const p of plans){
    expect(new Set(Object.values(p.plans).map(s=>s.action)).size).toBe(4);
    expect(p.offer).toContain("Reef & Ink");
    expect(p.preparation.join(" ")).not.toContain("undefined");
  }
});

it("isolates two brands from qualification through settlement, delivery and reversal",()=>withScheduler(async tick=>{
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withFinance(f=>f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true}));
  recordProposalCapacity({serviceId:"csv-cleanup",minutes:20,hourlyCents:1000,otherCents:0,
    availableMinutes:1000,turnaroundHours:24,validUntil:Date.now()+86400000,
    evidence:"Isolated fixture delivery capacity",approved:true});
  const template="csv-cleanup";
  const brands=["North Star","South Star"];
  const copies=brands.map(brand=>saveBusinessCopy({brand,template}));
  expect(saveBusinessCopy({brand:brands[0],template}).id).toBe(copies[0].id);
  expect(()=>saveBusinessCopy({brand:"north star",template,market:"Perth"})).toThrow();
  const add=(i:number,brand:string)=>{
    const evidence="["+brand+"] Please help with CSV cleanup and removing duplicate rows.";
    const {lead}=addSalesLead({organization:"Buyer "+i,sourceUrl:"https://buyer"+i+".example.invalid/",evidence});
    const email="buyer"+i+"@example.invalid";
    qualifySalesLead(lead.id,email,"Asked for a quote");
    recordDemandEvidence({kind:"conversation",evidence,leadId:lead.id,approved:true});
    return {id:lead.id,email};
  };
  const buyers=brands.map((b,i)=>add(i,b));
  const unknown=add(9,"Unrecognised");
  expect((await tick()).parallel).toMatchObject({created:2,assigned:2,drafts:2});
  expect(salesLead(unknown.id).messages).toHaveLength(0);
  const read=()=>copies.map(c=>JSON.parse(planCommand({action:"read",id:c.id},()=>{})));
  const states=read();
  expect(states[0].metrics.managerId).not.toBe(states[1].metrics.managerId);
  expect(()=>businessSellerView(copies[0].id,states[1].metrics.managerId)).toThrow("scope denied");
  expect(businessSellerView(copies[0].id,states[0].metrics.managerId).seller.brand).toBe(brands[0]);
  configureBusinessInbox(copies[0].id,"seller@example.invalid",true);
  expect(()=>configureBusinessInbox(copies[0].id,"other@example.invalid",true)).toThrow("original");
  const tickets=buyers.map(({id,email},i)=>{
    const draft=salesLead(id).messages[0];
    expect(draft.body).toContain(brands[i]);
    expect(draft.body).not.toContain(brands[1-i]);
    if(i===0)expect(()=>claimSalesMail(draft.id,"other@example.invalid",true,true)).toThrow("original");
    claimSalesMail(draft.id,"seller@example.invalid",true,true);
    finishSalesMail(draft.id,{id:"sent"+i,threadId:"thread"+i});
    const replyId="reply"+i;
    const acceptance=draft.body.split(/\r?\n/).find(line=>line.startsWith("I accept csv-cleanup AUD $49.00 proposal "));
    expect(acceptance).toBeTruthy();
    recordSalesReply(id,{id:replyId,from:email,text:acceptance!,receivedAt:Date.now()});
    const req={leadId:id,replyId,serviceId:template,input:"item,count\n"+brands[i]+",1",approved:true,inputApproved:true};
    expect(()=>issueServiceOrder({...req,experimentId:states[1-i].trial})).toThrow();
    return issueServiceOrder({...req,experimentId:states[i].trial});
  });
  const supportInput=[copies[0].id,tickets[0].reference,"correction","Buyer requested a correction",35,425,"AUD",
    "Verified correction work and expense","fixture",true] as const;
  const supportId=recordBusinessSupport(...supportInput);
  expect(recordBusinessSupport(...supportInput)).toBe(supportId);
  expect(()=>recordBusinessSupport(copies[0].id,tickets[0].reference,"correction","Buyer requested a correction",35,425,
    "USD","Fixture cost in the wrong order currency","wrong-currency",true)).toThrow("different Business or is unavailable");
  expect(()=>recordBusinessSupport(copies[1].id,tickets[0].reference,"resolved","Wrong order",0,0,"AUD","No support cost",
    "fixture",true)).toThrow("different Business");
  expect(businessSellerView(copies[1].id,"chief-of-staff").notes).toEqual([]);
  const pay=(i:number,n:number)=>confirmServicePayment({reference:tickets[i].reference,approved:true,statementId:"stmt-"+n,amountAud:"49.00",date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())});
  pay(0,1);
  expect(()=>pay(1,1)).toThrow();
  fulfilServiceOrders();
  expect(()=>downloadServiceOrder(tickets[1].token)).toThrow();
  pay(1,2);
  fulfilServiceOrders();
  tickets.forEach(({reference,token},i)=>{
    const transfer=downloadServiceOrder(token);
    const output=transfer.file.content;
    transfer.complete();
    expect(output).toContain(brands[i]);
    expect(output).not.toContain(brands[1-i]);
    recordServiceCost(reference,400+i*100,"Confirmed fixture cost");
    recordServiceCostComponent({reference,category:"acquisition",cents:0,sourceId:"ACQ-PARALLEL-"+i,evidence:"Owner reviewed fixture referral; no paid acquisition was used",approved:true});
    recordServiceCostComponent({reference,category:"fee",cents:0,sourceId:"FEE-PARALLEL-"+i,evidence:"Owner reviewed synthetic bank record; no processor fee applied",approved:true});
    recordServiceLabor({reference,minutes:0,hourlyCents:0,sourceId:"NO-LABOR-PARALLEL-"+i,evidence:"Owner confirmed no direct labor was required",approved:true});
    acceptServiceDelivery({reference,approved:true,evidence:"Buyer accepted by follow-up"});
  });
  growthService({action:"reconcile",approved:true,evidence:"Confirmed fixture costs",cashExpensesCents:0,laborCents:0,holdsCents:0,otherCommitmentsCents:0});
  const net=()=>states.map(c=>ventureEvidence(Date.now()).find(v=>v.key==="demand:"+c.trial)?.netCents);
  expect(net()).toEqual([4500,4400]);
  reverseServicePayment({reference:tickets[0].reference,approved:true,reason:"Fixture reversal"});
  expect(()=>downloadServiceOrder(tickets[0].token)).toThrow();
  expect(downloadServiceOrder(tickets[1].token).file.content).toContain(brands[1]);
  const more=brands.map((b,i)=>add(i+2,b));
  expect((await tick()).parallel).toMatchObject({created:0,assigned:1,drafts:1});
  expect(salesLead(more[0].id).messages).toHaveLength(0);
  expect(salesLead(more[1].id).messages[0].body).toContain(brands[1]);
  expect(read().map(c=>c.trial)).toEqual(states.map(c=>c.trial));
}));

it("keeps private plans and conflicting labels out of live sales and replays a save safely",()=>withScheduler(async tick=>{
  const save={action:"save",template:"colouring",brand:"Reef & Ink",market:"Perth",voice:"Friendly"};
  const blocked=()=>{throw Error("Stopped")};
  expect(()=>planCommand(save,blocked)).toThrow("Stopped");
  expect(planCommand({action:"copies"},blocked)).toBe("[]");
  const result=JSON.parse(planCommand(save,()=>{}));
  expect(result.plan.offer).toContain("in Perth");
  expect(JSON.parse(planCommand(save,()=>{})).id).toBe(result.id);
  for(const brand of ["North","South"])saveBusinessCopy({template:"supplier-audit",brand});
  for(const [i,tags] of [["Reef & Ink"],["North","South"],["North"]].entries()){
    const {lead}=addSalesLead({organization:"Organisation "+i,sourceUrl:"https://scope"+i+".example.invalid/",evidence:"Requested supplier price audit"});
    qualifySalesLead(lead.id,"client"+i+"@example.invalid","Asked for a quote");
    for(const tag of tags)recordDemandEvidence({kind:"conversation",leadId:lead.id,approved:true,evidence:"["+tag+"] Please compare supplier price lists for our warehouse."});
  }
  expect((await tick()).parallel).toMatchObject({created:1,assigned:1,drafts:1});
  expect(withSales(db=>db.prepare("SELECT body FROM sales_messages").pluck().get())).toContain("North");
  expect(JSON.parse(planCommand({action:"read",id:result.id},blocked)).trial).toBeNull();
  expect((await tick()).parallel).toMatchObject({created:0,assigned:0,drafts:0});
}));

it("routes two branded enquiries to their original Business after reopening",()=>withScheduler(async tick=>{
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  const copies=["Harbour Studio","Cedar Studio"].map(brand=>saveBusinessCopy({template:"csv-cleanup",brand}));
  copies.forEach((c,i)=>configureBusinessInbox(c.id,"seller"+i+"@example.invalid",true));
  for(const [i,brand] of ["Harbour Studio","Cedar Studio"].entries()){
    recordBusinessInbound("seller"+i+"@example.invalid",{id:"in-"+i,threadId:"thread-"+i,
      from:"buyer"+i+"@example.invalid",subject:"["+brand+"] CSV cleanup enquiry",
      text:"Please quote CSV cleanup.",receivedAt:Date.now()});
  }
  const leads=salesLeads();
  expect(leads).toHaveLength(2);
  leads.forEach(l=>qualifySalesLead(l.id,l.enquiry!.from,"Requested this exact quote"));
  expect((await tick()).parallel).toMatchObject({created:2,assigned:2,drafts:2});
  const views=copies.map(c=>businessSellerView(c.id,"chief-of-staff"));
  expect(views.map(v=>v.support.map(s=>s.id))).toEqual([["in-0"],["in-1"]]);
  for(const [i,c] of copies.entries()){
    const lead=leads.find(l=>l.enquiry?.id==="in-"+i)!;
    const draft=salesLead(lead.id).messages[0];
    expect(salesMailAccount(draft.id)).toBe("seller"+i+"@example.invalid");
    expect(()=>claimSalesMail(draft.id,"seller"+(1-i)+"@example.invalid",true,true)).toThrow();
    expect(businessSellerView(c.id,"chief-of-staff").seller.brand).toBe(i===0?"Harbour Studio":"Cedar Studio");
  }
  expect((await tick()).parallel).toMatchObject({created:0,assigned:0,drafts:0});
}));

it("creates one zero-cost private trial from independent public buyers and keeps unsupported markets private",()=>withScheduler(async(tick,now)=>{
  const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
  const {publishPublicFeeds}=await import("../commerce/shared-discovery.js");
  const {procurementResearchActive}=await import("../commerce/global-refresh.js");
  const {demandPage}=await import("../commerce/demand-businesses.js");
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withSales(db=>db.prepare("UPDATE demand_experiments SET serviceId='service-template',market='Worldwide' WHERE id=1").run());
  expect(procurementResearchActive()).toBe(true);
  withSales(db=>db.prepare("UPDATE demand_experiments SET market='Australia' WHERE id=1").run());
  expect(procurementResearchActive()).toBe(false);
  withSales(db=>db.prepare("UPDATE demand_experiments SET market='Worldwide' WHERE id=1").run());
  const item=(n:number,title="CSV cleanup")=>({id:"example-"+n,buyerId:"buyer-"+n,buyer:"Organisation "+n,country:"FR",
    title,url:"https://ted.europa.eu/en/notice/"+n,published:now-5000,deadline:now+86400000});
  const signal=new AbortController().signal;
  await publishPublicFeeds({europe:[item(1),{...item(2),buyerId:"buyer-1"},item(3,"Office cleaning services"),item(4,"Office cleaning services")]},signal);
  const first=await tick();
  expect(first.parallel.publicTrials).toBe(0);
  expect(demandPage(0).items).toMatchObject([{candidateBuyers:2,state:"capability-needed"}]);
  expect(operationStore(false,db=>db.prepare("SELECT COUNT(*) FROM demand_business_drafts").pluck().get())).toBe(1);
  await publishPublicFeeds({europe:[item(1),item(2),item(5,"Generate XML sitemap"),item(6,"Generate XML sitemap")]},signal);
  const second=await tick();
  expect(second.parallel).toMatchObject({created:1,publicTrials:1,assigned:0,drafts:0});
  expect(second.ventures.active).toBe(1);
  expect((await tick()).parallel.created).toBe(0);
  expect(withSales(db=>db.prepare("SELECT serviceId,businessCeilingMills,lossLimitCents FROM demand_experiments WHERE automatic=1").all()))
    .toEqual([{serviceId:"csv-cleanup",businessCeilingMills:0,lossLimitCents:0}]);
  expect(withSales(db=>db.prepare("SELECT count(*) FROM demand_observations WHERE kind='research' AND leadId IS NULL").pluck().get())).toBe(2);
  expect(withSales(db=>db.prepare("SELECT count(*) FROM sales_leads").pluck().get())).toBe(0);
  expect(demandPage(0,now+2*86400000).total).toBe(0);
  await publishPublicFeeds({europe:[]},signal);
  expect((await tick()).parallel.created).toBe(0);
  expect(operationStore(false,db=>db.prepare("SELECT COUNT(*) FROM demand_business_drafts").pluck().get())).toBe(0);
  const paused=()=>withSales(db=>db.prepare("SELECT automaticStop FROM demand_experiments WHERE automatic=1").pluck().get());
  expect(paused()).toBe(1);
  await publishPublicFeeds({europe:[item(1),item(2)]},signal);
  expect((await tick()).parallel.created).toBe(0);
  expect(paused()).toBe(0);
}),30000);

it.skipIf(!process.env.MAKO_DEMAND_CAPTURE)("runs real captured demand through private creation without fabricating buyers",()=>withScheduler(async(tick)=>{
  const {globalFetchers}=await import("../commerce/global-refresh.js");
  const {publishPublicFeeds}=await import("../commerce/shared-discovery.js");
  const {allServices}=await import("../commerce/service-catalog.js");
  const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
  const {demandPage}=await import("../commerce/demand-businesses.js");
  selectServices(allServices.map(s=>s.id),0,catalogueRevision,true);
  withSales(db=>db.prepare("UPDATE demand_experiments SET serviceId='service-template',market='Worldwide' WHERE id=1").run());
  const input=Object.fromEntries(Object.keys(globalFetchers).map(feed=>[feed,JSON.parse(
    readFileSync(join(process.env.MAKO_DEMAND_CAPTURE!,"mako-"+feed+".json"),"utf8"))]));
  const sample=await publishPublicFeeds(input,AbortSignal.timeout(30000));
  expect(sample.accepted).toBeGreaterThan(0);
  const result=await tick(),page=demandPage(0);
  const stored=operationStore(false,db=>db.prepare("SELECT count(*) FROM demand_business_drafts").pluck().get());
  expect(stored).toBe(page.total);
  expect(page.items.every(p=>p.candidateBuyers>=2)).toBe(true);
  expect(result.parallel.assigned).toBe(0);
  expect(result.parallel.drafts).toBe(0);
  expect((await tick()).parallel.created).toBe(0);
  console.log("Public demand through commercial cycle",JSON.stringify({stored,publicTrials:result.parallel.publicTrials,sample}));
}),60000);
