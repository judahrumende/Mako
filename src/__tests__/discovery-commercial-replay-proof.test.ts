import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance,withFinanceDatabase} from "../manual-finance.js";
import {growthAccounting} from "../growth-accounting.js";
import {growthCostFingerprint} from "../growth-cost-sources.js";
import {ownerProgress} from "../commerce/owner-progress.js";
import * as progress from "../commerce/owner-progress.js";
import {commercialMandate,commercialEnabled,decideOperation,operationStore} from "../commerce/commercial-mandate.js";
import {commercialTick} from "../dashboard/commercial-operation.js";
import {createDashboardServer} from "../dashboard/server.js";
import * as sourceRegistry from "../commerce/discovery-sources.js";
import {reconcileVentures} from "../commerce/ventures.js";
import {reconcileBaselineTeams} from "../commerce/baseline-roster.js";
import {recordAuthorizedStaffingEvidence} from "../commerce/authorized-staffing-evidence.js";
import {reconcileCustomerFinders,managerProspectHistory} from "../commerce/customer-finder.js";
import * as finder from "../commerce/customer-finder.js";
import {discoveryScheduleStatus,type DiscoverySource} from "../commerce/discovery-scheduler.js";
import {runDiscoverySchedules} from "../commerce/discovery-scheduler.js";
import {buyerCounts} from "../commerce/portfolio-buyers.js";
import * as reviews from "../commerce/parallel-reviews.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";

vi.mock("../commerce/commercial-launch-clock.js",async original=>({...await original<typeof import("../commerce/commercial-launch-clock.js")>(),startCommercialClockIfReady:()=>{}}));
vi.mock("../commerce/growth-service.js",async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../inference/openai-session.js",async original=>({...await original<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true}),openAiKey:()=>"fixture"}));
vi.mock("../inference/chatgpt-session.js",async original=>({...await original<typeof import("../inference/chatgpt-session.js")>(),chatGptStatus:()=>({connected:true})}));

let home:string;
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();if(home)rmSync(home,{recursive:true,force:true});});

