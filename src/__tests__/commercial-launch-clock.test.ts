import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinance } from "../manual-finance.js";
import { decideOperation } from "../commerce/commercial-mandate.js";
import { restartSalesDemandTest } from "../sales.js";
import { commercialReadiness, confirmCommercialReadiness } from "../commerce/commercial-readiness.js";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { commercialTick } from "../dashboard/commercial-operation.js";
import { createDashboardServer } from "../dashboard/server.js";
import { saveBusinessCopy } from "../commerce/business-copies.js";
import { catalogueRevision, selectServices } from "../commerce/service-mandate.js";
import { chromium, webkit } from "playwright";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));

it("starts only on authorised readiness and keeps all elapsed UTC deadlines through pause and restart",async()=>{
  const home=mkdtempSync(join(tmpdir(),"launch-clock-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const start=Date.now();
  try {
    const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Draft",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    privateWrite("sales-mail-session.json",JSON.stringify({clientId:"fixture",clientSecret:"fixture",accessToken:"fixture",
      refreshToken:"fixture",expiresAt:start+3600000,email:"seller@example.invalid"}));
    withFinance(f=>{
      f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"});
      f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    });
    expect(commercialLaunchClock(start).launch).toBeNull();
    decideOperation(true,0,true,start-1000);
    expect(commercialLaunchClock(start).launch).toBeNull();
    withFinance(f=>f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true}));
    selectServices(["csv-cleanup"],0,catalogueRevision,true);
    restartSalesDemandTest({hypothesis:"Fixture CSV cleanup",channel:"introductions",serviceOnly:true,approved:true});
    // Only dated Owner evidence can establish the launch.
    for(const item of commercialReadiness(start).items)
      confirmCommercialReadiness(item.id,"Isolated fixture review of "+item.id,true,start);
    // Reads and isolated portfolio runtimes cannot start the clock.
    expect(commercialLaunchClock(start).launch).toBeNull();
    vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN","https://buyer.example.invalid");
    await commercialTick(start);
    expect(commercialLaunchClock(start).launch).toBeNull();
    vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
    // The scheduler starts the clock only once readiness has been established.
    await commercialTick(start);
    const first=commercialLaunchClock(start);
    expect(first.launch).toBe(start);
    expect(first.milestones.map(m=>[m.deadline-start,m.targetCents])).toEqual([
      [604800000,1000000],[2592000000,20000000],[7776000000,100000000],
      [15552000000,300000000],[31536000000,600000000]
    ]);
    for(const m of first.milestones){
      if(m.deadline===null) throw Error("Missing deadline");
      expect(commercialLaunchClock(m.deadline-1).milestones.find(x=>x.deadline===m.deadline)?.state).toBe("upcoming");
      expect(commercialLaunchClock(m.deadline).milestones.find(x=>x.deadline===m.deadline)?.state).toBe("due");
      expect(commercialLaunchClock(m.deadline+1).milestones.find(x=>x.deadline===m.deadline)?.state).toBe("elapsed");
    }
    const server=createDashboardServer();
    await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
    try {
      const address=server.address();
      if(!address || typeof address==="string") throw Error("No local address");
      const origin="http://127.0.0.1:"+address.port;
      const data=await (await fetch(origin+"/api/commercial-operation/clock")).json();
      expect(data.commercialClock.launch).toBe(start);
      for(const engine of [chromium,webkit]){
        const browser=await engine.launch();
        try {
          const page=await browser.newPage();
          page.setDefaultTimeout(15000);
          const errors:string[]=[];
          page.on("pageerror",e=>errors.push(String(e)));
          page.on("console",e=>{if(e.type()==="error")errors.push(e.text());});
          page.on("response",r=>{if(r.status()>=400)errors.push(r.status()+" "+r.url());});
          await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
          for(const theme of ["light","dark"]){
            await page.goto(origin+"/settings?theme="+theme+"#commercial",{waitUntil:"domcontentloaded"});
            try { await page.getByRole("heading",{name:"Commercial launch targets"}).waitFor(); }
            catch(e){throw Error("Dashboard text: "+(await page.locator("body").innerText()).slice(0,1500)+" URL "+page.url()+" "+errors.join(" / ")+" "+String(e));}
            for(const target of ["Day 7 · US$10,000","Day 30 · US$200,000","Day 90 · US$1,000,000","Day 180 · US$3,000,000","Day 365 · US$6,000,000"])
              expect(await page.getByText(target,{exact:false}).isVisible()).toBe(true);
          }
        } finally { await browser.close(); }
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>(done=>server.close(()=>done()));
    }
    saveBusinessCopy({template:"csv-cleanup",brand:"Harbour Data Studio"});
    decideOperation(false,1,false,start+1000);
    decideOperation(true,2,true,start+2000);
    await commercialTick(start+3000);
    expect(commercialLaunchClock(start+3000).launch).toBe(start);

    const resumedServer=createDashboardServer();
    await new Promise<void>(done=>resumedServer.listen(0,"127.0.0.1",done));
    try {
      const address=resumedServer.address();
      if(!address || typeof address==="string") throw Error("No local address");
      const owner=await (await fetch(`http://127.0.0.1:${address.port}/api/commercial-operation`)).json();
      expect(owner.launch).toBe(start-1000);
      expect(owner.progress.clock.milestones[0].deadline).toBe(start-1000+7*86_400_000);
      expect(owner.commercialClock.launch).toBe(start);
    } finally {
      resumedServer.closeAllConnections();
      await new Promise<void>(done=>resumedServer.close(()=>done()));
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
},60000);
