import { it, expect, vi } from "vitest";
import { mkdtempSync,rmSync,readFileSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import { chromium,webkit } from "playwright";
import { createConfiguredAgent,setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinance } from "../manual-finance.js";
import { pauseFleet } from "../state/fleet-state.js";
import { commercialEnabled,operationStore } from "../commerce/commercial-mandate.js";
import { createDashboardServer } from "../dashboard/server.js";
import { commercialTick } from "../dashboard/commercial-operation.js";
import * as sales from "../sales.js";
import * as mail from "../sales-mail.js";

// Drive the real review synchronously. No background provider or sales calls.
vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));

it.each([chromium,webkit])("requires owner activation, preserves launch and stops safely in browser",async engine=>{
  const home=mkdtempSync(join(tmpdir(),"operation-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const server=createDashboardServer();
  const browser=await engine.launch();
  try{
    await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
    const address=server.address();
    if(!address||typeof address==="string")throw Error();
    const origin="http://127.0.0.1:"+address.port;
    const importer=await fetch(origin+"/commercial-json-import.js");
    expect(importer.status).toBe(200);
    expect(importer.headers.get("content-type")).toContain("text/javascript");
    const url=origin+"/api/commercial-operation";
    const post=(data:object,source=origin)=>fetch(url,{method:"POST",headers:{"content-type":"application/json",origin:source},body:JSON.stringify(data)});
    const read=async()=> (await fetch(url)).json();
    const start={action:"start",revision:0,confirmed:true};
    expect((await post(start,"https://example.org")).status).toBe(403);
    expect((await post(start)).status).toBe(409);
    expect(commercialEnabled()).toBe(false);
    const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review sales.",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    const bank=(accountNumber:string)=>withFinance(f=>f.saveBank({name:"Fixture",bsb:"123456",accountNumber}));
    bank("123456789");
    withFinance(f=>f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"owner@example.invalid",gst:"not-registered",approved:true}));
    withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
    expect((await post(start)).status).toBe(409);
    const original=sales.salesSearchStatus();
    vi.spyOn(sales,"salesSearchStatus").mockReturnValue({...original,configured:true,enabled:true,demandTest:{id:1,channel:"introductions",hypothesis:"Fixture",market:"Australia",serviceId:null,offerVersion:"standard",automatic:0,blocker:null} as NonNullable<typeof original.demandTest>});
    vi.spyOn(mail,"mailStatus").mockReturnValue({connected:true,email:"owner@example.invalid"});
    expect((await post({...start,confirmed:false})).status).toBe(409);
    const setup=await read();
    expect(setup.blockers).toEqual([]);
    expect(setup.channels).toEqual([]);
    expect(JSON.stringify(setup)).not.toContain("123456789");
    bank("987654321");
    expect((await post({...start,confirmation:setup.confirmation})).status).toBe(409);
    bank("123456789");
    let readiness=await read();
    for(const item of readiness.readiness.items){
      const response=await post({action:"readiness-confirm",id:item.id,source:"Fixture evidence "+item.id,
        confirmation:item.confirmation,confirmed:true});
      expect(response.status).toBe(200);
      readiness=await response.json();
    }
    expect(readiness.readiness.ready).toBe(true);
    const page=await browser.newPage({viewport:{width:1440,height:850}});
    page.setDefaultTimeout(15000);
    const errors:string[]=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await page.goto(origin+"/settings?theme=light#commercial",{waitUntil:"domcontentloaded"});
    const panel=page.locator("#commercial");
    const launch=panel.getByRole("button",{name:"Launch 30-day term"});
    await launch.waitFor();
    expect(await launch.isDisabled()).toBe(true);
    await panel.getByRole("checkbox").check();
    await launch.click();
    await panel.getByText("Stop commercial reviews").waitFor();
    let initial=await read();
    expect(initial.running).toBe(true);
    expect(initial.term).toMatchObject({version:1,startedAt:initial.launch,active:true});
    expect(initial.term.expiresAt-initial.term.startedAt).toBe(30*24*60*60*1000);
    expect(commercialEnabled(initial.term.expiresAt-1)).toBe(true);
    expect(commercialEnabled(initial.term.expiresAt)).toBe(false);
    const stopped=await post({action:"stop",revision:initial.revision});
    expect(stopped.status).toBe(200);
    const paused=await read();
    expect(paused.enabled).toBe(false);
    expect(paused.term).toMatchObject(initial.term);
    const resumed=await post({action:"start",confirmed:true,revision:paused.revision,confirmation:paused.confirmation});
    expect(resumed.status).toBe(200);
    initial=await read();
    expect(initial.term).toMatchObject(paused.term);
    const exported=await post({action:"offer"});
    expect(exported.status).toBe(200);
    expect((await exported.json()).html).toContain("mailto:owner@example.invalid");
    if(engine===chromium){
      const parent=mkdtempSync(join(tmpdir(),"verify-operation-backup-"));
      try{
        const backup=join(parent,"backup"), restored=join(parent,"restored");
        execFileSync(process.execPath,["scripts/backup-restore.mjs","backup-fleet",home,backup]);
        execFileSync(process.execPath,["scripts/backup-restore.mjs","restore-fleet",backup,restored]);
        const db=new Database(join(restored,"commercial-operation.db"),{readonly:true});
        try{expect(db.prepare("SELECT * FROM operation").get()).toMatchObject({enabled:0,launch:initial.launch,binding:""});}
        finally{db.close();}
        expect(commercialEnabled()).toBe(true);
      }finally{rmSync(parent,{recursive:true,force:true});}
    }
    expect((await post(start)).status).toBe(409);
    await commercialTick();
    expect((await read()).report.chief.status).toBe("queued");
    await commercialTick();
    expect((await read()).report.chief.status).toBe("idle");
    pauseFleet(true);
    expect(commercialEnabled()).toBe(false);
    pauseFleet(false);
    bank("987654321");
    expect(commercialEnabled()).toBe(false);
    await page.setViewportSize({width:375,height:812});
    await page.goto(origin+"/settings?theme=dark#commercial",{waitUntil:"domcontentloaded"});
    await page.locator("[data-owner-clock]").waitFor();
    vi.mocked(sales.salesSearchStatus).mockImplementation(()=>{throw Error("Sales temporarily unavailable");});
    const degraded=await read();
    expect(degraded.enabled).toBe(true);
    expect(degraded.blockers.length).toBeGreaterThan(0);
    vi.mocked(sales.salesSearchStatus).mockReturnValue({...original,configured:true,enabled:true,demandTest:{id:1,channel:"introductions",hypothesis:"Fixture",market:"Australia",serviceId:null,offerVersion:"standard",automatic:0,blocker:null} as NonNullable<typeof original.demandTest>});
    await panel.getByText("Stop commercial reviews").click();
    await panel.getByText("Commercial readiness · Review required").waitFor();
    expect((await read()).readiness.ready).toBe(false);
    expect(await panel.getByText("Resume commercial reviews").count()).toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    expect((await read()).launch).toBe(initial.launch);
    expect(commercialEnabled()).toBe(false);
    operationStore(true,db=>db.prepare("UPDATE operation SET launch=?,enabled=1,term_started_at=?,expires_at=? WHERE id=1")
      .run(Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER));
    const malformed=await read();
    expect(malformed.enabled).toBe(true);
    expect(malformed.running).toBe(false);
    expect(malformed.term.active).toBe(false);
    expect(malformed.readiness).toBeDefined();
    await page.goto(origin+"/settings?theme=light#commercial",{waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"Stop commercial reviews"}).waitFor();
    await page.getByText(/saved 30-day term expiry is invalid/i).waitFor();
    expect(errors).toEqual([]);
  }finally{
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>(done=>server.close(()=>done()));
    vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},60000);
