import {chromium,webkit} from "playwright";
import {it,expect,vi} from "vitest";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance} from "../manual-finance.js";
import {decideOperation} from "../commerce/commercial-mandate.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {offerDecisionFor,recordOfferReviewEvidence,refreshOfferDecisions} from "../commerce/offer-validation.js";
import {createDashboardServer} from "../dashboard/server.js";
import {commercialTick} from "../dashboard/commercial-operation.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));

it("records a dated offer decision in the commercial review and rejects unsupported supplier margin claims",async()=>{
  const home=mkdtempSync(join(tmpdir(),"offer-validation-"));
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
    const now=Date.now();
    withSales(db=>{
      demandStore(db);
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES (42,'USD 2500 urgent supplier review','Purchasing','buyer-requests',?,60)").run(now-1000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('obs',42,'buyer-request','https://example.invalid/request','Supplier review to identify margin exposure',?,?)")
        .run(now-500,JSON.stringify({fit:"supported",responseRoute:"Reply to request"}));
    });
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    withSales(db=>{
      const add=db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES (?, 'CSV cleanup', 'Operations', 'buyer-requests',?,60,'csv-cleanup',1)");
      add.run(44,now-1000);
      add.run(45,now-32*86400000);
      const obs=db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES (?,?,'buyer-request','https://example.invalid/csv','Need CSV cleanup this week',?,?)");
      const details=JSON.stringify({fit:"supported",responseRoute:"Reply to the request"});
      obs.run("csv-current",44,now-500,details);
      obs.run("csv-old",45,now-31*86400000,details);
    });
    decideOperation(true,0,true);
    await commercialTick();
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const address=server.address();
    if(!address||typeof address==="string")throw Error("No server");
    const status=await (await fetch("http://127.0.0.1:"+address.port+"/api/commercial-operation")).json();
    expect(status.offerDecisions.items.find((d:{experimentId:number})=>d.experimentId===42)).toMatchObject({experimentId:42,decision:"reject"});
    expect(status.offerDecisions.items.find((d:{experimentId:number})=>d.experimentId===42).reason).toMatch(/quantity|cost|margin/i);
    expect(status.offerDecisions.items.find((d:{experimentId:number})=>d.experimentId===42).nextStep).toBeTruthy();
    expect(status.offerDecisions.items.find((d:{experimentId:number})=>d.experimentId===44))
      .toMatchObject({decision:"test",price:"AUD 49.00"});
    expect(status.offerDecisions.items.find((d:{experimentId:number})=>d.experimentId===45))
      .toMatchObject({decision:"defer",reason:expect.stringMatching(/stale/)});
    expect(status.offerComparison).toMatchObject({
      checkedAt:expect.any(Number),
      authority:"private-research-only",
      primary:{experimentId:44,responseRoute:"Reply to the request",recipientPermission:expect.stringMatching(/unverified|unknown/i)},
      fallback:null,
      liveSelection:"unproven",
    });
    expect(status.offerComparison.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({experimentId:44,substitute:"Unrecorded",cost:expect.stringMatching(/Cash and labour cost unverified/)}),
      expect.objectContaining({experimentId:44,source:"https://example.invalid/csv",responseRoute:"Reply to the request",
        recipientPermission:expect.stringMatching(/unverified|unknown/i)}),
      expect.objectContaining({experimentId:42,recipientPermission:expect.stringMatching(/unverified|unknown/i)}),
    ]));
    expect(offerDecisionFor(44)?.decision).toBe("test");
    expect(offerDecisionFor(44,now+31*86400000)).toBeUndefined();
    // Audit evidence must support the selected AUD price and its cost floor.
    withSales(db=>{
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic) VALUES (999,'Supplier price comparison','Purchasing','buyer-requests',?,60,1)").run(now-1000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('audit-current',999,'buyer-request','https://example.org/audit','Supplier price list comparison',?,?)")
        .run(now-500,JSON.stringify({fit:"supported",responseRoute:"Reply"}));
    });
    const proof={observationId:"audit-current",observedAt:now,buyerProblem:"Compare lists",urgency:"Due soon",workaround:"Manual",
      price:{currency:"AUD" as const,amountMinor:29900,source:"https://example.org/price"},
      cost:{currency:"AUD" as const,cashMinor:30000,labourMinutes:0,hourlyMinor:0,source:"https://example.org/cost"},
      payment:{terms:"Prepaid",source:"https://example.org/payment"}};
    recordOfferReviewEvidence(999,proof,Date.now());
    refreshOfferDecisions(Date.now());
    expect(offerDecisionFor(999)?.decision).toBe("defer");
    expect(offerDecisionFor(999)?.reason).toMatch(/cost floor/);
    recordOfferReviewEvidence(999,{...proof,price:{...proof.price,currency:"USD"},cost:{...proof.cost,currency:"USD",cashMinor:0}},Date.now());
    refreshOfferDecisions(Date.now());
    expect(offerDecisionFor(999)?.reason).toMatch(/cost floor/);
    await commercialTick();
    const base="http://127.0.0.1:"+address.port+"/api/commercial-operation/offer-decisions?experimentId=44";
    expect((await (await fetch(base)).json()).total).toBe(1);
    withSales(db=>db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('withdrawn',44,'loss','https://example.invalid/csv','Buyer withdrew request',?,null)").run(Date.now()));
    expect(offerDecisionFor(44)).toBeUndefined();
    const afterNewEvidence=await (await fetch("http://127.0.0.1:"+address.port+"/api/commercial-operation")).json();
    expect(afterNewEvidence.offerComparison.primary).toBeNull();
    expect(afterNewEvidence.offerComparison.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({experimentId:44,decision:null,savedDecision:"test",decisionStatus:"requires-refresh"}),
    ]));
    await commercialTick();
    const history=await (await fetch(base)).json();
    expect(history.total).toBe(2);
    expect(history.items[0].decision).toBe("defer");
    const withdrawalExperimentId=withSales(db=>db.prepare("SELECT COALESCE(MAX(id),0)+1 FROM demand_experiments").pluck().get() as number);
    withSales(db=>{
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES (?,'CSV cleanup','Operations','buyer-requests',?,60,'csv-cleanup',1)").run(withdrawalExperimentId,Date.now()-1000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES (? ,?,'buyer-request','https://example.invalid/permission','Need CSV cleanup this week',?,?)")
        .run("csv-approved-"+withdrawalExperimentId,withdrawalExperimentId,Date.now()-500,JSON.stringify({fit:"supported",responseRoute:"Reply to buyer"}));
    });
    await commercialTick();
    const beforeWithdrawal=await (await fetch("http://127.0.0.1:"+address.port+"/api/commercial-operation")).json();
    expect(beforeWithdrawal.offerComparison.primary.experimentId).toBe(withdrawalExperimentId);
    selectServices([],1,catalogueRevision,true);
    expect(offerDecisionFor(withdrawalExperimentId)).toBeUndefined();
    const afterWithdrawal=await (await fetch("http://127.0.0.1:"+address.port+"/api/commercial-operation")).json();
    expect(afterWithdrawal.offerComparison.primary).toBeNull();
    expect(afterWithdrawal.offerComparison.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({experimentId:withdrawalExperimentId,decision:null,savedDecision:"test",decisionStatus:"requires-refresh",
        responseRoute:"Reply to buyer",recipientPermission:expect.stringMatching(/unverified|unknown/i)}),
    ]));
    for(const engine of [chromium,webkit]){
      const browser=await engine.launch();
      try{
        for(const theme of ["light","dark"]){
          const page=await browser.newPage({viewport:{width:theme==="light"?1440:375,height:850}});
          page.setDefaultTimeout(15000);
          await page.route("**/*",r=>new URL(r.request().url()).hostname==="127.0.0.1"?r.continue():r.abort());
          await page.goto("http://127.0.0.1:"+address.port+"/settings?theme="+theme+"#commercial");
          try{await page.getByText("Offer validation",{exact:true}).click();}
          catch(error){throw Error("Offer panel unavailable: "+(await page.locator("body").innerText()).slice(-2500),{cause:error});}
          expect(await page.getByText(/Actual permitted reach/).count()).toBe(0);
          await page.getByText("Private offer comparison",{exact:true}).click();
          const comparisonPanel=page.locator("details.ar-details").filter({hasText:"Private offer comparison"}).last();
          await expect.poll(()=>comparisonPanel.innerText()).toContain("Response route ·");
          await expect.poll(()=>comparisonPanel.innerText()).toContain("Recipient permission ·");
          await page.getByText("Experiment 42 · reject",{exact:true}).last().click();
          await expect.poll(()=>page.getByText(/Price-list comparison cannot establish savings/).last().isVisible()).toBe(true);
          expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
          await page.close();
        }
      }finally{await browser.close();}
    }
  }finally{
    server.closeAllConnections();
    await new Promise<void>(r=>server.close(()=>r()));
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},60000);
