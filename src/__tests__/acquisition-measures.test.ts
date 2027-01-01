import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders, managerProspects, pauseCustomerFinder } from "../commerce/customer-finder.js";
import { runDiscoverySchedules, discoveryScheduleStatus, type DiscoverySource } from "../commerce/discovery-scheduler.js";

vi.mock("../commerce/commercial-launch-clock.js",()=>({startCommercialClockIfReady:()=>{}}));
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

import { handoffProspect } from "../commerce/customer-finder.js";
import { managerAcquisition, portfolioAcquisition } from "../commerce/acquisition-measures.js";
import { operationStore } from "../commerce/commercial-mandate.js";

it("credits distinct relevant buyers once per UTC day and unions overlapping Businesses",async()=>{
  const home=mkdtempSync(join(tmpdir(),"acquisition-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    const day=86400000, midnight=Math.floor(now/day)*day;
    let time=midnight+12*3600000;
    const clock=vi.spyOn(Date,"now").mockImplementation(()=>time);
    const p={identity:"domain:example.org",source:"request-1",observedAt:time-100,
      fit:"Supported",need:"CSV cleanup",contact:"unknown" as const,sourceKind:"request" as const,
      offerId:"csv-cleanup",fitEvidence:"supported" as const,intentKey:"first"};
    handoffProspect(a.businessId,a.id,p);
    handoffProspect(b.businessId,b.id,p);
    handoffProspect(a.businessId,a.id,p);
    handoffProspect(a.businessId,a.id,{...p,source:"request-2",intentKey:"new",observedAt:time});
    handoffProspect(a.businessId,a.id,{...p,identity:"other",source:"irrelevant",fitEvidence:"unsuitable"});
    const m=managerAcquisition(a.businessId,a.managerId,time);
    expect(m).toMatchObject({raw:3,distinctRelevant:1,qualified:1,contactable:0,contacted:0,paying:0,duplicates:1,target:100000});
    expect(portfolioAcquisition(time)).toMatchObject({distinctRelevant:1,target:200000,
      observationDayUTC:new Date(time).toISOString().slice(0,10)});
    expect(()=>managerAcquisition(a.businessId,b.managerId,time)).toThrow();
    time=midnight+day+1000;
    handoffProspect(a.businessId,a.id,{...p,source:"request-3",intentKey:"third",observedAt:time});
    expect(managerAcquisition(a.businessId,a.managerId,time)).toMatchObject({raw:1,distinctRelevant:0,duplicates:1});
    expect(portfolioAcquisition(time).distinctRelevant).toBe(0);
    clock.mockRestore();
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("reports low inventory and exhausted allowance without borrowing tomorrow's budget",async()=>{
  const home=mkdtempSync(join(tmpdir(),"acquisition-capacity-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a]}=await fixture();
    const {withSales}=await import("../sales-store.js");
    withSales(()=>undefined);
    const source:DiscoverySource={id:"isolated",kind:"requests",remaining:()=>1,
      inventory:()=>({key:"approved",permission:"Fixture only",dailyPages:1,dailyCostCents:2,pageCostCents:2,intervalMs:1000}),
      async read(){return {nextCursor:"next",costCents:2,prospects:[{identity:"domain:buyer.example",
        source:"request",observedAt:now-1,fit:"Supported",need:"CSV cleanup",contact:"unknown",
        sourceKind:"request",offerId:"csv-cleanup",fitEvidence:"supported"}]};}
    };
    await runDiscoverySchedules(now,[source]);
    const measuredAt=Date.now();
    const m=managerAcquisition(a.businessId,a.managerId,measuredAt,[source]);
    expect(m).toMatchObject({distinctRelevant:1,contactable:0,contacted:0,paying:0,shortfall:99999,
      expectedShortfall:99999,limitingSource:"isolated",observationDayUTC:new Date(measuredAt).toISOString().slice(0,10),
      ambiguousRelevant:0});
    expect(m.sources[0]).toMatchObject({remaining:1,usablePages:0,costTodayCents:2,
      reason:expect.stringContaining("allowance"),qualified:1,contactable:0,currency:"not-recorded",
      observationDayUTC:new Date(measuredAt).toISOString().slice(0,10),yieldPerPage:1});
    expect(portfolioAcquisition(measuredAt).paying).toBe(0);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("does not double-attribute a same-time first-relevant tie to source rows",async()=>{
  const home=mkdtempSync(join(tmpdir(),"acquisition-source-tie-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a]}=await fixture();
    const clock=vi.spyOn(Date,"now").mockImplementation(()=>now);
    const source=(id:string):DiscoverySource=>({id,kind:"requests",candidates:()=>[a.businessId],
      inventory:()=>({key:"tie-v1",permission:"Fixture only",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read(){return {nextCursor:null,costCents:0,prospects:[{identity:"same-buyer",source:"request:"+id,
        observedAt:now-100,fit:"Matches",need:"Request",contact:"allowed",sourceKind:"request",
        fitEvidence:"supported",offerId:"csv-cleanup"}]};}});
    await runDiscoverySchedules(now,[source("tie-a"),source("tie-b")]);
    const measure=managerAcquisition(a.businessId,a.managerId,now,[source("tie-a"),source("tie-b")]);
    expect(measure).toMatchObject({distinctRelevant:1,ambiguousRelevant:1});
    expect(measure.sources.map(s=>({id:s.id,yieldPerPage:s.yieldPerPage,qualified:s.qualified,contactable:s.contactable})))
      .toEqual([{id:"tie-a",yieldPerPage:0,qualified:0,contactable:0},{id:"tie-b",yieldPerPage:0,qualified:0,contactable:0}]);
    clock.mockRestore();
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps legacy qualification without an adapter unattributed instead of reporting zero",async()=>{
  const home=mkdtempSync(join(tmpdir(),"acquisition-legacy-source-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a]}=await fixture();
    vi.spyOn(Date,"now").mockImplementation(()=>now);
    const source:DiscoverySource={id:"legacy-adapter",kind:"requests",
      inventory:()=>({key:"legacy-v1",permission:"Fixture only",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read(){return {nextCursor:"next",costCents:0,prospects:[{identity:"domain:legacy.example",
        source:"legacy-source",observedAt:now-1,fit:"Supported",need:"CSV cleanup",contact:"unknown" as const,
        sourceKind:"request" as const,offerId:"csv-cleanup",fitEvidence:"supported" as const}]};}};
    await runDiscoverySchedules(now,[source]);
    operationStore(true,db=>{
      const row=db.prepare<[string],{businessId:string;buyer:string;evidence:string}>(
        "SELECT businessId,buyer,evidence FROM finder_qualification_sources WHERE businessId=?").get(a.businessId)!;
      const evidence=JSON.parse(row.evidence) as Record<string,unknown>;
      delete evidence.adapterId;
      db.prepare("UPDATE finder_qualification_sources SET evidence=? WHERE businessId=? AND buyer=?")
        .run(JSON.stringify(evidence),row.businessId,row.buyer);
    });
    const measured=managerAcquisition(a.businessId,a.managerId,now,[source]);
    expect(measured).toMatchObject({sourceQualificationUnknown:1});
    expect(measured.sources[0]).toMatchObject({yieldPerPage:1,qualified:null,contactable:null});
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
