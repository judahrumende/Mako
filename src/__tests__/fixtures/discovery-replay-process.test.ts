import {expect,it,vi} from "vitest";
import {operationStore} from "../../commerce/commercial-store.js";
import {runDiscoverySchedules,discoveryScheduleStatus,type DiscoverySource} from "../../commerce/discovery-scheduler.js";
import {buyerCounts} from "../../commerce/portfolio-buyers.js";
import {managerProspectHistory,handoffProspects} from "../../commerce/customer-finder.js";

vi.mock("../../commerce/commercial-launch-clock.js",async original=>({...await original<typeof import("../../commerce/commercial-launch-clock.js")>(),startCommercialClockIfReady:()=>{}}));
vi.mock("../../commerce/growth-service.js",async original=>({...await original<typeof import("../../commerce/growth-service.js")>(),growthWorkerActive:()=>true}));
vi.mock("../../commerce/commercial-mandate.js",async original=>({...await original<typeof import("../../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true}));

const phase=process.env.DISCOVERY_REPLAY_PHASE;
const businessId=process.env.DISCOVERY_REPLAY_BUSINESS!;
const managerId=process.env.DISCOVERY_REPLAY_MANAGER!;
const sourceId=process.env.DISCOVERY_REPLAY_SOURCE!;
const now=Number(process.env.DISCOVERY_REPLAY_NOW);
const observedAt=Number(process.env.DISCOVERY_REPLAY_OBSERVED_AT);

const source:DiscoverySource={
  id:sourceId,kind:"requests",candidates:()=>[businessId],
  inventory:()=>({key:"restart-approved",permission:"Fixture public request",dailyPages:2,
    dailyCostCents:phase?.startsWith("paid-")?2:0,pageCostCents:phase?.startsWith("paid-")?2:0,intervalMs:1000}),
  async read(input){
    if(phase==="paid-save"){
      operationStore(true,db=>{
        db.exec(`CREATE TABLE IF NOT EXISTS discovery_replay_test_reads(
          sourceId TEXT PRIMARY KEY,requestId TEXT NOT NULL,observedAt INTEGER NOT NULL,reads INTEGER NOT NULL)`);
        db.prepare(`INSERT INTO discovery_replay_test_reads VALUES(?,?,?,1)
          ON CONFLICT(sourceId) DO UPDATE SET requestId=excluded.requestId,observedAt=excluded.observedAt,reads=discovery_replay_test_reads.reads+1`)
          .run(sourceId,input.requestId,observedAt);
      });
      throw Error("Fixture process stopped after paid dispatch.");
    }
    if(phase!=="save" && phase!=="ack-loss")throw Error("Restart must deliver the persisted page without rereading its source.");
    operationStore(true,db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS discovery_replay_test_reads(
        sourceId TEXT PRIMARY KEY,requestId TEXT NOT NULL,observedAt INTEGER NOT NULL,reads INTEGER NOT NULL)`);
      db.prepare(`INSERT INTO discovery_replay_test_reads VALUES(?,?,?,1)
        ON CONFLICT(sourceId) DO UPDATE SET requestId=excluded.requestId,observedAt=excluded.observedAt,reads=discovery_replay_test_reads.reads+1`)
        .run(sourceId,input.requestId,observedAt);
      if(phase==="ack-loss")db.exec(`CREATE TRIGGER lose_process_ack BEFORE UPDATE OF cursor ON discovery_jobs
        WHEN OLD.state='received' BEGIN SELECT RAISE(ABORT,'process ended before cursor acknowledgement'); END;`);
    });
    return {nextCursor:"after-page",costCents:0,prospects:[{
      identity:"restart-buyer",source:"https://buyer.example/request/one",observedAt,
      fit:"CSV cleanup matches",need:"Please quote a CSV cleanup",contact:"unknown",
      sourceKind:"request",offerId:"csv-cleanup",intentKey:"occasion-one",fitEvidence:"supported"
    }]};
  },
  async reconcile(input){
    if(phase!=="paid-restart")throw Error("Paid reconciliation is available only after restart.");
    operationStore(true,db=>{
      db.exec(`CREATE TABLE IF NOT EXISTS discovery_replay_test_reconciliations(
        sourceId TEXT PRIMARY KEY,requestId TEXT NOT NULL,reads INTEGER NOT NULL)`);
      db.prepare(`INSERT INTO discovery_replay_test_reconciliations VALUES(?,?,1)
        ON CONFLICT(sourceId) DO UPDATE SET requestId=excluded.requestId,reads=discovery_replay_test_reconciliations.reads+1`)
        .run(sourceId,input.requestId);
    });
    return {nextCursor:"paid-after-page",costCents:2,prospects:[{
      identity:"restart-paid-buyer",source:"https://buyer.example/paid-request",observedAt,
      fit:"CSV cleanup matches",need:"Please quote a paid CSV cleanup",contact:"unknown",
      sourceKind:"request",offerId:"csv-cleanup",intentKey:"paid-occasion-one",fitEvidence:"supported"
    }]};
  }
};

it.skipIf(!phase || phase.startsWith("paid-"))("saves in one process and replays in a new process",async()=>{
  if(phase==="save" || phase==="ack-loss"){
    const finder=await import("../../commerce/customer-finder.js");
    if(phase==="save")vi.spyOn(finder,"handoffProspects").mockImplementation(()=>{throw Error("Simulated process loss at handoff.");});
    await runDiscoverySchedules(now,[source]);
    const job=operationStore(false,db=>db.prepare<[string,string],{state:string;requestId:string|null;cursor:string|null;page:string|null}>(
      "SELECT state,requestId,cursor,page FROM discovery_jobs WHERE businessId=? AND sourceId=?"
    ).get(businessId,sourceId));
    expect(job).toMatchObject({state:"received",cursor:null});
    expect(job?.requestId).toBeTruthy();
    const saved=JSON.parse(job!.page!);
    expect(saved).toMatchObject({nextCursor:"after-page",prospects:[expect.objectContaining({observedAt})]});
    expect(operationStore(false,db=>db.prepare<[string],{requestId:string;observedAt:number;reads:number}>(
      "SELECT requestId,observedAt,reads FROM discovery_replay_test_reads WHERE sourceId=?"
    ).get(sourceId))).toEqual({requestId:job!.requestId,observedAt,reads:1});
    return;
  }

  expect(phase).toBe("restart");
  const requestId=process.env.DISCOVERY_REPLAY_REQUEST_ID!;
  const saved=operationStore(false,db=>({
    job:db.prepare<[string,string],{state:string;requestId:string|null;cursor:string|null;page:string|null}>(
      "SELECT state,requestId,cursor,page FROM discovery_jobs WHERE businessId=? AND sourceId=?"
    ).get(businessId,sourceId),
    attempt:db.prepare<[string],{id:string;state:string;cursor:string|null}>(
      "SELECT id,state,cursor FROM discovery_attempts WHERE id=?"
    ).get(requestId)
  }));
  expect(saved.job).toMatchObject({state:"received",requestId,cursor:null});
  expect(JSON.parse(saved.job!.page!)).toMatchObject({prospects:[expect.objectContaining({observedAt})]});
  expect(saved.attempt).toMatchObject({id:requestId,state:"received",cursor:null});

  await runDiscoverySchedules(now+2000,[source]);
  expect(managerProspectHistory(businessId,managerId)).toMatchObject([
    {identity:"restart-buyer",source:"https://buyer.example/request/one",observedAt,need:"Please quote a CSV cleanup"}
  ]);
  expect(discoveryScheduleStatus(businessId,managerId,now+2000,[source]).sources[0])
    .toMatchObject({cursor:"after-page",completedPages:1});
  expect(operationStore(false,db=>db.prepare<[string],{state:string;cursor:string|null;resultCursor:string|null;observations:number}>(
    "SELECT state,cursor,resultCursor,observations FROM discovery_attempts WHERE id=?"
  ).get(requestId))).toEqual({state:"complete",cursor:null,resultCursor:"after-page",observations:1});
  expect(operationStore(false,db=>db.prepare<[string],{reads:number}>(
    "SELECT reads FROM discovery_replay_test_reads WHERE sourceId=?"
  ).get(sourceId)?.reads)).toBe(1);
  expect(buyerCounts(businessId)).toEqual({firstSeen:1,renewed:0});
});

it.skipIf(phase!=="paid-save" && phase!=="paid-restart")("reconciles an uncertain paid request in a fresh process",async()=>{
  if(phase==="paid-save"){
    await runDiscoverySchedules(now,[source]);
    const job=operationStore(false,db=>db.prepare<[string,string],{state:string;requestId:string|null;cursor:string|null}>(
      "SELECT state,requestId,cursor FROM discovery_jobs WHERE businessId=? AND sourceId=?"
    ).get(businessId,sourceId));
    expect(job).toMatchObject({state:"review",cursor:null,requestId:expect.any(String)});
    expect(operationStore(false,db=>db.prepare<[string],{requestId:string;observedAt:number;reads:number}>(
      "SELECT requestId,observedAt,reads FROM discovery_replay_test_reads WHERE sourceId=?"
    ).get(sourceId))).toEqual({requestId:job!.requestId,observedAt,reads:1});
    expect(operationStore(false,db=>db.prepare<[string],{state:string;reserved:number;cost:number|null;cursor:string|null}>(
      "SELECT state,reserved,cost,cursor FROM discovery_attempts WHERE id=?"
    ).get(job!.requestId!))).toEqual({state:"uncertain",reserved:2,cost:null,cursor:null});
    return;
  }

  expect(phase).toBe("paid-restart");
  const requestId=process.env.DISCOVERY_REPLAY_REQUEST_ID!;
  await runDiscoverySchedules(now+30000,[source]);
  expect(operationStore(false,db=>db.prepare<[string],{requestId:string;reads:number}>(
    "SELECT requestId,reads FROM discovery_replay_test_reconciliations WHERE sourceId=?"
  ).get(sourceId))).toEqual({requestId,reads:1});
  expect(operationStore(false,db=>db.prepare<[string],{reads:number}>(
    "SELECT reads FROM discovery_replay_test_reads WHERE sourceId=?"
  ).get(sourceId))).toEqual({reads:1});
  expect(managerProspectHistory(businessId,managerId)).toMatchObject([{
    identity:"restart-paid-buyer",source:"https://buyer.example/paid-request",observedAt,
    need:"Please quote a paid CSV cleanup"
  }]);
  expect(discoveryScheduleStatus(businessId,managerId,now+30000,[source]).sources[0])
    .toMatchObject({cursor:"paid-after-page",pagesToday:1,costTodayCents:2,completedPages:1});
  expect(operationStore(false,db=>db.prepare<[string],{id:string;state:string;reserved:number;cost:number;cursor:string|null;resultCursor:string|null}>(
    "SELECT id,state,reserved,cost,cursor,resultCursor FROM discovery_attempts WHERE id=?"
  ).get(requestId))).toEqual({id:requestId,state:"complete",reserved:2,cost:2,cursor:null,resultCursor:"paid-after-page"});
  expect(buyerCounts(businessId)).toEqual({firstSeen:1,renewed:0});
});
