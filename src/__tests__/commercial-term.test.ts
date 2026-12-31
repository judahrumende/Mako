import {it,expect,vi} from "vitest";
import {mkdtempSync,rmSync,mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import {commercialTermExpiresAt,commercialTermActive,commercialTermForActivation,commercialTermAllowsDeliveredOrder,
  commercialTermAuthorizesOrder,commercialMandate,operationStore} from "../commerce/commercial-mandate.js";

const DAY=24*60*60*1000;

it("uses an immutable 30-day fixed term and fails closed at expiry",()=>{
  const started=1_800_000_000_000;
  const expiresAt=commercialTermExpiresAt(started);
  expect(expiresAt).toBe(started+30*DAY);
  const term={launch:started,term_run_id:"00000000-0000-4000-8000-000000000011",term_version:1,term_started_at:started,expires_at:expiresAt};
  expect(commercialTermActive(term,started)).toBe(true);
  expect(commercialTermActive(term,expiresAt-1)).toBe(true);
  expect(commercialTermActive(term,expiresAt)).toBe(false);
  expect(commercialTermActive({...term,expires_at:null},started)).toBe(false);
  expect(commercialTermActive({...term,launch:started-90*DAY},started)).toBe(true);
  expect(commercialTermActive({...term,launch:started+1},started+DAY)).toBe(false);
  expect(commercialTermActive({...term,expires_at:expiresAt+1},started)).toBe(false);
});

it("keeps the same paused run on resume and requires a new run after expiry",()=>{
  const started=1_800_000_000_000;
  const first=commercialTermForActivation(undefined,started,"00000000-0000-4000-8000-000000000012");
  const resumed=commercialTermForActivation({...first,enabled:0,revision:2,binding:"x",lastCheck:null,report:null},started+DAY,"00000000-0000-4000-8000-000000000013");
  expect(resumed).toEqual(first);
  const afterExpiry=commercialTermForActivation({...first,enabled:0,revision:4,binding:"x",lastCheck:null,report:null},first.expires_at,"00000000-0000-4000-8000-000000000014");
  expect(afterExpiry).toEqual({launch:started,term_run_id:"00000000-0000-4000-8000-000000000014",term_version:1,
    term_started_at:first.expires_at,expires_at:first.expires_at+30*DAY});
});

it("allows only a transmitted order bound to the exact expired run to continue",()=>{
  const startedAt=1_800_000_000_000,expiresAt=commercialTermExpiresAt(startedAt);
  const order={commercialRunId:"00000000-0000-4000-8000-000000000004",commercialTermVersion:1,
    commercialTermStartedAt:startedAt,commercialTermExpiresAt:expiresAt,issuedAt:startedAt+1000,
    transmittedAt:expiresAt-1};
  expect(commercialTermAllowsDeliveredOrder(order,expiresAt+1)).toBe(true);
  expect(commercialTermAllowsDeliveredOrder({...order,transmittedAt:expiresAt},expiresAt+1)).toBe(false);
  expect(commercialTermAllowsDeliveredOrder(order,expiresAt-2)).toBe(false);
  expect(commercialTermActive({launch:startedAt,term_run_id:order.commercialRunId,term_version:1,
    term_started_at:startedAt,expires_at:expiresAt},startedAt-1)).toBe(false);
  expect(commercialTermAllowsDeliveredOrder({...order,commercialRunId:null},expiresAt+1)).toBe(false);
  expect(commercialTermAllowsDeliveredOrder({...order,transmittedAt:null},expiresAt+1)).toBe(false);
  expect(commercialTermActive({launch:Number.MAX_SAFE_INTEGER,term_run_id:order.commercialRunId,
    term_version:1,term_started_at:Number.MAX_SAFE_INTEGER,expires_at:Number.MAX_SAFE_INTEGER},Number.MAX_SAFE_INTEGER)).toBe(false);
  const nearIntegerLimit=Number.MAX_SAFE_INTEGER-30*DAY;
  expect(commercialTermAllowsDeliveredOrder({...order,commercialTermStartedAt:nearIntegerLimit,
    commercialTermExpiresAt:nearIntegerLimit+30*DAY,issuedAt:nearIntegerLimit+29*DAY,
    transmittedAt:nearIntegerLimit+29*DAY},nearIntegerLimit+29*DAY+1)).toBe(false);
});

it("does not authorize a persisted order whose issue time is in the future",()=>{
  const startedAt=1_800_000_000_000,now=startedAt+1000;
  const mandate={launch:startedAt,enabled:1,revision:1,binding:"fixture",lastCheck:null,report:null,
    term_run_id:"00000000-0000-4000-8000-000000000031",term_version:1,term_started_at:startedAt,
    expires_at:commercialTermExpiresAt(startedAt)};
  const order={commercialRunId:mandate.term_run_id,commercialTermVersion:1,commercialTermStartedAt:startedAt,
    commercialTermExpiresAt:mandate.expires_at,issuedAt:now+1};
  expect(commercialTermAuthorizesOrder(mandate,order,now)).toBe(false);
  expect(commercialTermAuthorizesOrder(mandate,{...order,issuedAt:now},now)).toBe(true);
});

it("migrates a legacy enabled row without granting it a fixed-term run",()=>{
  const home=mkdtempSync(join(tmpdir(),"commercial-term-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    mkdirSync(home,{recursive:true});
    const db=new Database(join(home,"commercial-operation.db"));
    db.exec("CREATE TABLE operation(id INTEGER PRIMARY KEY CHECK(id=1),launch INTEGER NOT NULL,enabled INTEGER NOT NULL,revision INTEGER NOT NULL,binding TEXT NOT NULL,lastCheck INTEGER,report TEXT); CREATE TABLE decisions(revision INTEGER PRIMARY KEY,at INTEGER,enabled INTEGER,binding TEXT); INSERT INTO operation VALUES(1,1000,1,4,'legacy',NULL,NULL);");
    db.close();
    operationStore(true,store=>expect(store.pragma("table_info(operation)").some((column:{name:string})=>column.name==="expires_at")).toBe(true));
    const legacy=commercialMandate()!;
    expect(legacy.enabled).toBe(1);
    expect(commercialTermActive(legacy,1000)).toBe(false);
  }finally{
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
