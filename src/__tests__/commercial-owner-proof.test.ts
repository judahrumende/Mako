import {it,expect,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {createDashboardServer} from "../dashboard/server.js";
vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));

it("lets the local Owner review and explicitly record evidence for the current observation",async()=>{
  const home=mkdtempSync(join(tmpdir(),"owner-proof-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const now=Date.now();
  withSales(db=>{
    demandStore(db);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES (42,'Review','Purchasing','buyer-requests',?,60)").run(now-1000);
    db.prepare("INSERT INTO demand_observations(id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES ('obs',42,'buyer-request','https://example.org/request','Supplier review',?,?)")
      .run(now-500,JSON.stringify({fit:"supported",responseRoute:"Reply"}));
  });
  const server=createDashboardServer();
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const address=server.address();
  if(!address || typeof address==="string")throw Error("No address");
  const origin="http://127.0.0.1:"+address.port;
  const url=origin+"/api/commercial-proof/offer";
  const post=(body:unknown,allowed=true)=>fetch(url,{method:"POST",headers:{"Content-Type":"application/json",...(allowed?{Origin:origin}:{})},body:JSON.stringify(body)});
  const evidence={observationId:"obs",observedAt:now,buyerProblem:"Compare lists",urgency:"Order due",workaround:"Manual",
    price:{currency:"USD",amountMinor:250000,source:"https://example.org/budget"},
    cost:{currency:"USD",cashMinor:1000,labourMinutes:60,hourlyMinor:4000,source:"https://example.org/cost"},
    payment:{terms:"Bank settlement first",source:"https://example.org/terms"}};
  try{
    const list=await fetch(url);
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({items:[{experimentId:42,observationId:"obs"}]});
    const context=await fetch(url+"?experimentId=42");
    expect(context.status).toBe(200);
    expect(await context.json()).toMatchObject({experimentId:42,observationId:"obs",source:"https://example.org/request"});
    expect((await post({experimentId:42,evidence,confirmed:true},false)).status).toBe(403);
    expect((await post({experimentId:42,evidence,confirmed:false})).status).toBe(400);
    expect((await post({experimentId:42,evidence:{...evidence,observationId:"stale"},confirmed:true})).status).toBe(400);
    expect((await post({experimentId:42,evidence,confirmed:true})).status).toBe(200);
    const saved=await (await fetch(url+"?experimentId=42")).json();
    expect(saved.reviewEvidence).toMatchObject({observationId:"obs",costFloorMinor:5000});
    expect((await fetch(origin+"/api/commercial-proof/funnel?businessId=unknown&managerId=unknown")).status).toBe(400);
    const feasibility=await fetch(origin+"/api/commercial-proof/feasibility");
    expect(feasibility.status).toBe(200);
  }finally{
    await new Promise<void>(r=>server.close(()=>r()));
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});
