import {execFile} from "node:child_process";
import {promisify} from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {createDashboardServer} from "../dashboard/server.js";
import {managerCommercialFunnel,commercialAcceptedOrderReferences,commercialDeliveryReferences} from "../commerce/commercial-funnel.js";
import {evaluateDecision} from "../commerce/commercial-decisions.js";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase,withFinance } from "../manual-finance.js";
import { setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders, managerQualifications } from "../commerce/customer-finder.js";
import { runDiscoverySchedules, type DiscoverySource } from "../commerce/discovery-scheduler.js";
import { operationStore } from "../commerce/commercial-mandate.js";
import { decideCommunication } from "../commerce/communication-mandate.js";
import { decideCommunicationChannel } from "../commerce/communication-channel.js";
import { selectServices, catalogueRevision } from "../commerce/service-mandate.js";
import { copySchema } from "../commerce/business-copies.js";
import { configureBusinessInbox } from "../commerce/business-sellers.js";
import { demandStore } from "../sales-demand.js";
import { withSales } from "../sales-store.js";
import { withSalesLock } from "../dispatch-lock.js";
import * as commercial from "../commerce/commercial-mandate.js";
import * as finance from "../manual-finance.js";
import * as business from "../integrations/business-sales.js";
import { bindIntroductionSeller, recordIntroductionPermission, revokeIntroductionPermission, prepareScopedIntroduction, runScopedIntroductions } from "../commerce/scoped-introductions.js";
import { communicationEffects } from "../commerce/communication-effects.js";
import { communicationMandate, revokeCommunication } from "../commerce/communication-mandate.js";
import { revokeCommunicationChannel } from "../commerce/communication-channel.js";
import { pauseFleet } from "../state/fleet-state.js";
import { claimBuyerContact, suppressBuyerContact } from "../commerce/portfolio-buyers.js";
import { recordScopedInbound, runScopedInbound } from "../commerce/scoped-inbound.js";
import { confirmFixtureReadiness } from "./fixtures/commercial-readiness-fixture.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
vi.mock("../commerce/growth-service.js", async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
const homes:string[]=[];
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();for(const h of homes.splice(0))rmSync(h,{recursive:true,force:true});});

