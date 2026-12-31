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
    const fairOrder=[a,b].sort((left,right)=>left.businessId.localeCompare(right.businessId));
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

it("stops a nonexhausting local bulk source at each Business daily cap and retains both cursors",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-bulk-daily-cap-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    const fairOrder=[a,b].sort((left,right)=>left.businessId.localeCompare(right.businessId));
    const calls:string[]=[];
    const source:DiscoverySource={id:"bounded-local",kind:"signals",localBulk:true,
      inventory:()=>({key:"two-pages",permission:"Synthetic local fixture",dailyPages:2,
        dailyCostCents:0,pageCostCents:0,intervalMs:1000}),
      async read({businessId,cursor}){
        calls.push(`${businessId}:${cursor??"null"}`);
        const next=String(Number(cursor??0)+1);
        return {nextCursor:next,exhausted:false,costCents:0,prospects:[]};
      }};
    await runDiscoverySchedules(now,[source],"bulk");
    expect(calls).toEqual([
      `${fairOrder[0].businessId}:null`,`${fairOrder[1].businessId}:null`,
      `${fairOrder[0].businessId}:1`,`${fairOrder[1].businessId}:1`
    ]);
    const first=discoveryScheduleStatus(a.businessId,a.managerId,now,[source]).sources[0];
    const second=discoveryScheduleStatus(b.businessId,b.managerId,now,[source]).sources[0];
    expect(first).toMatchObject({cursor:"2",completedPages:2});
    expect(second).toMatchObject({cursor:"2",completedPages:2});
    await runDiscoverySchedules(now,[source],"bulk");
    expect(calls).toHaveLength(4);
    expect(discoveryScheduleStatus(a.businessId,a.managerId,now,[source]).sources[0]).toMatchObject({cursor:"2",completedPages:2});
    expect(discoveryScheduleStatus(b.businessId,b.managerId,now,[source]).sources[0]).toMatchObject({cursor:"2",completedPages:2});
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
    for(const k of ["canada","americas","europe","brazil","france","poland","ukraine"] as const)vi.spyOn(globalFetchers,k).mockResolvedValue([]);
    const signal=new AbortController().signal;
    await refreshGlobalDiscovery(signal);
    expect(fetchWorld).toHaveBeenCalledTimes(1);
    expect(globalSource.inventory(a.businessId,Date.now())).toBeDefined();
    expect(globalSource.inventory(b.businessId,Date.now())).toBeDefined();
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

it("routes scoped channel evidence and keeps anonymous research out of Finder leads",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-channels-"));
  writeFileSync(join(home,"global-discovery.json"),JSON.stringify({"*":null}));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    const {importChannelEvidence,publishChannelFeed,withdrawChannelEvidence,channelResearchSummary}=await import("../commerce/channel-evidence.js");
    const {channelSource}=await import("../commerce/channel-discovery.js");
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const record={channel:"website",id:"web-1",buyerId:"domain:buyer.example.org",buyer:"Buyer",
      country:"CA",locale:"en-CA",title:"CSV cleanup needed",url:"https://buyer.example.org/report",
      published:now-1000,expires:now+86400000,evidence:"Buyer reports CSV cleanup problems.",strength:"signal"};
    const input={businessId:a.businessId,channel:"website",permission:"Owner approved research",confirmed:true,records:[record]};
    expect(importChannelEvidence(input)).toMatchObject({changed:1});
    expect(importChannelEvidence(input)).toMatchObject({changed:0});
    expect(()=>importChannelEvidence({...input,channel:"search",records:[{...record,channel:"search"}]})).toThrow();
    const anonymous={...record,channel:"search",id:"query-1",buyer:"",buyerId:"",strength:"aggregate"};
    importChannelEvidence({...input,channel:"search",records:[anonymous]});
    expect(channelResearchSummary(a.businessId,a.managerId)).toMatchObject([{channel:"search",research:1,
      examples:[{title:"CSV cleanup needed",evidence:"Buyer reports CSV cleanup problems."}]}]);
    expect(()=>channelResearchSummary(a.businessId,b.managerId)).toThrow();
    publishChannelFeed("github",[{...record,channel:"github",strength:"signal",id:"public-1"}]);
    await runDiscoverySchedules(Date.now(),[channelSource],"bulk");
    expect(managerAcquisition(a.businessId,a.managerId)).toMatchObject({raw:1,distinctRelevant:0,qualified:0,contactable:0});
    expect(managerAcquisition(b.businessId,b.managerId).raw).toBe(0);
    const first=channelSource.inventory(a.businessId,Date.now())!;
    importChannelEvidence({...input,businessId:b.businessId});
    expect(channelSource.inventory(a.businessId,Date.now())?.key).toBe(first.key);
    importChannelEvidence({...input,records:[{...record,id:"web-2",buyerId:"second"}]});
    const next=channelSource.inventory(a.businessId,Date.now())!;
    expect(channelSource.retainCursor!(first.key,next.key)).toBe(true);
    withdrawChannelEvidence({confirmed:true,businessId:a.businessId,channel:"website",ids:["web-1"]});
    expect(managerProspects(a.businessId,a.managerId)[0].disposition).toBe("withdrawn");
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},20000);

