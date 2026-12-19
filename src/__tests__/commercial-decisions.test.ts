import {expect,it} from "vitest";
import {decisionSchedule, evaluateDecision,commercialAccessForCohorts,chooseCohorts} from "../commerce/commercial-decisions.js";

const hour=3600000;
it("keeps the launch deadline and warns before day three when recorded capacity is insufficient",()=>{
  const launch=1_700_000_000_000;
  expect(decisionSchedule(launch,launch+12*hour)).toEqual(["access-6","access-12","daily-0"]);
  const result=evaluateDecision({launch,now:launch+72*hour,netCents:100000,refundCents:5000,
    reversedCents:0,bank:null,unknowns:["Settlement capacity unconfirmed"],backlog:2,
    credibleBuys:0,capacityCents:200000,days:[50000,50000],cohorts:[],
    access:[{businessId:"b1",sourceId:"source",state:"available",observedAt:launch}]});
  expect(result.deadline).toBe(launch+168*hour);
  expect(result.gapCents).toBe(900000);
  expect(result.warnings).toEqual(["Known settlement capacity cannot close the gap."]);
  expect(evaluateDecision({launch,now:launch+72*hour,netCents:0,refundCents:0,reversedCents:0,bank:null,
    unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,days:[],cohorts:[]}).warnings)
    .toContain("Serious risk. No payment or credible near-term buying evidence by day three.");
  expect(result.floor.unconditionalCents).toBe(0);
  expect(result.floor.observedDailyCents).toBe(50000);
});

it("simulates days four to seven, a missed deadline and recovery without resetting launch",()=>{
  const launch=1_700_000_000_000;
  const base={launch,netCents:0,refundCents:0,reversedCents:0,bank:null,unknowns:[],
    backlog:2,credibleBuys:0,capacityCents:null,days:[],cohorts:[]};
  for(const day of [4,5,6,7]){
    const report=evaluateDecision({...base,now:launch+day*24*hour});
    expect(report.deadline).toBe(launch+7*24*hour);
    expect(report.gapCents).toBe(1_000_000);
    expect(report.backlog).toBe(2);
  }
  const recovery=evaluateDecision({...base,now:launch+8*24*hour,netCents:200000});
  expect(recovery.missed).toEqual([{deadline:launch+7*24*hour,targetCents:1_000_000,gapCents:800000}]);
  expect(recovery.nextDeadline).toBe(launch+30*24*hour);
  expect(recovery.floor.unconditionalCents).toBe(0);
});

