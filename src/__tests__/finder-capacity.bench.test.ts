// Opt-in, disposable capacity evidence. No network adapters or live credentials.
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { reconcileVentures } from "../commerce/ventures.js";
import * as finder from "../commerce/customer-finder.js";
import { operationStore } from "../commerce/commercial-mandate.js";
import { runDiscoverySchedules, discoveryScheduleStatus, type DiscoverySource, type DiscoveryKind } from "../commerce/discovery-scheduler.js";
import { managerAcquisition, portfolioAcquisition } from "../commerce/acquisition-measures.js";
import { buyerCounts } from "../commerce/portfolio-buyers.js";
import { discoverySources } from "../commerce/discovery-sources.js";

vi.mock("../commerce/growth-service.js",async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../commerce/commercial-mandate.js",async original=>({...await original<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));

async function setup(count=10) {
  const now=Date.now();
  const managers=Array.from({length:count},(_,i)=>"bench-manager-"+i);
  for (const [i,id] of managers.entries()) {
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
  reconcileVentures(managers.map((managerId,i)=>({key:"method-"+(i+1)+"-plan-1-v1",name:managerId,brief:"Offer",managerId,startedAt:now-1000,
    exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Fixture"})),now);
  const finders=finder.reconcileCustomerFinders();
  expect(finders).toHaveLength(count);
  expect(finders.every(f=>f.status==="active")).toBe(true);
  return finders;
}
function disposable() {
  const home=mkdtempSync(join(tmpdir(),"archipelago-capacity-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  return {home,close(){vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}};
}
const kinds:DiscoveryKind[]=["requests","directory","tenders","marketplace","referrals","inbound","signals"];
const report=(label:string,data:unknown)=>process.stdout.write("CAPACITY "+label+" "+JSON.stringify(data)+"\n");

it("registers unique adapters for all seven discovery contracts",()=>{
  const registry=discoverySources();
  expect(new Set(registry.map(s=>s.id)).size).toBe(registry.length);
  expect([...new Set(registry.map(s=>s.kind))].sort()).toEqual([...kinds].sort());
  expect(registry.every(s=>typeof s.inventory==="function" && typeof s.read==="function")).toBe(true);
});

describe.runIf(process.env.ARCHIPELAGO_CAPACITY_BENCH==="1")("isolated Finder capacity",()=>{
  it("reports fixture-only source latency, evidence yield, cost, fairness and rejected pages",async()=>{
    const env=disposable();
    try {
      const finders=await setup(3);
      const now=Date.now(),dayUTC=new Date(now).toISOString().slice(0,10);
      const pageStats=new Map<string,{calls:number;sourceLatencyMs:number;adapterProcessingMs:number;raw:number}>();
      const recordSourceCall=(id:string,sourceStart:number,adapterProcessingMs:number,raw:number)=>{
        const previous=pageStats.get(id)??{calls:0,sourceLatencyMs:0,adapterProcessingMs:0,raw:0};
        pageStats.set(id,{calls:previous.calls+1,sourceLatencyMs:previous.sourceLatencyMs+performance.now()-sourceStart,
          adapterProcessingMs:previous.adapterProcessingMs+adapterProcessingMs,raw:previous.raw+raw});
      };
      const measured=async(id:string,kind:DiscoveryKind,delayMs:number,prospectsFor:(businessId:string)=>unknown[])=>({
        id,kind,
        inventory:()=>({key:"fixture-v1",permission:"Synthetic fixture only; no external source permission",dailyPages:2,
          dailyCostCents:6,pageCostCents:3,intervalMs:1000}),
        async read({businessId}:{businessId:string}) {
          const sourceStart=performance.now();
          if(delayMs)await new Promise(resolve=>setTimeout(resolve,delayMs));
          const processingStart=performance.now();
          const prospects=prospectsFor(businessId);
          const adapterProcessingMs=performance.now()-processingStart;
          const sourceLatencyMs=performance.now()-sourceStart;
          recordSourceCall(id,sourceStart,adapterProcessingMs,prospects.length);
          expect(sourceLatencyMs).toBeGreaterThanOrEqual(0);
          return {nextCursor:null,costCents:2,prospects:prospects as never[]};
        }
      });
      const evidence=(businessId:string,identity:string,source:string,extra:Record<string,unknown>={})=>({
        identity,source,observedAt:now-100,fit:"Matches the fixture offer",need:"Synthetic buying request",
        contact:"unknown" as const,sourceKind:"request" as const,fitEvidence:"supported" as const,offerId:"fixture-offer",...extra
      });
      const healthy=await measured("fixture-healthy","requests",0,businessId=>[
        {...evidence(businessId,"fixture-buyer-1","fixture:canonical"),contact:"allowed" as const},
        {...evidence(businessId,"fixture-buyer-1","fixture:alias"),identity:"buyer@example.invalid",aliases:["fixture-buyer-1"]},
        evidence(businessId,"fixture-stale","fixture:stale",{observedAt:now-31*86400000}),
        evidence(businessId,"fixture-unsuitable","fixture:unsuitable",{fitEvidence:"unsuitable"}),
        evidence(businessId,"fixture-buyer-2","fixture:unknown-contact")
      ]);
      const slow=await measured("fixture-slow","directory",8,businessId=>[evidence(businessId,"slow-buyer","fixture:slow")]);
      slow.candidates=()=>[finders[0].businessId];
      const quota:DiscoverySource={id:"fixture-quota",kind:"tenders",
        inventory:()=>({key:"quota-v1",permission:"Synthetic fixture quota only",dailyPages:2,dailyCostCents:3,
          pageCostCents:3,fleetDailyPages:1,fleetDailyCostCents:3,intervalMs:1000}),
        async read({businessId}){const sourceStart=performance.now(),processingStart=performance.now();
          const prospects=[evidence(businessId,"quota-buyer","fixture:quota")];
          recordSourceCall("fixture-quota",sourceStart,performance.now()-processingStart,prospects.length);
          return {nextCursor:null,costCents:3,prospects};}
      };
      const malformed:DiscoverySource={id:"fixture-malformed",kind:"marketplace",candidates:()=>[finders[1].businessId],
        inventory:()=>({key:"malformed-v1",permission:"Synthetic fixture only",dailyPages:1,dailyCostCents:1,pageCostCents:1,intervalMs:1000}),
        async read(){const sourceStart=performance.now();
          recordSourceCall("fixture-malformed",sourceStart,0,0);
          return {nextCursor:null,costCents:2,prospects:[]} as never;}
      };
      const outage:DiscoverySource={id:"fixture-outage",kind:"referrals",candidates:()=>[finders[2].businessId],
        inventory:()=>({key:"outage-v1",permission:"Synthetic fixture only",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
        async read(){const sourceStart=performance.now();recordSourceCall("fixture-outage",sourceStart,0,0);
          throw Error("Synthetic source outage");}
      };
      const sources=[healthy,slow,quota,malformed,outage];
      const started=performance.now();
      for(let tick=0;tick<10;tick++)await runDiscoverySchedules(now+tick*1000,sources);
      const schedulerWallMs=performance.now()-started;
      const attempts=operationStore(false,db=>db.prepare<[],{
        businessId:string;sourceId:string;day:string;reserved:number;cost:number|null;state:string;observations:number|null;cursor:string|null;resultCursor:string|null
      }>(`SELECT businessId,sourceId,day,reserved,cost,state,observations,cursor,resultCursor FROM discovery_attempts
        WHERE day=? ORDER BY sourceId,businessId`).all(dayUTC));
      const outcomes=finders.map(f=>({businessId:f.businessId,managerId:f.managerId,
        measures:managerAcquisition(f.businessId,f.managerId,now+10000,sources)}));
      const sourceRows=sources.map(source=>{
        const rows=attempts.filter(row=>row.sourceId===source.id);
        const total=pageStats.get(source.id);
        return {sourceId:source.id,fixtureOnly:true,dayUTC,currency:"AUD (synthetic convention only)",
          sourceLatencyMs:total?.calls?Number((total.sourceLatencyMs/total.calls).toFixed(3)):null,
          pageLatencyMs:total?.calls?Number((total.sourceLatencyMs/total.calls).toFixed(3)):null,
          adapterProcessingMs:total?.calls?Number((total.adapterProcessingMs/total.calls).toFixed(3)):null,
          measuredCalls:total?.calls??rows.length,raw:total?.raw??null,
          reservedCents:rows.reduce((sum,row)=>sum+row.reserved,0),reportedCents:rows.reduce((sum,row)=>sum+(row.cost??0),0),
          completedPages:rows.filter(row=>row.state==="complete").length,
          firstRelevant:outcomes.reduce((sum,{measures})=>sum+
            (measures.sources.find(measured=>measured.id===source.id)?.yieldPerPage??0)*
            (measures.sources.find(measured=>measured.id===source.id)?.completedPages??0),0),
          qualified:outcomes.reduce((sum,{measures})=>sum+(measures.sources.find(measured=>measured.id===source.id)?.qualified??0),0),
          contactable:outcomes.reduce((sum,{measures})=>sum+(measures.sources.find(measured=>measured.id===source.id)?.contactable??0),0),
          rejectedOrFailedPages:rows.filter(row=>row.state==="failed").length,
          unresolvedPages:rows.filter(row=>row.state==="uncertain").length};
      });
      const quotaStatus=finders.map(f=>({businessId:f.businessId,source:discoveryScheduleStatus(f.businessId,f.managerId,now+10000,sources)
        .sources.find(source=>source.id==="fixture-quota")}));
      expect(pageStats.get("fixture-healthy")?.calls).toBe(3);
      expect(outcomes.reduce((sum,{measures})=>sum+measures.raw,0)).toBe(17);
      expect(outcomes.reduce((sum,{measures})=>sum+measures.distinctRelevant,0)).toBe(8);
      expect(outcomes.reduce((sum,{measures})=>sum+measures.duplicates,0)).toBe(3);
      expect(outcomes.reduce((sum,{measures})=>sum+measures.irrelevant,0)).toBe(6);
      expect(outcomes.reduce((sum,{measures})=>sum+measures.qualified,0)).toBe(8);
      expect(outcomes.reduce((sum,{measures})=>sum+measures.contactable,0)).toBe(3);
      expect(sourceRows.find(row=>row.sourceId==="fixture-healthy")).toMatchObject({firstRelevant:6,qualified:6,contactable:3});
      expect(attempts.filter(row=>row.sourceId==="fixture-quota" && row.state==="complete")).toHaveLength(1);
      expect(quotaStatus.filter(({source})=>source?.reason?.includes("allowance exhausted")).length).toBe(2);
      expect(attempts.filter(row=>row.sourceId==="fixture-malformed" && row.state==="uncertain")).toHaveLength(1);
      expect(attempts.filter(row=>row.sourceId==="fixture-outage" && row.state==="failed")).toHaveLength(1);
      expect(sourceRows.find(row=>row.sourceId==="fixture-healthy")).toMatchObject({fixtureOnly:true,measuredCalls:3,raw:15});
      expect(sourceRows.find(row=>row.sourceId==="fixture-healthy")?.sourceLatencyMs).toBeGreaterThanOrEqual(0);
      expect(sourceRows.find(row=>row.sourceId==="fixture-healthy")?.adapterProcessingMs).toBeGreaterThanOrEqual(0);
      const healthyBusinessProgress=outcomes.map(({businessId})=>({businessId,
        pages:attempts.filter(row=>row.businessId===businessId&&row.sourceId==="fixture-healthy"&&row.state==="complete").length}));
      expect(healthyBusinessProgress.map(row=>row.pages)).toEqual([1,1,1]);
      const headroom=outcomes.map(({businessId,managerId,measures})=>({businessId,
        healthy:measures.sources.find(source=>source.id==="fixture-healthy"),
        quota:discoveryScheduleStatus(businessId,managerId,now+10000,sources).sources.find(source=>source.id==="fixture-quota")}));
      report("synthetic-source-profile",{fixtureOnly:true,dayUTC,currencyConvention:"AUD synthetic cents; no provider price",
        schedulerWallMs:Number(schedulerWallMs.toFixed(3)),sources:sourceRows,businesses:outcomes.map(({businessId,measures})=>({
          businessId,raw:measures.raw,duplicates:measures.duplicates,relevant:measures.distinctRelevant,
          qualified:measures.qualified,contactable:measures.contactable,contactabilityUnproven:measures.distinctRelevant-measures.contactable
        })),headroom,healthyBusinessProgress,
        quotaStatus:quotaStatus.map(({businessId,source})=>({businessId,state:source?.state,reason:source?.reason})),
        rejection:{malformedPaidPagesUnresolved:attempts.filter(row=>row.sourceId==="fixture-malformed"&&row.state==="uncertain").length,
          outagePages:attempts.filter(row=>row.sourceId==="fixture-outage"&&row.state==="failed").length},
        restartRolloverReplayCoveredBy:"discovery-scheduler.test.ts existing durable cursor, retry, permission and quota cases"});
    } finally {env.close();}
  },30000);

  it("admits 100,000 new relevant organisations per Business through the scheduler",async()=>{
    const env=disposable();
    try {
      const finders=await setup(2);
      const observed=Date.now()-1000;
      let active=0,peak=0,calls=0;
      const source:DiscoverySource={
        id:"scale-requests",kind:"requests",
        inventory:()=>({key:"scale-v1",permission:"Isolated synthetic provider",
          dailyPages:201,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
        async read({businessId,cursor}){
          active++;peak=Math.max(peak,active);calls++;
          await Promise.resolve();
          const business=finders.findIndex(f=>f.businessId===businessId);
          const page=cursor?Number(cursor):0;
          const prospects=[];
          if(page<200) {
            for(let i=0;i<500;i++){
              const index=page*500+i;
              const name=(index<1000?"shared":"b"+business)+"-"+index;
              prospects.push({identity:"domain:"+name+".example",source:"fixture:"+name,
                observedAt:observed,fit:"Supported",need:"Documented buying need",
                contact:"unknown" as const,sourceKind:"request" as const,
                fitEvidence:"supported" as const,offerId:"offer"});
            }
          } else {
            const name="shared-0";
            prospects.push({identity:"domain:"+name+".example",source:"fixture:"+name,
              observedAt:observed,fit:"Supported",need:"Documented buying need",
              contact:"unknown" as const,sourceKind:"request" as const,
              fitEvidence:"supported" as const,offerId:"offer"});
          }
          active--;
          return {nextCursor:page===200?null:String(page+1),costCents:0,prospects};
        }
      };
      const start=performance.now(),cpuStart=process.cpuUsage();
      let tick=0;
      while(calls<402 && tick<500){
        await runDiscoverySchedules(observed+1000+tick*1000,[source]);
        tick++;
      }
      const elapsed=performance.now()-start,cpu=process.cpuUsage(cpuStart);
      expect(calls).toBe(402);
      expect(peak).toBeLessThanOrEqual(4);
      for(const f of finders){
        const m=managerAcquisition(f.businessId,f.managerId,Date.now(),[source]);
        expect(m.distinctRelevant).toBe(100000);
        expect(m.shortfall).toBe(0);
        expect(buyerCounts(f.businessId)).toMatchObject({firstSeen:100000});
      }
      const portfolio=portfolioAcquisition();
      expect(portfolio.distinctRelevant).toBe(199000);
      const dbBytes=operationStore(false,db=>db.pragma("page_count",{simple:true}) as number)*
        operationStore(false,db=>db.pragma("page_size",{simple:true}) as number);
      report("two-business-100k",{elapsedMs:Math.round(elapsed),cpuMs:Math.round((cpu.user+cpu.system)/1000),
        rssPeakMiB:Math.round(process.resourceUsage().maxRSS/1024),ticks:tick,peakConcurrency:peak,
        pages:calls,dbMiB:Math.round(dbBytes/1048576),perBusiness:100000,
        portfolioUnion:portfolio.distinctRelevant,syntheticCostCents:0});
    } finally {env.close();}
  },600000);

  it("measures ten Businesses with overlapping sources, aliases, invalid fit, replay and rollover",async()=>{
    const env=disposable();
    try {
      const finders=await setup();
      const observed=Date.now()-1000;
      let active=0,peak=0,calls=0,cost=0;
      const sourceCalls=new Map<string,number>();
      // Twenty pages of 500 unique matches per Business. The first 1,000
      // organisations are shared by all ten Businesses. Every page also
      // carries alias/replay evidence and one unsuitable observation.
      const sources:DiscoverySource[]=kinds.map((kind,k)=>({
        id:"fixture-"+kind,kind,
        inventory:()=>({key:"fixture-v1",permission:"Isolated synthetic provider",dailyPages:20,dailyCostCents:20,pageCostCents:1,intervalMs:1000}),
        async read({businessId,cursor}) {
          active++;peak=Math.max(peak,active);calls++;cost++;
          sourceCalls.set(kind,(sourceCalls.get(kind)??0)+1);
          await Promise.resolve();
          const page=cursor?Number(cursor):0;
          const business=finders.findIndex(f=>f.businessId===businessId);
          // Each source owns a disjoint slice of the 20 pages.
          const numberOfPages=k<6?3:2;
          const prospects=[];
          for(let i=0;i<500;i++){
            const index=(k*3+page)*500+i;
            const name=(index<1000?"shared":"b"+business)+"-"+index;
            const identity="domain:"+name+".example";
            prospects.push({identity,aliases:[name+"@"+name+".example"],source:"fixture:"+kind+":"+name,
              observedAt:observed,fit:"Relevant to the approved offer",need:"Documented buying need",
              contact:"unknown" as const,sourceKind:kind==="directory"?"directory" as const:kind==="inbound"?"inbound" as const:"request" as const,
              fitEvidence:"supported" as const,offerId:"offer"});
          }
          // The page size cap is 500, so append the duplicate and invalid
          // observations in a separate final page for each source instead.
          if(page===numberOfPages) {
            const originalIndex=k*3*500;
            const name=(originalIndex<1000?"shared":"b"+business)+"-"+originalIndex;
            const p=prospects[0];
            prospects.splice(0,prospects.length,
              {...p,identity:name+"@"+name+".example",aliases:["domain:"+name+".example"],source:"fixture:"+kind+":"+name},
              {...p,identity:"invalid-"+business+"-"+kind,aliases:[],source:"invalid:"+kind,fitEvidence:"unsuitable" as const});
            prospects.push(prospects[0]);
          }
          active--;
          return {nextCursor:page===numberOfPages?null:String(page+1),costCents:1,prospects};
        }
      }));
      // Scope allowance includes the final evidence page.
      for(const source of sources) {
        const inventory=source.inventory;
        source.inventory=(b,t)=>({...inventory(b,t)!,dailyPages:4,dailyCostCents:4});
      }
      const start=performance.now(), startCpu=process.cpuUsage();
      let tick=0;
      while(calls<10*(20+7) && tick<200) {
        await runDiscoverySchedules(observed+1000+tick*1000,sources);
        tick++;
      }
      const elapsed=performance.now()-start;
      const cpu=process.cpuUsage(startCpu);
      expect(calls).toBe(270);
      expect(peak).toBeLessThanOrEqual(4);
      expect([...sourceCalls.values()]).toHaveLength(7);
      for(const [k,kind] of kinds.entries())expect(sourceCalls.get(kind)).toBe(10*(k<6?4:3));
      // Scoped reads and union are independent public interfaces.
      for(const f of finders) {
        expect(buyerCounts(f.businessId)).toMatchObject({firstSeen:10007});
        const m=managerAcquisition(f.businessId,f.managerId,Date.now(),sources);
        expect(m.distinctRelevant).toBe(10000);
        expect(m.shortfall).toBe(90000);
        expect(m.irrelevant).toBe(7);
        expect(m.qualified).toBeGreaterThan(8000);
      }
      expect(buyerCounts()).toEqual({businesses:10,union:91070});
      const portfolio=portfolioAcquisition();
      expect(portfolio.distinctRelevant).toBe(91000);
      expect(portfolio.shortfall).toBe(909000);
      const beforeRolloverCalls=Object.fromEntries(sourceCalls);
      const nextDay=(Math.floor(Date.now()/86400000)+1)*86400000;
      await runDiscoverySchedules(nextDay,sources);
      expect(calls).toBeGreaterThan(270);
      expect(buyerCounts()).toEqual({businesses:10,union:91070});
      const rolloverPages=finders.reduce((n,f)=>n+discoveryScheduleStatus(f.businessId,f.managerId,nextDay,sources)
        .sources.reduce((sum,s)=>sum+s.pagesToday,0),0);
      expect(rolloverPages).toBe(4);
      const dbBytes=operationStore(false,db=>db.pragma("page_count",{simple:true}) as number)*
        operationStore(false,db=>db.pragma("page_size",{simple:true}) as number);
      report("ten-business",{elapsedMs:Math.round(elapsed),cpuMs:Math.round((cpu.user+cpu.system)/1000),
        rssPeakMiB:Math.round(process.resourceUsage().maxRSS/1024),ticks:tick,peakConcurrency:peak,
        pagesBeforeRollover:270,syntheticCostCents:270,dbMiB:Math.round(dbBytes/1048576),
        newRelevantPerSecond:Math.round(100000/(elapsed/1000)),perBusiness:10000,
        portfolioUnion:portfolio.distinctRelevant,portfolioShortfall:portfolio.shortfall,
        sourceCalls:beforeRolloverCalls,rolloverPages});
    } finally {env.close();}
  },600000);

  it("credits only new relevant organisations after UTC rollover",async()=>{
    const env=disposable();
    try {
      const [f]=await setup();
      const start=Date.now(),next=(Math.floor(start/86400000)+1)*86400000;
      const evidence=(identity:string)=>({identity,source:"fixture:"+identity,observedAt:start-1,
        fit:"Supported",need:"Documented need",contact:"unknown" as const,
        sourceKind:"request" as const,fitEvidence:"supported" as const,offerId:"offer"});
      const source:DiscoverySource={id:"rollover",kind:"requests",candidates:()=>[f.businessId],
        inventory:()=>({key:"fixture",permission:"Synthetic",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
        async read(){return {nextCursor:null,costCents:0,prospects:Date.now()>=next
          ?[evidence("old"),evidence("new")]:[evidence("old")]};}};
      await runDiscoverySchedules(start,[source]);
      expect(managerAcquisition(f.businessId,f.managerId,Date.now(),[source]).distinctRelevant).toBe(1);
      vi.useFakeTimers({toFake:["Date"]});
      vi.setSystemTime(next);
      await runDiscoverySchedules(next,[source]);
      expect(managerAcquisition(f.businessId,f.managerId,next,[source]).distinctRelevant).toBe(1);
      expect(buyerCounts(f.businessId)).toMatchObject({firstSeen:2});
      expect(discoveryScheduleStatus(f.businessId,f.managerId,next,[source]).sources[0].pagesToday).toBe(1);
    } finally {vi.useRealTimers();env.close();}
  },600000);

  it("reports scarce inventory and holds an interrupted paid request for reconciliation",async()=>{
    const env=disposable();
    try {
      const finders=await setup();
      const now=Date.now();
      let reads=0,reconciles=0;
      const source:DiscoverySource={id:"scarce-paid",kind:"signals",
        inventory:()=>({key:"fixture",permission:"Synthetic paid allowance",dailyPages:1,dailyCostCents:2,pageCostCents:2,intervalMs:1000}),
        remaining:()=>2,
        async read({businessId}){
          reads++;
          if(businessId===finders[0].businessId)throw Error("Interrupted after dispatch");
          return {nextCursor:"more",costCents:2,prospects:[0,1].map(i=>({
            identity:businessId+"-"+i,source:"scarce:"+businessId+"-"+i,observedAt:now-1,
            fit:"Supported",need:"Documented need",contact:"unknown" as const,
            sourceKind:"signal" as const,fitEvidence:"supported" as const,offerId:"offer"
          }))};
        },
        async reconcile(){reconciles++;throw Error("Still unavailable");}
      };
      for(let i=0;i<5;i++)await runDiscoverySchedules(now+i*1000,[source]);
      expect(reads).toBe(10);
      const interrupted=finders[0];
      expect(discoveryScheduleStatus(interrupted.businessId,interrupted.managerId,now,[source]).sources[0])
        .toMatchObject({state:"review",pagesToday:1,costTodayCents:2});
      const scarce=finders[1];
      const m=managerAcquisition(scarce.businessId,scarce.managerId,Date.now(),[source]);
      expect(m).toMatchObject({distinctRelevant:2,shortfall:99998,qualified:0});
      expect(m.sources[0]).toMatchObject({remainingPages:0,usablePages:0});
      const priorReconciles=reconciles;
      source.candidates=()=>[interrupted.businessId];
      await runDiscoverySchedules(now+86400000,[source]);
      expect(reconciles).toBe(priorReconciles+1);
      expect(reads).toBe(10);
      report("scarcity",{observedRelevant:2,shortfall:m.shortfall,paidReads:reads,
        interruptedState:"review",reconciles,remainingPages:m.sources[0].remainingPages});
    } finally {env.close();}
  },600000);

  it("stresses 3,000 scheduler positions independently with bounded synthetic authority",async()=>{
    const env=disposable();
    try {
      await setup();
      operationStore(true,db=>{
        const add=db.prepare("INSERT INTO customer_finders VALUES(?,?,?,1,0)");
        db.transaction(()=>{
          for(let i=0;i<3000;i++)add.run("position-"+i,"finder-position-"+i,"manager-position-"+i);
        })();
        // Exclude the ten separate full-fixture Businesses from this run.
        db.exec("DELETE FROM customer_finders WHERE businessId NOT LIKE 'position-%'");
      });
      vi.spyOn(finder,"finderAssignment").mockImplementation(businessId=>({
        businessId,id:"finder-"+businessId,managerId:"manager-"+businessId,generation:1,status:"active",locallyPaused:false,
        manifest:{business:businessId,role:"customer-finder",agent:"finder-"+businessId,skills:[]}
      }));
      vi.spyOn(finder,"finderAssignmentsBatch").mockImplementation(ids=>new Map(ids.map(id=>[id,finder.finderAssignment(id)!])));
      let active=0,peak=0,calls=0;
      const seen=new Set<string>();
      const source:DiscoverySource={id:"position-stress",kind:"requests",
        inventory:()=>({key:"fixture",permission:"Synthetic scheduling only",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
        async read({businessId}){active++;peak=Math.max(peak,active);calls++;seen.add(businessId);await Promise.resolve();active--;
          return {nextCursor:null,prospects:[],costCents:0};}};
      const now=Date.now(),start=performance.now();
      for(let i=0;i<750;i++)await runDiscoverySchedules(now,[source]);
      const elapsed=performance.now()-start;
      expect(calls).toBe(3000);expect(seen.size).toBe(3000);expect(peak).toBeLessThanOrEqual(4);
      report("positions",{positions:3000,elapsedMs:Math.round(elapsed),peakConcurrency:peak,
        rssPeakMiB:Math.round(process.resourceUsage().maxRSS/1024),pages:calls,
        hypotheticalDailyTarget:300000000,syntheticCostCents:0});
    } finally {env.close();}
  },600000);
});

it.runIf(process.env.ARCHIPELAGO_CAPACITY_BENCH==="1")("processes 100k through the registered public signal adapter",async()=>{
  const env=disposable();
  try{
    const [f]=await setup(1);
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    const {importSignalSnapshot}=await import("../commerce/discovery-source-signals.js");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const start=performance.now(),observedAt=Date.now()-1000;
    for(let page=0;page<200;page++){
      const records=Array.from({length:500},(_,i)=>{
        const id=page*500+i,organization="Example"+id,buyerUrl="https://buyer"+id+".example/";
        const text=organization+" reports CSV cleanup problems caused by duplicate rows.";
        return {organization,buyerUrl,text,sourceUrl:buyerUrl+"news",signalId:"problem",observedAt,
          problemEvidence:text,status:"current",serviceId:"csv-cleanup"};
      });
      expect(importSignalSnapshot({businessId:f.businessId,permission:"Isolated fixture",attribution:"Synthetic",
        confirmed:true,records}).accepted).toBe(500);
    }
    const imported=performance.now(),now=Date.now();
    for(let i=0;i<200;i++)await runDiscoverySchedules(now+i*30000);
    const admitted=performance.now();
    const actual=managerAcquisition(f.businessId,f.managerId);
    expect(actual).toMatchObject({distinctRelevant:100000,shortfall:0,qualified:0,contactable:0});
    const dbMiB=operationStore(false,db=>Number(db.pragma("page_count",{simple:true}))*Number(db.pragma("page_size",{simple:true}))/1048576);
    report("public-signals",{importMs:Math.round(imported-start),admitMs:Math.round(admitted-imported),
      measureMs:Math.round(performance.now()-admitted),dbMiB:Math.round(dbMiB),raw:actual.raw,distinct:actual.distinctRelevant});
  }finally{env.close();}
},900000);

it.runIf(process.env.ARCHIPELAGO_ASIC_BENCH==="1")("processes 100k public Australian register identities without inventing demand",async()=>{
  const env=disposable();
  try{
    const {copyFileSync}=await import("node:fs");
    copyFileSync(process.env.ARCHIPELAGO_ASIC_SAMPLE!,join(env.home,"asic-research.db"));
    const [f]=await setup(1);
    vi.stubEnv("ARCHIPELAGO_OPEN_DISCOVERY",JSON.stringify({[f.businessId]:{asic:"*"}}));
    const start=performance.now();
    let ticks=0;
    const status=()=>discoveryScheduleStatus(f.businessId,f.managerId).sources.find(s=>s.id==="asic-companies")!;
    while(ticks<210 && status().completedPages<200){
      await runDiscoverySchedules(Date.now(),discoverySources(),"bulk");
      ticks++;
    }
    const elapsed=performance.now()-start;
    const m=managerAcquisition(f.businessId,f.managerId);
    const counts=buyerCounts(f.businessId);
    report("asic-real",{ms:Math.round(elapsed),ticks,pages:status().completedPages,firstSeen:counts.firstSeen,raw:m.raw,
      relevant:m.distinctRelevant,qualified:m.qualified,contactable:m.contactable,shortfall:m.shortfall});
    expect(counts.firstSeen).toBe(100000);
    expect(m).toMatchObject({raw:100000,distinctRelevant:0,qualified:0,contactable:0,shortfall:100000});
    await runDiscoverySchedules(Date.now(),discoverySources(),"bulk");
    expect(status().completedPages).toBe(200);
  }finally{env.close();}
},900000);
