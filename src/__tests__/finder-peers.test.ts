import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {createConfiguredAgent} from "../local-config.js";
import {operationStore} from "../commerce/commercial-mandate.js";

import {withFinanceDatabase} from "../manual-finance.js";
import {growthAccounting} from "../growth-accounting.js";
import {growthCostFingerprint} from "../growth-cost-sources.js";
import {reconcileVentures,venturePage} from "../commerce/ventures.js";
import {reconcileBaselineTeams,baselineRoster} from "../commerce/baseline-roster.js";



import {cloneRequests,cloneWorkload} from "../commerce/clone-requests.js";
import {cloneDecisions} from "../commerce/clone-decisions.js";
import {provisionApprovedClone} from "../commerce/clone-provisioning.js";
import {withCommercialJobs} from "../commerce/team-dispatch.js";
import * as managed from "../commerce/managed-agent.js";





vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true}),openAiKey:()=>"fixture"}));
vi.mock("../inference/chatgpt-session.js",async orig=>({...await orig<typeof import("../inference/chatgpt-session.js")>(),chatGptStatus:()=>({connected:true})}));


import * as finderService from "../commerce/customer-finder.js";
import {reconcileCustomerFinders,replaceCustomerFinder,pauseCustomerFinder,managerProspects,handoffProspects} from "../commerce/customer-finder.js";
import {runDiscoverySchedules,type DiscoverySource,discoveryScheduleStatus} from "../commerce/discovery-scheduler.js";
import {managerAcquisition} from "../commerce/acquisition-measures.js";
import {claimBuyerContact,suppressBuyerContact,buyerCounts} from "../commerce/portfolio-buyers.js";
async function fleet(now:number,withPeer:boolean,second=false,role="customer-finder"){
  const assignment={method:9,plan:1,revision:"v1",procedure:"Manage",lessons:[],workerCapUsdCents:100};
  for(const id of ["chief-of-staff","retail",...(second?["services"]:[])]){
    const proposal="approved-"+id;
    const method=id==="services"?10:9;
    const currentAssignment={...assignment,method};
    const dir=await createConfiguredAgent({id,name:id,instructions:"Manage",openRouterKey:"fixture",
      ...(id!=="chief-of-staff"?{businessAssignment:currentAssignment,proposalJobId:proposal}:{})});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],
      monthlyLimitNanos:1000000000,unattended:{maxRequestNanos:10000000}}));
    if(id!=="chief-of-staff")withFinanceDatabase(db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER);
        CREATE TABLE IF NOT EXISTS growth_worker_commitments(jobId TEXT,agentId TEXT,reference TEXT,amountCents INTEGER,actualCents INTEGER,evidence TEXT,closedAt INTEGER)`);
      const request={id,name:id,instructions:"Manage",provider:"openai",approval:{jobId:proposal,fingerprint:"abc",lessonIds:[],method,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,1,NULL)").run(proposal,id,JSON.stringify(request),JSON.stringify(currentAssignment),id);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,?,0,NULL,NULL)").run(proposal,id,id,160);
    });
  }
  reconcileVentures([{key:"method-9-plan-1-v1",name:"Retail",managerId:"retail",brief:"Stocked goods",
    startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Verified"},
    ...(second?[{key:"method-10-plan-1-v1",name:"Services",managerId:"services",brief:"Services",
      startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Verified"}]:[])],now);
  const finders=reconcileCustomerFinders();
  const finder=finders.find(f=>f.managerId==="retail")!;
  const business=finder.businessId;
  reconcileBaselineTeams(now);
  withFinanceDatabase((db,f)=>{
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    growthAccounting(db).reconcile({evidence:"Fixture bank review",cashExpensesCents:0,laborCents:0,holdsCents:0,
      otherCommitmentsCents:0,reconciledAt:now,sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
  });
  if(withPeer){
    const sourceId=role==="customer-finder"?finder.id:baselineRoster(business).find(a=>a.role===role)!.agentId;
    vi.spyOn(Date,"now").mockReturnValue(now-2000);
    withCommercialJobs("retail",j=>j.enqueueOnce("sample","Private completed work"));
    const sample=withCommercialJobs("retail",j=>j.claim(now-2000,now+5000,false,"sample"))!;
    vi.spyOn(Date,"now").mockReturnValue(now-1000);
    withCommercialJobs("retail",j=>j.complete(sample,"Verified"));
    const units=withCommercialJobs("retail",j=>Array.from({length:8},(_,i)=>{
      const id="pending-"+i;j.enqueueOnce(id,"Private review");
      return {id,ownerId:sourceId,kind:"review",dueAt:now+5000,estimateMs:1000,
        independent:true,blocker:null,arrivedAt:now-1000};
    }));
    vi.restoreAllMocks();
    const scope={businessId:business,requesterId:sourceId,role};
    cloneWorkload.recordPlan("retail",scope,{units:[{id:"sample",ownerId:sourceId,kind:"review",
      dueAt:now+5000,estimateMs:1000,independent:true,blocker:null,arrivedAt:now-3000},...units],
      capacity:[{businessId:business,agentId:sourceId,role,start:now-2000,end:now+1000,
        observedAt:now-1000,source:"Reviewed shift",kind:"active",unavailable:[],commitments:[]}]});
    const request=cloneRequests.submit(sourceId,scope,now)!;
    const decision=cloneDecisions.decide("retail",business,request.id,now);
    expect(decision.state,JSON.stringify(decision)).toBe("approved");
    expect(await provisionApprovedClone("retail",business,request.id,now)).toMatchObject({state:"active"});
    expect(managed.managedAgent(managed.managedAgentId(request.id))?.state).toBe("active");
  }
  return {business,finder,finders};
}

it("shares source partitions and credits the same buyers with or without a peer",async()=>{
  const results=[];
  for(const withPeer of [false,true]){
    const home=mkdtempSync(join(tmpdir(),"finder-peers-"));
    vi.stubEnv("ARCHIPELAGO_HOME",home);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
    const now=Date.now();
    try{
      const {business,finder}=await fleet(now,withPeer);
      const p={identity:"buyer-one",source:"request-a",observedAt:now-1000,fit:"Matches",need:"Help",
        contact:"unknown" as const,sourceKind:"request" as const,offerId:"offer",fitEvidence:"supported" as const};
      const sources:DiscoverySource[]=["a","b"].map(id=>({id,kind:"requests",
        inventory:()=>({key:"approved",permission:"Offer",dailyPages:2,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
        async read(){return {nextCursor:null,costCents:0,prospects:[{...p,source:"request-"+id},
          {...p,identity:"buyer-"+id,source:"new-"+id}]};}}));
      await Promise.all([runDiscoverySchedules(now,sources),runDiscoverySchedules(now,sources)]);
      const status=discoveryScheduleStatus(business,"retail",now,sources);
      const contributors=new Set(status.contributions.map(c=>c.agentId));
      expect(contributors.size).toBe(withPeer?2:1);
      expect(status.contributions).toHaveLength(2);
      expect(status.contributions.every(c=>c.finderId===finder.id)).toBe(true);
      const metrics=managerAcquisition(business,"retail",Date.now(),sources);
      expect(metrics).toMatchObject({raw:4,distinctRelevant:3,duplicates:1,qualified:3,contactable:0,shortfall:99997,sourceCostCents:0});
      expect(managerProspects(business,"retail")).toHaveLength(3);
      expect(claimBuyerContact(business,"buyer-one")).toBe("allowed");
      suppressBuyerContact("buyer-one",now);
      expect(claimBuyerContact(business,"buyer-one")).toBe("suppressed");
      results.push(buyerCounts(business));
      pauseCustomerFinder(business,true);
      const replacement=replaceCustomerFinder(business);
      pauseCustomerFinder(business,false);
      expect(()=>handoffProspects(business,finder.id,[p])).toThrow();
      expect(replacement.id).not.toBe(finder.id);
    }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  }
  expect(results[0]).toEqual(results[1]);
},30000);

it("retains an interrupted page and admits it once under the replacement grant",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-interrupted-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const {business,finder}=await fleet(now,true);
    let release!:()=>void;
    let started!:()=>void;
    const ready=new Promise<void>(r=>{started=r;});
    const blocked=new Promise<void>(r=>{release=r;});
    const calls:string[]=[];
    const source:DiscoverySource={id:"paid",kind:"requests",
      inventory:()=>({key:"approved",permission:"Offer",dailyPages:1,dailyCostCents:10,pageCostCents:10,intervalMs:1000}),
      async read({finder:grant}){
        calls.push(grant!.grantId);started();await blocked;
        return {nextCursor:"next",costCents:10,prospects:[{identity:"buyer",source:"request",
          observedAt:now-1000,fit:"Matches",need:"Help",contact:"unknown",sourceKind:"request",
          offerId:"offer",fitEvidence:"supported"}]};
      }};
    const running=runDiscoverySchedules(now,[source]);
    await ready;
    pauseCustomerFinder(business,true);
    const replacement=replaceCustomerFinder(business);
    pauseCustomerFinder(business,false);
    release();
    await running;
    expect(managerProspects(business,"retail")).toHaveLength(0);
    expect(discoveryScheduleStatus(business,"retail",now,[source]).sources[0].cursor).toBeNull();
    await runDiscoverySchedules(Date.now(),[source]);
    expect(calls).toHaveLength(1);
    expect(managerProspects(business,"retail")).toHaveLength(1);
    expect(discoveryScheduleStatus(business,"retail",now,[source]).sources[0].cursor).toBe("next");
    expect(discoveryScheduleStatus(business,"retail",now,[source]).contributions[0].finderId).toBe(replacement.id);
    expect(replacement.id).not.toBe(finder.id);
    expect(managerAcquisition(business,"retail",Date.now(),[source]).sourceCostCents).toBe(10);
    await runDiscoverySchedules(Date.now()+2000,[source]);
    expect(calls).toHaveLength(1);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("preserves another Business's canonical Buyer owner and opt-out across a delayed Finder replacement",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-canonical-owner-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const {finders}=await fleet(now,true,true);
    const [target,owner]=finders;
    const buyer={identity:"canonical-shared-buyer",source:"owner-business-request",observedAt:now-2000,
      fit:"Synthetic request",need:"Synthetic need",contact:"unknown" as const};
    handoffProspects(owner.businessId,owner.id,[buyer]);
    expect(claimBuyerContact(owner.businessId,buyer.identity)).toBe("allowed");
    expect(claimBuyerContact(target.businessId,buyer.identity)).toBe("denied");
    const canonicalId=createHash("sha256").update(`id:${buyer.identity}`).digest("hex");
    const ownerBefore=operationStore(false,db=>db.prepare<[string],{owner:string|null}>(
      "SELECT owner FROM portfolio_buyers WHERE id=?").get(canonicalId)?.owner);
    expect(ownerBefore).toBe(owner.businessId);
    suppressBuyerContact(buyer.identity,now);
    expect(claimBuyerContact(owner.businessId,buyer.identity)).toBe("suppressed");

    let started!:()=>void,release!:()=>void;
    const ready=new Promise<void>(r=>{started=r;}),hold=new Promise<void>(r=>{release=r;});
    let calls=0;
    const source:DiscoverySource={id:"delayed-owner-replacement",kind:"requests",candidates:()=>[target.businessId],
      inventory:()=>({key:"owner-scope-v1",permission:"Synthetic public request",dailyPages:3,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read(){calls++;started();await hold;return {nextCursor:"saved-owner-page",costCents:0,prospects:[buyer]};}};
    const running=runDiscoverySchedules(now,[source]);
    await ready;
    pauseCustomerFinder(target.businessId,true);
    const replacement=replaceCustomerFinder(target.businessId);
    pauseCustomerFinder(target.businessId,false);
    expect(replacement.id).not.toBe(target.id);
    release();
    await running;
    expect(managerProspects(target.businessId,target.managerId)).toHaveLength(0);
    expect(()=>handoffProspects(target.businessId,target.id,[buyer])).toThrow();
    await runDiscoverySchedules(now+1000,[source]);
    expect(calls).toBe(1);
    expect(discoveryScheduleStatus(target.businessId,target.managerId,now+1000,[source]).contributions)
      .toMatchObject([{finderId:replacement.id,sourceId:source.id,observations:1}]);
    expect(managerProspects(target.businessId,target.managerId).map(p=>p.identity)).toEqual([buyer.identity]);
    const ownerAfter=operationStore(false,db=>db.prepare<[string],{owner:string|null}>(
      "SELECT owner FROM portfolio_buyers WHERE id=?").get(canonicalId)?.owner);
    expect(ownerAfter).toBe(ownerBefore);
    expect(ownerAfter).toBe(owner.businessId);
    expect(claimBuyerContact(owner.businessId,buyer.identity)).toBe("suppressed");
    expect(claimBuyerContact(target.businessId,buyer.identity)).toBe("suppressed");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("keeps shared-domain businesses distinct and protects portfolio contact ownership",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-portfolio-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const {finders}=await fleet(now,true,true);
    expect(finders).toHaveLength(2);
    const source:DiscoverySource={id:"directory",kind:"requests",
      inventory:()=>({key:"approved",permission:"Offer",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({businessId}){
        const p={source:"shared.example",observedAt:now-1000,fit:"Matches",need:"Help",
          contact:"unknown" as const,sourceKind:"request" as const,offerId:"offer",fitEvidence:"supported" as const};
        return {nextCursor:null,costCents:0,prospects:[
          {...p,identity:"franchise north",need:"Private "+businessId},
          {...p,identity:"franchise south"}]};
      }};
    await runDiscoverySchedules(now,[source]);
    expect(buyerCounts()).toEqual({businesses:2,union:2});
    for(const finder of finders){
      expect(managerProspects(finder.businessId,finder.managerId)).toHaveLength(2);
      expect(managerAcquisition(finder.businessId,finder.managerId,Date.now(),[source]))
        .toMatchObject({distinctRelevant:2,contactable:0});
    }
    const [a,b]=finders;
    expect(claimBuyerContact(a.businessId,"franchise north")).toBe("allowed");
    expect(claimBuyerContact(b.businessId,"franchise north")).toBe("denied");
    expect(claimBuyerContact(b.businessId,"franchise south")).toBe("allowed");
    expect(()=>handoffProspects(b.businessId,a.id,[{identity:"other",source:"s",observedAt:now-1000,
      fit:"Fit",need:"Help",contact:"unknown"}])).toThrow();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("replays an acknowledged page after a lost cursor update and distinguishes renewed intent",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-replay-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const {business}=await fleet(now,true);
    // Simulate setup taking longer than the source interval. Scheduler ticks use the logical clock.
    vi.spyOn(Date,"now").mockReturnValue(now+10000);
    let reads=0;
    const p={identity:"buyer",source:"request-1",intentKey:"first",observedAt:now-1000,
      fit:"Matches",need:"Help",contact:"unknown" as const,sourceKind:"request" as const,
      offerId:"offer",fitEvidence:"supported" as const};
    const source:DiscoverySource={id:"source",kind:"requests",
      inventory:()=>({key:"approved",permission:"Offer",dailyPages:2,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({cursor}){reads++;return {nextCursor:cursor?null:"page-2",costCents:0,
        prospects:[cursor?{...p,source:"request-2",intentKey:"renewed",observedAt:now}:p]};}};
    const real=finderService.handoffProspects;
    const spy=vi.spyOn(finderService,"handoffProspects").mockImplementationOnce((...args)=>{
      real(...args);throw Error("Lost admission acknowledgement");
    });
    await runDiscoverySchedules(now,[source]);
    spy.mockRestore();
    expect(managerProspects(business,"retail")).toHaveLength(1);
    expect(discoveryScheduleStatus(business,"retail",now,[source]).sources[0].cursor).toBeNull();
    await runDiscoverySchedules(now,[source]);
    expect(reads).toBe(1);
    await runDiscoverySchedules(now+2000,[source]);
    expect(reads).toBe(2);
    expect(managerAcquisition(business,"retail",Date.now(),[source])).toMatchObject({
      raw:2,distinctRelevant:1,duplicates:1,renewed:1,qualified:1,contactable:0});
    expect(discoveryScheduleStatus(business,"retail",now,[source]).contributions).toHaveLength(2);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("approves a peer for another authorized logical baseline role",async()=>{
  const home=mkdtempSync(join(tmpdir(),"baseline-peer-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  try{
    const {business}=await fleet(Date.now(),true,false,"delivery-coordinator");
    expect(managed.managedAgents().filter(a=>a.businessId===business && a.role==="delivery-coordinator"))
      .toMatchObject([{state:"active",origin:{kind:"clone"}}]);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("shares the original fleet source allowance and serves the waiting Business first",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-allowance-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const {finders}=await fleet(now,true,true);
    const calls:string[]=[];
    const source:DiscoverySource={id:"paid-search",kind:"signals",
      inventory:()=>({key:"approved",permission:"Offer",dailyPages:1,dailyCostCents:10,
        pageCostCents:10,intervalMs:1000,fleetDailyPages:1,fleetDailyCostCents:10}),
      async read({businessId}){calls.push(businessId);return {nextCursor:null,costCents:10,prospects:[]};}};
    await Promise.all([runDiscoverySchedules(now,[source]),runDiscoverySchedules(now,[source])]);
    expect(calls).toHaveLength(1);
    const nextDay=(Math.floor(now/86400000)+1)*86400000;
    await runDiscoverySchedules(nextDay,[source]);
    expect(calls).toHaveLength(2);
    expect(new Set(calls)).toEqual(new Set(finders.map(f=>f.businessId)));
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("stops fresh Finder grants while draining and retains a paid source obligation until reconciled",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-drain-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID","1");
  const now=Date.now();
  try{
    const {business,finder}=await fleet(now,true);
    const peer=managed.managedAgents().find(a=>a.businessId===business && a.role==="customer-finder")!.id;
    const {businessWorkClaims,withdrawBusinessWork}=await import("../commerce/work-claims.js");
    for(const work of businessWorkClaims(business).filter(w=>w.subject.kind==="clone-rehearsal"))
      withdrawBusinessWork("retail",work,"Rehearsal complete",now);
    const {beginManagedDrain,readManagedDrain,reconcileManagedDrains,proposeManagedRetirement}=await import("../commerce/managed-retirement.js");
    let release!:()=>void,started!:()=>void;
    const ready=new Promise<void>(r=>{started=r;});
    const blocked=new Promise<void>(r=>{release=r;});
    const grants:{source:string;agent:string}[]=[];
    const sources:DiscoverySource[]=["a","b"].map(id=>({id,kind:"requests",
      inventory:()=>({key:"approved",permission:"Offer",dailyPages:2,dailyCostCents:20,pageCostCents:10,intervalMs:1000}),
      async read({finder:g}){
        grants.push({source:id,agent:g!.agentId});
        if(grants.length===2)started();
        await blocked;
        throw Error("Unknown paid outcome");
      }}));
    const registry=await import("../commerce/discovery-sources.js");
    vi.spyOn(registry,"discoverySources").mockReturnValue(sources);
    const {reconcileManagedCapacity}=await import("../commerce/managed-retirement.js");
    await reconcileManagedCapacity(now+8*86400000);
    expect(readManagedDrain("retail",business,peer)).toBeUndefined();
    const running=runDiscoverySchedules(now,sources);
    await ready;
    expect(grants.map(g=>g.agent).sort()).toEqual([finder.id,peer].sort());
    beginManagedDrain("retail",business,peer,now);
    expect(readManagedDrain("retail",business,peer)?.snapshot.obligations.join(" ")).toContain("Finder");
    release();
    await running;
    reconcileManagedDrains(now+1000);
    expect(readManagedDrain("retail",business,peer)?.snapshot.obligations.join(" ")).toContain("Finder");
    expect(()=>proposeManagedRetirement("retail",business,peer,now+1000)).toThrow();
    const fresh: string[]=[];
    const next:DiscoverySource={...sources[0],id:"fresh",async read({finder:g}){
      fresh.push(g!.agentId);return {nextCursor:null,costCents:10,prospects:[]};
    }};
    await runDiscoverySchedules(now+2000,[next]);
    expect(fresh).toEqual([finder.id]);
    expect(readManagedDrain("retail",business,peer)?.state).toBe("draining");
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("admits repeated and renewed fixture pages through the commercial cycle once per Business",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-cycle-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  try{
    const {commercialTick}=await import("../commerce/commercial-cycle.js");
    const {decideOperation,commercialMandate}=await import("../commerce/commercial-mandate.js");
    const sources=await import("../commerce/discovery-sources.js");
    const {catalogueRevision,selectServices}=await import("../commerce/service-mandate.js");
    const now=Date.now(),{finders}=await fleet(now,false,true);
    withFinanceDatabase((_,finance)=>finance.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"}));
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    decideOperation(true,0,true,now);
    const source:DiscoverySource={id:"fixture-pages",kind:"requests",
      inventory:()=>({key:"v1",permission:"Fixture research only",dailyPages:4,dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({businessId,cursor}){
        const p={identity:"same-buyer",source:"original",intentKey:"original",observedAt:now-3000,
          sourceKind:"request" as const,offerId:"csv-cleanup",fitEvidence:"supported" as const,
          fit:"CSV cleanup",need:"Requested CSV cleanup for "+businessId,contact:"unknown" as const};
        const next={...p,source:"next",intentKey:"next",observedAt:now-2000};
        if(cursor==="withdraw")return {nextCursor:null,costCents:0,
          prospects:[{...next,observedAt:now-1000,disposition:"withdrawn"}]};
        return {nextCursor:cursor?"withdraw":"repeat",costCents:0,prospects:cursor?[p,next]:[p]};
      }};
    vi.spyOn(sources,"discoverySources").mockReturnValue([source]);
    const tick=async(at:number)=>{
      await commercialTick(at);
      expect(JSON.parse(commercialMandate()!.report!).error).toBeUndefined();
    };
    await tick(now);
    await tick(now+2000);
    expect(finders).toHaveLength(2);
    for(const {businessId,managerId} of finders){
      const [row]=finderService.managerQualifications(businessId,managerId);
      expect(row).toMatchObject({buyerDisposition:"renewed",firstSeenAt:now-3000,
        evidence:{source:"next",need:"Requested CSV cleanup for "+businessId},qualification:{state:"qualified",contact:"unknown"}});
      expect(managerAcquisition(businessId,managerId,Date.now(),[source])).toMatchObject({
        raw:2,distinctRelevant:1,duplicates:1,renewed:1,qualified:1,contactable:0,contacted:0,sourceCostCents:0});
    }
    await tick(now+4000);
    for(const {businessId,managerId} of finders){
      const [row]=finderService.managerQualifications(businessId,managerId);
      expect(row).toMatchObject({buyerDisposition:"first",firstSeenAt:now-3000,evidence:{source:"original"}});
      expect(finderService.managerProspectHistory(businessId,managerId)).toMatchObject([
        {disposition:"withdrawn",observedAt:now-1000,qualification:{state:"rejected",contact:"unknown"}},
        {disposition:"superseded",observedAt:now-2000,qualification:{state:"expired"}},
        {observedAt:now-3000,qualification:{state:"qualified",contact:"unknown"}}
      ]);
      expect(buyerCounts(businessId)).toEqual({firstSeen:1,renewed:1});
      expect(()=>finderService.managerProspectHistory(businessId,finders.find(f=>f.businessId!==businessId)!.managerId)).toThrow("Manager scope denied");
    }
    expect(buyerCounts()).toEqual({businesses:2,union:1});
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);
