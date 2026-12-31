import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { operationStore } from "../commerce/commercial-mandate.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders, managerProspects, pauseCustomerFinder } from "../commerce/customer-finder.js";
import { finderContributions } from "../commerce/finder-grants.js";
import * as customerFinder from "../commerce/customer-finder.js";
import { runDiscoverySchedules, discoveryScheduleStatus, type DiscoverySource } from "../commerce/discovery-scheduler.js";

vi.mock("../commerce/commercial-launch-clock.js",async original=>({...await original<typeof import("../commerce/commercial-launch-clock.js")>(),startCommercialClockIfReady:()=>{}}));
vi.mock("../commerce/growth-service.js",async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../commerce/commercial-mandate.js",async original=>({...await original<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));

async function fixture(){
  for (const [i,id] of ["mira","sol"].entries()){
    const assignment={method:i+1,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"approved-"+id});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const job="approved-"+id;
      const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:job,fingerprint:"abc",lessonIds:[],method:i+1,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(job,id,JSON.stringify(request),JSON.stringify(assignment),id,i+1);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(job,id,id);
    });
  }
  const now=Date.now();
  reconcileVentures(["mira","sol"].map((managerId,i)=>({key:"method-"+(i+1)+"-plan-1-v1",name:managerId,brief:"Offer",managerId,startedAt:now-1000,
    exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Evidence"})),now);
  return {now,finders:reconcileCustomerFinders()};
}

it("runs independent Business source pages and resumes without duplicate handoffs",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const calls:string[]=[];
    const source:DiscoverySource={
      id:"isolated",kind:"requests",
      inventory:()=>({key:"approved",permission:"Recorded public requests",dailyPages:2,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({businessId,cursor}){
        calls.push(businessId+":"+cursor);
        return {nextCursor:cursor?null:"page-2",costCents:0,prospects:[{identity:businessId+"-"+(cursor??"first"),
          source:"public-"+(cursor??"first"),observedAt:now-100,fit:"Matches offer",need:"Public request",contact:"unknown"}]};
      }
    };
    await runDiscoverySchedules(now,[source]);
    expect(calls).toHaveLength(2);
    expect(managerProspects(finders[0].businessId,finders[0].managerId)).toHaveLength(1);
    expect(discoveryScheduleStatus(finders[0].businessId,finders[0].managerId,now,[source])).toMatchObject({
      sources:[{cursor:"page-2",pagesToday:1,nextRun:now+1000}]
    });
    await runDiscoverySchedules(now+1000,[source]);
    await runDiscoverySchedules(now+2000,[source]);
    expect(calls).toHaveLength(4);
    expect(managerProspects(finders[0].businessId,finders[0].managerId)).toHaveLength(2);
    expect(()=>discoveryScheduleStatus(finders[0].businessId,finders[1].managerId,now)).toThrow();
    pauseCustomerFinder(finders[0].businessId,true);
    await runDiscoverySchedules(now+86400000,[source]);
    expect(calls).toHaveLength(5);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("holds uncertain paid requests until reconciled and preserves the reservation through UTC rollover",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-paid-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const readIds:string[]=[], reconciledIds:string[]=[];
    let reconciled=false;
    const source:DiscoverySource={
      id:"paid",kind:"signals",
      inventory:()=>({key:"approved",permission:"Approved search",dailyPages:1,dailyCostCents:2,pageCostCents:2,intervalMs:1000}),
      async read({requestId}){readIds.push(requestId);throw Error("Timeout after dispatch");},
      async reconcile({businessId,requestId}){
        reconciledIds.push(requestId);
        if(!reconciled)throw Error("Provider unavailable");
        return {nextCursor:null,costCents:2,prospects:[{identity:businessId,source:"search",observedAt:now-1,
          fit:"Matches",need:"Request",contact:"unknown"}]};
      }
    };
    await runDiscoverySchedules(now,[source]);
    expect(readIds).toHaveLength(2);
    await runDiscoverySchedules(now+86400000,[source]);
    expect(readIds).toHaveLength(2);
    expect(reconciledIds).toEqual(expect.arrayContaining(readIds));
    expect(discoveryScheduleStatus(finders[0].businessId,finders[0].managerId,now,[source]).sources[0])
      .toMatchObject({state:"review",pagesToday:1,costTodayCents:2});
    reconciled=true;
    await runDiscoverySchedules(now+86430001,[source]);
    expect(managerProspects(finders[0].businessId,finders[0].managerId)).toHaveLength(1);
    expect(readIds).toHaveLength(2);
    expect(reconciledIds).toHaveLength(4);
    expect(reconciledIds).toEqual(expect.arrayContaining(readIds));
    expect(operationStore(false,db=>finderContributions(db,finders[0].businessId))).toHaveLength(1);
    await runDiscoverySchedules(now+86430002,[source]);
    expect(readIds).toHaveLength(2);
    expect(reconciledIds).toHaveLength(4);
    expect(discoveryScheduleStatus(finders[0].businessId,finders[0].managerId,now+86430002,[source]).sources[0])
      .toMatchObject({state:"ready",pagesToday:0,costTodayCents:0,completedPages:1});
    expect(operationStore(false,db=>db.prepare("SELECT cost,state FROM discovery_attempts WHERE id=?")
      .get(readIds[0]) as {cost:number;state:string})).toEqual({cost:2,state:"complete"});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps a paid attempt unresolved when reconciliation returns malformed null evidence",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-null-reconcile-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const businessId=finders[0].businessId,managerId=finders[0].managerId;
    let reads=0,reconciliations=0;
    const source:DiscoverySource={
      id:"paid-null-reconcile",kind:"signals",candidates:()=>[businessId],
      inventory:()=>({key:"approved",permission:"Approved paid search",dailyPages:1,dailyCostCents:2,pageCostCents:2,intervalMs:1000}),
      async read(){reads++;throw Error("Timeout after dispatch");},
      async reconcile(){reconciliations++;return null as unknown as undefined;}
    };
    await runDiscoverySchedules(now,[source]);
    const id=operationStore(false,db=>db.prepare<[string,string],{requestId:string}>(
      "SELECT requestId FROM discovery_jobs WHERE businessId=? AND sourceId=?"
    ).get(businessId,source.id)!.requestId);
    expect(id).toBeTruthy();
    await runDiscoverySchedules(now+30000,[source]);
    expect(reads).toBe(1);
    expect(reconciliations).toBe(1);
    expect(discoveryScheduleStatus(businessId,managerId,now+30000,[source]).sources[0])
      .toMatchObject({state:"review",pagesToday:1,costTodayCents:2});
    expect(operationStore(false,db=>db.prepare<[string],{id:string;state:string;reserved:number;cost:number|null}>(
      "SELECT id,state,reserved,cost FROM discovery_attempts WHERE id=?"
    ).get(id))).toEqual({id,state:"uncertain",reserved:2,cost:null});
    await runDiscoverySchedules(now+60000,[source]);
    expect(reads).toBe(1);
    expect(operationStore(false,db=>db.prepare<[string,string],{requestId:string;state:string}>(
      "SELECT requestId,state FROM discovery_jobs WHERE businessId=? AND sourceId=?"
    ).get(businessId,source.id))).toEqual({requestId:id,state:"review"});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("retries a paid attempt only after reconciliation conclusively confirms no dispatch",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-pre-dispatch-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const businessId=finders[0].businessId,managerId=finders[0].managerId;
    const readIds:string[]=[],reconcileIds:string[]=[];
    const source:DiscoverySource={id:"paid-no-dispatch",kind:"signals",candidates:()=>[businessId],
      inventory:()=>({key:"approved",permission:"Approved paid search",dailyPages:1,dailyCostCents:2,pageCostCents:2,intervalMs:1000}),
      async read({requestId}){
        readIds.push(requestId);
        if(readIds.length===1)throw Error("fixture: response lost before provider dispatch");
        return {nextCursor:null,costCents:2,prospects:[{identity:"buyer-after-rejection",source:"paid-search",observedAt:now-100,
          fit:"Matches offer",need:"Recorded request",contact:"unknown"}]};
      },
      async reconcile({requestId}){reconcileIds.push(requestId);return undefined;}
    };
    await runDiscoverySchedules(now,[source]);
    expect(readIds).toHaveLength(1);
    expect(discoveryScheduleStatus(businessId,managerId,now,[source]).sources[0])
      .toMatchObject({state:"review",pagesToday:1,costTodayCents:2});
    await runDiscoverySchedules(now+30000,[source]);
    expect(reconcileIds).toEqual([readIds[0]]);
    expect(readIds).toHaveLength(1);
    expect(discoveryScheduleStatus(businessId,managerId,now+30000,[source]).sources[0])
      .toMatchObject({state:"ready",pagesToday:0,costTodayCents:0});
    expect(operationStore(false,db=>db.prepare("SELECT state,cost FROM discovery_attempts WHERE id=?")
      .get(readIds[0]) as {state:string;cost:number})).toEqual({state:"not-dispatched",cost:0});
    await runDiscoverySchedules(now+30001,[source]);
    expect(readIds).toHaveLength(2);
    expect(readIds[1]).not.toBe(readIds[0]);
    expect(discoveryScheduleStatus(businessId,managerId,now+30001,[source]).sources[0])
      .toMatchObject({state:"ready",pagesToday:1,costTodayCents:2,completedPages:1});
    expect(operationStore(false,db=>db.prepare("SELECT state,cost FROM discovery_attempts WHERE id=?")
      .get(readIds[1]) as {state:string;cost:number})).toEqual({state:"complete",cost:2});
    expect(managerProspects(businessId,managerId)).toHaveLength(1);
    expect(operationStore(false,db=>finderContributions(db,businessId))).toHaveLength(1);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("replays a persisted paid page handoff after an interrupted scheduler run without a second source call or duplicate contribution",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-paid-receipt-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  let handoffCalls=0;
  const original=customerFinder.handoffProspects;
  const handoff=vi.spyOn(customerFinder,"handoffProspects");
  try{
    const {now,finders}=await fixture();
    const businessId=finders[0].businessId, managerId=finders[0].managerId;
    let reads=0;
    const source:DiscoverySource={
      id:"paid-receipt",kind:"signals",candidates:()=>[businessId],
      inventory:()=>({key:"approved-v1",permission:"Approved paid search",dailyPages:1,dailyCostCents:2,pageCostCents:2,intervalMs:1000}),
      async read(){reads++;return {nextCursor:"paid-page-2",costCents:2,prospects:[{identity:"buyer-receipt",source:"paid-search",observedAt:now-100,
        fit:"Matches offer",need:"Recorded request",contact:"unknown"}]};}
    };
    handoff.mockImplementation((...args)=>{
      const result=original(...args);
      handoffCalls++;
      if(handoffCalls===1)throw Error("fixture: process stopped after durable handoff");
      return result;
    });

    await runDiscoverySchedules(now,[source]);
    expect(reads).toBe(1);
    const receipt=operationStore(false,db=>{
      const job=db.prepare("SELECT requestId,scopeKey,cursor,state FROM discovery_jobs WHERE businessId=? AND sourceId=?")
        .get(businessId,source.id) as {requestId:string;scopeKey:string;cursor:string|null;state:string};
      const attempt=db.prepare("SELECT id,scopeKey,cursor,resultCursor,cost,state FROM discovery_attempts WHERE id=?")
        .get(job.requestId) as {id:string;scopeKey:string;cursor:string|null;resultCursor:string|null;cost:number;state:string};
      const grant=db.prepare("SELECT requestId,scopeKey,cursor FROM finder_peer_grants WHERE requestId=? AND active=1")
        .get(job.requestId) as {requestId:string;scopeKey:string;cursor:string|null};
      return {job,attempt,grant};
    });
    expect(receipt).toMatchObject({
      job:{requestId:expect.any(String),scopeKey:"approved-v1",cursor:null,state:"received"},
      attempt:{id:expect.any(String),scopeKey:"approved-v1",cursor:null,resultCursor:"paid-page-2",cost:2,state:"received"},
      grant:{requestId:expect.any(String),scopeKey:"approved-v1",cursor:null},
    });
    expect(receipt.job.requestId).toBe(receipt.attempt.id);
    expect(receipt.grant.requestId).toBe(receipt.attempt.id);
    expect(discoveryScheduleStatus(businessId,managerId,now,[source]).sources[0])
      .toMatchObject({state:"received",pagesToday:1,costTodayCents:2,cursor:null});
    expect(managerProspects(businessId,managerId)).toHaveLength(1);
    expect(operationStore(false,db=>finderContributions(db,businessId))).toHaveLength(1);

    handoff.mockImplementation(original);
    await runDiscoverySchedules(now+1,[source]);
    expect(reads).toBe(1);
    expect(discoveryScheduleStatus(businessId,managerId,now+1,[source]).sources[0])
      .toMatchObject({state:"ready",pagesToday:1,costTodayCents:2,cursor:"paid-page-2",completedPages:1});
    expect(managerProspects(businessId,managerId)).toHaveLength(1);
    expect(operationStore(false,db=>finderContributions(db,businessId))).toHaveLength(1);
  }finally{handoff.mockRestore();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("retains a received paid page and its cost while a changed scope blocks admission",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-paid-scope-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  let handoffCalls=0;
  const original=customerFinder.handoffProspects;
  const handoff=vi.spyOn(customerFinder,"handoffProspects");
  try{
    const {now,finders}=await fixture();
    const businessId=finders[0].businessId, managerId=finders[0].managerId;
    let key="approved-v1",reads=0;
    const source:DiscoverySource={
      id:"paid-scope",kind:"signals",candidates:()=>[businessId],
      inventory:()=>({key,permission:"Approved paid search",dailyPages:1,dailyCostCents:2,pageCostCents:2,intervalMs:1000}),
      async read(){reads++;return {nextCursor:"paid-page-2",costCents:2,prospects:[{identity:"buyer-scope",source:"paid-search",observedAt:now-100,
        fit:"Matches offer",need:"Recorded request",contact:"unknown"}]};}
    };
    handoff.mockImplementation((...args)=>{
      handoffCalls++;
      if(handoffCalls===1)throw Error("fixture: stop after page receipt before handoff");
      return original(...args);
    });

    await runDiscoverySchedules(now,[source]);
    expect(reads).toBe(1);
    expect(discoveryScheduleStatus(businessId,managerId,now,[source]).sources[0])
      .toMatchObject({state:"received",pagesToday:1,costTodayCents:2,cursor:null});
    key="changed-v2";
    await runDiscoverySchedules(now+1,[source]);
    expect(reads).toBe(1);
    expect(handoffCalls).toBe(1);
    expect(discoveryScheduleStatus(businessId,managerId,now+1,[source]).sources[0])
      .toMatchObject({state:"blocked",pagesToday:1,costTodayCents:2,cursor:null});
    expect(managerProspects(businessId,managerId)).toHaveLength(0);

    key="approved-v1";
    handoff.mockImplementation(original);
    await runDiscoverySchedules(now+2,[source]);
    expect(reads).toBe(1);
    expect(discoveryScheduleStatus(businessId,managerId,now+2,[source]).sources[0])
      .toMatchObject({state:"ready",pagesToday:1,costTodayCents:2,cursor:"paid-page-2",completedPages:1});
    expect(managerProspects(businessId,managerId)).toHaveLength(1);
    expect(operationStore(false,db=>finderContributions(db,businessId))).toHaveLength(1);
  }finally{handoff.mockRestore();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("retains an uncertain paid identity and reservation while its authorized scope is changed",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-uncertain-scope-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const businessId=finders[0].businessId,managerId=finders[0].managerId;
    let key="approved-v1",reads=0,reconciliations=0;
    const source:DiscoverySource={id:"paid-uncertain-scope",kind:"signals",candidates:()=>[businessId],
      inventory:()=>({key,permission:"Approved paid search",dailyPages:1,dailyCostCents:2,pageCostCents:2,intervalMs:1000}),
      async read(){reads++;throw Error("Timeout after dispatch");},
      async reconcile({businessId:target}){
        reconciliations++;
        return {nextCursor:"after-original",costCents:2,prospects:[{identity:"scope-buyer",source:"paid-search",observedAt:now-100,
          fit:"Matches offer",need:"Original request",contact:"unknown"}]};
      }
    };
    await runDiscoverySchedules(now,[source]);
    const requestId=operationStore(false,db=>db.prepare<[string,string],{requestId:string}>(
      "SELECT requestId FROM discovery_jobs WHERE businessId=? AND sourceId=?"
    ).get(businessId,source.id)!.requestId);
    key="changed-v2";
    await runDiscoverySchedules(now+30000,[source]);
    expect(reads).toBe(1);
    expect(reconciliations).toBe(0);
    expect(discoveryScheduleStatus(businessId,managerId,now+30000,[source]).sources[0])
      .toMatchObject({state:"blocked",pagesToday:1,costTodayCents:2});
    expect(operationStore(false,db=>({
      job:db.prepare<[string,string],{requestId:string;state:string;scopeKey:string}>(
        "SELECT requestId,state,scopeKey FROM discovery_jobs WHERE businessId=? AND sourceId=?"
      ).get(businessId,source.id),
      attempt:db.prepare<[string],{id:string;state:string;reserved:number;cost:number|null}>(
        "SELECT id,state,reserved,cost FROM discovery_attempts WHERE id=?"
      ).get(requestId)
    }))).toEqual({job:{requestId,state:"review",scopeKey:"approved-v1"},
      attempt:{id:requestId,state:"uncertain",reserved:2,cost:null}});

    key="approved-v1";
    await runDiscoverySchedules(now+60000,[source]);
    expect(reads).toBe(1);
    expect(reconciliations).toBe(1);
    expect(managerProspects(businessId,managerId)).toHaveLength(1);
    expect(operationStore(false,db=>db.prepare<[string],{id:string;state:string;cost:number;cursor:string|null;resultCursor:string|null}>(
      "SELECT id,state,cost,cursor,resultCursor FROM discovery_attempts WHERE id=?"
    ).get(requestId))).toEqual({id:requestId,state:"complete",cost:2,cursor:null,resultCursor:"after-original"});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("respects a provider-wide limit while keeping Business checkpoints independent",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-fleet-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const seen:string[]=[];
    const source:DiscoverySource={
      id:"limited",kind:"directory",
      inventory:()=>({key:"v1",permission:"Approved registry",dailyPages:2,dailyCostCents:0,pageCostCents:0,
        fleetDailyPages:1,intervalMs:1000}),
      async read({businessId}){seen.push(businessId);return {nextCursor:"next",costCents:0,prospects:[]};}
    };
    await runDiscoverySchedules(now,[source]);
    await runDiscoverySchedules(now+1000,[source]);
    expect(seen).toHaveLength(1);
    expect(discoveryScheduleStatus(finders.find(f=>f.businessId!==seen[0])!.businessId,
      finders.find(f=>f.businessId!==seen[0])!.managerId,now,[source]).sources[0].reason).toMatch(/allowance/);
    await runDiscoverySchedules((Math.floor(now/86400000)+1)*86400000,[source]);
    expect(seen).toHaveLength(2);
    expect(seen[1]).not.toBe(seen[0]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("backs off a failed free page and resumes the same cursor after restart",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-retry-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    let fail=true;
    const cursors:(string|null)[]=[];
    const source:DiscoverySource={
      id:"free",kind:"requests",
      inventory:()=>({key:"v1",permission:"Public request",dailyPages:5,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({cursor}){cursors.push(cursor);if(cursor && fail)throw Error("Timeout");
        return {nextCursor:cursor?null:"page-2",costCents:0,prospects:[]};}
    };
    await runDiscoverySchedules(now,[source]);
    await runDiscoverySchedules(now+1000,[source]);
    await runDiscoverySchedules(now+1001,[source]);
    expect(cursors).toHaveLength(4);
    expect(discoveryScheduleStatus(finders[0].businessId,finders[0].managerId,now,[source]).sources[0])
      .toMatchObject({cursor:"page-2",state:"ready",reason:expect.stringContaining("backoff")});
    fail=false;
    await runDiscoverySchedules(now+3000,[source]);
    expect(cursors.slice(4)).toEqual(["page-2","page-2"]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("binds recorded approved trials to one Business and rejects stale or mismatched requests",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-recorded-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const {withSales}=await import("../sales-store.js");
    const {demandStore}=await import("../sales-demand.js");
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    const {bindRecordedRequests,unbindRecordedRequests}=await import("../commerce/discovery-recorded-requests.js");
    const {discoverySources}=await import("../commerce/discovery-sources.js");
    selectServices(["csv-cleanup","sitemap"],0,catalogueRevision,true);
    withSales(db=>{
      demandStore(db);
      const add=db.prepare("INSERT INTO demand_experiments(hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES('test','AU','buyer-requests',?,60,?,1)");
      add.run(now-1000,"csv-cleanup");add.run(now-1000,"sitemap");
      const lead=db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage) VALUES(?,?,?,?,?,'found')");
      const obs=db.prepare("INSERT INTO demand_observations(id,experimentId,kind,leadId,sourceUrl,evidence,recordedAt,details) VALUES(?,?,'buyer-request',?,?,?,?,?)");
      for(const [id,trial,content,at] of [["a",1,"Need CSV cleanup",now-100],["b",2,"Need XML sitemap",now-100],
        ["old",1,"Need CSV cleanup",now-31*86400000],["wrong",1,"Need XML sitemap",now-100]] as const){
        lead.run(id,"Org "+id,"https://example.org/"+id,content,at);
        obs.run(id,trial,id,"https://example.org/"+id,content,at,JSON.stringify({fit:"supported",responseRoute:"Public portal"}));
      }
    });
    bindRecordedRequests(finders[0].businessId,1,true);
    expect(()=>bindRecordedRequests(finders[1].businessId,1,true)).toThrow();
    bindRecordedRequests(finders[1].businessId,2,true);
    const recorded=discoverySources().find(s=>s.id==="recorded-requests")!;
    const ids=finders.map(f=>f.businessId),batch=recorded.inventoryBatch!(ids,now);
    for(const id of ids)expect(batch.get(id)).toEqual(recorded.inventory(id,now));
    await runDiscoverySchedules(now,discoverySources());
    expect(managerProspects(finders[0].businessId,finders[0].managerId).map(p=>p.identity)).toEqual(["a"]);
    expect(managerProspects(finders[1].businessId,finders[1].managerId).map(p=>p.identity)).toEqual(["b"]);
    const {managerQualifications,managerQualificationById,managerProspectHistory}=await import("../commerce/customer-finder.js");
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    const scope=[finders[0].businessId,finders[0].managerId] as const;
    const [request]=managerQualifications(...scope,0,now,"csv-cleanup");
    expect(request.qualification.state).toBe("qualified");
    unbindRecordedRequests(scope[0],true);
    const [revoked]=managerQualifications(...scope,0,now,"csv-cleanup");
    expect(revoked).toMatchObject({evidence:{disposition:"withdrawn",observedAt:now-100},
      qualification:{state:"rejected",contact:"unknown"}});
    expect(managerQualificationById(...scope,request.buyerId,"csv-cleanup",now)).toEqual(revoked);
    expect(managerProspectHistory(...scope,0,now)).toMatchObject([{observedAt:now-100,disposition:"withdrawn"}]);
    expect(managerAcquisition(...scope,Date.now(),[recorded])).toMatchObject({
      distinctRelevant:1,qualified:0,contactable:0});
    expect(managerProspects(finders[1].businessId,finders[1].managerId)[0].qualification.state).toBe("qualified");
    selectServices([],1,catalogueRevision,true);
    expect(managerProspects(finders[1].businessId,finders[1].managerId)[0]).toMatchObject({
      disposition:"service no longer approved",qualification:{state:"expired"}});

  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("does not hand off after a pause or repeat an in-flight request",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-interrupt-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    let release!:()=>void;
    const waiting=new Promise<void>(resolve=>{release=resolve;});
    let reads=0;
    const source:DiscoverySource={
      id:"interrupt",kind:"requests",
      inventory:()=>({key:"v1",permission:"Public requests",dailyPages:2,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({businessId}){reads++;await waiting;return {nextCursor:null,costCents:0,
        prospects:[{identity:businessId,source:"request",observedAt:now-1,fit:"Matches",need:"Request",contact:"unknown"}]};}
    };
    const running=runDiscoverySchedules(now,[source]);
    pauseCustomerFinder(finders[0].businessId,true);
    await runDiscoverySchedules(now,[source]);
    expect(reads).toBe(2);
    release();
    await running;
    expect(managerProspects(finders[0].businessId,finders[0].managerId)).toHaveLength(0);
    pauseCustomerFinder(finders[0].businessId,false);
    await runDiscoverySchedules(now+1000,[source]);
    expect(managerProspects(finders[0].businessId,finders[0].managerId)).toHaveLength(1);
    expect(reads).toBe(2);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("schedules only the persisted permitted alternative and keeps revoked secondary access visible",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-selection-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const {operationStore}=await import("../commerce/commercial-mandate.js");
    const {readDiscoveryAccessBatch}=await import("../commerce/discovery-access.js");
    const calls:string[]=[];
    let revision="v1";
    const source=(id:string):DiscoverySource=>({
      id,kind:"requests",
      inventory:()=>({key:id+":"+revision,permission:"Owner-approved research",dailyPages:3,
        dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({businessId}){calls.push(businessId+":"+id);return {nextCursor:"next",costCents:0,prospects:[]};}
    });
    const sources=[source("primary"),source("secondary")];
    await runDiscoverySchedules(now,sources);
    expect(calls).toHaveLength(4);
    const businessId=finders[0].businessId;
    operationStore(true,db=>{
      db.exec(`CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT);
        CREATE TABLE commercial_experiment_stops(businessId TEXT,day TEXT);
        CREATE TABLE commercial_channel_trials(businessId TEXT,day TEXT,sourceId TEXT,at INTEGER,
          PRIMARY KEY(businessId,day));`);
      db.prepare("INSERT INTO commercial_experiments VALUES(?,?,?)").run(businessId,
        new Date(now).toISOString().slice(0,10),JSON.stringify({variable:"channel",source:"primary"}));
    });
    calls.length=0;
    await runDiscoverySchedules(now+1000,sources);
    expect(calls.filter(c=>c.startsWith(businessId+":"))).toEqual([businessId+":secondary"]);
    // Changing the permission invalidates the earlier completed read.
    revision="v2";
    const access=readDiscoveryAccessBatch([{businessId,sourceId:"primary"},{businessId,sourceId:"secondary"}],now+1000,
      [source("primary"),{...source("secondary"),inventory:()=>undefined}]);
    expect(access.map(a=>a.state)).toEqual(["revoked","unavailable"]);
    expect(calls.filter(c=>c.startsWith(businessId+":"))).toHaveLength(1);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("reports configured withdrawn secondary sources before their first dispatch",async()=>{
  const {authorizePartnerReferral,revokePartnerReferral}=await import("../commerce/discovery-source-referrals.js");
  const {importDirectorySnapshot,directorySource}=await import("../commerce/discovery-source-directory.js");
  const {readCommercialProofProjection}=await import("../commerce/commercial-proof-projection.js");
  const {catalogueRevision,selectServices}=await import("../commerce/service-mandate.js");
  const {discoverySources}=await import("../commerce/discovery-sources.js");
  const {operationStore}=await import("../commerce/commercial-mandate.js");
  const home=mkdtempSync(join(tmpdir(),"proof-withdrawn-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture(),f=finders[0];
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    importDirectorySnapshot({businessId:f.businessId,confirmed:true,
      sourceUrl:"https://registry.example/extract",permission:"Licensed local extract",attribution:"Registry",
      records:[{recordId:"one",organization:"Acme Ltd",domain:"acme.example",verifiedOrganization:"Acme Ltd",
        verificationUrl:"https://acme.example/",observedAt:now-1000,status:"current"}]});
    await runDiscoverySchedules(now,[directorySource]);
    const grant={businessId:f.businessId,partnerId:"partner-1",partnerName:"Trade Guild",
      sourceUrl:"https://guild.example/introductions",purpose:"csv-cleanup",permission:"Partner agreement 42",confirmed:true};
    authorizePartnerReferral(grant);
    revokePartnerReferral(f.businessId,"partner-1","csv-cleanup",true);
    const check=()=>{
      const access=readCommercialProofProjection(now+1).access;
      expect(access).toEqual(expect.arrayContaining([
        expect.objectContaining({businessId:f.businessId,sourceId:"licensed-directory",state:"available"}),
        expect.objectContaining({businessId:f.businessId,sourceId:"partner-referrals",state:"revoked"})
      ]));
      expect(access.some(a=>a.businessId===finders[1].businessId && a.sourceId==="partner-referrals")).toBe(false);
      expect(access.some(a=>a.businessId===f.businessId && a.sourceId==="recorded-requests")).toBe(false);
    };
    check();
    authorizePartnerReferral(grant);
    selectServices([],1,catalogueRevision,true);
    check();
    // An unreadable catalogue or invalid selection cannot establish withdrawal.
    for(const [catalogue,ids] of [["unrecognized","[]"],[catalogueRevision,'["unknown-service"]']]){
      operationStore(true,db=>db.prepare("UPDATE service_decisions SET catalogue=?,ids=? WHERE version=2").run(catalogue,ids));
      expect(readCommercialProofProjection(now+1).access).toEqual(expect.arrayContaining([
        expect.objectContaining({businessId:f.businessId,sourceId:"partner-referrals",state:"unavailable"})
      ]));
    }
    const source=discoverySources().find(s=>s.id==="partner-referrals")!;
    expect(source.candidates!()).toContain(f.businessId);
    expect(source.inventory(f.businessId,now)).toBeUndefined();
    revokePartnerReferral(f.businessId,"partner-1","csv-cleanup",true);
    expect(source.candidates!()).not.toContain(f.businessId);
    expect(source.configuredCandidates!()).toContain(f.businessId);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("retries a free page whose lease expired and discards the late result",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-lease-free-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const {businessId,managerId}=finders[0];
    const requests:string[]=[];
    let release!:()=>void;
    const held=new Promise<void>(resolve=>{release=resolve;});
    const source:DiscoverySource={
      id:"stalled-free",kind:"requests",candidates:()=>[businessId],
      inventory:()=>({key:"v1",permission:"Public requests",dailyPages:5,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({requestId}){
        const late=requests.push(requestId)===1;
        if(late)await held;
        const label=late?"late":"retry";
        return {nextCursor:"after-"+label,costCents:0,prospects:[{identity:label,source:"request",
          observedAt:now-1,fit:"Matches",need:"Request",contact:"unknown"}]};
      }
    };
    const stalled=runDiscoverySchedules(now,[source]);
    await runDiscoverySchedules(now+59999,[source]);
    expect(requests).toHaveLength(1);
    await runDiscoverySchedules(now+60000,[source]);
    expect(requests).toHaveLength(2);
    expect(requests[1]).not.toBe(requests[0]);
    release();
    await stalled;
    expect(managerProspects(businessId,managerId).map(p=>p.identity)).toEqual(["retry"]);
    expect(discoveryScheduleStatus(businessId,managerId,now+60000,[source]).sources[0])
      .toMatchObject({cursor:"after-retry",state:"ready",pagesToday:2});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("holds a paid request whose lease expired without dispatching or charging it again",async()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-lease-paid-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const {businessId,managerId}=finders[0];
    let reads=0;
    let release!:()=>void;
    const held=new Promise<void>(resolve=>{release=resolve;});
    const source:DiscoverySource={
      id:"stalled-paid",kind:"signals",candidates:()=>[businessId],
      inventory:()=>({key:"v1",permission:"Approved search",dailyPages:5,dailyCostCents:10,pageCostCents:2,intervalMs:1000}),
      async read(){reads++;await held;return {nextCursor:null,costCents:2,prospects:[]};}
    };
    const status=()=>discoveryScheduleStatus(businessId,managerId,now+60000,[source]).sources[0];
    const stalled=runDiscoverySchedules(now,[source]);
    await runDiscoverySchedules(now+60000,[source]);
    expect(status()).toMatchObject({state:"review",pagesToday:1,costTodayCents:2});
    await runDiscoverySchedules(now+120000,[source]);
    expect(reads).toBe(1);
    release();
    await stalled;
    expect(reads).toBe(1);
    expect(status()).toMatchObject({pagesToday:1,costTodayCents:2});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
