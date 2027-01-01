import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync,existsSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createDashboardServer} from "../dashboard/server.js";
import {operationStore} from "../commerce/commercial-store.js";

vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));

it("keeps missing performance records unavailable and does not create a review on Home read",async()=>{
  const home=mkdtempSync(join(tmpdir(),"mako-home-performance-route-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const server=createDashboardServer();
  try {
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address||typeof address==="string")throw Error("Dashboard did not bind.");
    const response=await fetch(`http://127.0.0.1:${address.port}/api/home/business-performance`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error:"Business performance records have not been confirmed."});
    expect(existsSync(join(home,"commercial-operation.db"))).toBe(false);
  } finally {
    server.closeAllConnections();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});

it("returns the stored classification through Home without starting another review",async()=>{
  const home=mkdtempSync(join(tmpdir(),"mako-home-performance-stored-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  operationStore(true,db=>{
    db.prepare("INSERT INTO business_performance_clock VALUES(1,?)").run(1_800_000_000_000);
    db.prepare("INSERT INTO business_performance VALUES(?,?,?,?,?)").run("business-one","2026-12-29",1,1_800_000_000_000,
      JSON.stringify({businessId:"business-one",openedAt:1_799_000_000_000,day:"2026-12-29",state:"improving",
        reason:"Seven-day net profit below A$700.",netCents:10000,weeklyNetCents:69999,tradingDays:7,coverage:"complete",
        recovery:{failedOn:"2026-12-29",dueOn:"2027-01-05",reason:"Seven-day net profit below A$700.",intervention:"Review"},
        acceptsNewOrders:true,window:[],events:[],availability:[],gaps:[]}));
  });
  const server=createDashboardServer();
  try {
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address||typeof address==="string")throw Error("Dashboard did not bind.");
    const before=operationStore(false,db=>db.prepare("SELECT count(*) FROM business_performance").pluck().get());
    const response=await fetch(`http://127.0.0.1:${address.port}/api/home/business-performance`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({available:true,counts:{improving:1},items:[{businessId:"business-one",state:"improving"}]});
    expect(operationStore(false,db=>db.prepare("SELECT count(*) FROM business_performance").pluck().get())).toBe(before);
  } finally {
    server.closeAllConnections();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
