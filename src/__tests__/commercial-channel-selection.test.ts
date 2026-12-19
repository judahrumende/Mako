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
import {createDashboardServer} from "../dashboard/server.js";
import {commercialTick} from "../dashboard/commercial-operation.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));

function offerDecisionUrl(origin:string,experimentId:number):string{
  const url=new URL("/api/commercial-operation/offer-decisions",origin);
  url.searchParams.set("experimentId",String(experimentId));
  return url.href;
}

it("keeps the server port intact when selecting an experiment",()=>{
  expect(offerDecisionUrl("http://127.0.0.1:44445",46)).toBe(
    "http://127.0.0.1:44445/api/commercial-operation/offer-decisions?experimentId=46"
  );
});

it("shows a supported direct fallback when the preferred marketplace lacks seller authority",async()=>{
  const home=mkdtempSync(join(tmpdir(),"channel-selection-"));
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
    selectServices(["pet-portraits"],0,catalogueRevision,true);
    withSales(db=>{
      demandStore(db);
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES (44,'Pet portraits','Pet owners','buyer-requests',?,60,'pet-portraits',1)").run(now-1000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('current',44,'buyer-request','https://example.invalid/request','Need pet portrait illustration',?,?)")
        .run(now-500,JSON.stringify({fit:"supported",responseRoute:"Reply to the request"}));
    });
    decideOperation(true,0,true);
    await commercialTick();
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const address=server.address();
    if(!address||typeof address==="string")throw Error("No server");
    const origin="http://127.0.0.1:"+address.port;
    const url=offerDecisionUrl(origin,44);
    const page=await (await fetch(url)).json();
    expect(page.items[0].channelSelection).toMatchObject({preferred:"etsy",selected:"direct",fallback:"direct"});
    expect(page.items[0].channelSelection.comparisons).toEqual(expect.arrayContaining([
      expect.objectContaining({id:"etsy",status:"awaiting authority"}),
      expect.objectContaining({id:"direct",status:"supported"}),
      expect.objectContaining({id:"partner",status:"awaiting authority"})
    ]));
    for(const engine of [chromium,webkit]){
      const browser=await engine.launch();
      try{
        for(const theme of ["light","dark"]){
          const tab=await browser.newPage({viewport:{width:theme==="light"?1440:375,height:850}});
          await tab.route("**/*",r=>new URL(r.request().url()).hostname==="127.0.0.1"?r.continue():r.abort());
          await tab.goto("http://127.0.0.1:"+address.port+"/settings?theme="+theme+"#commercial");
          await tab.getByText("Offer validation",{exact:true}).click();
          await tab.getByText("Experiment 44 · test",{exact:true}).click();
          await tab.getByText("Distribution recommendation",{exact:true}).click();
          await expect.poll(()=>tab.getByText("Selected · Direct site and permitted enquiry",{exact:true}).isVisible()).toBe(true);
          expect(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
          await tab.close();
        }
      }finally{await browser.close();}
    }
    withSales(db=>{
      db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId,automatic) VALUES (46,'Pet portraits','Pet owners','partners',?,60,'pet-portraits',1)").run(now-1000);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('partner',46,'buyer-request','https://example.invalid/partner','Need pet portrait illustration',?,?)")
        .run(now-500,JSON.stringify({fit:"supported",responseRoute:"Reply to partner request"}));
    });
    await commercialTick();
    const partner=await (await fetch(offerDecisionUrl(origin,46))).json();
    expect(partner.items[0].channelSelection).toMatchObject({preferred:"partner",selected:"partner",fallback:"direct"});
    expect(partner.items[0].channelSelection.comparisons.find((c:{id:string})=>c.id==="direct").status).toBe("unavailable");
    withSales(db=>db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('withdrawn',44,'loss','https://example.invalid/request','Request withdrawn',?,NULL)").run(Date.now()));
    const withdrawn=await (await fetch(url)).json();
    expect(withdrawn.items[0].channelSelection).toBeUndefined();
    await commercialTick();
    const refreshed=await (await fetch(url)).json();
    expect(refreshed.items[0].channelSelection.selected).toBeNull();
  }finally{
    server.closeAllConnections();
    await new Promise<void>(r=>server.close(()=>r()));
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},60000);
