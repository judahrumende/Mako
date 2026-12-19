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

async function setup() {
  const now=Date.now();
  const managers=Array.from({length:10},(_,i)=>"bench-manager-"+i);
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
  expect(finders).toHaveLength(10);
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
        expect(m.shortfall).toBe(0);
        expect(m.irrelevant).toBe(7);
        expect(m.qualified).toBeGreaterThan(8000);
      }
      expect(buyerCounts()).toEqual({businesses:10,union:91070});
      const portfolio=portfolioAcquisition();
      expect(portfolio.distinctRelevant).toBe(91000);
      expect(portfolio.shortfall).toBe(9000);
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
      expect(m).toMatchObject({distinctRelevant:2,shortfall:9998,qualified:0});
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
        hypotheticalDailyTarget:30000000,syntheticCostCents:0});
    } finally {env.close();}
  },600000);
});
