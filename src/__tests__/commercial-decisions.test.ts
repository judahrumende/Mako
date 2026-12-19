import {expect,it} from "vitest";
import {decisionSchedule, evaluateDecision} from "../commerce/commercial-decisions.js";

const hour=3600000;
it("keeps the launch deadline and warns before day three when recorded capacity is insufficient",()=>{
  const launch=1_700_000_000_000;
  expect(decisionSchedule(launch,launch+12*hour)).toEqual(["access-6","access-12","daily-0"]);
  const result=evaluateDecision({launch,now:launch+72*hour,netCents:100000,refundCents:5000,
    reversedCents:0,bank:null,unknowns:["Settlement capacity unconfirmed"],backlog:2,
    credibleBuys:0,capacityCents:200000,days:[50000,50000],cohorts:[]});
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
    runCommercialDecisions(now);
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
    decideOperation(false,1,true);
    expect(runCommercialDecisions(now+hour)).toBeNull();
  }finally{
    server.closeAllConnections();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},30000);
