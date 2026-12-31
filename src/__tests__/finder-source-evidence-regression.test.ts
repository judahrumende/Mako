import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders } from "../commerce/customer-finder.js";
import { runDiscoverySchedules,type DiscoverySource } from "../commerce/discovery-scheduler.js";
import { managerAcquisition,portfolioAcquisition } from "../commerce/acquisition-measures.js";
import { operationStore } from "../commerce/commercial-mandate.js";

vi.mock("../commerce/commercial-launch-clock.js",()=>({startCommercialClockIfReady:()=>{}}));
vi.mock("../commerce/growth-service.js",async original=>({...await original<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../commerce/commercial-mandate.js",async original=>({...await original<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));

async function twoSyntheticBusinesses(){
  const managers=["evidence-manager-a","evidence-manager-b"];
  for(const [i,id] of managers.entries()){
    const assignment={method:i+1,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",businessAssignment:assignment,proposalJobId:"evidence-approved-"+id});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const job="evidence-approved-"+id;
      const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:job,fingerprint:"fixture",lessonIds:[],method:i+1,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(job,id,JSON.stringify(request),JSON.stringify(assignment),id,i+1);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(job,id,id);
    });
  }
  const now=Date.now();
  reconcileVentures(managers.map((managerId,i)=>({key:`method-${i+1}-plan-1-v1`,name:managerId,brief:"Synthetic measurement offer",managerId,startedAt:now-1000,
    exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Synthetic-only acceptance fixture"})),now);
  return reconcileCustomerFinders();
}

it("measures source yield and independent Buyer union while preserving uncertain source cost as unknown",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-evidence-regression-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const finders=await twoSyntheticBusinesses(),now=Date.now()-1;
    const evidence=(identity:string,source:string)=>({identity,source,observedAt:now,fit:"Relevant to the synthetic offer",need:"Synthetic need",
      contact:"unknown" as const,sourceKind:"request" as const,fitEvidence:"supported" as const,offerId:"synthetic-offer"});
    let failedReads=0;
    const measured:DiscoverySource={id:"fixture-measured",kind:"requests",
      inventory:()=>({key:"fixture-v1",permission:"Synthetic fixture only",dailyPages:1,dailyCostCents:7,pageCostCents:7,intervalMs:1000}),
      async read({businessId}){
        const idx=finders.findIndex(f=>f.businessId===businessId);
        return {nextCursor:null,costCents:7,prospects:[
          evidence("domain:shared.synthetic","measured:shared"),
          evidence(`domain:business-${idx}.synthetic`,`measured:business-${idx}`)]};
      }};
    const unresolved:DiscoverySource={id:"fixture-unresolved",kind:"signals",
      inventory:()=>({key:"fixture-v1",permission:"Synthetic fixture only",dailyPages:1,dailyCostCents:5,pageCostCents:5,intervalMs:1000}),
      async read(){failedReads++;throw Error("Synthetic provider outage after dispatch");}};
    await runDiscoverySchedules(now,[measured]);
    await runDiscoverySchedules(Date.now(),[unresolved]);
    expect(failedReads).toBe(2);

    const perBusiness=finders.map(f=>managerAcquisition(f.businessId,f.managerId,Date.now(),[measured,unresolved]));
    expect(perBusiness.map(m=>m.distinctRelevant)).toEqual([2,2]);
    expect(perBusiness.map(m=>m.sources.find(s=>s.id==="fixture-measured")?.yieldPerPage)).toEqual([2,2]);
    expect(perBusiness.map(m=>[m.sourceCostCents,m.sourceReservedCents])).toEqual([[7,5],[7,5]]);
    expect(portfolioAcquisition().distinctRelevant).toBe(3);

    const attempts=operationStore(false,db=>db.prepare<[],{sourceId:string;cost:number|null;reserved:number;state:string}>(
      "SELECT sourceId,cost,reserved,state FROM discovery_attempts WHERE sourceId IN ('fixture-measured','fixture-unresolved') ORDER BY sourceId,businessId").all());
    expect(attempts.filter(a=>a.sourceId==="fixture-measured")).toHaveLength(2);
    expect(attempts.filter(a=>a.sourceId==="fixture-measured").every(a=>a.cost===7&&a.state==="complete")).toBe(true);
    expect(attempts.filter(a=>a.sourceId==="fixture-unresolved").every(a=>a.cost===null&&a.reserved===5&&a.state==="uncertain")).toBe(true);
    // A reservation is exposure, not an observed actual price. Keep the source
    // and actual cost explicitly unknown until the existing reconciliation path resolves it.
    const sourceCostEvidence=attempts.filter(a=>a.sourceId==="fixture-unresolved").map(a=>({sourceId:a.sourceId,actualCostCents:null,state:a.state}));
    expect(sourceCostEvidence).toEqual([
      {sourceId:"fixture-unresolved",actualCostCents:null,state:"uncertain"},
      {sourceId:"fixture-unresolved",actualCostCents:null,state:"uncertain"}
    ]);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
