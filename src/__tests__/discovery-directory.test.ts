import { buyerCounts } from "../commerce/portfolio-buyers.js";
import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { BUSINESS_PLAYBOOKS } from "../business-playbook-catalog.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders, managerProspects, managerProspectHistory, pauseCustomerFinder } from "../commerce/customer-finder.js";
import { runDiscoverySchedules, discoveryScheduleStatus, type DiscoverySource } from "../commerce/discovery-scheduler.js";

vi.mock("../commerce/commercial-launch-clock.js",async original=>({
  ...await original<typeof import("../commerce/commercial-launch-clock.js")>(),startCommercialClockIfReady:()=>{}
}));
vi.mock("../commerce/growth-service.js",async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../commerce/commercial-mandate.js",async original=>({...await original<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));

async function fixture(count=2){
  const managers=Array.from({length:count},(_,i)=>["mira","sol"][i]??"manager"+i);
  for (const [i,id] of managers.entries()){
    const {method,plan}=BUSINESS_PLAYBOOKS[i%BUSINESS_PLAYBOOKS.length];
    const revision="v"+(Math.floor(i/BUSINESS_PLAYBOOKS.length)+1);
    const assignment={method,plan,revision,procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"approved-"+id});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const job="approved-"+id;
      const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:job,fingerprint:"abc",lessonIds:[],method,plan}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(job,id,JSON.stringify(request),JSON.stringify(assignment),id,i+1);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(job,id,id);
    });
  }
  const now=Date.now();
  reconcileVentures(managers.map((managerId,i)=>{
    const {method,plan}=BUSINESS_PLAYBOOKS[i%BUSINESS_PLAYBOOKS.length];
    return {key:"method-"+method+"-plan-"+plan+"-v"+(Math.floor(i/BUSINESS_PLAYBOOKS.length)+1),name:managerId,brief:"Offer",managerId,startedAt:now-1000,
    exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"};}),now);
  return {now,finders:reconcileCustomerFinders()};
}

import { importDirectorySnapshot, directorySource } from "../commerce/discovery-source-directory.js";
import {readCommercialProofProjection} from "../commerce/commercial-proof-projection.js";
import {operationStore} from "../commerce/commercial-mandate.js";
import * as dispatch from "../commerce/team-dispatch.js";
import { qualifyProspect } from "../commerce/prospect-qualification.js";

it("imports permitted directory identities without treating listings as demand",async()=>{
  const home=mkdtempSync(join(tmpdir(),"directory-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const f=finders[0];
    const input={businessId:f.businessId,confirmed:true,sourceUrl:"https://registry.example/extract",
      permission:"Licensed local extract for identity research",attribution:"Registry publisher",
      records:[{recordId:"one",organization:"Acme Ltd",domain:"acme.example",verifiedOrganization:"Acme Ltd",
        verificationUrl:"https://acme.example/",observedAt:now-1000,status:"current"},
      {recordId:"two",organization:"Other Ltd",domain:"other.example",verifiedOrganization:"Other Ltd",
        verificationUrl:"https://wrong.example/",observedAt:now-1000,status:"current"},
      {recordId:"three",organization:"Old Ltd",domain:"old.example",verifiedOrganization:"Old Ltd",
        verificationUrl:"https://old.example/",observedAt:now-31*86400000,status:"current"}]};
    expect(()=>importDirectorySnapshot({...input,confirmed:false})).toThrow();
    expect(importDirectorySnapshot(input)).toMatchObject({accepted:1,rejected:1,expired:1});
    expect(importDirectorySnapshot(input)).toMatchObject({duplicates:3});
    let interrupted=true;
    const source={...directorySource,async read(request:Parameters<typeof directorySource.read>[0]){
      if(interrupted)throw Error("Interrupted");
      return directorySource.read(request);
    }};
    await runDiscoverySchedules(now,[source]);
    expect(managerProspects(f.businessId,f.managerId)).toHaveLength(0);
    interrupted=false;
    await runDiscoverySchedules(now+3000,[source]);
    const rows=managerProspects(f.businessId,f.managerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({sourceKind:"directory",contact:"unknown",permission:input.permission+" · "+input.attribution});
    expect(qualifyProspect(rows[0]).state).toBe("watch");
    expect(qualifyProspect(rows[0]).score).toBe(0);
    expect(managerProspects(finders[1].businessId,finders[1].managerId)).toHaveLength(0);
    await runDiscoverySchedules(now+86400000,[source]);
    expect(managerProspectHistory(f.businessId,f.managerId)).toHaveLength(1);
    expect(importDirectorySnapshot({...input,records:[{...input.records[0],status:"withdrawn",observedAt:now}]}))
      .toMatchObject({withdrawn:1});
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({disposition:"withdrawn"});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps failed secondary source access visible when it produced no buyers",async()=>{
  const home=mkdtempSync(join(tmpdir(),"directory-access-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture(),f=finders[0];
    importDirectorySnapshot({businessId:f.businessId,confirmed:true,sourceUrl:"https://registry.example/extract",
      permission:"Licensed local extract",attribution:"Registry",records:[{
        recordId:"one",organization:"Acme Ltd",domain:"acme.example",verifiedOrganization:"Acme Ltd",
        verificationUrl:"https://acme.example/",observedAt:now-1000,status:"current"}]});
    expect(readCommercialProofProjection(now).access).toEqual(expect.arrayContaining([
      expect.objectContaining({businessId:f.businessId,sourceId:"licensed-directory",state:"unknown"})
    ]));
    await runDiscoverySchedules(now,[directorySource]);
    operationStore(true,db=>db.prepare(`INSERT INTO discovery_attempts
      (id,businessId,sourceId,scopeKey,day,reserved,state,createdAt,scope)
      VALUES('failed',?,'owner-tender-notices','old','2026-01-01',0,'failed',?,'{}')`)
      .run(f.businessId,now));
    const projection=readCommercialProofProjection(now+1);
    expect(projection.funnel.cohorts.some(c=>c.businessId===f.businessId && c.source==="owner-tender-notices")).toBe(false);
    expect(projection.access).toEqual(expect.arrayContaining([
      expect.objectContaining({businessId:f.businessId,sourceId:"licensed-directory",state:"available"}),
      expect.objectContaining({businessId:f.businessId,sourceId:"owner-tender-notices",state:"unavailable"})
    ]));
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("measures full proof projections with one operating roster read as real teams grow",async()=>{
  const measurements:{teams:number;ms:number;rosterReads:number}[]=[];
  for(const size of [8,24]){
    const home=mkdtempSync(join(tmpdir(),"directory-portfolio-"));
    vi.stubEnv("ARCHIPELAGO_HOME",home);
    const roster=vi.spyOn(dispatch,"teamRoster");
    try{
      const {now,finders}=await fixture(size);
      for(const f of finders)importDirectorySnapshot({businessId:f.businessId,confirmed:true,
        sourceUrl:"https://registry.example/extract",permission:"Licensed local extract",attribution:"Registry",
        records:[{recordId:"one",organization:"Acme Ltd",domain:"acme.example",verifiedOrganization:"Acme Ltd",
          verificationUrl:"https://acme.example/",observedAt:now-1000,status:"current"}]});
      roster.mockClear();
      const start=performance.now(),projection=readCommercialProofProjection(now);
      measurements.push({teams:size,ms:Math.round(performance.now()-start),rosterReads:roster.mock.calls.length});
      expect(projection.funnel.cohorts).toHaveLength(size);
      expect(projection.access.filter(a=>a.sourceId==="licensed-directory")).toHaveLength(size);
      expect(roster).toHaveBeenCalledTimes(1);
    }finally{roster.mockRestore();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  }
  console.info("Full commercial proof projection",measurements);
},60000);

it("replaces a superseded free read without delivering its old page",async()=>{
  const home=mkdtempSync(join(tmpdir(),"directory-revision-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    let revision=1;
    let started!:()=>void,release!:()=>void;
    const ready=new Promise<void>(r=>{started=r;});
    const hold=new Promise<void>(r=>{release=r;});
    const source:DiscoverySource={id:"revision-test",kind:"directory",
      inventory:()=>({key:String(revision),permission:"Owner-approved local snapshot",dailyPages:10,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({scope}){
        if(scope.key==="1"){started();await hold;}
        return {nextCursor:null,costCents:0,prospects:[{identity:"domain:acme.example",source:"source-"+scope.key,
          observedAt:now-1000,fit:"Identity",need:"Identity only",contact:"unknown"}]};
      }
    };
    const first=runDiscoverySchedules(now,[source]);
    await ready;
    revision=2;
    await runDiscoverySchedules(now+1000,[source]);
    release();
    await first;
    expect(managerProspectHistory(finders[0].businessId,finders[0].managerId).map(p=>p.source)).toEqual(["source-2"]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("drops a late v1 page after v2 supersedes it while an unrelated source completes",async()=>{
  const home=mkdtempSync(join(tmpdir(),"directory-scope-late-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const [target,healthy]=finders;
    let revision=1;
    let started!:()=>void,release!:()=>void;
    const ready=new Promise<void>(r=>{started=r;});
    const hold=new Promise<void>(r=>{release=r;});
    let healthyDone!:()=>void;
    const healthyReady=new Promise<void>(r=>{healthyDone=r;});
    const calls:string[]=[];
    const old:DiscoverySource={id:"scope-rotation",kind:"directory",candidates:()=>[target.businessId],
      inventory:()=>({key:"v"+revision,permission:"Owner-approved local snapshot",dailyPages:10,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({scope}){
        calls.push(scope.key);
        if(scope.key==="v1"){started();await hold;}
        return {nextCursor:scope.key,costCents:0,prospects:[{identity:"domain:acme.example",source:"scope-"+scope.key,
          observedAt:now-1000,fit:"Identity",need:"Identity only",contact:"unknown"}]};
      }};
    const independent:DiscoverySource={id:"healthy-source",kind:"directory",candidates:()=>[healthy.businessId],
      inventory:()=>({key:"healthy-v1",permission:"Owner-approved local snapshot",dailyPages:10,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read(){healthyDone();return {nextCursor:"healthy-cursor",costCents:0,prospects:[{identity:"domain:healthy.example",source:"healthy-source",
        observedAt:now-1000,fit:"Identity",need:"Identity only",contact:"unknown"}]};}};
    const first=runDiscoverySchedules(now,[old,independent]);
    await ready;
    await healthyReady;
    await new Promise(resolve=>setImmediate(resolve));
    expect(managerProspects(healthy.businessId,healthy.managerId)).toHaveLength(1);
    revision=2;
    await runDiscoverySchedules(now+1000,[old,independent]);
    release();
    await first;
    expect(calls).toEqual(["v1","v2"]);
    expect(managerProspectHistory(target.businessId,target.managerId).map(p=>p.source)).toEqual(["scope-v2"]);
    expect(discoveryScheduleStatus(target.businessId,target.managerId,now+1000,[old]).sources[0].cursor).toBe("v2");
    const attempts=operationStore(false,db=>db.prepare("SELECT scopeKey,state FROM discovery_attempts WHERE businessId=? AND sourceId=?").all(target.businessId,old.id));
    expect(attempts).toHaveLength(2);
    expect(attempts).toEqual(expect.arrayContaining([{scopeKey:"v1",state:"superseded"},{scopeKey:"v2",state:"complete"}]));
    expect(managerProspectHistory(healthy.businessId,healthy.managerId).map(p=>p.source)).toEqual(["healthy-source"]);
    expect(buyerCounts().union).toBe(2);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("rechecks source scope before dispatching a queued bulk read",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-queued-revocation-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture(5);
    const ordered=[...finders].sort((a,b)=>a.businessId.localeCompare(b.businessId));
    let revoked=false;
    const calls=new Map<string,number>();
    const make=(id:string,businessId:string,onRead?:()=>void):DiscoverySource=>({id,kind:"directory",
      candidates:()=>[businessId],localBulk:true,
      inventory:()=>id==="z-revoked" && revoked?{key:"scope-v1",permission:"Reduced synthetic authority",dailyPages:1,
        dailyCostCents:0,pageCostCents:0,intervalMs:1000}:{key:"scope-v1",permission:"Synthetic local source",dailyPages:2,
        dailyCostCents:0,pageCostCents:0,intervalMs:1000},
      async read(){
        calls.set(id,(calls.get(id)??0)+1);
        onRead?.();
        return {nextCursor:null,costCents:0,prospects:[]};
      }});
    const sources=[
      make("a-trigger",ordered[0].businessId,()=>{revoked=true;}),
      make("b-healthy",ordered[1].businessId),
      make("c-healthy",ordered[2].businessId),
      make("d-healthy",ordered[3].businessId),
      make("z-revoked",ordered[4].businessId)
    ];
    await runDiscoverySchedules(now,sources);
    expect(calls.get("a-trigger")).toBe(1);
    expect(calls.get("b-healthy")).toBe(1);
    expect(calls.get("c-healthy")).toBe(1);
    expect(calls.get("d-healthy")).toBe(1);
    expect(calls.get("z-revoked")??0).toBe(0);
    expect(operationStore(false,db=>db.prepare<[string],{count:number}>(
      "SELECT count(*) count FROM discovery_attempts WHERE businessId=? AND sourceId='z-revoked'")
      .get(ordered[4].businessId)!.count)).toBe(0);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it.each(["scope","finder"] as const)("releases a source reservation when %s authority changes before the read starts",async change=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-pre-read-revocation-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  let finderBusinessId:string|undefined;
  try{
    const {now,finders:[finder]}=await fixture(1);
    finderBusinessId=finder.businessId;
    let inventoryReads=0,sourceReads=0;
    const source:DiscoverySource={id:"pre-read-revocation",kind:"directory",candidates:()=>[finder.businessId],
      inventory(){
        inventoryReads++;
        if(inventoryReads===3 && change==="finder")pauseCustomerFinder(finder.businessId,true);
        return inventoryReads<3 || change==="finder"?{key:"scope-v1",permission:"Synthetic local source",dailyPages:2,
          dailyCostCents:0,pageCostCents:0,intervalMs:1000}:{key:"scope-v1",permission:"Reduced synthetic authority",dailyPages:1,
          dailyCostCents:0,pageCostCents:0,intervalMs:1000};
      },
      async read(){sourceReads++;return {nextCursor:null,costCents:0,prospects:[]};}};
    await runDiscoverySchedules(now,[source]);
    expect(sourceReads).toBe(0);
    expect(operationStore(false,db=>db.prepare<[string],{state:string;cost:number|null}>(
      "SELECT state,cost FROM discovery_attempts WHERE businessId=? AND sourceId=?")
      .get(finder.businessId,source.id))).toEqual({state:"not-dispatched",cost:0});
  }finally{if(finderBusinessId)pauseCustomerFinder(finderBusinessId,false);vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("holds a paid receipt when its scope fields change under the same key and resumes the original receipt",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-held-scope-fields-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  let finderBusinessId:string|undefined;
  try{
    const {now,finders:[finder]}=await fixture(1);
    finderBusinessId=finder.businessId;
    let permission="Original owner-approved scope",reads=0,started!:()=>void,release!:()=>void;
    const ready=new Promise<void>(resolve=>{started=resolve;});
    const held=new Promise<void>(resolve=>{release=resolve;});
    const source:DiscoverySource={id:"same-key-scope-fields",kind:"requests",candidates:()=>[finder.businessId],
      inventory:()=>({key:"stable-key",permission,dailyPages:3,dailyCostCents:20,pageCostCents:5,intervalMs:1000}),
      async read(){reads++;started();await held;return {nextCursor:"saved",costCents:5,prospects:[{
        identity:"same-key-buyer",source:"original-paid-request",observedAt:now-1000,
        fit:"Synthetic request",need:"Synthetic need",contact:"unknown"}]};}};
    const running=runDiscoverySchedules(now,[source]);
    await ready;
    pauseCustomerFinder(finder.businessId,true);
    release();
    await running;
    const original=operationStore(false,db=>db.prepare<[string,string],{id:string;state:string;scope:string}>(
      "SELECT id,state,scope FROM discovery_attempts WHERE businessId=? AND sourceId=?")
      .get(finder.businessId,source.id));
    expect(original?.state).toBe("received");
    pauseCustomerFinder(finder.businessId,false);
    permission="Changed authority with same key";
    await runDiscoverySchedules(now+1000,[source]);
    expect(managerProspects(finder.businessId,finder.managerId)).toHaveLength(0);
    expect(operationStore(false,db=>db.prepare<[string],{id:string;state:string}>(
      "SELECT id,state FROM discovery_attempts WHERE businessId=? AND sourceId=?")
      .get(finder.businessId,source.id))).toMatchObject({id:original?.id,state:"received"});
    permission="Original owner-approved scope";
    await runDiscoverySchedules(now+2000,[source]);
    expect(reads).toBe(1);
    expect(managerProspects(finder.businessId,finder.managerId).map(row=>row.identity)).toEqual(["same-key-buyer"]);
    expect(operationStore(false,db=>db.prepare<[string],{id:string;state:string;scope:string}>(
      "SELECT id,state,scope FROM discovery_attempts WHERE businessId=? AND sourceId=?")
      .get(finder.businessId,source.id))).toMatchObject({id:original?.id,state:"complete",scope:original?.scope});
  }finally{if(finderBusinessId)pauseCustomerFinder(finderBusinessId,false);vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("keeps an uncertain paid attempt until its original same-key scope returns",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-review-scope-fields-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  let finderBusinessId:string|undefined;
  try{
    const {now,finders:[finder]}=await fixture(1);
    finderBusinessId=finder.businessId;
    let permission="Original owner-approved scope",reads=0,reconciles=0;
    const source:DiscoverySource={id:"review-scope-fields",kind:"requests",candidates:()=>[finder.businessId],
      inventory:()=>({key:"stable-key",permission,dailyPages:3,dailyCostCents:20,pageCostCents:5,intervalMs:1000}),
      async read(){reads++;throw Error("Synthetic uncertain paid response");},
      async reconcile(){
        reconciles++;
        return {nextCursor:"saved",costCents:5,prospects:[{identity:"reviewed-buyer",source:"original-paid-request",
          observedAt:now-1000,fit:"Synthetic request",need:"Synthetic need",contact:"unknown"}]};
      }};
    await runDiscoverySchedules(now,[source]);
    const original=operationStore(false,db=>db.prepare<[string,string],{id:string;state:string;reserved:number}>(
      "SELECT id,state,reserved FROM discovery_attempts WHERE businessId=? AND sourceId=?")
      .get(finder.businessId,source.id));
    expect(original).toMatchObject({state:"uncertain",reserved:5});
    permission="Changed authority with same key";
    await runDiscoverySchedules(now+400000,[source]);
    expect(reconciles).toBe(0);
    expect(operationStore(false,db=>db.prepare<[string,string],{id:string;state:string;reserved:number}>(
      "SELECT id,state,reserved FROM discovery_attempts WHERE businessId=? AND sourceId=?")
      .get(finder.businessId,source.id))).toMatchObject({id:original?.id,state:"uncertain",reserved:5});
    permission="Original owner-approved scope";
    await runDiscoverySchedules(now+500000,[source]);
    expect(reads).toBe(1);
    expect(reconciles).toBe(1);
    expect(managerProspects(finder.businessId,finder.managerId).map(row=>row.identity)).toEqual(["reviewed-buyer"]);
    expect(operationStore(false,db=>db.prepare<[string,string],{id:string;state:string;reserved:number}>(
      "SELECT id,state,reserved FROM discovery_attempts WHERE businessId=? AND sourceId=?")
      .get(finder.businessId,source.id))).toMatchObject({id:original?.id,state:"complete",reserved:5});
  }finally{if(finderBusinessId)pauseCustomerFinder(finderBusinessId,false);vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("never repeats an outstanding paid read after authority changes",async()=>{
  const home=mkdtempSync(join(tmpdir(),"directory-paid-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    let revision=1,calls=0,started!:()=>void,release!:()=>void;
    const ready=new Promise<void>(r=>{started=r;});
    const hold=new Promise<void>(r=>{release=r;});
    const source:DiscoverySource={id:"paid-revision",kind:"directory",candidates:()=>[finders[0].businessId],
      inventory:()=>({key:String(revision),permission:"Approved paid read",dailyPages:10,dailyCostCents:10,pageCostCents:1,intervalMs:1000}),
      async read(){calls++;started();await hold;return {nextCursor:null,costCents:1,prospects:[]};}
    };
    const first=runDiscoverySchedules(now,[source]);
    await ready;
    revision=2;
    await runDiscoverySchedules(now+1000,[source]);
    release();
    await first;
    await runDiscoverySchedules(now+2000,[source]);
    expect(calls).toBe(1);
    expect(discoveryScheduleStatus(finders[0].businessId,finders[0].managerId,now+2000,[source]).sources[0].state).toBe("blocked");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("holds a paid v1 receipt across v2 and admits that same receipt only when v1 returns",async()=>{
  const home=mkdtempSync(join(tmpdir(),"directory-paid-scope-recovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture(),target=finders[0];
    let revision=1,calls=0,started!:()=>void,release!:()=>void;
    const ready=new Promise<void>(r=>{started=r;}),hold=new Promise<void>(r=>{release=r;});
    const source:DiscoverySource={id:"paid-scope-recovery",kind:"directory",candidates:()=>[target.businessId],
      inventory:()=>({key:"v"+revision,permission:"Synthetic paid research",dailyPages:3,dailyCostCents:30,pageCostCents:10,intervalMs:1000}),
      async read({scope,requestId}){calls++;if(scope.key==="v1"){started();await hold;}
        return {nextCursor:"receipt-v1",costCents:10,prospects:[{identity:"domain:paid.example",source:"receipt-v1",requestId,
          observedAt:now-1000,fit:"Synthetic identity",need:"Original authorized request",contact:"unknown"}]};}};
    const first=runDiscoverySchedules(now,[source]);
    await ready;
    revision=2;
    await runDiscoverySchedules(now+1000,[source]);
    release();
    await first;
    const held=operationStore(false,db=>({
      job:db.prepare("SELECT scopeKey,cursor,state,requestId FROM discovery_jobs WHERE businessId=? AND sourceId=?").get(target.businessId,source.id),
      attempt:db.prepare("SELECT scopeKey,state,reserved,cost,resultCursor FROM discovery_attempts WHERE businessId=? AND sourceId=?").get(target.businessId,source.id)
    }));
    expect(calls).toBe(1);
    expect(managerProspects(target.businessId,target.managerId)).toHaveLength(0);
    expect(held.job).toMatchObject({scopeKey:"v1",cursor:null,state:"received"});
    expect(held.job.requestId).toBeTruthy();
    expect(held.attempt).toMatchObject({scopeKey:"v1",state:"received",reserved:10,cost:10,resultCursor:"receipt-v1"});
    const originalRequestId=held.job.requestId;
    await runDiscoverySchedules(now+2000,[source]);
    expect(calls).toBe(1);
    expect(managerProspects(target.businessId,target.managerId)).toHaveLength(0);
    revision=1;
    await runDiscoverySchedules(now+3000,[source]);
    expect(calls).toBe(1);
    expect(managerProspectHistory(target.businessId,target.managerId).map(p=>p.source)).toEqual(["receipt-v1"]);
    const completed=operationStore(false,db=>({
      job:db.prepare("SELECT scopeKey,cursor,state,requestId FROM discovery_jobs WHERE businessId=? AND sourceId=?").get(target.businessId,source.id),
      attempt:db.prepare("SELECT id,scopeKey,state,reserved,cost FROM discovery_attempts WHERE businessId=? AND sourceId=?").get(target.businessId,source.id)
    }));
    expect(completed.job).toMatchObject({scopeKey:"v1",cursor:"receipt-v1",state:"ready",requestId:null});
    expect(completed.attempt).toMatchObject({id:originalRequestId,scopeKey:"v1",state:"complete",reserved:10,cost:10});
    expect(managerProspects(target.businessId,target.managerId)).toHaveLength(1);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