it("schedules international buyer signals for both funded teams without a mapping file",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-automatic-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders}=await fixture();
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    const {channelFetchers,refreshChannelFeeds}=await import("../commerce/channel-refresh.js");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    for(const name of ["community","github","freelance"] as const)vi.spyOn(channelFetchers,name).mockResolvedValue([]);
    const jobs=vi.spyOn(channelFetchers,"jobs").mockResolvedValue([{channel:"jobs",id:"job-br",buyerId:"org-br",
      buyer:"Buyer",country:"BR",locale:"pt",title:"Limpeza de arquivos CSV",url:"https://buyer.example.org/job",
      published:now-1000,expires:now+86400000,evidence:"Limpeza de arquivos CSV",strength:"signal"}]);
    await refreshChannelFeeds(new AbortController().signal);
    await runDiscoverySchedules(Date.now(),undefined,"bulk");
    expect(jobs).toHaveBeenCalledTimes(1);
    expect(finders).toHaveLength(2);
    for(const f of finders)expect(managerProspectHistory(f.businessId,f.managerId)[0]).toMatchObject({
      offerId:"csv-cleanup",fitEvidence:"unverified",contact:"unknown"});
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},20000);

it("routes public channels only to enabled profiles and honours country and expiry",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-public-channels-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    const {publishChannelFeed}=await import("../commerce/channel-evidence.js");
    const {channelSource}=await import("../commerce/channel-discovery.js");
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    writeFileSync(join(home,"global-discovery.json"),JSON.stringify({
      [a.businessId]:{offers:["csv-cleanup"],countries:["CA"],buyerTerms:["Buyer"],needTerms:["cleanup"]},[b.businessId]:null}));
    const job={channel:"jobs" as const,id:"job-1",buyerId:"org-1",buyer:"Buyer",country:"CA",
      locale:"en",title:"CSV cleanup",url:"https://buyer.example.org/job",published:now-1000,
      expires:now+86400000,evidence:"Hiring for CSV cleanup",strength:"signal" as const};
    publishChannelFeed("jobs",[job,{...job,id:"job-2",buyerId:"org-2",buyer:"Unrelated"}]);
    await runDiscoverySchedules(Date.now(),[channelSource],"bulk");
    expect(managerAcquisition(a.businessId,a.managerId).raw).toBe(1);
    expect(managerAcquisition(b.businessId,b.managerId).raw).toBe(0);
    writeFileSync(join(home,"global-discovery.json"),JSON.stringify({
      [a.businessId]:{offers:["csv-cleanup"],countries:["CA"],excludeTerms:["buyer"]}}));
    expect(managerProspects(a.businessId,a.managerId)[0].disposition).toBe("withdrawn");
    writeFileSync(join(home,"global-discovery.json"),JSON.stringify({
      [a.businessId]:{offers:["csv-cleanup"],countries:["US"]}}));
    expect(managerProspects(a.businessId,a.managerId)[0].disposition).toBe("withdrawn");
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},20000);