import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {vi} from "vitest";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance} from "../manual-finance.js";
import {decideOperation,operationStore} from "../commerce/commercial-mandate.js";
import {readCommercialDecisions,runCommercialDecisions,preferredDiscoverySource} from "../commerce/commercial-decisions.js";
import {commercialTick} from "../dashboard/commercial-operation.js";
import {createDashboardServer} from "../dashboard/server.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
it("records timed reviews through the commercial scheduler and serves the dated report locally",async()=>{
  const home=mkdtempSync(join(tmpdir(),"decisions-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const server=createDashboardServer();
  try{
    const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"}));
    withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
    const now=Date.now(),launch=now-72*hour;
    decideOperation(true,0,true,launch);
    operationStore(true,db=>{
      db.exec("CREATE TABLE IF NOT EXISTS commercial_launch(id INTEGER PRIMARY KEY,at INTEGER,revision INTEGER)");
      db.prepare("INSERT OR IGNORE INTO commercial_launch VALUES(1,?,1)").run(launch);
    });
    await commercialTick(now);
    const report=readCommercialDecisions();
    expect(report.latest.at).toBe(now);
    expect(report.latest.warnings).toContain("Serious risk. No payment or credible near-term buying evidence by day three.");
    expect(report.history.some(r=>r.key.endsWith(":allocation-72"))).toBe(true);
    const checkpoints=report.history.filter(r=>r.key.includes(":access-") ||
      r.key.includes(":exposure-") || r.key.includes(":results-") || r.key.includes(":allocation-"));
    expect(checkpoints.map(r=>[r.checkpoint,r.focus,r.scheduledAt,r.at]).reverse()).toEqual([
      ["access-6","access at 6 hours",launch+6*hour,now],
      ["access-12","access at 12 hours",launch+12*hour,now],
      ["exposure-24","exposure",launch+24*hour,now],
      ["results-48","results and costs",launch+48*hour,now],
      ["allocation-72","allocation",launch+72*hour,now]
    ]);
    operationStore(true,db=>{
      db.exec(`INSERT INTO ventures(key,id,managerId,name,brief,startedAt,state,exposure,priority,evidence,reason,generation,eligible)
        VALUES('k1','b1','m1','One','Brief',1,'active',0,0,'','',1,1),('k2','b2','m2','Two','Brief',1,'active',0,0,'','',1,1);
        INSERT INTO customer_finders(businessId,id,managerId,generation) VALUES('b1','f1','m1',1),('b2','f2','m2',1);
        INSERT INTO portfolio_buyers(id,review,suppressed,owner) VALUES('buyer1',0,0,'b1'),('buyer2',0,0,'b2');`);
      const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
      for(const [business,buyer,email] of [["b1","buyer1","one@example.org"],["b2","buyer2","two@example.org"]]){
        const p={identity:email,source:"request",observedAt:now-1000,fit:"Fit",need:"CSV",contact:"allowed",
          sourceKind:"request",offerId:"csv-cleanup",fitEvidence:"supported"};
        db.prepare("INSERT INTO acquisition_observations(event,business,buyer,sourceId,at,disposition,relevant) VALUES(?,?,?,?,?,'qualified',1)")
          .run(hash(JSON.stringify([business,buyer,p.source,p.observedAt,null])),business,buyer,"public-buying-requests",now-1000);
        db.prepare("INSERT INTO portfolio_buyer_keys VALUES(?,?)").run(hash("email:"+email),buyer);
        db.prepare("INSERT INTO finder_qualification_sources VALUES(?,?,?,?,?)").run(business,buyer,"request",now-1000,JSON.stringify(p));
        db.prepare("INSERT INTO finder_handoff_events VALUES(?,?,?,?,?,?)").run(business,buyer,"request",now-1000,business==="b1"?"f1":"f2",JSON.stringify(p));
      }
    });
    operationStore(true,db=>{
      db.exec("CREATE TABLE IF NOT EXISTS discovery_attempts(id TEXT PRIMARY KEY,businessId TEXT NOT NULL,sourceId TEXT NOT NULL,scopeKey TEXT NOT NULL,day TEXT NOT NULL,reserved INTEGER NOT NULL,cost INTEGER,state TEXT NOT NULL,createdAt INTEGER NOT NULL,scope TEXT NOT NULL,cursor TEXT,resultCursor TEXT,observations INTEGER)");
      db.prepare("INSERT INTO discovery_attempts(id,businessId,sourceId,scopeKey,day,reserved,cost,state,createdAt,scope) VALUES('fixture','b1','public-buying-requests','v1','2026-01-01',1234,1234,'complete',?,'{}')").run(now-500);
    });
    const decisions=runCommercialDecisions(now);
    expect(decisions?.experiments.find(e=>e.businessId==="b1")).toMatchObject({costCents:1234,costCurrency:"AUD"});
    expect(preferredDiscoverySource("b1",now,["public-buying-requests","licensed-directory"])).toBe("licensed-directory");
    expect(preferredDiscoverySource("b1",now,["public-buying-requests","owner-public-signals"])).toBeNull();
    expect(preferredDiscoverySource("b2",now,["public-buying-requests"])).toBeNull();
    const count=report.history.length;
    runCommercialDecisions(now);
    expect(readCommercialDecisions().history).toHaveLength(count);
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address || typeof address==="string")throw Error("No local server");
    const response=await fetch("http://127.0.0.1:"+address.port+"/api/commercial-operation/decisions");
    expect(response.status).toBe(200);
    expect((await response.json()).latest.deadline).toBe(launch+7*24*hour);
    if(process.env.MAKO_TEST_BROWSER){
      const {chromium,webkit}=await import("playwright");
      for(const engine of [chromium,webkit]){
      const browser=await engine.launch({headless:true});
      try{
        for(const theme of ["dark","light"]){
          const page=await browser.newPage({viewport:{width:theme==="dark"?375:1440,height:900}});
          await page.route("**/*",r=>new URL(r.request().url()).hostname==="127.0.0.1"?r.continue():r.abort());
          await page.goto("http://127.0.0.1:"+address.port+"/settings?theme="+theme+"#commercial");
          await page.getByText("Chief decision reports",{exact:true}).click();
          await page.getByText("Warning · Serious risk. No payment or credible near-term buying evidence by day three.",{exact:true}).waitFor();
          expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
          await page.close();
        }
      }finally{await browser.close();}
      }
    }
    const first=decisions?.experiments.find(e=>e.businessId==="b1");
    expect(first).toMatchObject({businessId:"b1",day:new Date(now).toISOString().slice(0,10),
      variable:expect.any(String),baseline:expect.any(Object),test:expect.any(String),stop:expect.stringContaining("Stop")});
    const replay=runCommercialDecisions(now+1);
    expect(replay?.experiments.find(e=>e.businessId==="b1")).toEqual(first);
    const next=runCommercialDecisions(now+24*hour);
    expect(next?.experiments.find(e=>e.businessId==="b1")?.outcome).toMatchObject({
      from:first?.day,previousVariable:first?.variable,before:first?.baseline
    });
    decideOperation(false,1,true);
    expect(runCommercialDecisions(now+hour)).toBeNull();
  }finally{
    server.closeAllConnections();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},30000);

it("warns at both access checkpoints when access is revoked or unverified",()=>{
  const launch=1_700_000_000_000;
  const base={launch,netCents:0,refundCents:0,reversedCents:0,bank:null,unknowns:[],
    backlog:0,credibleBuys:0,capacityCents:null,days:[],cohorts:[]};
  for(const hours of [6,12]){
    for(const state of ["revoked","unknown","unavailable"] as const){
      const result=evaluateDecision({...base,now:launch+hours*hour,access:[{businessId:"b",sourceId:"s",state,observedAt:launch}]});
      expect(result.warnings.some(w=>w.includes("Acquisition access"))).toBe(true);
    }
  }
});

import {readDiscoveryAccess,type DiscoverySource} from "../commerce/discovery-scheduler.js";

it("requires a recent completed read under the current source permission",()=>{
  const home=mkdtempSync(join(tmpdir(),"access-proof-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  const scope={key:"v1",permission:"Owner approved",dailyPages:1,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
  const source:DiscoverySource={id:"source",kind:"requests",inventory:()=>scope,
    read:async()=>{throw Error("No live reads");}};
  try{
    operationStore(true,db=>{
      db.exec("CREATE TABLE discovery_attempts(businessId TEXT,sourceId TEXT,scopeKey TEXT,state TEXT,createdAt INTEGER)");
      db.prepare("INSERT INTO discovery_attempts VALUES('b','source','v1','complete',?)").run(now-1000);
    });
    expect(readDiscoveryAccess("b","source",now,[source]).state).toBe("available");
    expect(readDiscoveryAccess("other","source",now,[source]).state).toBe("unknown");
    expect(readDiscoveryAccess("b","source",now+12*hour,[source]).state).toBe("unknown");
    scope.key="v2";
    expect(readDiscoveryAccess("b","source",now,[source]).state).toBe("revoked");
    scope.key="v1";
    operationStore(true,db=>db.prepare("INSERT INTO discovery_attempts VALUES('b','source','v1','failed',?)").run(now));
    expect(readDiscoveryAccess("b","source",now,[source]).state).toBe("unavailable");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("checks every distinct source even when another source for the Business is healthy",()=>{
  const sources=[{businessId:"b",source:"healthy"},{businessId:"b",source:"revoked"},
    {businessId:"b",source:"healthy"}];
  const access=commercialAccessForCohorts(sources,(businessId,sourceId)=>({
    businessId,sourceId,state:sourceId==="healthy"?"available":"revoked",observedAt:1_700_000_000_000
  }));
  expect(access.map(a=>[a.sourceId,a.state])).toEqual([["healthy","available"],["revoked","revoked"]]);
  const launch=1_700_000_000_000;
  for(const hours of [6,12]){
    const result=evaluateDecision({launch,now:launch+hours*hour,netCents:0,refundCents:0,
      reversedCents:0,bank:null,unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,
      days:[],cohorts:[],access});
    expect(result.warnings.some(w=>w.includes("Acquisition access"))).toBe(true);
  }
});

it("projects the intended focus of an older late review without rewriting its history",()=>{
  const home=mkdtempSync(join(tmpdir(),"legacy-checkpoint-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const launch=1_700_000_000_000,observed=launch+72*hour;
  try{
    operationStore(true,db=>{
      db.exec("CREATE TABLE commercial_decisions(key TEXT PRIMARY KEY,at INTEGER NOT NULL,report TEXT NOT NULL)");
      db.prepare("INSERT INTO commercial_decisions VALUES(?,?,?)").run(launch+":access-6",observed,
        JSON.stringify({at:observed,focus:"allocation",scheduledAt:launch+6*hour,warnings:[]}));
    });
    const report=readCommercialDecisions();
    expect(report.latest).toMatchObject({checkpoint:"access-6",focus:"access at 6 hours",at:observed,
      scheduledAt:launch+6*hour});
    expect(report.history[0]).toMatchObject({checkpoint:"access-6",focus:"access at 6 hours",at:observed});
    operationStore(false,db=>{
      const row=db.prepare("SELECT report FROM commercial_decisions").get() as {report:string};
      expect(JSON.parse(row.report).focus).toBe("allocation");
    });
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

import {calculateCommercialFeasibility} from "../commerce/commercial-feasibility.js";
it("uses the exact trial and source scenario for a corrective decision in either cohort order",()=>{
  const now=1_700_000_000_000;
  const evidence=<T>(value:T)=>({value,source:"register",observedAt:now});
  const scenario=calculateCommercialFeasibility({now,deadline:now+86400000,targetCents:1000000,
    settledCents:0,priceUsdCents:evidence(250000),reachableBuyers:evidence(20),
    conversion:evidence({exposed:10,paid:2}),deliverySlots:evidence(3),settlementDelayMs:evidence(1000)});
  const current={businessId:"b",trialId:2,source:"same",stages:[],
    bottleneck:{stage:"engagement",reason:"No replies",nextTest:"Observe replies"},
    costs:{currency:"AUD" as const,attributableCents:null}};
  const prior={...current,trialId:null};
  const scoped={businessId:"b",trialId:2,source:"same",scenario};
  const feasibility={availability:"available",cohorts:[scoped]} as unknown as NonNullable<Parameters<typeof evaluateDecision>[0]["feasibility"]>;
  for(const cohorts of [[prior,current],[current,prior]]){
    const result=evaluateDecision({launch:now-3600000,now,netCents:0,refundCents:0,reversedCents:0,
      bank:null,unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,days:[],cohorts,feasibility});
    expect(result.pivots.find(p=>p.trialId===null)?.feasibility).toBeNull();
    expect(result.pivots.find(p=>p.trialId===2)?.action).toMatchObject({
      variable:"delivery",test:"Verify delivery slots against existing commitments for one supported order."});
  }
  for(const stage of ["payment","delivery","refunds"]){
    const result=evaluateDecision({launch:now-3600000,now,netCents:0,refundCents:0,reversedCents:0,
      bank:null,unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,days:[],
      cohorts:[{...current,bottleneck:{...current.bottleneck,stage}}],feasibility});
    expect(result.pivots[0].action.variable).toBe(stage==="payment"?"payment":stage==="delivery"?"pause offer":"refund investigation");
  }
});

it("keeps refund investigation ahead of delivery and feasibility when refunds are recorded",()=>{
  const now=1_700_000_000_000;
  const scenario=calculateCommercialFeasibility({now,deadline:now+86400000,targetCents:1000000,
    settledCents:0,priceUsdCents:null,reachableBuyers:null,conversion:null,deliverySlots:null,settlementDelayMs:null});
  const feasibility={availability:"available",cohorts:[{businessId:"b",trialId:1,source:"s",
    scenario:{...scenario,shortfallCents:100,limitingFactor:"reach",nextTest:"Grow reach"}}]} as unknown as NonNullable<Parameters<typeof evaluateDecision>[0]["feasibility"]>;
  const cohort={businessId:"b",trialId:1,source:"s",stages:[{name:"refunds" as const,count:1}],
    bottleneck:{stage:"delivery",reason:"Missing delivery",nextTest:"Review delivery"},
    costs:{currency:"AUD" as const,attributableCents:null}};
  const result=evaluateDecision({launch:now-3600000,now,netCents:0,refundCents:100,reversedCents:0,
    bank:null,unknowns:[],backlog:0,credibleBuys:0,capacityCents:null,days:[],cohorts:[cohort],feasibility});
  expect(result.pivots[0].action).toMatchObject({variable:"refund investigation"});
});

it("selects outstanding obligations ahead of later funnel stages for the same Business",()=>{
  const cohort=(source:string,stage:string)=>({businessId:"b",trialId:1,source,
    stages:[],bottleneck:{stage,reason:"Recorded",nextTest:"Review"},
    costs:{currency:"AUD" as const,attributableCents:null}});
  for(const obligation of ["delivery","payment"]){
    const due=cohort("obligation",obligation);
    for(const later of ["repeat","profitability"]){
      const healthy=cohort("healthy",later);
      for(const order of [[due,healthy],[healthy,due]])
        expect(chooseCohorts(order).map(c=>c.source)).toEqual(["obligation"]);
    }
  }
  const refund={...cohort("refund","profitability"),stages:[{name:"refunds" as const,count:1}]};
  const delivery=cohort("delivery","delivery");
  for(const order of [[refund,delivery],[delivery,refund]])
    expect(chooseCohorts(order).map(c=>c.source)).toEqual(["refund"]);
});
