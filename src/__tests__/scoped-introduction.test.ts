import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders, handoffProspect, managerQualifications } from "../commerce/customer-finder.js";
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

vi.mock("../commerce/growth-service.js", async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
const homes:string[]=[];
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();for(const h of homes.splice(0))rmSync(h,{recursive:true,force:true});});

async function setup(){
  const home=mkdtempSync(join(tmpdir(),"mako-intro-"));homes.push(home);vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.spyOn(commercial,"commercialEnabled").mockReturnValue(true);
  vi.spyOn(finance,"readFinanceOverview").mockReturnValue({bank:null,budget:{configured:true,reserveShortfallCents:0,availableCents:1000}} as ReturnType<typeof finance.readFinanceOverview>);
  vi.spyOn(business,"businessSalesStatus").mockReturnValue({mailboxActive:true,email:"seller@example.com",pending:null,reservedMills:0,allowanceMills:100,costs:{send:2},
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
  const now=Date.now();
  reconcileVentures([{key:"method-1-plan-1-v1",name:"North",brief:"CSV",managerId:"mira",startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"}],now);
  const finder=reconcileCustomerFinders()[0];
  handoffProspect(finder.businessId,finder.id,{identity:"buyer@example.net",source:"request:1",observedAt:now-1000,fit:"CSV cleanup",need:"Please clean our CSV",sourceKind:"request",offerId:"csv-cleanup",fitEvidence:"supported",contact:"unknown"});
  const buyer=managerQualifications(finder.businessId,finder.managerId,0,Date.now(),"csv-cleanup")[0];
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withSales(db=>{
    demandStore(db);copySchema(db);
    db.prepare(`INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId)
      VALUES(1,'trial','Australia','inbound',?,360,1,'csv-cleanup')`).run(now);
    db.prepare(`INSERT INTO business_copies(id,template,brand,identity,snapshot,experimentId)
      VALUES('copy','csv-cleanup','North','north','{}',1)`).run();
  });
  configureBusinessInbox("copy","seller@example.com",true);
  operationStore(true,db=>{
    db.exec(`CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER,revision INTEGER)`);
    db.prepare("INSERT INTO discovery_trial_bindings VALUES(?,1,'csv-cleanup',1,?,1)").run(finder.businessId,now);
  });
  decideCommunication({businessId:finder.businessId,seller:"seller@example.com",offerId:"csv-cleanup",
    recipients:["buyer@example.net"],channel:"email",classes:["introduction","reply"],maxPerRecipient:2,windowHours:24,maxPerWindow:5,expiresAt:now+86400000},0,true);
  decideCommunicationChannel({businessId:finder.businessId,seller:"seller@example.com",offerId:"csv-cleanup",revision:1,
    lawfulBasis:"Owner reviewed Australian requested email",platformBasis:"Provider permits requested email",expiresAt:now+86400000,approved:true});
  const permission={businessId:finder.businessId,buyerId:buyer.buyerId,offerId:"csv-cleanup",recipient:"buyer@example.net",
    evidence:"Buyer requested a CSV cleanup quote at this address",expiresAt:now+86400000,confirmed:true};
  const adapter={send:vi.fn(async()=>({id:"sent-1",threadId:"thread-1"})),confirm:vi.fn(async()=>null)};
  bindIntroductionSeller({businessId:finder.businessId,copyId:"copy",confirmed:true,revision:0});
  return {home,finder,buyer,permission,adapter};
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
    if(condition==="expiry")permission.expiresAt=Date.now()+1000;
    recordIntroductionPermission(permission);
    prepareScopedIntroduction(finder.businessId,buyer.buyerId);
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
