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
    expect(prospects[0].demand).toMatchObject({category:"complaint",decision:"watch",reasonCode:"indirect_complaint"});
    expect(prospects[0].qualification.reasons).toContain(prospects[0].demand!.reasons[0]);
    expect(managerProspects(finders[1].businessId,finders[1].managerId)).toHaveLength(0);
    expect(managerProspects(f.businessId,f.managerId,0)[0].deadline).toBeUndefined();
    const {managerQualifications}=await import("../commerce/customer-finder.js");
    expect(managerQualifications(f.businessId,f.managerId,0,now+31*86400000)[0].qualification.state).toBe("expired");
    expect(importSignalSnapshot({...input,records:[{...input.records[0],observedAt:now,status:"withdrawn"}]})).toMatchObject({withdrawn:1});
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({disposition:"withdrawn"});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("pages verified multi-site signals automatically across pause without contact authority",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-bulk-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const records=Array.from({length:501},(_,i)=>{
      const organization="Acme"+i, buyerUrl="https://acme"+i+".example/";
      const text=organization+" reports CSV cleanup problems caused by duplicate rows.";
      return {signalId:"item",sourceUrl:buyerUrl+"news",buyerUrl,organization,serviceId:"csv-cleanup",
        text,problemEvidence:text,observedAt:now-1000,status:"current"};
    });
    const base={businessId:a.businessId,confirmed:true,permission:"Fixture only",attribution:"Synthetic"};
    expect(()=>importSignalSnapshot({...base,records})).toThrow();
    expect(()=>importSignalSnapshot({...base,records:[{...records[0],sourceUrl:records[1].sourceUrl}]})).toThrow();
    for(const part of [records.slice(0,500),records.slice(500)]){
      expect(importSignalSnapshot({...base,records:part}).accepted).toBe(part.length);
      expect(importSignalSnapshot({...base,records:part}).duplicates).toBe(part.length);
    }
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    // Stop at a single page to exercise a pause before the bulk scheduler resumes.
    await runDiscoverySchedules(now,[{...signalsSource,localBulk:false}]);
    expect(managerAcquisition(a.businessId,a.managerId)).toMatchObject({distinctRelevant:500,qualified:0,contactable:0});
    pauseCustomerFinder(a.businessId,true);
    await runDiscoverySchedules(now+2000);
    expect(discoveryScheduleStatus(a.businessId,a.managerId,now).sources.find(s=>s.id===signalsSource.id)?.cursor).toBe("500");
    pauseCustomerFinder(a.businessId,false);
    await runDiscoverySchedules(now+4000);
    expect(managerAcquisition(a.businessId,a.managerId)).toMatchObject({distinctRelevant:501,shortfall:99499,contactable:0});
    expect(managerAcquisition(b.businessId,b.managerId).distinctRelevant).toBe(0);
    const saved=()=>discoveryScheduleStatus(a.businessId,a.managerId).sources.find(s=>s.id===signalsSource.id)?.cursor;
    expect(saved()).toBe("501");
    const next=(Math.floor(now/86400000)+1)*86400000;
    await runDiscoverySchedules(next);
    expect(saved()).toBe("501");
    const extra={...records[0],sourceUrl:"https://fresh.example/news",buyerUrl:"https://fresh.example/"};
    importSignalSnapshot({...base,records:[extra]});
    await runDiscoverySchedules(next+2000);
    expect(saved()).toBe("502");
    expect(managerAcquisition(a.businessId,a.managerId)).toMatchObject({distinctRelevant:502});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("routes a bound Sellbird workspace through the default scheduler to only its Manager",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-mcp-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const {privateWrite}=await import("../inference/chatgpt-session.js");
    const {fileURLToPath}=await import("node:url");
    const executable=fileURLToPath(new URL("./fixtures/sellbird-mcp-fixture.mjs",import.meta.url));
    const binding={businessId:a.businessId,offerId:"csv-cleanup",revision:"1",approvedAt:now,enabled:true,executable,home};
    const bind=(data:unknown)=>privateWrite("sellbird-discovery.json",JSON.stringify(data));
    bind([binding,{...binding,businessId:b.businessId}]);
    await runDiscoverySchedules(now);
    expect(managerProspects(a.businessId,a.managerId)).toHaveLength(0);
    bind([binding]);
    await runDiscoverySchedules(now+1000);
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    expect(managerProspects(a.businessId,a.managerId)[0]).toMatchObject({identity:"domain:example.com",contact:"unknown",fitEvidence:"unverified"});
    expect(managerAcquisition(a.businessId,a.managerId)).toMatchObject({raw:1,distinctRelevant:0,contactable:0});
    expect(managerProspects(b.businessId,b.managerId)).toHaveLength(0);
    bind([{...binding,enabled:false}]);
    expect(discoveryScheduleStatus(a.businessId,a.managerId).sources.find(s=>s.id==="sellbird-companies")?.state).toBe("blocked");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);
