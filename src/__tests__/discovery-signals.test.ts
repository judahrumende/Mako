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


import { catalogueRevision, selectServices } from "../commerce/service-mandate.js";
import { importSignalSnapshot, signalsSource } from "../commerce/discovery-source-signals.js";
it("keeps public problem signals distinct from requests and resumes a free read",async()=>{
  const home=mkdtempSync(join(tmpdir(),"signals-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const f=finders[0];
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const input={businessId:f.businessId,confirmed:true,sourceUrl:"https://acme.example/news/csv",
      permission:"Public site terms permit internal research",attribution:"Acme public news",
      records:[{signalId:"news-1",organization:"Acme",buyerUrl:"https://acme.example/",
        serviceId:"csv-cleanup",observedAt:now-1000,status:"current",
        text:"Acme reports CSV cleanup problems caused by duplicate rows.",problemEvidence:"Acme reports CSV cleanup problems caused by duplicate rows."}]};
    expect(()=>importSignalSnapshot({...input,confirmed:false})).toThrow();
    expect(importSignalSnapshot(input)).toMatchObject({accepted:1});
    expect(importSignalSnapshot(input)).toMatchObject({duplicates:1});
    expect(()=>importSignalSnapshot({...input,records:[{...input.records[0],buyerUrl:"https://other.example/"}]})).toThrow();
    expect(()=>importSignalSnapshot({...input,records:[{...input.records[0],text:"Changed excerpt"}]})).toThrow();
    expect(importSignalSnapshot({...input,records:[{...input.records[0],signalId:"explicit",
      text:"Acme is seeking CSV cleanup for duplicate rows.",problemEvidence:"Acme is seeking CSV cleanup for duplicate rows."}]}))
      .toMatchObject({rejected:1});
    expect(importSignalSnapshot({...input,records:[
      {...input.records[0],signalId:"wrong",text:"Acme sells office chairs",problemEvidence:"Office chairs"},
      {...input.records[0],signalId:"old",observedAt:now-31*86400000}
    ]})).toMatchObject({rejected:1,expired:1});
    const scope=signalsSource.inventory(f.businessId,now)!;
    expect(signalsSource.inventoryBatch!([f.businessId,finders[1].businessId],now).get(f.businessId)).toEqual(scope);
    expect(signalsSource.inventoryBatch!([f.businessId,finders[1].businessId],now).has(finders[1].businessId)).toBe(false);
    await expect(signalsSource.read({businessId:finders[1].businessId,scope,cursor:null,
      requestId:"scope-test",signal:new AbortController().signal})).rejects.toThrow();
    let interrupted=true;
    const source={...signalsSource,async read(r:Parameters<typeof signalsSource.read>[0]){
      if(interrupted)throw Error("Offline");
      return signalsSource.read(r);
    }};
    await runDiscoverySchedules(now,[source]);
    expect(managerProspects(f.businessId,f.managerId)).toHaveLength(0);
    interrupted=false;
    await runDiscoverySchedules(now+3000);
    const prospects=managerProspects(f.businessId,f.managerId);
    expect(prospects).toHaveLength(1);
    expect(prospects[0]).toMatchObject({sourceKind:"signal",contact:"unknown",qualification:{state:"watch"},
      fitEvidence:"supported",permission:"Public site terms permit internal research · Acme public news"});
    expect(prospects[0].source).toMatch(/^https:\/\/acme\.example\/news\/csv#signal=/);
    expect(prospects[0].fit).toContain("duplicate rows");
    expect(managerProspects(finders[1].businessId,finders[1].managerId)).toHaveLength(0);
    expect(managerProspects(f.businessId,f.managerId,0)[0].deadline).toBeUndefined();
    const {managerQualifications}=await import("../commerce/customer-finder.js");
    expect(managerQualifications(f.businessId,f.managerId,0,now+31*86400000)[0].qualification.state).toBe("expired");
    expect(importSignalSnapshot({...input,records:[{...input.records[0],observedAt:now,status:"withdrawn"}]})).toMatchObject({withdrawn:1});
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({disposition:"withdrawn"});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