async function setup(now:number){
  home=mkdtempSync(join(tmpdir(),"discovery-commercial-replay-"));vi.stubEnv("ARCHIPELAGO_HOME",home);
  const chief=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review",openRouterKey:"fixture"});
  writeFileSync(join(chief,"agent.json"),JSON.stringify({...JSON.parse(readFileSync(join(chief,"agent.json"),"utf8")),
    providerChain:["chatgpt","openai"],unattended:false}));
  setUnattended(chief,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
  privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:now}));
  withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"}));
  withFinanceDatabase((db,f)=>{
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:25,minimumReturnPercent:200});
    f.confirm({reference:"INV",agent:"chief-of-staff",statementId:"Deposit",amountCents:29900,receivedAt:now-1000});
    growthAccounting(db).accept({reference:"INV",customerId:"fixture-customer",kind:"audit",period:null,evidence:"Accepted synthetic fixture sale",
      acceptedAt:now,deliveryCostCents:500,gstCents:0});
    growthAccounting(db).reconcile({evidence:"Synthetic reconciled fixture costs",cashExpensesCents:900,laborCents:1000,holdsCents:4000,
      otherCommitmentsCents:1000,reconciledAt:now,sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
    growthAccounting(db).allocateCost({sourceId:"fixture-delivery",target:"INV",category:"cash",purpose:"delivery",amountCents:500,
      evidence:"Fixture delivery amount included in reconciled expenses"});
  });
  withSales(db=>{
    demandStore(db);
    db.prepare("INSERT INTO demand_experiments(hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES ('private','private','inbound',?,60)").run(now-1000);
  });
  decideOperation(true,0,true,now);
  for(const [i,id] of ["mira","sol"].entries()){
    const assignment={method:i+1,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"approved-"+id});
    writeFileSync(join(dir,"agent.json"),JSON.stringify({...JSON.parse(readFileSync(join(dir,"agent.json"),"utf8")),
      providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const job="approved-"+id,request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:job,fingerprint:"fixture",lessonIds:[],method:i+1,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(job,id,JSON.stringify(request),JSON.stringify(assignment),id,i+1);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(job,id,id);
    });
  }
  reconcileVentures(["mira","sol"].map((managerId,i)=>({key:"method-"+(i+1)+"-plan-1-v1",name:managerId,brief:"Offer",managerId,
    startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Verified fixture"})),now);
  // Worker approvals are part of the verified cost fingerprint. Reconcile
  // after installing them so the commercial cycle's Finance check is current.
  withFinanceDatabase(db=>growthAccounting(db).reconcile({evidence:"Reconciled synthetic worker fixture costs",cashExpensesCents:900,
    laborCents:1000,holdsCents:4000,otherCommitmentsCents:1000,reconciledAt:now,
    sourceFingerprint:growthCostFingerprint()!,usdRateCents:160}));
  reconcileBaselineTeams(now);
  const [target]=reconcileCustomerFinders();
  recordAuthorizedStaffingEvidence(target.businessId,target.managerId,0,{offer:{revision:"offer-1",description:"Offer",fulfilment:"digital"},
    channels:[],commitments:[],access:[],needs:[]},now);
  vi.spyOn(reviews,"parallelReviews").mockImplementation(async inputs=>inputs.map(input=>({key:input.key,priority:1,
    recommendation:"Hold this fixture without adding work."})));
  return target;
}

it("replays an acknowledged page through commercialTick with the original request and Manager status",async()=>{
  const now=Date.now(),target=await setup(now);
  expect(ownerProgress(now,now).available).toBe(true);
  expect(target.status).toBe("active");
  // Synthetic worker approvals changed the commercial binding after the initial
  // approval, so approve the current fixture revision before the cycle.
  decideOperation(true,1,true,now+1);
  expect(commercialEnabled()).toBe(true);
  let reads=0;
  let readRequestId:string|undefined;
  const source:DiscoverySource={id:"commercial-replay-fixture",kind:"requests",candidates:()=>[target.businessId],
    inventory:()=>({key:"fixture-v1",permission:"Local controlled fixture",dailyPages:2,dailyCostCents:0,pageCostCents:0,intervalMs:60000}),
    async read({requestId}){reads++;readRequestId=requestId;return {nextCursor:"cursor-after",costCents:0,prospects:[{
      identity:"commercial-buyer",source:"https://buyer.example/request/one",observedAt:now-3210,fit:"CSV cleanup matches",
      need:"Please quote a CSV cleanup",contact:"unknown",sourceKind:"request",offerId:"csv-cleanup",intentKey:"occasion-one",fitEvidence:"supported"
    }]};}
  };
  const registry=vi.spyOn(sourceRegistry,"discoverySources").mockReturnValue([source]);
  vi.spyOn(finder,"handoffProspects").mockImplementationOnce(()=>{throw Error("Fixture interruption after page save.");});
  const progressCalls:string[]=[];
  const actualProgress=progress.ownerProgress;
  vi.spyOn(progress,"ownerProgress").mockImplementation((...args)=>{const result=actualProgress(...args);progressCalls.push(JSON.stringify({launch:args[0],now:args[1],available:result.available}));return result;});
  const networkFetch=vi.fn(async()=>{throw Error("Unexpected provider/network call in local replay fixture.");});
  vi.stubGlobal("fetch",networkFetch);
  await commercialTick(now+2);
  expect(reads,JSON.stringify({report:commercialMandate()?.report,registryCalls:registry.mock.calls.length,progressCalls,
    reviewCalls:vi.mocked(reviews.parallelReviews).mock.calls.length,stillAuthorized:commercialEnabled()})).toBe(1);
  expect(discoveryScheduleStatus(target.businessId,target.managerId,now+2,[source]).sources[0])
    .toMatchObject({state:"received",cursor:null,completedPages:0});
  expect(managerProspectHistory(target.businessId,target.managerId)).toEqual([]);
  const saved=operationStore(false,db=>({
    job:db.prepare("SELECT requestId,cursor,state FROM discovery_jobs WHERE businessId=? AND sourceId=?")
      .get(target.businessId,source.id) as {requestId:string;cursor:string|null;state:string},
    attempt:db.prepare("SELECT id,state,cursor FROM discovery_attempts WHERE sourceId=?").get(source.id) as
      {id:string;state:string;cursor:string|null}
  }));
  expect(readRequestId).toBeTruthy();
  expect(saved.job).toEqual({requestId:readRequestId,cursor:null,state:"received"});
  expect(saved.attempt).toEqual({id:readRequestId,state:"received",cursor:null});
  expect(networkFetch).not.toHaveBeenCalled();
  await commercialTick(now+4);
  expect(reads).toBe(1);
  expect(readRequestId).toBe(saved.job.requestId);
  expect(networkFetch).not.toHaveBeenCalled();
  expect(managerProspectHistory(target.businessId,target.managerId)).toMatchObject([{identity:"commercial-buyer",
    source:"https://buyer.example/request/one",observedAt:now-3210,need:"Please quote a CSV cleanup"}]);
  expect(buyerCounts(target.businessId)).toEqual({firstSeen:1,renewed:0});
  const managerStatus=discoveryScheduleStatus(target.businessId,target.managerId,now+4,[source]);
  expect(managerStatus.sources[0]).toMatchObject({state:"ready",cursor:"cursor-after",completedPages:1});
  expect(operationStore(false,db=>db.prepare("SELECT count(*) FROM discovery_attempts WHERE sourceId=? AND state='complete'")
    .pluck().get(source.id))).toBe(1);
  expect(operationStore(false,db=>db.prepare("SELECT id,state,cursor,resultCursor,observations FROM discovery_attempts WHERE sourceId=?")
    .get(source.id))).toEqual({id:readRequestId,state:"complete",cursor:null,resultCursor:"cursor-after",observations:1});
  expect(commercialMandate()?.report).toBeTruthy();
  vi.unstubAllGlobals();
  const server=createDashboardServer();
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{
    const address=server.address();if(!address||typeof address==="string")throw Error("No local dashboard address.");
    const response=await fetch(`http://127.0.0.1:${address.port}/api/commercial-operation/finders?businessId=${encodeURIComponent(target.businessId)}`);
    expect(response.status).toBe(200);
    const managerView=await response.json() as {schedule:{sources:Array<{id:string;state:string;cursor:string|null;completedPages:number}>}};
    expect(managerView.schedule.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({id:source.id,state:"ready",cursor:"cursor-after",completedPages:1})
    ]));
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

it("reconciles a paid discovery request through commercialTick without releasing malformed evidence",async()=>{
  const now=Date.now(),target=await setup(now);
  expect(ownerProgress(now,now).available).toBe(true);
  decideOperation(true,1,true,now+1);
  let reads=0,reconciliations=0,readRequestId="";
  let reconcileNull=true;
  const source:DiscoverySource={id:"commercial-paid-replay-fixture",kind:"signals",candidates:()=>[target.businessId],
    inventory:()=>({key:"paid-v1",permission:"Synthetic approved paid search",dailyPages:1,dailyCostCents:2,pageCostCents:2,intervalMs:60000}),
    async read({requestId}){reads++;readRequestId=requestId;throw Error("Synthetic timeout after paid dispatch.");},
    async reconcile({requestId}){
      reconciliations++;
      expect(requestId).toBe(readRequestId);
      if(reconcileNull)return null as unknown as undefined;
      return {nextCursor:"paid-cursor-after",costCents:2,prospects:[{
        identity:"commercial-paid-buyer",source:"https://buyer.example/paid-request",observedAt:now-3210,
        fit:"CSV cleanup matches",need:"Please quote a paid CSV cleanup",contact:"unknown",
        sourceKind:"request",offerId:"csv-cleanup",intentKey:"paid-occasion-one",fitEvidence:"supported"
      }]};
    }
  };
  vi.spyOn(sourceRegistry,"discoverySources").mockReturnValue([source]);
  const networkFetch=vi.fn(async()=>{throw Error("Unexpected provider/network call in local paid replay fixture.");});
  vi.stubGlobal("fetch",networkFetch);
  await commercialTick(now+2);
  expect(reads).toBe(1);
  expect(discoveryScheduleStatus(target.businessId,target.managerId,now+2,[source]).sources[0])
    .toMatchObject({state:"review",cursor:null,pagesToday:1,costTodayCents:2});
  const reserved=operationStore(false,db=>({
    job:db.prepare("SELECT requestId,state,cursor FROM discovery_jobs WHERE businessId=? AND sourceId=?")
      .get(target.businessId,source.id),
    attempt:db.prepare("SELECT id,state,reserved,cost,cursor FROM discovery_attempts WHERE sourceId=?").get(source.id)
  }));
  expect(reserved).toEqual({
    job:{requestId:readRequestId,state:"review",cursor:null},
    attempt:{id:readRequestId,state:"uncertain",reserved:2,cost:null,cursor:null}
  });

  await commercialTick(now+30002);
  expect(reads).toBe(1);
  expect(reconciliations).toBe(1);
  expect(discoveryScheduleStatus(target.businessId,target.managerId,now+30002,[source]).sources[0])
    .toMatchObject({state:"review",cursor:null,pagesToday:1,costTodayCents:2});
  reconcileNull=false;
  await commercialTick(now+60002);
  expect(reads).toBe(1);
  expect(reconciliations).toBe(2);
  expect(networkFetch).not.toHaveBeenCalled();
  expect(managerProspectHistory(target.businessId,target.managerId)).toMatchObject([{
    identity:"commercial-paid-buyer",source:"https://buyer.example/paid-request",observedAt:now-3210,
    need:"Please quote a paid CSV cleanup"
  }]);
  expect(buyerCounts(target.businessId)).toEqual({firstSeen:1,renewed:0});
  expect(discoveryScheduleStatus(target.businessId,target.managerId,now+60002,[source]).sources[0])
    .toMatchObject({state:"ready",cursor:"paid-cursor-after",pagesToday:1,costTodayCents:2,completedPages:1});
  expect(operationStore(false,db=>db.prepare("SELECT id,state,reserved,cost,cursor,resultCursor,observations FROM discovery_attempts WHERE sourceId=?")
    .get(source.id))).toEqual({id:readRequestId,state:"complete",reserved:2,cost:2,cursor:null,resultCursor:"paid-cursor-after",observations:1});
});

it("keeps one live same-source claim while a second scheduler races it",async()=>{
  const now=Date.now(),target=await setup(now);
  expect(ownerProgress(now,now).available).toBe(true);
  expect(target.status).toBe("active");
  decideOperation(true,1,true,now+1);
  expect(commercialEnabled()).toBe(true);
  let reads=0,entered!:()=>void,release!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});
  const source:DiscoverySource={id:"one-live-commercial-source",kind:"requests",candidates:()=>[target.businessId],
    inventory:()=>({key:"fixture-v1",permission:"Local controlled fixture",dailyPages:2,dailyCostCents:0,pageCostCents:0,intervalMs:60000}),
    async read(){reads++;entered();await held;return {nextCursor:"once",costCents:0,prospects:[]};}
  };
  const first=runDiscoverySchedules(now+2,[source]);
  await ready;
  const running=operationStore(false,db=>db.prepare("SELECT state,requestId,leaseUntil FROM discovery_jobs WHERE businessId=? AND sourceId=?")
    .get(target.businessId,source.id));
  expect(running).toMatchObject({state:"running",requestId:expect.any(String),leaseUntil:expect.any(Number)});
  await runDiscoverySchedules(now+3,[source]);
  expect(reads).toBe(1);
  release();
  await first;
  expect(reads).toBe(1);
  expect(operationStore(false,db=>db.prepare("SELECT count(*) FROM discovery_attempts WHERE businessId=? AND sourceId=?")
    .pluck().get(target.businessId,source.id))).toBe(1);
  expect(discoveryScheduleStatus(target.businessId,target.managerId,now+4,[source]).sources[0])
    .toMatchObject({state:"ready",cursor:"once",completedPages:1});
});
