import { readSales } from "../sales-store.js";
import { managerAcquisition } from "../commerce/acquisition-measures.js";
import { operationStore } from "../commerce/commercial-store.js";
import { backfillBuyingRequests } from "../commerce/buying-request-records.js";
import { importPublicRequest, requestsSource } from "../commerce/discovery-source-requests.js";
import { selectServices, catalogueRevision } from "../commerce/service-mandate.js";
import { buyerCounts, suppressBuyerContact } from "../commerce/portfolio-buyers.js";
import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { reconcileVentures } from "../commerce/ventures.js";
import { reconcileCustomerFinders, managerProspects, managerProspectHistory, handoffProspects,
  managerQualifications, managerQualificationById, managerBuyingRequests, managerBuyingRequestById, managerBuyingRequestHistory } from "../commerce/customer-finder.js";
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
    importPublicRequest({...record,window:"next",observedAt:now,deadline:new Date(now+172800000).toISOString()},now);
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

function snapshot(businessId:string,now:number){
  return {businessId,serviceId:"csv-cleanup",url:"https://buyer.example/requests/42",
    organizationUrl:"https://buyer.example",window:"inventory",observedAt:now-2000,
    deadline:new Date(now+86400000).toISOString(),text:"Please quote to clean our CSV file of inventory.",
    permission:"Buyer site permits research only",status:"open",confirmed:true};
}

