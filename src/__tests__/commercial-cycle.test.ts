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
import {importPublicRequest,requestsSource} from "../commerce/discovery-source-requests.js";
import {catalogueRevision,selectServices} from "../commerce/service-mandate.js";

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

it("keeps public request adapter remaining count aligned with fresh approved read inventory",async()=>{
  const now=await setup();
  vi.setSystemTime(new Date(now));
  operationStore(true,db=>db.exec(`CREATE TABLE customer_finders(businessId TEXT PRIMARY KEY,id TEXT,managerId TEXT,generation INTEGER,paused INTEGER);
    INSERT INTO customer_finders VALUES('request-inventory-test','finder','manager',1,0);
    INSERT INTO customer_finders VALUES('request-inventory-stale','finder-stale','manager',1,0);`));
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  const businessId="request-inventory-test";
  const make=(window:string,observedAt:number,owner=businessId)=>importPublicRequest({businessId:owner,serviceId:"csv-cleanup",
    url:`https://buyer.example/requests/${window.toLowerCase()}`,organizationUrl:"https://buyer.example",
    window,observedAt,deadline:new Date(now+40*86_400_000).toISOString(),
    text:"Looking for help to clean our CSV file.",permission:"Public source permits research only",
    status:"open",confirmed:true},now);
  make("FRESH-1",now-1);
  let scope=requestsSource.inventory(businessId,now)!;
  const read=()=>requestsSource.read({businessId,scope,cursor:null,requestId:"inventory-test",
    signal:new AbortController().signal});
  expect((await read()).prospects).toHaveLength(1);
  expect(requestsSource.remaining?.(businessId,null,now)).toBe(1);

  selectServices([],1,catalogueRevision,true);
  scope=requestsSource.inventory(businessId,now)!;
  expect((await read()).prospects).toHaveLength(0);
  expect(requestsSource.remaining?.(businessId,null,now)).toBe(0);

  selectServices(["csv-cleanup"],2,catalogueRevision,true);
  scope=requestsSource.inventory(businessId,now)!;
  const withdrawnAt=now+1_000;
  vi.setSystemTime(new Date(withdrawnAt));
  importPublicRequest({businessId,serviceId:"csv-cleanup",url:"https://buyer.example/requests/fresh-1",
    organizationUrl:"https://buyer.example",window:"FRESH-1",observedAt:withdrawnAt-1,
    deadline:new Date(withdrawnAt+40*86_400_000).toISOString(),text:"Looking for help to clean our CSV file.",
    permission:"Public source permits research only",status:"withdrawn",confirmed:true},withdrawnAt);
  scope=requestsSource.inventory(businessId,withdrawnAt)!;
  expect((await read()).prospects).toHaveLength(0);
  expect(requestsSource.remaining?.(businessId,null,withdrawnAt)).toBe(0);

  vi.setSystemTime(new Date(now));
  make("STALE-2",now-500,"request-inventory-stale");
  const staleAt=now-500+30*86_400_000+1;
  vi.setSystemTime(new Date(staleAt));
  const staleScope=requestsSource.inventory("request-inventory-stale",staleAt)!;
  expect((await requestsSource.read({businessId:"request-inventory-stale",scope:staleScope,cursor:null,requestId:"inventory-stale-test",
    signal:new AbortController().signal})).prospects).toHaveLength(0);
  expect(requestsSource.remaining?.("request-inventory-stale",null,staleAt)).toBe(0);
});
