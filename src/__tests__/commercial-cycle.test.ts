import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {afterEach,expect,it,vi} from "vitest";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance} from "../manual-finance.js";
import {commercialMandate,decideOperation,operationStore} from "../commerce/commercial-mandate.js";
import {commercialTick} from "../dashboard/commercial-operation.js";
import * as reviews from "../commerce/parallel-reviews.js";
import * as progress from "../commerce/owner-progress.js";
import * as ventures from "../commerce/ventures.js";
import * as teams from "../commerce/team-dispatch.js";
import * as cases from "../commerce/universal-dispatch.js";
import * as intake from "../commerce/universal-intake.js";
import * as claims from "../commerce/work-claims.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {createDashboardServer} from "../dashboard/server.js";
import {withCommercialJobs} from "../commerce/team-dispatch.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {importPublicRequest} from "../commerce/discovery-source-requests.js";
import {opportunityDecisionFeed,recordOpportunityShadowDecisions,recordOpportunityShadowFailure} from "../commerce/opportunity-sniper.js";

let home:string;
afterEach(()=>{
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if(home)rmSync(home,{recursive:true,force:true});
});
async function setup(){
  home=mkdtempSync(join(tmpdir(),"commercial-cycle-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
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
    db.prepare("INSERT INTO demand_experiments(hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES ('private','private','inbound',?,60)").run(now-1000);
  });
  decideOperation(true,0,true,now);
  return now;
}
function holdReview(poison=false){
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(r=>{entered=r;});
  const gate=new Promise<void>(r=>{release=r;});
  const real=reviews.parallelReviews;
  vi.spyOn(reviews,"parallelReviews").mockImplementation(async inputs=>{
    entered(); await gate;
    const result=await real(inputs);
    return poison ? result.map(r=>({...r,priority:999,recommendation:"Stale review"})) : result;
  });
  return {started,release};
}
it("records unavailable financial evidence as a failed review and leaves stop available",async()=>{
  const now=await setup();
  const original=progress.ownerProgress;
  vi.spyOn(progress,"ownerProgress").mockImplementation((...args)=>({...original(...args),available:false}));
  await commercialTick(now);
  expect(JSON.parse(commercialMandate()!.report!)).toEqual({error:"Review unavailable. Check Jobs and Finance."});
  const server=createDashboardServer();
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  try{
    const address=server.address(); if(!address||typeof address==="string")throw Error("No address");
    const origin="http://127.0.0.1:"+address.port;
    const url=origin+"/api/commercial-operation";
    const status=await (await fetch(url)).json();
    expect(status.progress.available).toBe(false);
    const stopped=await fetch(url,{method:"POST",headers:{"content-type":"application/json",origin},
      body:JSON.stringify({action:"stop",revision:status.revision,confirmed:true})});
    expect(stopped.status).toBe(200);
    expect(commercialMandate()?.enabled).toBe(0);
  }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
it("does not dispatch or save a successful report after the owner pauses during review",async()=>{
  const now=await setup();
  const hold=holdReview();
  const tick=commercialTick(now);
  await hold.started;
  decideOperation(false,1,false);
  hold.release();
  await tick;
  expect(commercialMandate()).toMatchObject({enabled:0,revision:2,report:null});
  expect(operationStore(false,db=>db.prepare("SELECT count(*) FROM venture_assignments").pluck().get())).toBe(0);
});
it("excludes overlapping ticks while a review is in flight and recovers on later ticks",async()=>{
  const now=await setup();
  const hold=holdReview();
  const first=commercialTick(now);
  await hold.started;
  const second=commercialTick(now);
  const skipped=await Promise.race([second.then(()=>true),new Promise<boolean>(r=>setImmediate(()=>r(false)))]);
  hold.release();
  await Promise.all([first,second]);
  expect(skipped).toBe(true);
  expect(reviews.parallelReviews).toHaveBeenCalledTimes(1);
  expect(commercialMandate()?.report).toBeTruthy();
  await commercialTick(now+1);
  expect(reviews.parallelReviews).toHaveBeenCalledTimes(2);
  const counts=operationStore(false,db=>db.prepare("SELECT count(*) total,count(distinct jobId) uniqueJobs FROM venture_assignments").get());
  expect(counts).toMatchObject({total:1,uniqueJobs:1});
});
it("drops a stale review when evidence changes during the asynchronous review",async()=>{
  const now=await setup();
  const hold=holdReview(true);
  const tick=commercialTick(now);
  await hold.started;
  withSales(db=>demandStore(db).close("Owner withdrew the test."));
  hold.release();
  await tick;
  const report=JSON.parse(commercialMandate()!.report!);
  expect(report.error).toBeUndefined();
  expect(report.assignment).toBeUndefined();
  expect(operationStore(false,db=>db.prepare("SELECT count(*) FROM venture_assignments").pluck().get())).toBe(0);
  expect(operationStore(false,db=>db.prepare("SELECT reason FROM ventures").pluck().all())).not.toContainEqual(expect.stringContaining("Stale review"));
});

it("recovers the same admitted job after interruption before the admission marker",async()=>{
  const now=await setup();
  await commercialTick(now);
  withCommercialJobs("chief-of-staff",(_,db)=>db.prepare(
    "UPDATE agent_jobs SET state='succeeded',finished_at=? WHERE id GLOB 'commercial-chief-*'").run(now));
  const marker=vi.spyOn(ventures,"markVentureAdmitted").mockImplementationOnce(()=>{throw Error("Interrupted");});
  await commercialTick(now+1);
  expect(JSON.parse(commercialMandate()!.report!).error).toBeTruthy();
  const before=operationStore(false,db=>db.prepare("SELECT jobId,admitted FROM venture_assignments").get());
  expect(before).toMatchObject({admitted:0});
  marker.mockRestore();
  await commercialTick(now+2);
  const after=operationStore(false,db=>db.prepare("SELECT jobId,admitted FROM venture_assignments").get());
  expect(after).toMatchObject({...before as object,admitted:1});
  await commercialTick(now+3);
  expect(operationStore(false,db=>db.prepare("SELECT count(*) FROM venture_assignments").pluck().get())).toBe(1);
});

it("rejects the old review after a stop and a new approval",async()=>{
  const now=await setup();
  const hold=holdReview();
  const tick=commercialTick(now);
  await hold.started;
  decideOperation(false,1,false);
  decideOperation(true,2,true);
  hold.release();
  await tick;
  expect(commercialMandate()).toMatchObject({enabled:1,revision:3,report:null});
  expect(operationStore(false,db=>db.prepare("SELECT count(*) FROM venture_assignments").pluck().get())).toBe(0);
});

it("blocks further decisions when financial evidence becomes unavailable during review",async()=>{
  const now=await setup();
  const hold=holdReview();
  const tick=commercialTick(now);
  await hold.started;
  const original=progress.ownerProgress;
  vi.spyOn(progress,"ownerProgress").mockImplementation((...args)=>({...original(...args),available:false}));
  hold.release();
  await tick;
  expect(JSON.parse(commercialMandate()!.report!)).toEqual({error:"Review unavailable. Check Jobs and Finance."});
  expect(operationStore(false,db=>db.prepare("SELECT count(*) FROM venture_assignments").pluck().get())).toBe(0);
});

it("skips a cycle while another process holds the fleet lock",async()=>{
  const now=await setup();
  const child=spawn(process.execPath,["-e",`
    const Database=require("better-sqlite3");
    const db=new Database(process.argv[1]);
    db.exec("BEGIN IMMEDIATE");
    process.stdout.write("ready");
    process.stdin.once("data",()=>{db.close();process.exit(0);});
  `,join(home,"commercial-cycle.lock.db")],{stdio:["pipe","pipe","pipe"]});
  try{
    const ready=await Promise.race([
      once(child.stdout,"data").then(()=>true),
      once(child,"exit").then(()=>false)
    ]);
    expect(ready).toBe(true);
    await commercialTick(now);
    expect(commercialMandate()?.report).toBeNull();
    child.stdin.end("release");
    await once(child,"exit");
    await commercialTick(now+1);
    expect(JSON.parse(commercialMandate()!.report!).error).toBeUndefined();
  }finally{
    if(child.exitCode===null) child.kill();
  }
});

it("reviews funded Teams before admitting competing specialist work",async()=>{
  const now=await setup();
  const order:string[]=[];
  vi.spyOn(intake,"reconcileUniversalIntake").mockReturnValue(0);
  vi.spyOn(teams,"dispatchTeams").mockImplementation(()=>{order.push("teams");return {teams:[],queued:[],blocked:[]};});
  vi.spyOn(cases,"dispatchBusinessCases").mockImplementation(()=>{order.push("cases");return {queued:[],blocked:[]};});
  vi.spyOn(claims,"dispatchAvailableBusinessWork").mockImplementation(()=>{order.push("claims");return [];});
  await commercialTick(now);
  expect(order).toEqual(["teams","cases","claims"]);
});

it("keeps one shadow decision receipt across Commercial Cycle replay and Live reader restart",async()=>{
  const now=await setup();
  operationStore(true,db=>{
    db.exec(`CREATE TABLE customer_finders(businessId TEXT PRIMARY KEY,id TEXT,managerId TEXT,generation INTEGER,paused INTEGER);`);
    const add=db.prepare("INSERT INTO customer_finders VALUES(?,?,?,?,?)");
    add.run("shadow-business","finder-shadow","missing-manager",1,0);
    add.run("empty-business","finder-empty","missing-manager",1,0);
  });
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  importPublicRequest({businessId:"shadow-business",serviceId:"csv-cleanup",url:"https://buyer.example/requests/42",
    organizationUrl:"https://buyer.example",window:"RFQ-42",observedAt:now-1000,
    deadline:new Date(now+86400000).toISOString(),text:"Looking for help to clean our CSV file.",
    permission:"Public source permits research only",status:"open",confirmed:true},now);
  for(let i=0;i<10;i++)importPublicRequest({businessId:"shadow-business",serviceId:"csv-cleanup",
    url:`https://buyer.example/requests/${43+i}`,organizationUrl:"https://buyer.example",window:`RFQ-${43+i}`,
    observedAt:now-900+i,deadline:new Date(now+86400000).toISOString(),
    text:"Looking for help to clean our CSV file.",permission:"Public source permits research only",
    status:"open",confirmed:true},now);
  expect(opportunityDecisionFeed({businessId:"shadow-business",now}).status).toBe("never_checked");
  vi.spyOn(reviews,"parallelReviews").mockResolvedValue([]);

  const start=async()=>{
    const server=createDashboardServer();
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const address=server.address();
    if(!address||typeof address==="string")throw Error("No dashboard address");
    return {server,origin:`http://127.0.0.1:${address.port}`};
  };
  const read=async(origin:string,business="shadow-business",limit=10,before?:string)=>{
    const params=new URLSearchParams({business,limit:String(limit)});
    if(before)params.set("before",before);
    const response=await fetch(origin+`/api/live/opportunity-decisions?${params}`);
    return {status:response.status,body:await response.json() as any};
  };
  await commercialTick(now);
  await commercialTick(now+1);
  const replay=recordOpportunityShadowDecisions(now+2);
  const repeated=recordOpportunityShadowDecisions(now+3);
  expect(repeated.receipts).toEqual(replay.receipts);
  expect(repeated.receipts).toHaveLength(11);
  let instance=await start();
  try{
    const first=await read(instance.origin);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({status:"partial",total:11,hasMore:true});
    expect(first.body.items).toHaveLength(10);
    expect(first.body.items[0]).toMatchObject({
      businessId:"shadow-business",requestRevision:expect.any(Number),disposition:"held",
      decisionAt:now,mode:"shadow",capacityReservation:null,externalEffect:null,
      evidence:{sourceObservation:{ref:expect.any(String)},buyerResolution:{ref:null},
        restrictions:{ref:null},radarFinding:{status:"unavailable",ref:null}},
    });
    expect(first.body.items[0]).not.toHaveProperty("text");
    expect(JSON.stringify(first.body)).not.toContain("Looking for help to clean our CSV file.");
    const secondPage=await read(instance.origin,"shadow-business",10,first.body.nextCursor);
    expect(secondPage.body.items).toHaveLength(1);
    expect(secondPage.body.hasMore).toBe(false);
    expect(new Set([...first.body.items,...secondPage.body.items].map((item:any)=>item.id)).size).toBe(11);
    const empty=await read(instance.origin,"empty-business");
    expect(empty.body).toMatchObject({status:"complete",total:0,emptyReason:expect.stringContaining("No current Buying requests")});
    const unknown=await read(instance.origin,"missing-business");
    expect(unknown.status).toBe(404);
    const unbounded=await read(instance.origin,"shadow-business",21);
    expect(unbounded.status).toBe(400);
    recordOpportunityShadowFailure(now+4);
    const failed=await read(instance.origin);
    expect(failed.body).toMatchObject({status:"failed",total:11});
    expect(failed.body.items[0]).toEqual(first.body.items[0]);
    recordOpportunityShadowDecisions(now+5);
    expect(opportunityDecisionFeed({businessId:"shadow-business",now:now+5+30*60_000+1}).status).toBe("stale");
    const live=await fetch(instance.origin+"/live");
    expect(live.status).toBe(200);
    expect(await live.text()).toContain('id="opportunity-decision-list"');
    expect((await fetch(instance.origin+"/finance/live")).status).toBe(200);

    instance.server.closeAllConnections();
    await new Promise<void>(resolve=>instance.server.close(()=>resolve()));
    instance=await start();
    const restarted=await read(instance.origin);
    const repeatedRead=await read(instance.origin);
    expect(restarted.body.items).toEqual(first.body.items);
    expect(repeatedRead.body).toEqual(restarted.body);
    expect(repeatedRead.body.checkedAt).toBe(restarted.body.checkedAt);
  }finally{
    instance.server.closeAllConnections();
    await new Promise<void>(resolve=>instance.server.close(()=>resolve()));
  }
});
