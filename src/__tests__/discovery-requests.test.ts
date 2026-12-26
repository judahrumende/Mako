import { buyerCounts, suppressBuyerContact } from "../commerce/portfolio-buyers.js";
import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { handoffProspects, reconcileCustomerFinders, managerProspects, managerProspectHistory, managerQualifications, managerQualificationById } from "../commerce/customer-finder.js";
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

it("pages tied requests once per buyer and scopes direct reads to the same buyer and valid time",async()=>{
  const home=mkdtempSync(join(tmpdir(),"request-pages-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[{businessId,managerId,id}]}=await fixture();
    const offer="csv-cleanup";
    const requests=Array.from({length:105},(_,i)=>({
      identity:"buyer-"+i,source:"request-"+i,observedAt:now-1000,sourceKind:"request" as const,
      fit:"CSV cleanup",need:"Clean our CSV",offerId:offer,fitEvidence:"supported" as const,contact:"unknown" as const
    }));
    handoffProspects(businessId,id,[...requests,
      {...requests[0],source:"newer-mention",sourceKind:"signal",observedAt:now},
      {...requests[1],source:"another-request"}]);
    const page=(offset:number)=>managerQualifications(businessId,managerId,offset,now,offer);
    const first=page(0),second=page(100);
    expect(first).toHaveLength(100);
    expect(second).toHaveLength(5);
    const rows=[...first,...second];
    expect(rows.map(r=>r.evidence.identity).sort()).toEqual(requests.map(r=>r.identity).sort());
    expect(rows.map(r=>r.buyerId)).toEqual(rows.map(r=>r.buyerId).sort());
    expect(rows.find(r=>r.evidence.identity==="buyer-0")?.evidence.source).toBe("request-0");
    expect(rows.find(r=>r.evidence.identity==="buyer-1")?.evidence.source).toBe("another-request");
    expect(page(99)).toEqual(rows.slice(99));
    for(const row of [first[99],second[0]]){
      expect(managerQualificationById(businessId,managerId,row.buyerId,offer,now)).toEqual(row);
    }
    expect(()=>managerQualificationById(businessId,managerId,first[0].buyerId,offer,NaN)).toThrow("Invalid page");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("explains current request eligibility to the owning Manager independently of contact",async()=>{
  const home=mkdtempSync(join(tmpdir(),"request-qualification-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[{businessId,managerId},other]}=await fixture();
    const offer="csv-cleanup",deadline=now+86400000;
    selectServices([offer],0,catalogueRevision,true);
    const request={businessId,serviceId:offer,url:"https://buyer.example/request",
      organizationUrl:"https://buyer.example",window:"spring",observedAt:now-1000,
      deadline:new Date(deadline).toISOString(),text:"Looking for help to clean our CSV file.",
      permission:"Internal research only",status:"open",confirmed:true};
    importPublicRequest(request,now);
    await runDiscoverySchedules(now,[requestsSource]);
    const [buyer]=managerQualifications(businessId,managerId,0,now,offer);
    const read=(at=now,service=offer)=>{
      const rows=managerQualifications(businessId,managerId,0,at,service);
      expect(rows).toHaveLength(1);
      expect(managerQualificationById(businessId,managerId,buyer.buyerId,service,at)).toEqual(rows[0]);
      return rows[0];
    };
    expect(()=>managerQualifications(businessId,other.managerId,0,now,offer)).toThrow("Manager scope denied");
    expect(()=>managerQualificationById(businessId,other.managerId,buyer.buyerId,offer,now)).toThrow("Manager scope denied");
    expect(managerQualificationById(other.businessId,other.managerId,buyer.buyerId,offer,now)).toBeUndefined();
    expect(read().qualification).toMatchObject({state:"qualified",score:90,contact:"unknown"});
    expect(read(now,"other-offer").qualification).toMatchObject({
      state:"rejected",score:0,reasons:expect.arrayContaining(["Fit: unsuitable"])});
    expect(read(deadline)).toMatchObject({evidence:{disposition:"expired"},
      qualification:{state:"expired",score:0,reasons:expect.arrayContaining(["Deadline: passed"])}});
    suppressBuyerContact(buyer.evidence.identity,now);
    expect(read()).toMatchObject({evidence:{contact:"denied"},
      qualification:{state:"qualified",score:90,contact:"denied"}});
    selectServices([],1,catalogueRevision,true);
    expect(read()).toMatchObject({evidence:{disposition:"service no longer approved"},
      qualification:{state:"expired",score:0,reasons:expect.arrayContaining(["Source status: service no longer approved"])}});
    selectServices([offer],2,catalogueRevision,true);
    importPublicRequest({...request,status:"withdrawn",observedAt:now},now);
    expect(read()).toMatchObject({evidence:{disposition:"withdrawn"},
      qualification:{state:"rejected",score:0,contact:"denied",reasons:expect.arrayContaining(["Source status: withdrawn"])}});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("ranks and explains the latest request deadline before the next discovery handoff",async()=>{
  const home=mkdtempSync(join(tmpdir(),"request-ranking-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[{businessId,managerId}]}=await fixture();
    const day=86400000,offer="csv-cleanup";
    selectServices([offer],0,catalogueRevision,true);
    const request={businessId,serviceId:offer,url:"https://buyer.example/requests/42",
      organizationUrl:"https://buyer.example",window:"spring",observedAt:now-2000,
      deadline:new Date(now+14*day).toISOString(),text:"Looking for help to clean our CSV file.",
      permission:"Public buyer site permits research",status:"open",confirmed:true};
    importPublicRequest(request,now);
    importPublicRequest({...request,url:"https://other.example/request",organizationUrl:"https://other.example",
      observedAt:now-1000},now);
    await runDiscoverySchedules(now,[requestsSource]);
    const ranked=()=>managerQualifications(businessId,managerId,0,now,offer);
    expect(ranked()[0].evidence.identity).toBe("org:other.example");

    const deadline=new Date(now+day).toISOString();
    importPublicRequest({...request,observedAt:now,deadline},now);
    const rows=ranked();
    expect(rows.map(row=>row.evidence.identity)).toEqual(["org:buyer.example","org:other.example"]);
    expect(rows[0]).toMatchObject({
      evidence:{disposition:"eligible",deadline:now+day,observedAt:request.observedAt},
      qualification:{state:"qualified",score:90,contact:"unknown",reasons:expect.arrayContaining([
        "Fit: supported for csv-cleanup","Deadline: "+deadline])}
    });
    expect(managerQualificationById(businessId,managerId,rows[0].buyerId,offer,now)).toEqual(rows[0]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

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
