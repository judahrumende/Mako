import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {expect,it,vi} from "vitest";
import {createConfiguredAgent} from "../local-config.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {BUSINESS_PLAYBOOKS} from "../business-playbook-catalog.js";
import {reconcileVentures} from "../commerce/ventures.js";
import {reconcileCustomerFinders,managerProspects,pauseCustomerFinder,replaceCustomerFinder,handoffProspects} from "../commerce/customer-finder.js";
import {claimBuyerContact} from "../commerce/portfolio-buyers.js";
import {operationStore} from "../commerce/commercial-mandate.js";
import {runDiscoverySchedules,discoveryScheduleStatus,type DiscoverySource} from "../commerce/discovery-scheduler.js";
import {fleetPaused,pauseFleet} from "../state/fleet-state.js";

const mandateState=vi.hoisted(()=>({enabled:true}));
vi.mock("../commerce/commercial-launch-clock.js",async original=>({
  ...await original<typeof import("../commerce/commercial-launch-clock.js")>(),startCommercialClockIfReady:()=>{}
}));
vi.mock("../commerce/growth-service.js",async original=>({
  ...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true
}));
vi.mock("../commerce/commercial-mandate.js",async original=>({
  ...await original<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>mandateState.enabled
}));

async function fixture(count=2){
  const managers=Array.from({length:count},(_,i)=>["mira","sol"][i]??"manager"+i);
  for(const [i,id] of managers.entries()){
    const {method,plan}=BUSINESS_PLAYBOOKS[i%BUSINESS_PLAYBOOKS.length];
    const revision="v"+(Math.floor(i/BUSINESS_PLAYBOOKS.length)+1);
    const assignment={method,plan,revision,procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",
      businessAssignment:assignment,proposalJobId:"approved-"+id});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),
      providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10_000_000}}));
    withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,
        assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,
        amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const job="approved-"+id;
      const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:job,
        fingerprint:"fixture",lessonIds:[],method,plan}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)")
        .run(job,id,JSON.stringify(request),JSON.stringify(assignment),id,i+1);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(job,id,id);
    });
  }
  const now=Date.now();
  reconcileVentures(managers.map((managerId,i)=>{
    const {method,plan}=BUSINESS_PLAYBOOKS[i%BUSINESS_PLAYBOOKS.length];
    return {key:"method-"+method+"-plan-"+plan+"-v"+(Math.floor(i/BUSINESS_PLAYBOOKS.length)+1),
      name:managerId,brief:"Synthetic Finder fixture",managerId,startedAt:now-1000,exposure:0,netCents:null,
      pending:true,completed:false,priority:1,evidence:"Synthetic fixture"};
  }),now);
  return {now,finders:reconcileCustomerFinders()};
}

function savedJob(businessId:string,sourceId:string){
  return operationStore(false,db=>db.prepare<[string,string],{
    scopeKey:string;cursor:string|null;state:string;requestId:string|null
  }>("SELECT scopeKey,cursor,state,requestId FROM discovery_jobs WHERE businessId=? AND sourceId=?")
    .get(businessId,sourceId));
}

function handoffFinder(businessId:string,identity:string){
  return operationStore(false,db=>db.prepare<[string,string],{finderId:string}>(`
    SELECT finderId FROM finder_handoffs WHERE businessId=? AND json_extract(evidence,'$.identity')=?`)
    .get(businessId,identity)?.finderId);
}