it("keeps two purchasing occasions for one buyer through scheduler admission and restart",async()=>{
  const home=mkdtempSync(join(tmpdir(),"buying-requests-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const first=snapshot(a.businessId,now);
    const second={...first,window:"suppliers",observedAt:now-1000,text:"Looking for help to clean our CSV file of suppliers."};
    for(const row of [first,second])expect(importPublicRequest(row).disposition).toBe("eligible");
    await runDiscoverySchedules(now,[requestsSource]);
    const scope=[a.businessId,a.managerId] as const;
    const requests=managerBuyingRequests(...scope);
    expect(requests).toHaveLength(2);
    expect(new Set(requests.map(r=>r.buyerId)).size).toBe(1);
    expect(new Set(requests.map(r=>r.requestId)).size).toBe(2);
    expect(managerProspects(...scope)).toHaveLength(1);
    expect(buyerCounts()).toEqual({businesses:1,union:1});
    for(const [index,row] of [second,first].entries()){
      const request=requests[index];
      expect(request).toMatchObject({publishedAt:null,firstDiscoveredAt:row.observedAt,observationCount:1});
      expect(managerBuyingRequestById(...scope,request.requestId)).toEqual(request);
      expect(managerBuyingRequestHistory(...scope,request.requestId)).toMatchObject([{
        requestId:request.requestId,role:"origin",observedAt:row.observedAt,need:row.text,sourceId:requestsSource.id
      }]);
      expect(managerBuyingRequestById(b.businessId,b.managerId,request.requestId)).toBeUndefined();
      expect(managerBuyingRequestHistory(b.businessId,b.managerId,request.requestId)).toEqual([]);
    }
    expect(()=>managerBuyingRequests(a.businessId,b.managerId)).toThrow(/scope denied/);
    expect(()=>managerBuyingRequestHistory(a.businessId,b.managerId,requests[0].requestId)).toThrow(/scope denied/);
    expect(()=>managerBuyingRequestById(a.businessId,b.managerId,requests[0].requestId)).toThrow(/scope denied/);
    vi.resetModules();
    const reopened=await import("../commerce/customer-finder.js");
    reopened.reconcileCustomerFinders();
    expect(reopened.managerBuyingRequests(...scope)).toEqual(requests);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("resumes bounded legacy migration without turning a directory or unsupported history into demand",async()=>{
  const home=mkdtempSync(join(tmpdir(),"buying-legacy-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a]}=await fixture();
    const scope=[a.businessId,a.managerId] as const;
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const first=snapshot(a.businessId,now);
    importPublicRequest(first);
    await runDiscoverySchedules(now,[requestsSource]);
    const ambiguous={identity:"org:buyer.example",source:"https://buyer.example/unknown",observedAt:now-300,
      fit:"Possible CSV work",need:"Possibly needs help",contact:"unknown" as const,sourceKind:"request" as const,
      intentKey:"legacy",offerId:"csv-cleanup",fitEvidence:"supported" as const};
    handoffProspects(a.businessId,a.id,[ambiguous,{...ambiguous,source:"directory:buyer",sourceKind:"directory"}]);
    const at=Date.now(),before=managerAcquisition(...scope,at,[requestsSource]);
    const buyers=buyerCounts(a.businessId),history=managerProspectHistory(...scope);
    const original=managerBuyingRequests(...scope);
    restoreLegacyStore();
    expect(managerBuyingRequests(...scope)).toEqual([]);
    expect(backfillBuyingRequests(a.businessId,1)).toEqual({processed:1,complete:false});
    expect(managerBuyingRequests(...scope)).toEqual(original);
    expect(backfillBuyingRequests(a.businessId,1)).toEqual({processed:1,complete:false});
    reconcileCustomerFinders();
    expect(backfillBuyingRequests(a.businessId,1)).toEqual({processed:0,complete:true});
    expect(managerBuyingRequests(...scope)).toEqual(original);
    expect(managerBuyingRequestHistory(...scope)).toEqual(expect.arrayContaining([
      expect.objectContaining({source:ambiguous.source,requestId:null,role:"possible",reasonCode:"historical_unverified"}),
      expect.objectContaining({source:"directory:buyer",requestId:null,role:"rejected",reasonCode:"directory_only"}),
      expect.objectContaining({requestId:original[0].requestId,role:"origin",need:first.text})
    ]));
    expect(managerBuyingRequestHistory(...scope)).toHaveLength(3);
    expect(managerAcquisition(...scope,at,[requestsSource])).toEqual(before);
    expect(buyerCounts(a.businessId)).toEqual(buyers);
    expect(managerProspectHistory(...scope)).toEqual(history);
    expect(before).toMatchObject({contactable:0,contacted:0,sourceCostCents:0,sourceReservedCents:0});
    expect(readSales(()=>true)).toBeUndefined();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("replays the saved page across lost acknowledgement and a later duplicate delivery without new credit",async()=>{
  const home=mkdtempSync(join(tmpdir(),"buying-replay-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a]}=await fixture();
    const scope=[a.businessId,a.managerId] as const;
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    importPublicRequest(snapshot(a.businessId,now));
    let reads=0;
    const source:DiscoverySource={...requestsSource,localBulk:false,async read(input){
      const page=await requestsSource.read({...input,cursor:null});
      // Simulate process loss precisely between Finder commit and cursor acknowledgement.
      if(++reads===1)operationStore(true,db=>db.exec(`
        CREATE TRIGGER lose_ack BEFORE UPDATE OF cursor ON discovery_jobs
        WHEN OLD.state='received' BEGIN SELECT RAISE(ABORT,'lost acknowledgement'); END;`));
      return {...page,exhausted:false,nextCursor:String(reads)};
    }};
    const status=()=>discoveryScheduleStatus(...scope,now,[source]);
    await runDiscoverySchedules(now,[source]);
    const original=managerBuyingRequests(...scope),observations=managerBuyingRequestHistory(...scope);
    expect(original).toHaveLength(1);
    expect(status().sources[0]).toMatchObject({state:"received",cursor:null,completedPages:0});
    const first=status().contributions;
    expect(first).toHaveLength(1);
    operationStore(true,db=>db.exec("DROP TRIGGER lose_ack"));
    reconcileCustomerFinders();
    await runDiscoverySchedules(now+2000,[source]);
    expect(reads).toBe(1);
    expect(status().contributions).toEqual(first);
    expect(status().sources[0]).toMatchObject({state:"ready",cursor:"1",completedPages:1});
    await runDiscoverySchedules(now+4000,[source]);
    expect(reads).toBe(2);
    expect(status().sources[0]).toMatchObject({cursor:"2",completedPages:2,costTodayCents:0});
    expect(managerBuyingRequests(...scope)).toEqual(original);
    expect(managerBuyingRequestHistory(...scope)).toEqual(observations);
    expect(managerProspectHistory(...scope)).toMatchObject([{contact:"unknown"}]);
    expect(managerAcquisition(...scope,Date.now(),[source])).toMatchObject({
      raw:1,distinctRelevant:1,contactable:0,contacted:0,sourceCostCents:0,sourceReservedCents:0});
    expect(buyerCounts(a.businessId)).toEqual({firstSeen:1,renewed:0});
    expect(readSales(()=>true)).toBeUndefined();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("keeps a shared original window private and rejects a changed payload under its existing revision",async()=>{
  const home=mkdtempSync(join(tmpdir(),"buying-revisions-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const first=snapshot(a.businessId,now);
    importPublicRequest(first);
    await runDiscoverySchedules(now,[requestsSource]);
    const [original]=managerBuyingRequests(a.businessId,a.managerId);
    const changed={...first,observedAt:now-500,text:"Please quote to clean our CSV file of inventory including fixtures."};
    importPublicRequest(changed,now);
    importPublicRequest({...changed,businessId:b.businessId},now);
    await runDiscoverySchedules(now+2000,[requestsSource]);
    expect(managerBuyingRequests(a.businessId,a.managerId)).toEqual([{...original,observationCount:2}]);
    expect(managerBuyingRequests(b.businessId,b.managerId)).toEqual([{...original,firstDiscoveredAt:changed.observedAt}]);
    expect(managerBuyingRequestHistory(b.businessId,b.managerId)).toMatchObject([{role:"support",need:changed.text}]);
    const history=managerBuyingRequestHistory(a.businessId,a.managerId);
    expect(history).toMatchObject([{role:"support",need:changed.text},{role:"origin",need:first.text}]);
    const [latest]=managerProspectHistory(a.businessId,a.managerId);
    const extra={...latest,source:"directory:extra",identity:"org:extra.example",sourceKind:"directory" as const};
    expect(()=>handoffProspects(a.businessId,a.id,[extra,{...latest,need:"Altered evidence"}])).toThrow(/conflicting/i);
    expect(buyerCounts()).toEqual({businesses:2,union:1});
    expect(managerBuyingRequestHistory(a.businessId,a.managerId)).toEqual(history);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

function restoreLegacyStore(){
  // Recreate the pre-upgrade commercial store, retaining all source and Finder evidence.
  operationStore(true,db=>db.exec(`
    DROP TABLE buying_request_observations;
    DROP TABLE buying_requests;
    DROP TABLE buying_request_migrations;
    DROP TABLE IF EXISTS buying_request_backfill;`));
}

it("retains the original discovery when a later revision arrives during backfill",async()=>{
  const home=mkdtempSync(join(tmpdir(),"buying-catchup-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a]}=await fixture();
    const scope=[a.businessId,a.managerId] as const;
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    handoffProspects(a.businessId,a.id,[{sourceKind:"directory",identity:"org:buyer.example",
      source:"directory:buyer",observedAt:now-3000,fit:"Listing",need:"Unknown",contact:"unknown"}]);
    const first=snapshot(a.businessId,now);
    importPublicRequest(first,now);
    await runDiscoverySchedules(now,[requestsSource]);
    const [original]=managerBuyingRequests(...scope);
    restoreLegacyStore();
    expect(backfillBuyingRequests(a.businessId,1)).toEqual({processed:1,complete:false});
    const latest={...first,observedAt:now-200,text:"Looking for help to clean our CSV file of inventory. Updated quantity."};
    importPublicRequest(latest,now);
    await runDiscoverySchedules(now+2000,[requestsSource]);
    expect(managerBuyingRequests(...scope)).toHaveLength(1);
    expect(backfillBuyingRequests(a.businessId)).toMatchObject({complete:true});
    expect(managerBuyingRequests(...scope)).toEqual([{...original,observationCount:2}]);
    expect(managerBuyingRequestHistory(...scope,original.requestId)).toMatchObject([
      {role:"support",need:latest.text},{role:"origin",need:first.text}
    ]);
    expect(buyerCounts(a.businessId)).toEqual({firstSeen:1,renewed:0});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