it("checks configured public sites, withdraws removed permissions and keeps reviews aggregate",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-site-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {finders:[a]}=await fixture();
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    const {refreshChannelWebsites}=await import("../commerce/channel-websites.js");
    const pages=await import("../integrations/public-page.js");
    const {channelSource}=await import("../commerce/channel-discovery.js");
    const {channelResearchSummary}=await import("../commerce/channel-evidence.js");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const site={businessId:a.businessId,channel:"website",url:"https://buyer.example.org/report",
      buyer:"Buyer",buyerId:"domain:buyer.example.org",country:"CA",locale:"en-CA",
      serviceId:"csv-cleanup",permission:"Owner approved public page"};
    const file=join(home,"channel-websites.json");
    writeFileSync(file,JSON.stringify([site,{...site,channel:"reviews",url:"https://reviews.example.org/entry"},
      {...site,channel:"reviews",url:"https://reviews.example.org/second"}]));
    vi.spyOn(pages,"readPublicPage").mockResolvedValue({excerpt:"Buyer reports a CSV cleanup problem.",accessedUrl:site.url});
    const signal=new AbortController().signal;
    await refreshChannelWebsites(signal);
    await runDiscoverySchedules(Date.now(),[channelSource],"bulk");
    expect(managerProspects(a.businessId,a.managerId)[0].need).toContain("CSV cleanup problem");
    expect(channelResearchSummary(a.businessId,a.managerId)).toMatchObject([{channel:"reviews",research:2,examples:[{repeatedOnPages:2},{repeatedOnPages:2}]}]);
    const pageScope=channelSource.inventory(a.businessId,Date.now())!;
    const first=managerProspectHistory(a.businessId,a.managerId)[0].observedAt;
    const clock=vi.spyOn(Date,"now").mockReturnValue(Date.now()+2*86400000);
    await refreshChannelWebsites(signal);
    expect(channelSource.inventory(a.businessId,Date.now())?.key).toBe(pageScope.key);
    expect(managerProspectHistory(a.businessId,a.managerId)[0].observedAt).toBe(first);
    clock.mockRestore();
    writeFileSync(file,"[]");
    expect(channelSource.inventory(a.businessId,Date.now())?.key).not.toBe(pageScope.key);
    await expect(channelSource.read({businessId:a.businessId,scope:pageScope,cursor:null,requestId:"retry",signal})).rejects.toThrow("scope");
    expect(managerProspects(a.businessId,a.managerId)[0].disposition).toBe("withdrawn");
    expect(channelResearchSummary(a.businessId,a.managerId)).toEqual([]);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},20000);

it("imports Search Console and multilingual commerce evidence without inferring permission",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-commerce-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {now,finders:[a,b]}=await fixture();
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    const {channelResearchSummary}=await import("../commerce/channel-evidence.js");
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    const {execFileSync}=await import("node:child_process");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const input=join(home,"search.csv"),enquiry=join(home,"ecommerce.json");
    writeFileSync(input,'Top queries,Clicks,Impressions,CTR,Position\n"limpieza de CSV",4,90,4.44%,3.1\n');
    const run=(name:string,...args:string[])=>execFileSync(process.execPath,["--import","tsx","scripts/import-"+name+".mjs",...args],{env:{...process.env,ARCHIPELAGO_HOME:home}});
    run("search-console",a.businessId,"https://shop.example.org/",input,new Date(now).toISOString().slice(0,10),"--confirm-property");
    const profileFile=join(home,"global-discovery.json");
    writeFileSync(profileFile,JSON.stringify({[a.businessId]:{offers:["csv-cleanup"],countries:["*"],buyerTerms:["Hospital"],needTerms:["CSV"]}}));
    expect(channelResearchSummary(a.businessId,a.managerId)[0].examples[0].evidence).toContain("90 impressions and 4 clicks");
    rmSync(profileFile);
    expect(channelResearchSummary(b.businessId,b.managerId)).toEqual([]);
    writeFileSync(enquiry,JSON.stringify({businessId:a.businessId,channel:"ecommerce",permission:"Fixture buyer enquiry",
      records:[{channel:"ecommerce",id:"shop-1",buyerId:"org:shop",buyer:"Test",country:"BR",locale:"pt-BR",
        title:"Limpeza de CSV",url:"https://shop.example.org/request",published:now-5000,expires:now+86400000,
        evidence:"Precisamos de limpeza de CSV.",strength:"request"}]}));
    run("channel-evidence",enquiry,"--confirm-research");
    await runDiscoverySchedules(Date.now(),undefined,"bulk");
    expect(managerAcquisition(a.businessId,a.managerId)).toMatchObject({raw:1,distinctRelevant:0,contactable:0});
    expect(managerAcquisition(b.businessId,b.managerId).raw).toBe(0);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},20000);

