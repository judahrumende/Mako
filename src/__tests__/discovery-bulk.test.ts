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

it("drains local pages fairly while preserving standard source intervals and daily limits",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-bulk-scheduler-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    const calls:string[]=[];
    const scope={key:"bulk",permission:"Synthetic local",dailyPages:10,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
    const source:DiscoverySource={id:"bulk",kind:"signals",localBulk:true,inventory:()=>scope,
      async read({businessId,cursor}){
        const page=Number(cursor??0);
        calls.push(businessId);
        return {nextCursor:String(page+1),exhausted:page===6,costCents:0,prospects:[{
          identity:"org-"+businessId+"-"+page,source:"fixture-"+page,observedAt:now-1,
          fit:"Local fixture",need:"Research",contact:"unknown"
        }]};
      }};
    await runDiscoverySchedules(now,[source],"standard");
    expect(calls).toHaveLength(0);
    await runDiscoverySchedules(now,[source],"bulk");
    expect(calls).toHaveLength(14);
    expect(new Set(calls.slice(0,2))).toEqual(new Set([a.businessId,b.businessId]));
    await runDiscoverySchedules(now+1000,[source],"bulk");
    expect(calls).toHaveLength(14);
    const standard={...source,id:"standard",localBulk:false};
    calls.length=0;
    await runDiscoverySchedules(now,[standard]);
    expect(calls).toHaveLength(2);
    await runDiscoverySchedules(now,[standard]);
    expect(calls).toHaveLength(2);
    await runDiscoverySchedules(now+1000,[standard]);
    expect(calls).toHaveLength(4);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("preserves paid pacing even for a source declaring local bulk",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-paid-bulk-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now}=await fixture();
    let calls=0;
    const source:DiscoverySource={id:"paid",kind:"requests",localBulk:true,
      inventory:()=>({key:"paid",permission:"Synthetic approved",dailyPages:10,dailyCostCents:10,pageCostCents:1,intervalMs:1000}),
      async read(){calls++;return {nextCursor:String(calls),costCents:1,prospects:[]};}};
    await runDiscoverySchedules(now,[source],"bulk");
    expect(calls).toBe(0);
    await runDiscoverySchedules(now,[source],"standard");
    expect(calls).toBe(2);
    await runDiscoverySchedules(now,[source],"standard");
    expect(calls).toBe(2);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("applies the same channel experiment preference in both scheduler modes",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-channel-bulk-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const selection=await import("../commerce/discovery-selection.js");
    const preference=vi.spyOn(selection,"preferredDiscoverySources")
      .mockImplementation(()=>new Map(finders.map(f=>[f.businessId,"standard"])));
    const calls:string[]=[];
    const scope={key:"fixture",permission:"Fixture",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
    const source=(id:string,localBulk:boolean):DiscoverySource=>({id,kind:"signals",localBulk,inventory:()=>scope,
      async read(){calls.push(id);return {nextCursor:null,costCents:0,prospects:[]};}});
    const sources=[source("bulk",true),source("standard",false)];
    await runDiscoverySchedules(now,sources,"bulk");
    expect(calls).toEqual([]);
    await runDiscoverySchedules(now,sources,"standard");
    expect(calls).toEqual(["standard","standard"]);
    preference.mockRestore();
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);

it("shares one public feed read and isolates approved offer scopes without granting contact",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-open-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    selectServices(["csv-cleanup","calendar"],0,catalogueRevision,true);
    const {procurementSource}=await import("../commerce/open-discovery.js");
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    const source=procurementSource("fts");
    vi.stubEnv("ARCHIPELAGO_OPEN_DISCOVERY","{}");
    expect(source.candidates!()).toEqual([]);
    vi.stubEnv("ARCHIPELAGO_OPEN_DISCOVERY",JSON.stringify({[a.businessId]:{uk:["csv-cleanup"]},[b.businessId]:{uk:["calendar"]}}));
    const query=vi.fn(async()=>Response.json({releases:[{ocid:"example",date:new Date(now-1000).toISOString(),tag:["tender"],
      buyer:{id:"GB-ABC",name:"Test council"},tender:{title:"CSV cleanup",status:"active",
        tenderPeriod:{endDate:new Date(now+86400000).toISOString()},
        documents:[{documentType:"tenderNotice",url:"https://www.find-tender.service.gov.uk/Notice/123-2026"}]}}]}));
    vi.stubGlobal("fetch",query);
    await runDiscoverySchedules(now,[source],"standard");
    expect(query).toHaveBeenCalledTimes(1);
    expect(managerAcquisition(a.businessId,a.managerId)).toMatchObject({raw:1,distinctRelevant:0,contactable:0});
    expect(managerAcquisition(b.businessId,b.managerId).raw).toBe(0);
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("scopes ASIC name filters per business and rejects a stale register",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-asic-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    const {default:Database}=await import("better-sqlite3");
    const {asicSource}=await import("../commerce/open-discovery.js");
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    const db=new Database(join(home,"asic-research.db"));
    try{
      db.exec("CREATE TABLE companies(acn TEXT UNIQUE,name TEXT); CREATE TABLE snapshot(revision TEXT,published INTEGER,url TEXT,rows INTEGER); INSERT INTO companies VALUES('000000001','Blue Logistics'),('000000002','Green Transport')");
      db.prepare("INSERT INTO snapshot VALUES('test',?,'https://data.gov.au/test',2)").run(now-1000);
      vi.stubEnv("ARCHIPELAGO_OPEN_DISCOVERY",JSON.stringify({[a.businessId]:{asic:"logistics"},[b.businessId]:{asic:"Retail"}}));
      await runDiscoverySchedules(now,[asicSource],"bulk");
      await runDiscoverySchedules(now+2000,[asicSource],"bulk");
      expect(managerAcquisition(a.businessId,a.managerId)).toMatchObject({raw:1,distinctRelevant:0,qualified:0,contactable:0});
      expect(managerAcquisition(b.businessId,b.managerId).raw).toBe(0);
      db.exec("UPDATE snapshot SET published=1");
      expect(asicSource.inventory(a.businessId,now)).toBeUndefined();
    }finally{db.close();}
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("refreshes public evidence once, then routes only to active authorised country and offer scopes",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-global-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const {globalFetchers,refreshGlobalDiscovery}=await import("../commerce/global-refresh.js");
    const {globalSource}=await import("../commerce/global-source.js");
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    const notices=Array.from({length:4},(_,i)=>({id:"wb:"+i,buyerId:"wb-org:"+i,buyer:"Organisation "+i,
      country:"CO",title:["Limpieza de archivos CSV","Survey analysis","Not looking for CSV cleanup","Office chairs"][i],
      url:"https://projects.worldbank.org/notice/"+i,published:now-500,deadline:now+600000}));
    const fetchWorld=vi.spyOn(globalFetchers,"world").mockResolvedValue(notices);
    for(const k of ["canada","americas","europe"] as const)vi.spyOn(globalFetchers,k).mockResolvedValue([]);
    const signal=new AbortController().signal;
    await refreshGlobalDiscovery(signal);
    expect(fetchWorld).not.toHaveBeenCalled();
    const file=join(home,"global-discovery.json");
    writeFileSync(file,JSON.stringify({"*":{offers:["csv-cleanup","feedback-analysis"],countries:["CO"]},
      [b.businessId]:{offers:["csv-cleanup"],countries:["CA"]}}));
    await refreshGlobalDiscovery(signal);
    await refreshGlobalDiscovery(signal);
    expect(fetchWorld).toHaveBeenCalledTimes(1);
    const before=globalSource.inventory(a.businessId,Date.now())!;
    expect(before).toBeDefined();
    expect(globalSource.inventory(b.businessId,Date.now())).toBeUndefined();
    await runDiscoverySchedules(Date.now(),undefined,"bulk");
    expect(managerAcquisition(a.businessId,a.managerId)).toMatchObject({raw:1,distinctRelevant:0,contactable:0,qualified:0});
    expect(managerAcquisition(b.businessId,b.managerId).raw).toBe(0);
    expect(managerProspectHistory(a.businessId,a.managerId)[0]).toMatchObject({fitEvidence:"unverified",offerId:"csv-cleanup",contact:"unknown"});
    const {publishPublicFeeds}=await import("../commerce/shared-discovery.js");
    await publishPublicFeeds({world:[{...notices[0],title:"CSV cleanup revised"}]},signal);
    expect(managerProspects(a.businessId,a.managerId)[0].disposition).toBe("superseded");
    await runDiscoverySchedules(Date.now(),[globalSource],"bulk");
    expect(managerProspectHistory(a.businessId,a.managerId)).toHaveLength(2);
    expect(managerProspects(a.businessId,a.managerId)[0].need).toContain("revised");
    await publishPublicFeeds({world:[]},signal);
    expect(managerProspects(a.businessId,a.managerId)[0].disposition).toBe("withdrawn");
    rmSync(join(home,"shared-discovery.db"));
    await publishPublicFeeds({world:[{...notices[0],buyerId:"new-buyer"}]},signal);
    expect(globalSource.retainCursor!(before.key,globalSource.inventory(a.businessId,Date.now())!.key)).toBe(false);
    await runDiscoverySchedules(Date.now(),[globalSource],"bulk");
    expect(managerProspectHistory(a.businessId,a.managerId)).toHaveLength(3);
    writeFileSync(file,JSON.stringify({"*":{offers:["csv-cleanup"],countries:["*"]},[a.businessId]:null}));
    await expect(globalSource.read({businessId:a.businessId,scope:before,requestId:"test",cursor:null,signal})).rejects.toThrow("scope");
    expect(globalSource.inventory(b.businessId,Date.now())).toBeDefined();
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},20000);

it.runIf(process.env.MAKO_GLOBAL_SAMPLE)("runs captured official feeds through two disposable Finder ledgers",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-global-captured-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {finders}=await fixture();
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    const {publishPublicFeeds}=await import("../commerce/shared-discovery.js");
    const {globalFetchers}=await import("../commerce/global-refresh.js");
    selectServices(["feedback-analysis","csv-cleanup"],0,catalogueRevision,true);
    writeFileSync(join(home,"global-discovery.json"),JSON.stringify(Object.fromEntries(finders.map((f,i)=>
      [f.businessId,{offers:[i?"csv-cleanup":"feedback-analysis"],countries:["*"]}]))));
    const input=Object.fromEntries(Object.keys(globalFetchers).map(k=>[k,
      JSON.parse(readFileSync(join(process.env.MAKO_GLOBAL_SAMPLE!,"mako-"+k+".json"),"utf8"))]));
    const stats=await publishPublicFeeds(input,AbortSignal.timeout(15000));
    await runDiscoverySchedules(Date.now(),undefined,"bulk");
    const results=finders.map(f=>{
      const {raw,distinctRelevant,qualified,contactable,shortfall}=managerAcquisition(f.businessId,f.managerId);
      return {raw,distinctRelevant,qualified,contactable,shortfall};
    });
    console.log("Captured notices through Finder",JSON.stringify({stats,results}));
    expect(stats.accepted).toBeGreaterThan(0);
    for(const r of results)expect(r).toMatchObject({distinctRelevant:0,qualified:0,contactable:0,shortfall:100000});
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},30000);
