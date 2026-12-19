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

import { authorizePartnerReferral, importPartnerReferrals, referralsSource, revokePartnerReferral } from "../commerce/discovery-source-referrals.js";
import { qualifyProspect } from "../commerce/prospect-qualification.js";

it("hands only authorised partner introductions to the Manager and respects withdrawal",async()=>{
  const home=mkdtempSync(join(tmpdir(),"referrals-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const f=finders[0];
    const {catalogueRevision,selectServices}=await import("../commerce/service-mandate.js");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const grant={businessId:f.businessId,partnerId:"partner-1",partnerName:"Trade Guild",
      sourceUrl:"https://guild.example/introductions",purpose:"csv-cleanup",permission:"Partner agreement 42",confirmed:true};
    expect(()=>authorizePartnerReferral({...grant,confirmed:false})).toThrow();
    authorizePartnerReferral(grant);
    const ids=finders.map(f=>f.businessId),batch=referralsSource.inventoryBatch!(ids,now);
    for(const id of ids)expect(batch.get(id)).toEqual(referralsSource.inventory(id,now));
    const input={...grant,records:[
      {recordId:"one",partnerId:"partner-1",purpose:"csv-cleanup",identity:"domain:acme.example",
       observedAt:now-1000,need:"Requested CSV cleanup",status:"introduced"},
      {recordId:"two",partnerId:"other",purpose:"csv-cleanup",identity:"domain:other.example",
       observedAt:now-1000,need:"Unrelated list",status:"introduced"},
      {recordId:"three",partnerId:"partner-1",purpose:"csv-cleanup",identity:"domain:third.example",
       observedAt:now-1000,need:"CSV cleanup is a service",status:"introduced"}]};
    expect(importPartnerReferrals(input)).toMatchObject({accepted:1,rejected:2});
    expect(importPartnerReferrals(input)).toMatchObject({duplicates:2,rejected:1});
    let interrupted=true;
    const source={...referralsSource,async read(request:Parameters<typeof referralsSource.read>[0]){
      if(interrupted)throw Error("Interrupted");
      return referralsSource.read(request);
    }};
    await runDiscoverySchedules(now,[source]);
    expect(managerProspects(f.businessId,f.managerId)).toHaveLength(0);
    interrupted=false;
    await runDiscoverySchedules(now+3000,[source]);
    const rows=managerProspects(f.businessId,f.managerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({contact:"unknown",permission:"Partner agreement 42 · Trade Guild",offerId:"csv-cleanup"});
    expect(qualifyProspect(rows[0]).state).toBe("qualified");
    expect(managerProspects(finders[1].businessId,finders[1].managerId)).toHaveLength(0);
    importPartnerReferrals({...input,records:[{...input.records[0],observedAt:now,status:"withdrawn"}]});
    expect(managerProspects(f.businessId,f.managerId)[0]).toMatchObject({disposition:"withdrawn"});
    revokePartnerReferral(f.businessId,"partner-1","csv-cleanup",true);
    expect(referralsSource.inventory(f.businessId,now)).toBeUndefined();
    expect(referralsSource.inventoryBatch!(ids,now).has(f.businessId)).toBe(false);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

import { createServer } from "node:http";
import { once } from "node:events";
import { commercialRoute } from "../dashboard/commercial-operation.js";

it("requires local Owner approval at the dashboard and exposes scoped referral evidence",async()=>{
  const home=mkdtempSync(join(tmpdir(),"referrals-route-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const server=createServer((request,response)=>{
    const url=new URL(request.url??"/","http://"+request.headers.host);
    void commercialRoute({request,response,pathname:url.pathname,searchParams:url.searchParams});
  });
  try{
    const {now,finders}=await fixture();
    const {catalogueRevision,selectServices}=await import("../commerce/service-mandate.js");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const address=server.address();
    if(!address || typeof address==="string")throw Error("No test listener.");
    const origin="http://127.0.0.1:"+address.port;
    const endpoint=origin+"/api/commercial-operation";
    const post=(body:object,from=origin)=>fetch(endpoint,{method:"POST",headers:{"content-type":"application/json",origin:from},body:JSON.stringify(body)});
    const grant={action:"finder-referral-authorize",businessId:finders[0].businessId,partnerId:"guild",
      partnerName:"Trade Guild",sourceUrl:"https://guild.example/intros",purpose:"csv-cleanup",
      permission:"Agreement 42",confirmed:true};
    expect((await post(grant,"http://evil.example")).status).toBe(403);
    expect((await post({...grant,confirmed:false})).status).toBe(409);
    expect((await post(grant)).status).toBe(200);
    const record={recordId:"intro-1",partnerId:"guild",purpose:"csv-cleanup",identity:"domain:buyer.example",
      observedAt:now-1000,need:"Buyer requested CSV cleanup",status:"introduced"};
    expect((await post({...grant,action:"finder-referral-import",records:[record]})).status).toBe(200);
    expect((await post({...grant,action:"finder-referral-import",businessId:finders[1].businessId,records:[record]})).status).toBe(409);
    await runDiscoverySchedules(now,[referralsSource]);
    const view=await fetch(endpoint+"/finders?businessId="+encodeURIComponent(finders[0].businessId));
    expect(view.status).toBe(200);
    const body=await view.json() as {prospects:unknown[];referrals:{grants:unknown[];records:unknown[]}};
    expect(body.prospects).toHaveLength(1);
    expect(body.referrals.grants).toHaveLength(1);
    expect(body.referrals.records).toHaveLength(1);
    expect((await post({...grant,action:"finder-referral-revoke"})).status).toBe(200);
    expect(managerProspects(finders[0].businessId,finders[0].managerId)[0]).toMatchObject({disposition:"withdrawn",contact:"unknown"});
  }finally{
    if(server.listening)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});
