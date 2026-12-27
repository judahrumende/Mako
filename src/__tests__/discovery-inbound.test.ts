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


import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { copySchema } from "../commerce/business-copies.js";
import { configureBusinessInbox } from "../commerce/business-sellers.js";
import { selectServices,catalogueRevision } from "../commerce/service-mandate.js";
import { decideCommunication } from "../commerce/communication-mandate.js";
import { bindIntroductionSeller } from "../commerce/scoped-introductions.js";
import { recordBusinessInbound } from "../sales.js";
import { discoverySources } from "../commerce/discovery-sources.js";
import { readDiscoveryAccessBatch } from "../commerce/discovery-access.js";

it("discovers only original scoped enquiries and never grants contact authority",async()=>{
  const home=mkdtempSync(join(tmpdir(),"inbound-discovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    withSales(db=>{
      demandStore(db);
      copySchema(db);
      db.prepare("INSERT INTO business_copies(id,template,brand,identity,snapshot) VALUES('copy','csv-cleanup','North','north','{}')").run();
    });
    configureBusinessInbox("copy","seller@example.com",true);
    const authority={businessId:finders[0].businessId,seller:"seller@example.com",offerId:"csv-cleanup",
      recipients:["buyer@example.net"],channel:"email",classes:["reply"],maxPerRecipient:5,windowHours:24,maxPerWindow:10,expiresAt:now+86400000};
    decideCommunication(authority,0,true);
    bindIntroductionSeller({businessId:finders[0].businessId,copyId:"copy",confirmed:true});
    const inbound=discoverySources().find(s=>s.id==="recorded-inbound")!;
    const ids=finders.map(f=>f.businessId),batch=inbound.inventoryBatch!(ids,now);
    for(const id of ids)expect(batch.get(id)).toEqual(inbound.inventory(id,now));
    const access=()=>readDiscoveryAccessBatch(ids.map(businessId=>({businessId,sourceId:inbound.id})),now);
    expect(inbound.withdrawnCandidates!(ids,now).size).toBe(0);
    expect(access().map(a=>a.state)).toEqual(["unknown","unavailable"]);
    decideCommunication({...authority,classes:["introduction"]},1,true);
    expect(inbound.inventory(finders[0].businessId,now)).toBeUndefined();
    expect(access().map(a=>a.state)).toEqual(["revoked","unavailable"]);
    decideCommunication(authority,2,true);
    expect(access().map(a=>a.state)).toEqual(["unknown","unavailable"]);
    decideCommunication({...authority,offerId:"other-offer"},3,true);
    expect(inbound.inventory(finders[0].businessId,now)).toBeUndefined();
    expect(access().map(a=>a.state)).toEqual(["revoked","unavailable"]);
    decideCommunication(authority,4,true);
    expect(access().map(a=>a.state)).toEqual(["unknown","unavailable"]);
    const msg={id:"original",threadId:"thread",from:"buyer@example.net",subject:"[North] CSV cleanup",text:"We need CSV cleanup",receivedAt:now-1000};
    recordBusinessInbound("seller@example.com",msg);
    recordBusinessInbound("seller@example.com",msg);
    recordBusinessInbound("seller@example.com",{...msg,id:"forward",threadId:"forward",subject:"Fwd: [North] CSV cleanup"});
    recordBusinessInbound("seller@example.com",{...msg,id:"other",threadId:"other",subject:"[Other] CSV cleanup"});
    const shared={...msg,id:"site",threadId:"site",from:"interested@example.net",subject:"CSV cleanup enquiry",
      text:"Please send me a quote for csv cleanup. You may reply about this enquiry only.\n[source:buyer-share:en:csv-cleanup]"};
    recordBusinessInbound("seller@example.com",shared);
    recordBusinessInbound("seller@example.com",{...shared,id:"fake",threadId:"fake",text:"No thanks.\n[source:buyer-share:en:csv-cleanup]"});
    let interrupted=true;
    const sources=discoverySources().map(source=>source.id!=="recorded-inbound"?source:{
      ...source,async read(request:Parameters<typeof source.read>[0]){
        if(interrupted)throw Error("Interrupted before reading the inbox.");
        return source.read(request);
      }
    });
    await runDiscoverySchedules(now,sources);
    expect(managerProspects(finders[0].businessId,finders[0].managerId)).toHaveLength(0);
    interrupted=false;
    await runDiscoverySchedules(now+3000,sources);
    const rows=managerProspects(finders[0].businessId,finders[0].managerId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({sourceKind:"inbound",contact:"unknown"});
    expect(rows.find(r=>r.sourceKind==="inbound" && r.permission?.includes("thread thread"))).toBeDefined();
    expect(rows.find(r=>r.fit.includes("buyer share"))?.contact).toBe("unknown");
    await runDiscoverySchedules(now+6000,discoverySources());
    expect(managerProspectHistory(finders[0].businessId,finders[0].managerId)).toHaveLength(2);
    const {managerQualifications,managerQualificationById}=await import("../commerce/customer-finder.js");
    const scope=[finders[0].businessId,finders[0].managerId] as const;
    const [original]=managerQualifications(...scope).filter(r=>r.evidence.identity===msg.from);
    recordBusinessInbound("seller@example.com",{...msg,id:"restriction",text:"No commercial contact.",receivedAt:Date.now()});
    const checked=Date.now();
    const [current]=managerQualifications(...scope,0,checked,"csv-cleanup").filter(r=>r.buyerId===original.buyerId);
    expect(current.qualification).toMatchObject({state:"qualified",contact:"denied"});
    expect(managerQualificationById(...scope,original.buyerId,"csv-cleanup",checked)).toEqual(current);
    expect(managerProspectHistory(...scope,0,checked).find(r=>r.identity===msg.from)).toMatchObject({
      observedAt:msg.receivedAt,need:msg.text,contact:"denied",qualification:current.qualification});
    expect(managerProspects(...scope).find(r=>r.identity===shared.from)?.contact).toBe("unknown");
    const {operationStore}=await import("../commerce/commercial-mandate.js");
    operationStore(true,db=>{
      for(const enabled of [1,0])db.prepare("INSERT INTO introduction_sellers(businessId,body) VALUES(?,?)")
        .run(ids[1],JSON.stringify({businessId:ids[1],seller:"seller@example.com",offerId:"csv-cleanup",enabled}));
    });
    expect(managerProspects(ids[0],finders[0].managerId).find(r=>r.fit.includes("buyer share"))?.disposition).toBe("withdrawn");
    recordBusinessInbound("seller@example.com",{...msg,id:"stop",text:"Unsubscribe",receivedAt:Date.now()});
    expect(managerProspects(finders[0].businessId,finders[0].managerId).find(r=>r.permission?.includes("thread thread"))).toMatchObject({
      contact:"denied",disposition:"withdrawn",qualification:{state:"rejected"}
    });
    expect(managerProspects(finders[1].businessId,finders[1].managerId)).toHaveLength(0);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
