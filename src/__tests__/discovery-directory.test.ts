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

import { importDirectorySnapshot, directorySource } from "../commerce/discovery-source-directory.js";
import { qualifyProspect } from "../commerce/prospect-qualification.js";

it("imports permitted directory identities without treating listings as demand",async()=>{
  const home=mkdtempSync(join(tmpdir(),"directory-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const f=finders[0];
    const input={businessId:f.businessId,confirmed:true,sourceUrl:"https://registry.example/extract",
      permission:"Licensed local extract for identity research",attribution:"Registry publisher",
      records:[{recordId:"one",organization:"Acme Ltd",domain:"acme.example",verifiedOrganization:"Acme Ltd",
        verificationUrl:"https://acme.example/",observedAt:now-1000,status:"current"},
      {recordId:"two",organization:"Other Ltd",domain:"other.example",verifiedOrganization:"Other Ltd",
        verificationUrl:"https://wrong.example/",observedAt:now-1000,status:"current"},
      {recordId:"three",organization:"Old Ltd",domain:"old.example",verifiedOrganization:"Old Ltd",
        verificationUrl:"https://old.example/",observedAt:now-31*86400000,status:"current"}]};
    expect(()=>importDirectorySnapshot({...input,confirmed:false})).toThrow();
    expect(importDirectorySnapshot(input)).toMatchObject({accepted:1,rejected:1,expired:1});
    expect(importDirectorySnapshot(input)).toMatchObject({duplicates:3});
    let interrupted=true;
    const source={...directorySource,async read(request:Parameters<typeof directorySource.read>[0]){
      if(interrupted)throw Error("Interrupted");
      return directorySource.read(request);
    }};
    await runDiscoverySchedules(now,[source]);
    expect(managerProspects(f.businessId,f.managerId)).toHaveLength(0);
    interrupted=false;
    await runDiscoverySchedules(now+3000,[source]);
    const rows=managerProspects(f.businessId,f.managerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({sourceKind:"directory",contact:"unknown",permission:input.permission+" · "+input.attribution});
    expect(qualifyProspect(rows[0]).state).toBe("watch");
    expect(qualifyProspect(rows[0]).score).toBe(0);
    expect(managerProspects(finders[1].businessId,finders[1].managerId)).toHaveLength(0);
    await runDiscoverySchedules(now+86400000,[source]);
    expect(managerProspectHistory(f.businessId,f.managerId)).toHaveLength(1);
    expect(importDirectorySnapshot({...input,records:[{...input.records[0],status:"withdrawn",observedAt:now}]}))
      .toMatchObject({withdrawn:1});
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({disposition:"withdrawn"});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("replaces a superseded free read without delivering its old page",async()=>{
  const home=mkdtempSync(join(tmpdir(),"directory-revision-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    let revision=1;
    let started!:()=>void,release!:()=>void;
    const ready=new Promise<void>(r=>{started=r;});
    const hold=new Promise<void>(r=>{release=r;});
    const source:DiscoverySource={id:"revision-test",kind:"directory",
      inventory:()=>({key:String(revision),permission:"Owner-approved local snapshot",dailyPages:10,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({scope}){
        if(scope.key==="1"){started();await hold;}
        return {nextCursor:null,costCents:0,prospects:[{identity:"domain:acme.example",source:"source-"+scope.key,
          observedAt:now-1000,fit:"Identity",need:"Identity only",contact:"unknown"}]};
      }
    };
    const first=runDiscoverySchedules(now,[source]);
    await ready;
    revision=2;
    await runDiscoverySchedules(now+1000,[source]);
    release();
    await first;
    expect(managerProspectHistory(finders[0].businessId,finders[0].managerId).map(p=>p.source)).toEqual(["source-2"]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("never repeats an outstanding paid read after authority changes",async()=>{
  const home=mkdtempSync(join(tmpdir(),"directory-paid-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    let revision=1,calls=0,started!:()=>void,release!:()=>void;
    const ready=new Promise<void>(r=>{started=r;});
    const hold=new Promise<void>(r=>{release=r;});
    const source:DiscoverySource={id:"paid-revision",kind:"directory",candidates:()=>[finders[0].businessId],
      inventory:()=>({key:String(revision),permission:"Approved paid read",dailyPages:10,dailyCostCents:10,pageCostCents:1,intervalMs:1000}),
      async read(){calls++;started();await hold;return {nextCursor:null,costCents:1,prospects:[]};}
    };
    const first=runDiscoverySchedules(now,[source]);
    await ready;
    revision=2;
    await runDiscoverySchedules(now+1000,[source]);
    release();
    await first;
    await runDiscoverySchedules(now+2000,[source]);
    expect(calls).toBe(1);
    expect(discoveryScheduleStatus(finders[0].businessId,finders[0].managerId,now+2000,[source]).sources[0].state).toBe("blocked");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
