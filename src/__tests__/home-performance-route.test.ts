import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync,existsSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createDashboardServer} from "../dashboard/server.js";
import {operationStore} from "../commerce/commercial-store.js";
import {DAY,perthDate,perthStart} from "../commerce/business-performance.js";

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

it("shows the 52/18/8/6 Home example from 84 stored Business identities and keeps overdue reviews separate",async()=>{
  const home=mkdtempSync(join(tmpdir(),"mako-home-performance-cohort-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  const day=perthDate(perthStart(now)-DAY);
  operationStore(true,db=>{
    db.prepare("INSERT INTO business_performance_clock VALUES(1,?)").run(now);
    const insert=db.prepare("INSERT INTO business_performance VALUES(?,?,?,?,?)");
    const groups=[
      {state:"retained",count:52,reason:"Seven-day net profit reached A$700.",weeklyNetCents:70000,coverage:"complete"},
      {state:"observing",count:18,reason:"Awaiting seven complete Perth trading days.",weeklyNetCents:null,coverage:"complete"},
      {state:"improving",count:8,reason:"Seven-day net profit below A$700.",weeklyNetCents:69999,coverage:"complete"},
      {state:"unresolved",count:6,reason:"Reconcile costs through this day.",weeklyNetCents:null,coverage:"unresolved"},
    ] as const;
    for(const group of groups)for(let index=0;index<group.count;index++){
      const businessId=`${group.state}-${String(index+1).padStart(2,"0")}`;
      const row={businessId,openedAt:now-14*DAY,day,state:group.state,reason:group.reason,
        netCents:group.state==="unresolved"?null:group.weeklyNetCents,weeklyNetCents:group.weeklyNetCents,
        tradingDays:group.state==="observing"?4:7,coverage:group.coverage,
        recovery:group.state==="improving"?{failedOn:day,dueOn:perthDate(perthStart(now)+6*DAY),
          reason:group.reason,intervention:"Review the recorded evidence."}:null,
        acceptsNewOrders:true,window:[],events:[],availability:[],
        gaps:group.state==="unresolved"?[{id:"missing-cost",start:now-14*DAY,end:now,
          reason:"Reconcile costs through this day."}]:[]};
      insert.run(businessId,day,1,now,JSON.stringify(row));
    }
    db.exec("CREATE TABLE ventures(id TEXT PRIMARY KEY,key TEXT NOT NULL,state TEXT NOT NULL,startedAt INTEGER NOT NULL)");
    db.prepare("INSERT INTO ventures VALUES(?,?,?,?)").run("overdue-one","fixture:one","active",now-5*DAY);
    db.prepare("INSERT INTO ventures VALUES(?,?,?,?)").run("overdue-two","fixture:two","active",now-5*DAY);
  });
  const server=createDashboardServer();
  try {
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address||typeof address==="string")throw Error("Dashboard did not bind.");
    const before=operationStore(false,db=>({reviews:db.prepare("SELECT count(*) FROM business_performance").pluck().get(),
      clock:db.prepare("SELECT reviewedAt FROM business_performance_clock WHERE id=1").pluck().get()}));
    const response=await fetch(`http://127.0.0.1:${address.port}/api/home/business-performance`);
    expect(response.status).toBe(200);
    const result=await response.json();
    expect(result).toMatchObject({available:true,counts:{retained:52,observing:18,improving:8,unresolved:6,closed:0},overdue:2});
    expect(result.counts.retained+result.counts.observing+result.counts.improving+result.counts.unresolved).toBe(84);
    expect(result.items).toHaveLength(84);
    expect(new Set(result.items.map((item:{businessId:string})=>item.businessId)).size).toBe(84);
    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({businessId:"retained-01",state:"retained",weeklyNetCents:70000,coverage:"complete"}),
      expect.objectContaining({businessId:"observing-01",state:"observing",tradingDays:4,weeklyNetCents:null}),
      expect.objectContaining({businessId:"improving-01",state:"improving",weeklyNetCents:69999,
        recovery:expect.objectContaining({failedOn:day})}),
    ]));
    expect(result.items.filter((item:{state:string})=>item.state==="unresolved")).toEqual(
      expect.arrayContaining([expect.objectContaining({weeklyNetCents:null,coverage:"unresolved",
        reason:"Reconcile costs through this day."})]));
    expect(result.items.filter((item:{state:string})=>item.state==="unresolved")).toHaveLength(6);
    const after=operationStore(false,db=>({reviews:db.prepare("SELECT count(*) FROM business_performance").pluck().get(),
      clock:db.prepare("SELECT reviewedAt FROM business_performance_clock WHERE id=1").pluck().get()}));
    expect(after).toEqual(before);
  } finally {
    server.closeAllConnections();
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
