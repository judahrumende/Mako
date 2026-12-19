import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as commercial from "../commerce/commercial-mandate.js";
import * as finance from "../manual-finance.js";
import * as business from "../integrations/business-sales.js";
import { decideCommunication } from "../commerce/communication-mandate.js";
import { decideCommunicationChannel } from "../commerce/communication-channel.js";
import { selectServices, catalogueRevision } from "../commerce/service-mandate.js";
import { copySchema } from "../commerce/business-copies.js";
import { demandStore } from "../sales-demand.js";
import { withSales } from "../sales-store.js";
import { recordBusinessInbound } from "../sales.js";
import { withSalesLock } from "../dispatch-lock.js";
import { runScopedInbound, scopedInboundReviews, type ScopedInboundAdapter } from "../commerce/scoped-inbound.js";
import { communicationEffects } from "../commerce/communication-effects.js";

const homes:string[]=[];
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();for(const h of homes.splice(0))rmSync(h,{recursive:true,force:true});});
function setup(){
  const home=mkdtempSync(join(tmpdir(),"mako-inbound-"));homes.push(home);vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.spyOn(commercial,"commercialEnabled").mockReturnValue(true);
  vi.spyOn(finance,"readFinanceOverview").mockReturnValue({
    bank:null,budget:{configured:true,reserveShortfallCents:0,availableCents:1000}
  } as ReturnType<typeof finance.readFinanceOverview>);
  vi.spyOn(business,"businessSalesStatus").mockReturnValue({mailboxActive:true,email:"seller@example.com",
    pending:null,reservedMills:0,allowanceMills:100,costs:{send:2}} as ReturnType<typeof business.businessSalesStatus>);
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withSales(db=>{
    demandStore(db);copySchema(db);
    db.prepare(`INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId)
      VALUES(1,'parent','Australia','inbound',?,360,1,'csv-cleanup'),
      (2,'child','Australia','inbound',?,360,1,'csv-cleanup')`).run(Date.now(),Date.now());
    db.prepare(`INSERT INTO business_copies(id,template,brand,identity,snapshot,experimentId)
      VALUES('business','csv-cleanup','North','north','{}',2)`).run();
  });
  const expiresAt=Date.now()+86400000;
  decideCommunication({businessId:"business",seller:"seller@example.com",offerId:"csv-cleanup",
    recipients:["buyer@example.net"],channel:"email",classes:["reply","sample","follow-up"],
    maxPerRecipient:5,windowHours:24,maxPerWindow:10,expiresAt},0,true);
  decideCommunicationChannel({businessId:"business",seller:"seller@example.com",offerId:"csv-cleanup",
    revision:1,lawfulBasis:"Australian requested response, reviewed",platformBasis:"Provider requested replies permitted",
    expiresAt,approved:true});
  const incoming={id:"question",threadId:"thread",from:"buyer@example.net",subject:"[North] CSV cleanup",
    text:"What is your price?",receivedAt:Date.now()-1000};
  recordBusinessInbound("seller@example.com",incoming);
  const adapter:ScopedInboundAdapter={
    readThread:vi.fn(async(_l,_t,record)=>record(incoming)),
    send:vi.fn(async(_lease,spec)=>({id:"outgoing",threadId:spec.threadId!})),
    confirm:vi.fn(async()=>null),
  };
  return {home,incoming,adapter};
}
it("answers a scoped enquiry once with exact supported terms and original mailbox",async()=>{
  const {home,incoming,adapter}=setup();
  await withSalesLock(home,async lease=>{
    await runScopedInbound(lease,adapter);
    recordBusinessInbound("seller@example.com",incoming);
    await runScopedInbound(lease,adapter);
  });
  expect(adapter.send).toHaveBeenCalledTimes(1);
  expect(communicationEffects()[0]).toMatchObject({state:"sent",revision:1,
    spec:{mailbox:"seller@example.com",threadId:"thread",replyId:"question",recipient:"buyer@example.net"}});
  expect(communicationEffects()[0].spec.body).toContain("AUD $49.00");
  expect(communicationEffects()[0].spec.body).toContain("Reply stop to opt out.");
});
it("blocks a withdrawal found in the original thread after queueing",async()=>{
  const {home,incoming,adapter}=setup();
  adapter.readThread=async(_l,_t,record)=>{
    record(incoming);
    record({...incoming,id:"withdrawn",text:"Unsubscribe",receivedAt:Date.now()});
  };
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  expect(adapter.send).not.toHaveBeenCalled();
  expect(communicationEffects()[0].state).toBe("blocked");
});
it("escalates unsupported promises and ambiguous brand routing",async()=>{
  const {home,incoming,adapter}=setup();
  recordBusinessInbound("seller@example.com",{...incoming,id:"promise",threadId:"other",text:"Guarantee a 50% discount and delivery tomorrow",receivedAt:Date.now()});
  recordBusinessInbound("seller@example.com",{...incoming,id:"unknown",threadId:"unknown",subject:"[Unknown] Request",receivedAt:Date.now()});
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  expect(adapter.send).toHaveBeenCalledTimes(1);
  expect(scopedInboundReviews().map(r=>r.reason).join(" ")).toMatch(/reviewed response|could not be resolved/);
});
it("prepares a verified sample and waits until a requested follow-up date",async()=>{
  const {home,incoming,adapter}=setup();
  recordBusinessInbound("seller@example.com",{...incoming,id:"sample",threadId:"sample-thread",
    text:"Can you share a sample?",receivedAt:Date.now()-500});
  const tomorrow=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
  recordBusinessInbound("seller@example.com",{...incoming,id:"follow",threadId:"follow-thread",
    text:"Please follow up on "+tomorrow,receivedAt:Date.now()-500});
  adapter.readThread=async()=>{};
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  const effects=communicationEffects();
  expect(effects.some(e=>e.spec.messageClass==="sample" && e.state==="sent")).toBe(true);
  expect(effects.some(e=>e.spec.messageClass==="follow-up")).toBe(false);
  expect(effects.find(e=>e.spec.messageClass==="sample")?.spec.body).toContain("fictional input");
});
it("rejects a thread naming two Businesses and does not send a discount promise",async()=>{
  const {home,incoming,adapter}=setup();
  withSales(db=>{
    db.prepare(`INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId)
      VALUES(3,'other','Australia','inbound',?,360,1,'csv-cleanup')`).run(Date.now());
    db.prepare(`INSERT INTO business_copies(id,template,brand,identity,snapshot,experimentId)
      VALUES('other-business','csv-cleanup','South','south','{}',3)`).run();
  });
  recordBusinessInbound("seller@example.com",{...incoming,id:"other-brand",subject:"[South] CSV cleanup",
    receivedAt:Date.now()});
  recordBusinessInbound("seller@example.com",{...incoming,id:"discount",threadId:"discount-thread",
    text:"Guarantee a 50% discount",receivedAt:Date.now()});
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  expect(adapter.send).not.toHaveBeenCalled();
  expect(scopedInboundReviews().map(r=>r.reason).join(" ")).toMatch(/Ambiguous Business routing/);
});
it("requires the current legal and platform review at dispatch",async()=>{
  const {home,adapter}=setup();
  adapter.readThread=async()=>{
    const {revokeCommunicationChannel}=await import("../commerce/communication-channel.js");
    revokeCommunicationChannel("business","seller@example.com");
  };
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  expect(adapter.send).not.toHaveBeenCalled();
  expect(communicationEffects()[0].state).toBe("blocked");
});

