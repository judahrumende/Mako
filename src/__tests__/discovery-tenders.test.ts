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


import { catalogueRevision, selectServices } from "../commerce/service-mandate.js";
import { importTenderSnapshot, tendersSource } from "../commerce/discovery-source-tenders.js";
it("hands off current eligible tenders, merges amendments and resumes interrupted reads",async()=>{
  const home=mkdtempSync(join(tmpdir(),"tenders-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const f=finders[0];
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const input={businessId:f.businessId,confirmed:true,sourceUrl:"https://www.tenders.gov.au/Atm/Show/123",
      permission:"Public notice reuse for internal research",attribution:"AusTender",
      records:[{noticeId:"123",issuer:"Agency",issuerUrl:"https://agency.gov.au/",serviceId:"csv-cleanup",
        observedAt:now-2000,deadline:now+86400000,revision:0,status:"open",eligibility:"eligible",
        eligibilityEvidence:"Australian suppliers accepted",text:"Request for quote to clean up CSV"}]};
    expect(()=>importTenderSnapshot({...input,confirmed:false})).toThrow();
    expect(()=>importTenderSnapshot({...input,sourceUrl:"https://www.tenders.gov.au/ocds/contractPublished"})).toThrow();
    expect(importTenderSnapshot(input)).toMatchObject({accepted:1});
    expect(importTenderSnapshot({...input,records:[
      {...input.records[0],noticeId:"incompatible",eligibility:"ineligible"},
      {...input.records[0],noticeId:"closed",deadline:now-1000},
      {...input.records[0],noticeId:"wrong-service",text:"Request for quote to convert SRT to WebVTT"}
    ]})).toMatchObject({rejected:2,expired:1});
    expect(importTenderSnapshot(input)).toMatchObject({duplicates:1});
    let interrupted=true;
    const source={...tendersSource,async read(r:Parameters<typeof tendersSource.read>[0]){
      if(interrupted)throw Error("Offline");
      return tendersSource.read(r);
    }};
    await runDiscoverySchedules(now,[source]);
    expect(managerProspects(f.businessId,f.managerId)).toHaveLength(0);
    interrupted=false;
    await runDiscoverySchedules(now+3000);
    expect(managerProspects(f.businessId,f.managerId)).toHaveLength(1);
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({contact:"unknown",deadline:now+86400000});
    expect(managerProspects(finders[1].businessId,finders[1].managerId)).toHaveLength(0);
    expect(importTenderSnapshot({...input,records:[{noticeId:"123",revision:1,observedAt:now-1000,
      deadline:now+172800000,eligibilityEvidence:"Australian SMEs accepted"}]})).toMatchObject({accepted:1});
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({disposition:"superseded"});
    const {managerQualifications,managerQualificationById}=await import("../commerce/customer-finder.js");
    const scope=[f.businessId,f.managerId] as const;
    const [amended]=managerQualifications(...scope,0,now,"csv-cleanup");
    expect(managerQualificationById(...scope,amended.buyerId,"csv-cleanup",now)).toEqual(amended);
    expect(managerProspectHistory(...scope,0,now)).toMatchObject([{
      observedAt:now-2000,observedDeadline:now+86400000,deadline:now+172800000,
      disposition:"superseded",qualification:amended.qualification
    }]);
    await runDiscoverySchedules(now+5000);
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({deadline:now+172800000,
      fit:"Issuer: Agency · Eligible: Australian SMEs accepted · Amendment 1"});
    expect(importTenderSnapshot({...input,records:[{noticeId:"123",revision:2,observedAt:now-500,
      status:"withdrawn"}]})).toMatchObject({withdrawn:1});
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({disposition:"withdrawn"});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