async function setup(twoBusinesses=false,cohortSize=1){
  const home=mkdtempSync(join(tmpdir(),"mako-intro-"));homes.push(home);vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  if(!twoBusinesses)vi.spyOn(commercial,"commercialEnabled").mockReturnValue(true);
  const realFinanceOverview=finance.readFinanceOverview;
  if(!twoBusinesses)vi.spyOn(finance,"readFinanceOverview").mockReturnValue({bank:null,budget:{configured:true,reserveShortfallCents:0,availableCents:1000}} as ReturnType<typeof finance.readFinanceOverview>);
  vi.spyOn(business,"businessSalesStatus").mockReturnValue({connected:true,mailboxActive:true,email:"seller@example.com",pending:null,reservedMills:0,allowanceMills:100,costs:{send:2},
    pollComplete:true,pollError:false,lastPoll:Date.now()} as ReturnType<typeof business.businessSalesStatus>);
  const assignment={method:1,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
  const dir=await createConfiguredAgent({id:"mira",name:"Mira",instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"approved-mira"});
  const file=join(dir,"agent.json");const config=JSON.parse(readFileSync(file,"utf8"));
  writeFileSync(file,JSON.stringify({...config,providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
  withFinanceDatabase(db=>{
    db.exec(`CREATE TABLE worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
      CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
    db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run("approved-mira","mira",JSON.stringify({id:"mira",name:"Mira",instructions:"Manage",provider:"openai",approval:{jobId:"approved-mira",fingerprint:"abc",lessonIds:[],method:1,plan:1}}),JSON.stringify(assignment),"mira",1);
    db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run("approved-mira","mira","mira");
  });
  if(twoBusinesses){
    const assignment={method:2,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id:"sol",name:"Sol",instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"approved-sol"});
    const file=join(dir,"agent.json");const config=JSON.parse(readFileSync(file,"utf8"));
    writeFileSync(file,JSON.stringify({...config,providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase(db=>{
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run("approved-sol","sol",JSON.stringify({id:"sol",name:"Sol",instructions:"Manage",provider:"openai",approval:{jobId:"approved-sol",fingerprint:"abc",lessonIds:[],method:2,plan:1}}),JSON.stringify(assignment),"sol",2);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run("approved-sol","sol","sol");
    });
  }
  const now=Date.now();
  const team={key:"method-1-plan-1-v1",name:"North",brief:"CSV",managerId:"mira",startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"};
  reconcileVentures([team,...(twoBusinesses?[{...team,key:"method-2-plan-1-v1",name:"South",managerId:"sol"}]:[])],now);
  const finders=reconcileCustomerFinders();
  const finder=finders.find(f=>f.managerId==="mira")!;
  if(twoBusinesses){
    withFinance(f=>{
      f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
      f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.com",gst:"not-registered",approved:true});
    });
    // Start the actual portfolio clock in the disposable workspace.
    const chief=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review sales",openRouterKey:"fixture"});
    const chiefFile=join(chief,"agent.json");
    writeFileSync(chiefFile,JSON.stringify({...JSON.parse(readFileSync(chiefFile,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(chief,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>f.saveBudget({seedCents:4000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
  }
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withSales(db=>{
    demandStore(db);copySchema(db);
    db.prepare(`INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId)
      VALUES(1,'trial','Australia','inbound',?,360,1,'csv-cleanup')`).run(now);
    if(twoBusinesses){
      const parent=demandStore(db).start({serviceOnly:true,hypothesis:"Fixture parent",market:"AU",channel:"inbound",
        timeLimitMinutes:360,businessCeilingMills:100,offerVersion:"standard",lossLimitCents:0,usdRateCents:null,fxEvidence:null})!;
      db.prepare("UPDATE demand_experiments SET startedAt=? WHERE id=?").run(now-120000,parent.id);
      db.prepare("UPDATE demand_experiments SET parentId=? WHERE id=1").run(parent.id);
    }
    db.prepare(`INSERT INTO business_copies(id,template,brand,identity,snapshot,experimentId)
      VALUES('copy','csv-cleanup','North','north','{}',1)`).run();
  });
  configureBusinessInbox("copy","seller@example.com",true);
  if(twoBusinesses){
    const launch=Date.now()-60000;
    commercial.decideOperation(true,0,true,launch);
    confirmFixtureReadiness(launch);
    (await import("../commerce/commercial-launch-clock.js")).startCommercialClockIfReady(launch);
  }
  const recipients=Array.from({length:cohortSize},(_,i)=>cohortSize===1?"buyer@example.net":"buyer"+i+"@example.net");
  const source:DiscoverySource={id:"fixture-requests",kind:"requests",
    inventory:()=>({key:"fixture",permission:"Owner-approved isolated requests",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
    async read({businessId}){return {nextCursor:null,costCents:0,prospects:Array.from({length:cohortSize},(_,i)=>({
      identity:businessId===finder.businessId?recipients[i]:"private@example.net",
      source:cohortSize===1?"request:"+businessId:"request:"+businessId+":"+i,observedAt:now-1000,fit:"CSV cleanup",need:"Please clean our CSV",
      sourceKind:"request" as const,offerId:"csv-cleanup",fitEvidence:"supported",contact:"unknown" as const}))};}};
  await runDiscoverySchedules(now,[source]);
  const buyer=managerQualifications(finder.businessId,finder.managerId,0,Date.now(),"csv-cleanup")[0];
  operationStore(true,db=>{
    db.exec(`CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER,revision INTEGER)`);
    db.prepare("INSERT INTO discovery_trial_bindings VALUES(?,1,'csv-cleanup',1,?,1)").run(finder.businessId,now);
  });
  decideCommunication({businessId:finder.businessId,seller:"seller@example.com",offerId:"csv-cleanup",
    recipients,channel:"email",classes:["introduction","reply"],maxPerRecipient:10,windowHours:24,maxPerWindow:cohortSize===1?5:20,expiresAt:now+86400000},0,true);
  decideCommunicationChannel({businessId:finder.businessId,seller:"seller@example.com",offerId:"csv-cleanup",revision:1,
    lawfulBasis:"Owner reviewed Australian requested email",platformBasis:"Provider permits requested email",expiresAt:now+86400000,approved:true});
  const permission={businessId:finder.businessId,buyerId:buyer.buyerId,offerId:"csv-cleanup",recipient:"buyer@example.net",
    evidence:"Buyer requested a CSV cleanup quote at this address",expiresAt:now+86400000,confirmed:true};
  const adapter={send:vi.fn(async()=>({id:"sent-1",threadId:"thread-1"})),confirm:vi.fn(async()=>null)};
  bindIntroductionSeller({businessId:finder.businessId,copyId:"copy",confirmed:true,revision:0});
  return {home,finder,finders,buyer,permission,adapter,realFinanceOverview};
}
it("sends one qualified introduction under standing authority and records its exact effect",async()=>{
  const {home,permission,adapter}=await setup();
  recordIntroductionPermission(permission);
  await withSalesLock(home,async lease=>{
    await runScopedIntroductions(lease,adapter);
    await runScopedIntroductions(lease,adapter);
  });
  expect(adapter.send).toHaveBeenCalledTimes(1);
  expect(communicationEffects()[0]).toMatchObject({state:"sent",revision:1,spec:{recipient:"buyer@example.net",offerId:"csv-cleanup",messageClass:"introduction"}});
  expect(communicationEffects()[0].spec.body).toContain("Reply stop to opt out.");
});
it("never treats a qualified public address as permission",async()=>{
  const {home,adapter}=await setup();
  await withSalesLock(home,lease=>runScopedIntroductions(lease,adapter));
  expect(adapter.send).not.toHaveBeenCalled();
});
it.each(["withdrawal","pause","lockdown","channel","revision","expiry","ownership","suppression"] as const)(
  "blocks a queued introduction after %s",async condition=>{
    const {home,finder,buyer,permission,adapter}=await setup();
    recordIntroductionPermission(permission);
    const queued=prepareScopedIntroduction(finder.businessId,buyer.buyerId);
    expect(queued.state).toBe("queued");
    if(condition==="withdrawal")revokeIntroductionPermission(finder.businessId,buyer.buyerId,true);
    if(condition==="pause")pauseFleet(true);
    if(condition==="lockdown")vi.spyOn(commercial,"commercialEnabled").mockReturnValue(false);
    if(condition==="channel")revokeCommunicationChannel(finder.businessId,"seller@example.com");
    if(condition==="revision")revokeCommunication(finder.businessId,"seller@example.com",1);
    if(condition==="expiry")vi.spyOn(Date,"now").mockReturnValue(permission.expiresAt+1);
    if(condition==="ownership")expect(claimBuyerContact("other-business","buyer@example.net")).toBe("allowed");
    if(condition==="suppression")suppressBuyerContact("buyer@example.net");
    await withSalesLock(home,lease=>runScopedIntroductions(lease,adapter));
    expect(adapter.send).not.toHaveBeenCalled();
    expect(communicationEffects()[0].state).not.toBe("sent");
  });
it("reconciles an uncertain send by its original identity without resending",async()=>{
  const {home,permission,adapter}=await setup();
  recordIntroductionPermission(permission);
  adapter.send.mockRejectedValueOnce(Error("timeout"));
  await withSalesLock(home,lease=>runScopedIntroductions(lease,adapter));
  const effect=communicationEffects()[0];
  expect(effect.state).toBe("unconfirmed");
  adapter.confirm.mockResolvedValueOnce({id:"confirmed",threadId:"thread-1"} as never);
  await withSalesLock(home,lease=>runScopedIntroductions(lease,adapter));
  expect(adapter.send).toHaveBeenCalledTimes(1);
  expect(adapter.confirm).toHaveBeenCalledWith(expect.anything(),effect.spec,effect.id);
  expect(communicationEffects()[0]).toMatchObject({id:effect.id,state:"sent",receipt:{id:"confirmed"}});
});
it("routes a buyer reply to the original operating Business and mailbox",async()=>{
  const {home,finder,permission,adapter}=await setup();
  recordIntroductionPermission(permission);
  await withSalesLock(home,lease=>runScopedIntroductions(lease,adapter));
  recordScopedInbound("seller@example.com",{id:"reply-1",threadId:"thread-1",from:"buyer@example.net",
    subject:"Re: [North] CSV cleanup",text:"What is your price?",receivedAt:Date.now()});
  const send=vi.fn(async()=>({id:"reply-sent",threadId:"thread-1"}));
  await withSalesLock(home,lease=>runScopedInbound(lease,{send,readThread:async()=>{},confirm:async()=>null}));
  expect(send).toHaveBeenCalledTimes(1);
  expect(communicationEffects().find(e=>e.spec.messageClass==="reply")).toMatchObject({
    state:"sent",spec:{businessId:finder.businessId,seller:"seller@example.com",threadId:"thread-1",replyId:"reply-1"}});
});

it("keeps an authenticated introduction reply with the original Business for quoting",async()=>{
  const {home,finder,permission,adapter}=await setup();
  recordIntroductionPermission(permission);
  await withSalesLock(home,lease=>runScopedIntroductions(lease,adapter));
  const {recordBusinessInbound,salesLeads,salesLead,qualifySalesLead,defaultSalesDraft}=await import("../sales.js");
  const message={id:"request-quote",threadId:"thread-1",from:"buyer@example.net",
    subject:"Re: [North] CSV cleanup",text:"Please send a quote for CSV cleanup.",receivedAt:Date.now()};
  recordBusinessInbound("seller@example.com",message);
  recordBusinessInbound("seller@example.com",message);
  const leads=salesLeads();
  expect(leads).toHaveLength(1);
  expect(salesLead(leads[0].id).enquiry).toMatchObject({account:"seller@example.com",threadId:"thread-1",from:"buyer@example.net"});
  expect(salesLead(leads[0].id).messages).toHaveLength(0);
  // The fixture's funded team represents the bound service trial.
  const now=Date.now();
  reconcileVentures([
    {key:"method-1-plan-1-v1",name:"North",brief:"CSV",managerId:"mira",startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"},
    {key:"demand:1",name:"North trial",brief:"CSV",startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"}
  ],now);
  withSales(db=>{
    const parent=demandStore(db).start({serviceOnly:true,hypothesis:"Fixture parent",market:"AU",
      channel:"inbound",timeLimitMinutes:360,businessCeilingMills:100,offerVersion:"standard",
      lossLimitCents:0,usdRateCents:null,fxEvidence:null})!;
    db.prepare("UPDATE demand_experiments SET startedAt=? WHERE id=?").run(Date.now()-10000,parent.id);
    db.prepare("UPDATE demand_experiments SET parentId=?,startedAt=? WHERE id=1").run(parent.id,Date.now()-5000);
  });
  qualifySalesLead(leads[0].id,"buyer@example.net","Buyer requested a quote for this offer");
  const draft=defaultSalesDraft(leads[0].id);
  expect(draft.body).toContain("North · CSV cleanup");
  expect(finder.businessId).toBeTruthy();
});

it("runs a scoped enquiry through owner review, exact USD quote, settlement and buyer delivery",async()=>{
  const {home,finder,finders,permission,adapter}=await setup(true);
  expect(finders).toHaveLength(2);
  const privateFinder=finders.find(f=>f.managerId==="sol")!;
  expect(managerQualifications(privateFinder.businessId,privateFinder.managerId,0,Date.now(),"csv-cleanup")[0]?.evidence.identity).toBe("private@example.net");
  expect(()=>managerQualifications(privateFinder.businessId,finder.managerId,0,Date.now(),"csv-cleanup")).toThrow();
  const {createDashboardServer}=await import("../dashboard/server.js");
  const {createDeliveryServer}=await import("../dashboard/service-delivery.js");
  const {recordBusinessInbound,salesLeads}=await import("../sales.js");
  const {recordProposalCapacity}=await import("../commerce/service-proposals.js");
  const {withFinance}=await import("../manual-finance.js");
  const listen=async(server:import("node:http").Server)=>{
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const a=server.address();if(!a||typeof a==="string")throw Error("No listener");
    return "http://127.0.0.1:"+a.port;
  };
  const close=async(server:import("node:http").Server)=>{
    server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
  };
  let ownerServer=createDashboardServer(),buyerServer=createDeliveryServer("https://buyer.example.invalid");
  vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN","https://buyer.example.invalid");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_live_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_LIVE","1");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT","acct_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ABN","51824753556");
  const realFetch=globalThis.fetch;
  const sessions=new Map<string,Record<string,unknown>>();
  let settled=false,wrongSeller=false,refund=0;
  vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const u=String(input);
    if(!u.startsWith("https://api.stripe.com/")){
      if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(u))throw Error("Unexpected external request in isolated journey");
      return realFetch(input,init);
    }
    const path=new URL(u).pathname;
    const reply=(v:unknown)=>new Response(JSON.stringify(v),{status:200});
    if(path==="/v1/account")return reply({object:"account",id:wrongSeller?"acct_other":"acct_fixture",charges_enabled:true});
    if(path==="/v1/checkout/sessions" && init?.method==="POST"){
      const d=init.body as URLSearchParams;
      const n=sessions.size+1;
      const session={object:"checkout.session",id:"cs_live_fixture"+n,livemode:true,mode:"payment",
        client_reference_id:d.get("client_reference_id"),customer_email:d.get("customer_email"),
        amount_total:Number(d.get("line_items[0][price_data][unit_amount]")),currency:d.get("line_items[0][price_data][currency]"),
        metadata:{reference:d.get("metadata[reference]"),binding:d.get("metadata[binding]")},
        url:"https://checkout.stripe.com/c/pay/fixture",status:"open",payment_status:"unpaid",payment_intent:null};
      sessions.set(String(n),session);
      return reply(session);
    }
    const n=/([0-9]+)$/.exec(path)?.[1],session=n?sessions.get(n):undefined;
    if(!n || !session)throw Error("Unknown isolated payment");
    if(path.startsWith("/v1/checkout/sessions/"))return reply({...session,status:settled?"complete":"open",
      payment_status:settled?"paid":"unpaid",payment_intent:settled?"pi_fixture"+n:null});
    if(path.startsWith("/v1/payment_intents/"))return reply({object:"payment_intent",id:"pi_fixture"+n,livemode:true,
      amount:session.amount_total,amount_received:session.amount_total,currency:"usd",metadata:session.metadata,
      status:"succeeded",latest_charge:"ch_fixture"+n});
    if(path.startsWith("/v1/charges/"))return reply({object:"charge",id:"ch_fixture"+n,payment_intent:"pi_fixture"+n,livemode:true,
      amount:session.amount_total,amount_captured:session.amount_total,currency:"usd",created:Math.floor(Date.now()/1000),
      disputed:false,refunded:false,amount_refunded:refund,captured:true,paid:true,status:"succeeded",balance_transaction:"txn_fixture"+n});
    if(path.startsWith("/v1/balance_transactions/"))return reply({object:"balance_transaction",id:"txn_fixture"+n,
      source:"ch_fixture"+n,amount:session.amount_total,currency:"usd",status:"available",fee:100});
    throw Error("Unexpected isolated provider request");
  }));
  const sent:string[]=[];
  vi.spyOn(business,"requireBusinessSendBudget").mockImplementation(()=>{});
  vi.spyOn(business,"readBusinessThread").mockResolvedValue();
  vi.spyOn(business,"sendBusinessMail").mockImplementation(async(_lease,out)=>{
    if(out.body.includes("Reply stop to opt out.") && !out.body.includes("I accept csv-cleanup USD"))return adapter.send();
    sent.push(out.body);return {id:"quote-sent-"+sent.length,threadId:"thread-1"};
  });
  try{
    let owner=await listen(ownerServer),buyer=await listen(buyerServer);
    const restart=async()=>{
      await close(ownerServer);await close(buyerServer);
      ownerServer=createDashboardServer();buyerServer=createDeliveryServer("https://buyer.example.invalid");
      owner=await listen(ownerServer);buyer=await listen(buyerServer);
    };
    const post=async(base:string,path:string,body:object,origin=base)=>{
      const r=await fetch(base+path,{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify(body)});
      const value=await r.json().catch(()=>null);
      return {status:r.status,value};
    };
    const action=async(path:string,body:object)=>{
      const r=await post(owner,path,body);expect(r.status,JSON.stringify(r.value)).toBe(200);return r.value;
    };
    const processSnapshot=async(token?:string)=>{
      const {stdout}=await promisify(execFile)(process.execPath,["--import","tsx",
        "src/__tests__/fixtures/commercial-process-snapshot.ts",...(token?[token]:[])],
        {env:{...process.env,SNAPSHOT_BUSINESS:finder.businessId,ARCHIPELAGO_OPENAI_KEY:undefined,ARCHIPELAGO_BUSINESS_MCP_KEY:undefined},
          timeout:15000,maxBuffer:4*1024*1024});
      const line=stdout.split("\n").find(x=>x.startsWith("SNAPSHOT "));
      if(!line)throw Error("No process snapshot");
      return JSON.parse(line.slice(9));
    };
    const services="/api/commercial-operation/services";
    const intro=recordIntroductionPermission(permission);
    const {decideOperation}=await import("../commerce/commercial-mandate.js");
    const {salesTick}=await import("../dashboard/sales-service.js");
    vi.spyOn(business,"checkBusinessMail").mockResolvedValue();
    vi.spyOn(business,"requireBusinessSendBudget").mockImplementation(()=>{});
    vi.spyOn(business,"confirmBusinessMail").mockResolvedValue(null);
    decideOperation(false,1,false);
    await salesTick();
    expect(adapter.send).not.toHaveBeenCalled();
    decideOperation(true,2,true);
    expect(commercial.commercialEnabled()).toBe(true);
    await salesTick();
    await salesTick();
    expect(adapter.send).toHaveBeenCalledTimes(1);
    const sentSnapshot=await processSnapshot();
    expect(sentSnapshot.finder.introductions.effects.filter((e:{state:string})=>e.state==="sent")).toHaveLength(1);
    await restart();
    const request={id:"request-quote",threadId:"thread-1",from:"buyer@example.net",subject:"Re: [North] CSV cleanup",
      text:"Please send a quote for CSV cleanup.",receivedAt:Date.now()};
    recordBusinessInbound("other-seller@example.com",{...request,id:"wrong-seller"});
    recordBusinessInbound("seller@example.com",{...request,id:"wrong-buyer",threadId:"other-thread",from:"other-buyer@example.net"});
    expect(salesLeads()).toHaveLength(0);
    recordBusinessInbound("seller@example.com",request);
    const inboundAdapter={readThread:async()=>{},send:vi.fn(async()=>({id:"clarification",threadId:"thread-1"})),confirm:async()=>null};
    await withSalesLock(home,lease=>runScopedInbound(lease,inboundAdapter));
    const exceptions=(await (await fetch(owner+"/api/inbox/deal-exceptions")).json()).inbound;
    expect(exceptions).toHaveLength(1);
    await action("/api/inbox/deal-exceptions",{kind:"inbound",id:request.id,account:"seller@example.com",
      revision:exceptions[0].revision,decision:"revise",response:"scope",confirmed:true});
    await withSalesLock(home,lease=>runScopedInbound(lease,inboundAdapter));
    expect(inboundAdapter.send).toHaveBeenCalledTimes(1);
    await restart();
    const lead=salesLeads()[0];
    const now=Date.now();
    reconcileVentures([
      {key:"method-1-plan-1-v1",name:"North",brief:"CSV",managerId:"mira",startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"},
      {key:"method-2-plan-1-v1",name:"South",brief:"CSV",managerId:"sol",startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"},
      {key:"demand:1",name:"North trial",brief:"CSV",startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"}
    ],now);
    withSales(db=>{
      db.prepare("UPDATE demand_experiments SET startedAt=? WHERE id=1").run(Date.now()-5000);
    });
    (await import("../commerce/commercial-launch-clock.js")).startCommercialClockIfReady(Date.now()-60000);
    const capacity={serviceId:"csv-cleanup",minutes:30,hourlyCents:6000,otherCents:100,availableMinutes:600,
      turnaroundHours:48,validUntil:Date.now()+86400000,evidence:"Measured fixture",approved:true};
    recordProposalCapacity(capacity);
    recordProposalCapacity({...capacity,currency:"USD",maxPriceCents:300000,taxBps:0,taxEvidence:"Fixture tax review"});
    await action("/api/sales",{action:"qualify",id:lead.id,email:"buyer@example.net",
      consent:"Buyer explicitly requested the quote in the original thread",approved:true});
    const draft=await action("/api/sales",{action:"draft",id:lead.id});
    await action(services,{action:"revise",messageId:draft.id,currency:"USD",priceCents:250000,turnaroundHours:48,approved:true});
    const {salesLead}=await import("../sales.js");
    const quote=salesLead(lead.id).messages[0];
    const line=quote.body.split("\n").find(s=>s.startsWith("I accept csv-cleanup USD"))!;
    expect(line).toBeTruthy();
    await action("/api/sales",{action:"send",id:quote.id,approved:true,qualifiedQuote:true,currency:"USD"});
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(line);
    await restart();
    expect(communicationEffects().find(e=>e.spec.slot.startsWith("proposal:"))?.spec.businessId).toBe(finder.businessId);
    recordBusinessInbound("seller@example.com",{...request,id:"accepted-quote",text:line,receivedAt:Date.now()});
    await withSalesLock(home,lease=>runScopedInbound(lease,inboundAdapter));
    expect(inboundAdapter.send).toHaveBeenCalledTimes(1);
    const status=await (await fetch(owner+services)).json();
    const accepted=status.requests.find((r:{replyId:string})=>r.replyId==="accepted-quote");
    expect(accepted).toBeTruthy();
    const order=await action(services,{action:"issue",...accepted,input:"city,count\nPerth,2\nPerth,2",approved:true,inputApproved:true});
    const {reference,token}=order;
    const attribution=()=>{
      const at=Date.now(),{businessId,managerId}=finder;
      const cohort=managerCommercialFunnel(businessId,managerId,at).find(c=>c.trialId===1)!;
      const count=(name:string)=>cohort.stages.find(stage=>stage.name===name)?.count;
      return {accepted:count("accepted quote"),paid:count("payment"),delivered:count("delivery"),
        orders:commercialAcceptedOrderReferences(businessId,managerId,at),
        transmitted:commercialDeliveryReferences(businessId,managerId,at)};
    };
    expect(attribution()).toEqual({accepted:1,paid:0,delivered:0,orders:[reference],transmitted:[]});
    expect(()=>commercialDeliveryReferences(finder.businessId,privateFinder.managerId)).toThrow("Manager scope denied");
    const issued=await processSnapshot(token);
    expect(issued.buyer.availability).not.toBe("available");
    const checkout={action:"checkout",reference,provider:"stripe",approved:true};
    wrongSeller=true;
    expect((await post(owner,services,checkout)).status).toBe(409);
    wrongSeller=false;
    await action(services,checkout);
    const checkedOut=await processSnapshot(token);
    expect(checkedOut.buyer.availability).not.toBe("available");
    const buyerPost=(path:string,body:object)=>post(buyer,path,{token,...body},"https://buyer.example.invalid");
    expect((await buyerPost("/order/status",{})).value.availability).not.toBe("available");
    settled=true;
    await action(services,{action:"reconcile-checkout",reference,approved:true});
    const reconciled=await processSnapshot(token);
    expect(reconciled.buyer.availability).toBe("available");
    await restart();
    const live=async()=>{
      const response=await fetch(owner+"/api/mako-live");
      expect(response.status).toBe(200);return response.json();
    };
    expect((await live()).orders).toHaveLength(0);
    let board=await (await fetch(owner+"/api/portfolio-scoreboard")).json();
    expect(board.independenceReview).toHaveLength(1);
    await action("/api/portfolio-scoreboard/independence",{reference,buyerIdentity:"Independent fixture buyer",
      evidence:"Verified distinct fixture organisation",independent:true,approved:true,supersedes:null});
    board=await (await fetch(owner+"/api/portfolio-scoreboard")).json();
    expect(board.customer).toMatchObject({currency:"USD",netCents:250000});
    const firstLive=await live();
    expect(firstLive.unavailable).toEqual([]);
    expect(firstLive.orders).toHaveLength(1);
    expect(firstLive.orders[0]).toMatchObject({cents:250000,refunds:0});
    expect(JSON.stringify(firstLive)).not.toMatch(/buyer@example|acct_fixture|51824753556/);
    const download=await fetch(buyer+"/download",{method:"POST",headers:{"content-type":"application/json",origin:"https://buyer.example.invalid"},
      body:JSON.stringify({token})});
    expect(download.status).toBe(200);
    expect((await download.text()).match(/Perth/g)).toHaveLength(1);
    expect(attribution()).toEqual({accepted:1,paid:1,delivered:0,orders:[reference],transmitted:[reference]});
    expect((await buyerPost("/order/accept",{version:1})).status).toBe(200);
    expect(attribution()).toEqual({accepted:1,paid:1,delivered:1,orders:[reference],transmitted:[reference]});
    expect((await processSnapshot(token)).buyer.acceptance).toBe("accepted");
    const {refreshCommercialDeliveryLessons,managerDeliveryLearningContext}=await import("../commerce/commercial-delivery-learning.js");
    refreshCommercialDeliveryLessons();
    const lessons=(await processSnapshot()).finder.deliveryLessons;
    expect(lessons).toHaveLength(1);
    await action("/api/commercial-operation",{action:"delivery-lesson-review",businessId:finder.businessId,
      version:lessons[0].version,decision:"promote",confirmed:true});
    expect((await processSnapshot()).finder.deliveryLessons[0].status).toBe("active");
    expect(managerDeliveryLearningContext(finder.businessId,finder.managerId)).toContain("delivery-verification");
    expect((await buyerPost("/order/status",{})).value.acceptance).toBe("accepted");
    await restart();
    expect((await fetch(buyer+"/download",{method:"POST",headers:{"content-type":"application/json",origin:owner},
      body:JSON.stringify({token})})).status).toBe(404);
    // A fresh request on the original thread produces a separately accepted
    // quote and payment. No repeat credit is inferred from the first order.
    recordBusinessInbound("seller@example.com",{...request,id:"repeat-request",receivedAt:Date.now()});
    const repeatDraft=await action("/api/sales",{action:"draft",id:lead.id});
    await action(services,{action:"revise",messageId:repeatDraft.id,currency:"USD",priceCents:250000,turnaroundHours:48,approved:true});
    const repeatQuote=salesLead(lead.id).messages.find(m=>m.id===repeatDraft.id)!;
    const repeatLine=repeatQuote.body.split("\n").find(s=>s.startsWith("I accept csv-cleanup USD"))!;
    expect(repeatLine).not.toBe(line);
    await action("/api/sales",{action:"send",id:repeatQuote.id,approved:true,qualifiedQuote:true,currency:"USD"});
    recordBusinessInbound("seller@example.com",{...request,id:"repeat-accepted",text:repeatLine,receivedAt:Date.now()});
    const repeatStatus=await (await fetch(owner+services)).json();
    const repeatRequest=repeatStatus.requests.find((r:{replyId:string})=>r.replyId==="repeat-accepted");
    expect(repeatRequest).toBeTruthy();
    const repeat=await action(services,{action:"issue",...repeatRequest,input:"city,count\nSydney,3",approved:true,inputApproved:true});
    expect(repeat.reference).not.toBe(reference);
    settled=false;
    await action(services,{action:"checkout",reference:repeat.reference,provider:"stripe",approved:true});
    settled=true;
    await action(services,{action:"reconcile-checkout",reference:repeat.reference,approved:true});
    await action("/api/portfolio-scoreboard/independence",{reference:repeat.reference,buyerIdentity:"Independent fixture buyer",
      evidence:"Same verified organisation",independent:true,approved:true,supersedes:null});
    const second=await fetch(buyer+"/download",{method:"POST",headers:{"content-type":"application/json",origin:"https://buyer.example.invalid"},
      body:JSON.stringify({token:repeat.token})});
    expect(second.status).toBe(200);
    expect(await second.text()).toContain("Sydney");
    const acceptedRepeat=await post(buyer,"/order/accept",{token:repeat.token,version:1},"https://buyer.example.invalid");
    expect(acceptedRepeat.status).toBe(200);
    expect((await processSnapshot(repeat.token)).buyer.acceptance).toBe("accepted");
    const {reconcileCustomerRepeats,retentionSnapshot}=await import("../commerce/customer-retention.js");
    reconcileCustomerRepeats();
    expect(retentionSnapshot().links).toContainEqual(expect.objectContaining({
      reference:repeat.reference,originalReference:reference,repeatCents:250000,currency:"USD"}));
    expect(retentionSnapshot().orderCohorts).toContainEqual(expect.objectContaining({
      currency:"USD",paidBuyers:1,repeatBuyers:1,deliveredOrders:2,netCents:500000,repeatCents:250000}));
    board=await (await fetch(owner+"/api/portfolio-scoreboard")).json();
    expect(board.customer.netCents).toBe(500000);
    expect((await live()).orders).toHaveLength(2);
    refund=50000;
    await action(services,{action:"reconcile-checkout",reference:repeat.reference,approved:true});
    board=await (await fetch(owner+"/api/portfolio-scoreboard")).json();
    expect(board.customer).toMatchObject({netCents:450000,refundedCents:50000});
    const correctedLive=await live();
    expect(correctedLive.orders).toHaveLength(2);
    expect(correctedLive.orders).toContainEqual(expect.objectContaining({key:firstLive.orders[0].key,cents:250000,refunds:0}));
    expect(correctedLive.orders).toContainEqual(expect.objectContaining({cents:250000,refunds:50000}));
    expect(retentionSnapshot().links[0].repeatCents).toBe(200000);
    expect(retentionSnapshot().orderCohorts).toContainEqual(expect.objectContaining({
      currency:"USD",paidBuyers:1,repeatBuyers:1,deliveredOrders:2,netCents:450000,repeatCents:200000}));
    expect(intro.enabled).toBe(1);
  }finally{await close(ownerServer);await close(buyerServer);vi.unstubAllGlobals();}
},120000);

it("keeps a small permitted cohort inconclusive and distinguishes explicit buyer rejection",async()=>{
  const {home,finder}=await setup(true,10);
  withSales(db=>{
    db.prepare("UPDATE demand_experiments SET startedAt=? WHERE id=1").run(Date.now()-5000);
  });
  (await import("../commerce/commercial-launch-clock.js")).startCommercialClockIfReady(Date.now()-60000);
  const buyers=managerQualifications(finder.businessId,finder.managerId,0,Date.now(),"csv-cleanup");
  const server=createDashboardServer();
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const address=server.address();
  if(!address || typeof address==="string")throw Error("No local listener.");
  const origin="http://127.0.0.1:"+address.port;
  const post=(body:object)=>fetch(origin+"/api/commercial-operation",{method:"POST",
    headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
  const action=async(body:object)=>{
    const response=await post(body);
    const result=await response.json();
    expect(response.status,JSON.stringify(result)).toBe(200);
    return result;
  };
  const read=async()=>{
    const params=new URLSearchParams({detail:"1",businessId:finder.businessId,trialId:"1",source:"fixture-requests"});
    const response=await fetch(origin+"/api/commercial-proof/funnel?"+params);
    expect(response.status).toBe(200);
    return (await response.json()).cohort;
  };
  const scoreboard=async()=>{
    const response=await fetch(origin+"/api/portfolio-scoreboard");
    expect(response.status).toBe(200);
    return response.json();
  };
  const decide=(cohort:Awaited<ReturnType<typeof read>>)=>evaluateDecision({
    launch:Date.now()-48*3600000,now:Date.now(),netCents:0,refundCents:0,reversedCents:0,bank:null,
    unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,days:[],cohorts:[cohort]
  }).pivots[0];
  const adapter={send:vi.fn(async(_lease:unknown,spec:{recipient:string})=>({
    id:"sent-"+spec.recipient,threadId:"thread-"+spec.recipient})),confirm:vi.fn(async()=>null)};
  const permit=async(i:number)=>action({action:"introduction-permission",confirmed:true,
    businessId:finder.businessId,buyerId:buyers[i].buyerId,offerId:"csv-cleanup",
    recipient:buyers[i].evidence.identity,evidence:"Buyer requested a CSV cleanup quote",expiresAt:Date.now()+86400000});
  const send=()=>withSalesLock(home,lease=>runScopedIntroductions(lease,adapter));
  try{
    expect(buyers).toHaveLength(10);
    const before=await scoreboard();
    for(let i=0;i<3;i++)await permit(i);
    await send();
    const small=await read();
    expect(small).toMatchObject({evidenceStrength:"inconclusive",conversion:{exposed:3,paid:0},
      bottleneck:{stage:"engagement"}});
    expect(decide(small).action).toMatchObject({variable:"observe",conclusive:false,
      test:expect.stringContaining("inconclusive")});
    for(let i=3;i<10;i++)await permit(i);
    await send();
    expect(adapter.send).toHaveBeenCalledTimes(10);
    const unanswered=await read();
    expect(unanswered).toMatchObject({evidenceStrength:"observed",conversion:{exposed:10,paid:0},
      bottleneck:{stage:"engagement"}});
    expect(decide(unanswered).action).toMatchObject({variable:"message",conclusive:true});
    for(let i=0;i<10;i++)recordScopedInbound("seller@example.com",{
      id:"decline-"+i,threadId:"thread-"+buyers[i].evidence.identity,from:buyers[i].evidence.identity,
      subject:"Re: [North] CSV cleanup",text:"Not interested. Please stop emailing.",receivedAt:Date.now()
    });
    const rejected=await read();
    expect(rejected).toMatchObject({evidenceStrength:"observed",conversion:{exposed:10,paid:0},
      bottleneck:{stage:"quotes"}});
    expect(rejected.stages.find((s:{name:string})=>s.name==="engagement")?.count).toBe(10);
    expect(decide(rejected).action).toMatchObject({variable:"offer",conclusive:true});
    const withdrawn=managerQualifications(finder.businessId,finder.managerId,0,Date.now(),"csv-cleanup");
    expect(withdrawn.map(b=>b.buyerId).sort()).toEqual(buyers.map(b=>b.buyerId).sort());
    expect(withdrawn.every(b=>b.evidence.contact==="denied")).toBe(true);
    for(const buyer of buyers){
      const retry=await post({action:"introduction-permission",confirmed:true,businessId:finder.businessId,
        buyerId:buyer.buyerId,offerId:"csv-cleanup",recipient:buyer.evidence.identity,
        evidence:"Old request",expiresAt:Date.now()+86400000});
      expect(retry.status).toBe(409);
    }
    await send();
    expect(adapter.send).toHaveBeenCalledTimes(10);
    const after=await scoreboard();
    expect(after.customer).toEqual(before.customer);
    const live=async()=>{
      const response=await fetch(origin+"/api/mako-live");
      expect(response.status).toBe(200);return (await response.json()).orders;
    };
    const boardBefore=await scoreboard();
    expect(boardBefore.launch).toEqual(expect.any(Number));
    expect(boardBefore.customer).toMatchObject({netCents:0,refundedCents:0});
    const ordersBefore=await live();
    expect(ordersBefore).toEqual([]);
    const scope={businessId:finder.businessId,trialId:1,source:"fixture-requests",
      deadline:boardBefore.milestones[0].deadline};
    const now=Date.now(),e=(value:number)=>({value,source:"Isolated capacity rehearsal",observedAt:now});
    const evidence={reachableBuyers:e(20),deliverySlots:e(3),settlementDelayMs:e(3600000)};
    const url=origin+"/api/commercial-proof/feasibility";
    const save=await fetch(url,{method:"POST",headers:{origin,"content-type":"application/json"},
      body:JSON.stringify({scope,evidence,confirmed:true})});
    expect(save.status,await save.text()).toBe(200);
    const params=new URLSearchParams({detail:"1",businessId:scope.businessId,trialId:String(scope.trialId),
      source:scope.source,deadline:String(scope.deadline)});
    const response=await fetch(url+"?"+params);
    expect(response.status).toBe(200);
    const saved=await response.json();
    expect(saved.cohort).toMatchObject({planningScope:scope,scenario:{evidence:{...evidence,
      priceUsdCents:null,conversion:{value:{exposed:10,paid:0}}},
      ceilingCents:null,limitingFactor:"unknown"}});
    const {checkedAt:_beforeTime,...beforeScore}=boardBefore;
    const {checkedAt:_afterTime,...afterScore}=await scoreboard();
    expect(afterScore).toEqual(beforeScore);
    expect(await live()).toEqual(ordersBefore);
  }finally{
    server.closeAllConnections();
    await new Promise<void>(r=>server.close(()=>r()));
  }
});
