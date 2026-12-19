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

import { selectServices, catalogueRevision } from "../commerce/service-mandate.js";
import { importPublicRequest, requestsSource } from "../commerce/discovery-source-requests.js";

it("imports only permitted, relevant public requests and retires withdrawn windows",async()=>{
  const home=mkdtempSync(join(tmpdir(),"requests-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const businessId=finders[0].businessId;
    const record={businessId,serviceId:"csv-cleanup",url:"https://buyer.example/requests/42",
      organizationUrl:"https://buyer.example",window:"2026-01",observedAt:now-1000,
      deadline:new Date(now+86400000).toISOString(),text:"Looking for help to clean our CSV file.",
      permission:"Public request permits reading and retaining for buyer research",status:"open",
      confirmed:true};
    expect(()=>importPublicRequest({...record,confirmed:false})).toThrow();
    expect(importPublicRequest(record).disposition).toBe("eligible");
    const ids=finders.map(f=>f.businessId),batch=requestsSource.inventoryBatch!(ids,now);
    for(const id of ids)expect(batch.get(id)).toEqual(requestsSource.inventory(id,now));
    expect(importPublicRequest(record).disposition).toBe("duplicate");
    expect(importPublicRequest({...record,window:"wrong",text:"Our directory lists a CSV company."}).disposition).toBe("rejected");
    await runDiscoverySchedules(now,[requestsSource]);
    expect(managerProspects(businessId,finders[0].managerId)).toHaveLength(1);
    expect(managerProspects(finders[1].businessId,finders[1].managerId)).toHaveLength(0);
    importPublicRequest({...record,status:"withdrawn",observedAt:now});
    expect(managerProspects(businessId,finders[0].managerId)[0]).toMatchObject({disposition:"withdrawn"});
    importPublicRequest({...record,window:"next",observedAt:now,deadline:new Date(now+172800000).toISOString()});
    await runDiscoverySchedules(now+1000,[requestsSource]);
    expect(managerProspects(businessId,finders[0].managerId)[0]).toMatchObject({contact:"unknown",disposition:"eligible"});
    expect(managerProspectHistory(businessId,finders[0].managerId)).toHaveLength(2);
    expect(buyerCounts(businessId)).toEqual({firstSeen:1,renewed:1});
    expect(()=>managerProspectHistory(businessId,finders[1].managerId)).toThrow();
    expect(()=>importPublicRequest({...record,url:"https://unapproved.example/post"})).toThrow();
    expect(importPublicRequest({...record,window:"expired",deadline:new Date(now-1000).toISOString()}).disposition).toBe("expired");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("resumes an interrupted public request page without duplicate evidence",async()=>{
  const home=mkdtempSync(join(tmpdir(),"requests-resume-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const f=finders[0];
    importPublicRequest({businessId:f.businessId,serviceId:"csv-cleanup",url:"https://buyer.example/r/1",
      organizationUrl:"https://buyer.example",window:"first",observedAt:now-1000,
      deadline:new Date(now+86400000).toISOString(),text:"Looking for help to clean our CSV file.",
      permission:"Public buyer site permits research",status:"open",confirmed:true});
    let interrupted=true;
    const source:DiscoverySource={...requestsSource,async read(request){
      if(interrupted)throw Error("Interrupted before reading the local snapshot.");
      return requestsSource.read(request);
    }};
    await runDiscoverySchedules(now,[source]);
    expect(managerProspects(f.businessId,f.managerId)).toHaveLength(0);
    interrupted=false;
    await runDiscoverySchedules(now+3000,[source]);
    expect(managerProspects(f.businessId,f.managerId)).toHaveLength(1);
    await runDiscoverySchedules(now+86400000,[source]);
    expect(managerProspectHistory(f.businessId,f.managerId)).toHaveLength(1);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
