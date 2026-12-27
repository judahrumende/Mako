import { buyerCounts } from "../commerce/portfolio-buyers.js";
import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders, managerProspects, managerProspectHistory, pauseCustomerFinder } from "../commerce/customer-finder.js";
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

import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {importMarketplaceSnapshot,marketplaceSource} from "../commerce/discovery-source-marketplace.js";

it("hands off authorised platform requests and preserves withdrawal through replay",async()=>{
  const home=mkdtempSync(join(tmpdir(),"marketplace-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const f=finders[0];
    const record={businessId:f.businessId,confirmed:true,platform:"upwork",serviceId:"csv-cleanup",
      url:"https://www.upwork.com/jobs/~0123456789abcdef",buyerId:"buyer-42",window:"job-42",
      observedAt:now-1000,deadline:new Date(now+86400000).toISOString(),
      text:"Looking for help to clean our CSV file.",permission:"Approved read-only export agreement",
      response:"platform-only",status:"open",listingType:"buyer-request"};
    expect(()=>importMarketplaceSnapshot({...record,confirmed:false})).toThrow();
    expect(()=>importMarketplaceSnapshot({...record,response:"email"})).toThrow();
    expect(()=>importMarketplaceSnapshot({...record,url:"https://other.example/jobs/42"})).toThrow();
    expect(importMarketplaceSnapshot(record).disposition).toBe("eligible");
    expect(importMarketplaceSnapshot(record).disposition).toBe("duplicate");
    expect(importMarketplaceSnapshot(record,now+2*86400000).disposition).toBe("duplicate");
    expect(importMarketplaceSnapshot({...record,window:"seller",url:"https://www.upwork.com/jobs/~0123456789abcdef",
      listingType:"seller-ad",text:"I offer CSV cleanup services."}).disposition).toBe("rejected");
    expect(importMarketplaceSnapshot({...record,window:"mislabelled",
      text:"I offer CSV cleanup and am looking for clients."}).disposition).toBe("rejected");
    expect(importMarketplaceSnapshot({...record,window:"expired",
      deadline:new Date(now-1000).toISOString()}).disposition).toBe("expired");
    expect(marketplaceSource.inventoryBatch!([f.businessId,finders[1].businessId],now).get(f.businessId))
      .toEqual(marketplaceSource.inventory(f.businessId,now));
    expect(marketplaceSource.inventoryBatch!([f.businessId,finders[1].businessId],now).has(finders[1].businessId)).toBe(false);
    let interrupted=true;
    const source={...marketplaceSource,async read(request:Parameters<typeof marketplaceSource.read>[0]){
      if(interrupted)throw Error("Interrupted");
      return marketplaceSource.read(request);
    }};
    await runDiscoverySchedules(now,[source]);
    expect(managerProspects(f.businessId,f.managerId)).toHaveLength(0);
    interrupted=false;
    await runDiscoverySchedules(now+3000,[source]);
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({contact:"unknown",disposition:"eligible",
      sourceKind:"request",permission:expect.stringContaining("platform-only")});
    expect(managerProspects(finders[1].businessId,finders[1].managerId)).toHaveLength(0);
    await runDiscoverySchedules(now+86400000,[source]);
    expect(managerProspectHistory(f.businessId,f.managerId)).toHaveLength(1);
    expect(importMarketplaceSnapshot({...record,status:"withdrawn",observedAt:now}).disposition).toBe("withdrawn");
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({disposition:"withdrawn"});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps a legacy platform observation readable without inferring missing platform or offer authority",async()=>{
  const home=mkdtempSync(join(tmpdir(),"legacy-marketplace-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[{businessId,managerId}]}=await fixture();
    const {managerQualifications,managerQualificationById}=await import("../commerce/customer-finder.js");
    const {operationStore}=await import("../commerce/commercial-store.js");
    const offer="csv-cleanup",observedAt=now-1000,deadline=now+86400000;
    selectServices([offer],0,catalogueRevision,true);
    const record={businessId,confirmed:true,platform:"upwork",serviceId:offer,
      url:"https://www.upwork.com/jobs/~0123456789abcdef",buyerId:"buyer-42",window:"job-42",
      observedAt,deadline:new Date(deadline).toISOString(),text:"Looking for help to clean our CSV file.",
      permission:"Approved export",response:"platform-only",status:"open",listingType:"buyer-request"};
    importMarketplaceSnapshot(record,now);
    await runDiscoverySchedules(now,[marketplaceSource]);
    const scope=[businessId,managerId] as const;
    const [original]=managerQualifications(...scope,0,now,offer);
    const read=(at=now)=>{
      const rows=managerQualifications(...scope,0,at,offer);
      expect(rows).toHaveLength(1);
      expect(managerQualificationById(...scope,original.buyerId,offer,at)).toEqual(rows[0]);
      const history=managerProspectHistory(...scope,0,at);
      expect(history).toMatchObject([{buyerId:original.buyerId,observedAt,need:record.text,
        disposition:rows[0].evidence.disposition,qualification:rows[0].qualification}]);
      return rows[0];
    };
    expect(read(deadline).qualification.state).toBe("expired");
    selectServices([],1,catalogueRevision,true);
    expect(read().evidence.disposition).toBe("service no longer approved");
    // Restore a pre-event store. The single handoff is the only surviving
    // record and cannot by itself establish platform authority.
    operationStore(true,db=>db.exec(`
      UPDATE finder_handoffs SET evidence=json_set(json_remove(evidence,'$.buyerDisposition'),'$.disposition','first');
      DROP TABLE finder_qualification_sources;
      DROP TABLE finder_handoff_events;
      DROP TABLE marketplace_observations;`));
    selectServices([offer],2,catalogueRevision,true);
    expect(read()).toMatchObject({buyerDisposition:"first",qualification:{state:"rejected",contact:"unknown"}});
    expect(managerProspectHistory(...scope,100,now)).toEqual([]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