it("holds a late free page through Finder revocation and admits the same request under the replacement while another Business continues",async()=>{
  mandateState.enabled=true;
  const home=mkdtempSync(join(tmpdir(),"discovery-free-replacement-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture(2);
    const [target,healthy]=finders;
    const prior={identity:"prior-buyer",source:"prior-request",observedAt:now-2000,
      fit:"Synthetic existing evidence",need:"Synthetic prior need",contact:"unknown" as const};
    handoffProspects(target.businessId,target.id,[prior]);
    expect(handoffFinder(target.businessId,"prior-buyer")).toBe(target.id);
    expect(claimBuyerContact(target.businessId,"prior-buyer")).toBe("allowed");
    expect(claimBuyerContact(healthy.businessId,"prior-buyer")).toBe("denied");

    let targetStarted!:()=>void,healthyStarted!:()=>void,releaseTarget!:()=>void;
    const targetReady=new Promise<void>(resolve=>{targetStarted=resolve;});
    const healthyReady=new Promise<void>(resolve=>{healthyStarted=resolve;});
    const delayed=new Promise<void>(resolve=>{releaseTarget=resolve;});
    const reads:{businessId:string;requestId:string;scopeKey:string}[]=[];
    const source:DiscoverySource={id:"synthetic-free-recovery",kind:"requests",
      inventory:()=>({key:"fixture-scope-v1",permission:"Synthetic public research",dailyPages:5,
        dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read(request){
        reads.push({businessId:request.businessId,requestId:request.requestId,scopeKey:request.scope.key});
        const page={nextCursor:"next",costCents:0,prospects:[{
          identity:request.businessId===target.businessId?"late-buyer":"healthy-buyer",
          source:request.businessId===target.businessId?"original-free-request":"healthy-free-request",
          observedAt:now-1000,fit:"Synthetic request evidence",need:"Synthetic request need",contact:"unknown" as const
        }]};
        if(request.businessId===target.businessId){targetStarted();await delayed;return page;}
        healthyStarted();return page;
      }};
    const running=runDiscoverySchedules(now,[source]);
    await Promise.all([targetReady,healthyReady]);
    await new Promise<void>(resolve=>setImmediate(resolve));
    expect(managerProspects(healthy.businessId,healthy.managerId).map(row=>row.identity)).toContain("healthy-buyer");
    expect(managerProspects(target.businessId,target.managerId).map(row=>row.identity)).toEqual(["prior-buyer"]);

    pauseCustomerFinder(target.businessId,true);
    const replacement=replaceCustomerFinder(target.businessId);
    expect(replacement.id).not.toBe(target.id);
    expect(handoffFinder(target.businessId,"prior-buyer")).toBe(target.id);
    expect(managerProspects(target.businessId,target.managerId).map(row=>row.identity)).toEqual(["prior-buyer"]);
    expect(claimBuyerContact(target.businessId,"prior-buyer")).toBe("allowed");
    expect(claimBuyerContact(healthy.businessId,"prior-buyer")).toBe("denied");
    await runDiscoverySchedules(now,[source]);
    expect(reads).toHaveLength(2);

    releaseTarget();
    await running;
    const originalRequest=reads.find(row=>row.businessId===target.businessId)!;
    expect(originalRequest.scopeKey).toBe("fixture-scope-v1");
    expect(savedJob(target.businessId,source.id)).toMatchObject({
      scopeKey:originalRequest.scopeKey,cursor:null,state:"received",requestId:originalRequest.requestId
    });
    expect(discoveryScheduleStatus(target.businessId,target.managerId,now,[source]).contributions).toEqual([]);
    expect(managerProspects(target.businessId,target.managerId).map(row=>row.identity)).toEqual(["prior-buyer"]);
    expect(managerProspects(healthy.businessId,healthy.managerId).map(row=>row.identity)).toContain("healthy-buyer");

    pauseCustomerFinder(target.businessId,false);
    await runDiscoverySchedules(now,[source]);
    expect(reads).toHaveLength(2);
    expect(managerProspects(target.businessId,target.managerId).map(row=>row.identity).sort())
      .toEqual(["late-buyer","prior-buyer"]);
    expect(managerProspects(healthy.businessId,healthy.managerId).map(row=>row.identity)).toContain("healthy-buyer");
    expect(discoveryScheduleStatus(target.businessId,target.managerId,now,[source]).contributions)
      .toMatchObject([{finderId:replacement.id,sourceId:source.id,observations:1}]);
    const completed=operationStore(false,db=>db.prepare<[string,string],{
      id:string;scopeKey:string;cursor:string|null;state:string;reserved:number
    }>(`SELECT id,scopeKey,cursor,state,reserved FROM discovery_attempts
      WHERE businessId=? AND sourceId=? ORDER BY createdAt`).all(target.businessId,source.id));
    expect(completed).toEqual([{id:originalRequest.requestId,scopeKey:originalRequest.scopeKey,
      cursor:null,state:"complete",reserved:0}]);
    expect(savedJob(target.businessId,source.id)).toMatchObject({scopeKey:originalRequest.scopeKey,state:"ready",requestId:null});
  }finally{mandateState.enabled=true;vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("holds a late free page during fleet lockdown and resumes only after rechecking authority",async()=>{
  mandateState.enabled=true;
  const home=mkdtempSync(join(tmpdir(),"discovery-lockdown-recovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture(1),finder=finders[0];
    let started!:()=>void,release!:()=>void;
    const ready=new Promise<void>(resolve=>{started=resolve;});
    const delayed=new Promise<void>(resolve=>{release=resolve;});
    const reads:{requestId:string;scopeKey:string}[]=[];
    const source:DiscoverySource={id:"synthetic-lockdown-free",kind:"directory",
      inventory:()=>({key:"lockdown-scope-v1",permission:"Synthetic local snapshot",dailyPages:5,
        dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read(request){
        reads.push({requestId:request.requestId,scopeKey:request.scope.key});
        started();await delayed;
        return {nextCursor:"next",costCents:0,prospects:[{identity:"lockdown-buyer",
          source:"original-lockdown-request",observedAt:now-1000,fit:"Synthetic evidence",
          need:"Synthetic need",contact:"unknown"}]};
      }};
    const running=runDiscoverySchedules(now,[source]);
    await ready;
    pauseFleet(true);
    expect(fleetPaused()).toBe(true);
    await runDiscoverySchedules(now,[source]);
    expect(reads).toHaveLength(1);
    release();
    await running;
    expect(managerProspects(finder.businessId,finder.managerId)).toHaveLength(0);
    expect(savedJob(finder.businessId,source.id)).toMatchObject({
      scopeKey:"lockdown-scope-v1",cursor:null,state:"received",requestId:reads[0].requestId
    });
    expect(discoveryScheduleStatus(finder.businessId,finder.managerId,now,[source]).contributions).toEqual([]);

    pauseFleet(false);
    expect(fleetPaused()).toBe(false);
    await runDiscoverySchedules(now,[source]);
    expect(reads).toHaveLength(1);
    expect(managerProspects(finder.businessId,finder.managerId).map(row=>row.identity)).toEqual(["lockdown-buyer"]);
    expect(discoveryScheduleStatus(finder.businessId,finder.managerId,now,[source]).contributions)
      .toMatchObject([{finderId:finder.id,sourceId:source.id,observations:1}]);
    expect(operationStore(false,db=>db.prepare<[string,string],{id:string;scopeKey:string;state:string}>(
      "SELECT id,scopeKey,state FROM discovery_attempts WHERE businessId=? AND sourceId=?")
      .get(finder.businessId,source.id))).toEqual({id:reads[0].requestId,scopeKey:reads[0].scopeKey,state:"complete"});
  }finally{pauseFleet(false);mandateState.enabled=true;vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);