it("monitors public and private organisation changes, expires old signals and isolates withdrawal",async()=>{
  const home=mkdtempSync(join(tmpdir(),"finder-org-monitor-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const {finders:[a,b]}=await fixture();
    const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    const {organisationSource,organisationPage}=await import("../commerce/organisation-discovery.js");
    const {upsertOrganisations,withdrawOrganisations,organisationStore}=await import("../commerce/organisation-index.js");
    const {refreshOrganisations}=await import("../commerce/organisation-refresh.js");
    const {registryFeeds}=await import("../commerce/registry-feeds.js");
    const {siteFeeds}=await import("../commerce/organisation-sites.js");
    const {managerAcquisition}=await import("../commerce/acquisition-measures.js");
    const row={key:"org-a",name:"Sample",country:"BR",url:"https://example.org/jobs",detail:"CSV cleanup"};
    const file=join(home,"organisation-sites.json");
    writeFileSync(file,JSON.stringify([{id:"sample",name:"Sample",country:"BR",domain:"example.org",
      permission:"Public board test",greenhouse:"sample"}]),{mode:0o600});
    const feed=Object.keys(siteFeeds())[0];
    const fetcher=vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(Response.json({jobs:[{title:"Accounting"}]}))
      .mockResolvedValueOnce(Response.json({jobs:[{title:"CSV cleanup"}]}));
    const registry=vi.spyOn(registryFeeds,"gleif").mockResolvedValue([row]);
    vi.spyOn(registryFeeds,"franceRegistry").mockResolvedValue([]);
    vi.spyOn(registryFeeds,"osmExtract").mockResolvedValue([]);
    const signal=new AbortController().signal;
    await refreshOrganisations(signal);
    await refreshOrganisations(signal);
    expect(registry).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(organisationSource.inventory(a.businessId,Date.now())).toBeUndefined();
    organisationStore(true,db=>db.prepare("UPDATE org_refresh SET nextAt=0 WHERE feed=?").run(feed));
    await refreshOrganisations(signal);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await runDiscoverySchedules(Date.now(),[organisationSource],"bulk");
    for(const f of [a,b]){
      expect(managerProspects(f.businessId,f.managerId)).toMatchObject([{offerId:"csv-cleanup",fitEvidence:"unverified",contact:"unknown"}]);
      expect(managerAcquisition(f.businessId,f.managerId)).toMatchObject({raw:1,distinctRelevant:0});
    }
    const changes=(now=Date.now())=>organisationPage(a.businessId,0,"","",now,true).records;
    expect(changes()).toMatchObject([{beforeText:"Public job titles: Accounting",afterText:"Public job titles: CSV cleanup"}]);
    expect(changes(Date.now()+8*86400000)).toEqual([]);
    writeFileSync(file,"[]");
    expect(changes()).toEqual([]);
    expect(managerProspects(a.businessId,a.managerId)[0].disposition).toBe("withdrawn");
    const privateRow={...row,event:"website" as const,detail:"We need CSV cleanup."};
    const put=()=>upsertOrganisations("association",[privateRow],a.businessId,"Permission for A");
    expect(put().changed).toBe(1);
    expect(put().changed).toBe(0);
    expect(organisationPage(a.businessId,0,"sample","BR").records.map(r=>r.feed)).toEqual(["gleif","association"]);
    expect(organisationPage(b.businessId,0,"sample","BR").records.map(r=>r.feed)).toEqual(["gleif"]);
    expect(organisationPage(a.businessId,0,"sample","CA").records).toEqual([]);
    expect(organisationSource.inventory(b.businessId,Date.now())).toBeUndefined();
    expect(organisationSource.inventory(a.businessId,Date.now()+8*86400000)).toBeUndefined();
    await runDiscoverySchedules(Date.now()+2000,[organisationSource],"bulk");
    expect(managerProspectHistory(a.businessId,a.managerId)).toHaveLength(2);
    expect(managerProspectHistory(b.businessId,b.managerId)).toHaveLength(1);
    expect(withdrawOrganisations("association",a.businessId)).toBe(1);
    expect(managerProspects(a.businessId,a.managerId).every(p=>p.disposition==="withdrawn")).toBe(true);
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},20000);