import {inboundDealExceptions,decideInboundDeal} from "../commerce/scoped-inbound.js";
it("keeps routine replies moving while a specific enquiry awaits an owner decision",async()=>{
  const {home,incoming,adapter}=setup();
  const special={...incoming,id:"special",threadId:"special-thread",text:"Can you guarantee delivery tomorrow?",receivedAt:Date.now()-500};
  recordBusinessInbound("seller@example.com",special);
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  expect(adapter.send).toHaveBeenCalledTimes(1);
  const [item]=inboundDealExceptions();
  expect(item).toMatchObject({id:"special",buyer:"buyer@example.net",businessId:"business"});
  expect(item.callBrief).toContain("guarantee delivery tomorrow");
  expect(decideInboundDeal({id:item.id,account:item.account,revision:item.revision,decision:"approve",confirmed:true})).toMatchObject({state:"approved"});
  expect(()=>decideInboundDeal({id:item.id,account:item.account,revision:item.revision,decision:"approve",confirmed:true})).toThrow();
  adapter.readThread=async(_l,_t,record)=>record(special);
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  expect(adapter.send).toHaveBeenCalledTimes(2);
  expect(communicationEffects().find(e=>e.spec.replyId==="special")?.spec.body).not.toContain("guarantee delivery tomorrow");
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  expect(adapter.send).toHaveBeenCalledTimes(2);
});

it("rejects an inbound decision when a newer message changes the terms",async()=>{
  const {home,incoming,adapter}=setup();
  const special={...incoming,id:"special",threadId:"special-thread",text:"Can you guarantee delivery tomorrow?",receivedAt:Date.now()-500};
  recordBusinessInbound("seller@example.com",special);
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  const [item]=inboundDealExceptions();
  recordBusinessInbound("seller@example.com",{...special,id:"new",text:"Stop",receivedAt:Date.now()});
  expect(()=>decideInboundDeal({id:item.id,account:item.account,revision:item.revision,decision:"approve",confirmed:true})).toThrow();
});

import {createDashboardServer} from "../dashboard/server.js";
vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
it("reviews an exception through the local inbox and resumes the exact enquiry after restart",async()=>{
  const {home,incoming,adapter}=setup();
  const special={...incoming,id:"special",threadId:"special-thread",text:"Can you guarantee delivery tomorrow?",receivedAt:Date.now()-500};
  recordBusinessInbound("seller@example.com",special);
  await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
  async function start(){
    const server=createDashboardServer();
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const address=server.address();
    if(!address || typeof address==="string")throw Error("No local address");
    return {server,origin:"http://127.0.0.1:"+address.port};
  }
  const close=(server:ReturnType<typeof createDashboardServer>)=>new Promise<void>(r=>server.close(()=>r()));
  let instance=await start();
  try{
    const data=await (await fetch(instance.origin+"/api/inbox/deal-exceptions")).json();
    expect(data.inbound).toHaveLength(1);
    const item=data.inbound[0];
    const body=JSON.stringify({kind:"inbound",id:item.id,account:item.account,revision:item.revision,decision:"approve",confirmed:true});
    const post=(origin:string)=>fetch(instance.origin+"/api/inbox/deal-exceptions",{
      method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body});
    expect((await post("https://other.example")).status).toBe(403);
    expect((await post(instance.origin)).status).toBe(200);
    expect((await post(instance.origin)).status).toBe(409);
    await close(instance.server);
    instance=await start();
    const restored=await (await fetch(instance.origin+"/api/inbox/deal-exceptions")).json();
    expect(restored.inbound).toHaveLength(0);
    adapter.readThread=async(_l,_t,record)=>record(special);
    await withSalesLock(home,lease=>runScopedInbound(lease,adapter));
    expect(communicationEffects().filter(e=>e.spec.replyId==="special")).toHaveLength(1);
  }finally{await close(instance.server);}
});
