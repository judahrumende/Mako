import {afterEach,expect,it} from "vitest";
import Database from "better-sqlite3";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {operationStore} from "../commerce/commercial-store.js";
import {markVentureAdmitted} from "../commerce/ventures.js";
import {beginVentureAutonomyAttempt,predeclareVentureAutonomyCohort,
  beginCurrentVentureAutonomyAttempt,readVentureAutonomyCohort,readVentureAutonomyCohorts,
  resolveCurrentVentureAutonomyAttempt,resolveVentureAutonomyAttempt} from "../commerce/autonomy-cohorts.js";

let dir="";
let db:Database.Database|undefined;
const start=1_800_000_000_000;
const seed={businessId:"business-a",generation:4,task:"private-validation-draft",
  route:"commercial-cycle:venture-work",authorityRevision:12,capabilityVersion:"capability-sha256",
  eligibilityRuleVersion:"venture-admission-v1",startsAt:start};

function setup(){
  dir=mkdtempSync(join(tmpdir(),"mako-autonomy-cohort-"));
  db=new Database(join(dir,"operation.db"));
  db.exec("CREATE TABLE venture_assignments(jobId TEXT PRIMARY KEY,business TEXT NOT NULL,revision INTEGER,admitted INTEGER NOT NULL DEFAULT 0)");
  db.prepare("INSERT INTO venture_assignments(jobId,business,revision,admitted) VALUES(?,?,?,0)")
    .run("job-a",seed.businessId,seed.authorityRevision);
  return db;
}
afterEach(()=>{db?.close();db=undefined;if(dir)rmSync(dir,{recursive:true,force:true});dir="";});

it("counts an attempt rejected before dispatch in the frozen denominator",()=>{
  const store=setup();
  const cohort=predeclareVentureAutonomyCohort(store,seed);
  beginVentureAutonomyAttempt(store,{cohortId:cohort.id,attemptId:"job-a:attempt-1",jobId:"job-a",at:start+1});
  resolveVentureAutonomyAttempt(store,{attemptId:"job-a:attempt-1",outcome:"rejected-before-dispatch",
    at:start+2,reason:"provider capability unavailable"});
  expect(readVentureAutonomyCohort(store,cohort.id)).toMatchObject({
    denominator:1,denominatorComplete:false,
    attempts:[{attemptId:"job-a:attempt-1",outcome:"rejected-before-dispatch"}],coverage:"incomplete"});
});

it("does not allow the frozen eligibility rule or identity to be revised",()=>{
  const store=setup();
  store.exec("CREATE TABLE autonomy_cohorts(id TEXT PRIMARY KEY,legacyPayload TEXT)");
  const cohort=predeclareVentureAutonomyCohort(store,seed);
  expect(predeclareVentureAutonomyCohort(store,{...seed,startsAt:start+100}).id).toBe(cohort.id);
  expect(()=>store.prepare("UPDATE venture_autonomy_cohorts SET eligibilityRuleVersion=? WHERE id=?")
    .run("venture-admission-v2",cohort.id)).toThrow(/immutable/i);
  beginVentureAutonomyAttempt(store,{cohortId:cohort.id,attemptId:"job-a:attempt-1",jobId:"job-a",at:start+1});
  expect(()=>store.prepare("UPDATE venture_autonomy_attempts SET jobId=? WHERE attemptId=?")
    .run("replacement-job", "job-a:attempt-1")).toThrow(/immutable/i);
  const next=predeclareVentureAutonomyCohort(store,{...seed,eligibilityRuleVersion:"venture-admission-v2",startsAt:start+1});
  expect(next.id).not.toBe(cohort.id);
  expect(readVentureAutonomyCohort(store,cohort.id)?.eligibilityRuleVersion).toBe("venture-admission-v1");
});

it("reports a missing cohort schema as incomplete without creating tables",()=>{
  dir=mkdtempSync(join(tmpdir(),"mako-autonomy-cohort-empty-"));
  db=new Database(join(dir,"empty.db"));
  expect(readVentureAutonomyCohorts(db)).toMatchObject({availability:"incomplete",cohorts:[]});
  expect(db.prepare("SELECT count(*) FROM sqlite_schema WHERE type='table'").pluck().get()).toBe(0);
});

it("records durable admission with a matching append-only outcome",()=>{
  const store=setup();
  const cohort=predeclareVentureAutonomyCohort(store,seed);
  beginVentureAutonomyAttempt(store,{cohortId:cohort.id,attemptId:"job-a:attempt-1",jobId:"job-a",at:start+1});
  expect(()=>resolveVentureAutonomyAttempt(store,{attemptId:"job-a:attempt-1",outcome:"admitted",at:start+2,reason:null}))
    .toThrow(/admission owner/i);
  store.prepare("UPDATE venture_assignments SET admitted=1 WHERE jobId=?").run("job-a");
  resolveVentureAutonomyAttempt(store,{attemptId:"job-a:attempt-1",outcome:"admitted",at:start+2,reason:null});
  resolveVentureAutonomyAttempt(store,{attemptId:"job-a:attempt-1",outcome:"admitted",at:start+2,reason:null});
  expect(store.prepare("SELECT admitted FROM venture_assignments WHERE jobId='job-a'").pluck().get()).toBe(1);
  expect(readVentureAutonomyCohort(store,cohort.id)?.attempts).toMatchObject([
    {attemptId:"job-a:attempt-1",outcome:"admitted"}]);
});

it("marks coverage incomplete when the venture admission source is unavailable",()=>{
  const store=setup();
  const cohort=predeclareVentureAutonomyCohort(store,seed);
  beginVentureAutonomyAttempt(store,{cohortId:cohort.id,attemptId:"job-a:attempt-1",jobId:"job-a",at:start+1});
  store.exec("DROP TABLE venture_assignments");
  expect(readVentureAutonomyCohort(store,cohort.id)).toMatchObject({denominator:1,coverage:"incomplete"});
});

it("does not dispatch again when a fixed-time replay already has a terminal rejection",()=>{
  const prior=process.env.ARCHIPELAGO_HOME;
  dir=mkdtempSync(join(tmpdir(),"mako-autonomy-replay-"));
  process.env.ARCHIPELAGO_HOME=dir;
  try{
    operationStore(true,store=>{
      store.exec("CREATE TABLE venture_assignments(jobId TEXT PRIMARY KEY,business TEXT NOT NULL,revision INTEGER,admitted INTEGER NOT NULL DEFAULT 0)");
      store.prepare("INSERT INTO venture_assignments(jobId,business,revision,admitted) VALUES(?,?,?,0)")
        .run("job-a",seed.businessId,seed.authorityRevision);
    });
    const input={businessId:seed.businessId,generation:seed.generation,jobId:"job-a",
      authorityRevision:seed.authorityRevision,capabilityVersion:seed.capabilityVersion,at:start+1};
    const first=beginCurrentVentureAutonomyAttempt(input);
    resolveCurrentVentureAutonomyAttempt({attemptId:first.attemptId,outcome:"rejected-before-dispatch",
      at:start+2,reason:"fixture rejection"});
    expect(beginCurrentVentureAutonomyAttempt(input)).toMatchObject({alreadyResolved:true,attemptId:first.attemptId});
    const revised=beginCurrentVentureAutonomyAttempt({...input,authorityRevision:input.authorityRevision+1,
      capabilityVersion:"new-capability"});
    expect(revised).not.toMatchObject({alreadyResolved:true});
    expect(revised.attemptId).not.toBe(first.attemptId);
  }finally{
    if(prior===undefined)delete process.env.ARCHIPELAGO_HOME;else process.env.ARCHIPELAGO_HOME=prior;
  }
});

it("keeps a stale assignment revision explicitly rejected and incomplete",()=>{
  const prior=process.env.ARCHIPELAGO_HOME;
  dir=mkdtempSync(join(tmpdir(),"mako-autonomy-stale-revision-"));
  process.env.ARCHIPELAGO_HOME=dir;
  try{
    operationStore(true,store=>{
      store.exec("CREATE TABLE venture_assignments(jobId TEXT PRIMARY KEY,business TEXT NOT NULL,revision INTEGER,admitted INTEGER NOT NULL DEFAULT 0)");
      store.prepare("INSERT INTO venture_assignments(jobId,business,revision,admitted) VALUES(?,?,?,0)")
        .run("job-a",seed.businessId,seed.authorityRevision-1);
    });
    const input={businessId:seed.businessId,generation:seed.generation,jobId:"job-a",
      authorityRevision:seed.authorityRevision,capabilityVersion:seed.capabilityVersion,at:start+1};
    const attempt=beginCurrentVentureAutonomyAttempt(input);
    expect(attempt).toMatchObject({sourceRevisionMismatch:true});
    resolveCurrentVentureAutonomyAttempt({attemptId:attempt.attemptId,outcome:"rejected-before-dispatch",
      at:start+2,reason:"stale authority revision"});
    const read=operationStore(false,store=>readVentureAutonomyCohorts(store));
    expect(read).toMatchObject({availability:"incomplete",cohorts:[{denominator:1,
      attempts:[{outcome:"rejected-before-dispatch"}]}]});
  }finally{
    if(prior===undefined)delete process.env.ARCHIPELAGO_HOME;else process.env.ARCHIPELAGO_HOME=prior;
  }
});

it("does not let an expired pending measurement prevent the domain admission marker",()=>{
  const prior=process.env.ARCHIPELAGO_HOME;
  dir=mkdtempSync(join(tmpdir(),"mako-autonomy-expired-attempt-"));
  process.env.ARCHIPELAGO_HOME=dir;
  try{
    operationStore(true,store=>{
      store.exec("CREATE TABLE venture_assignments(jobId TEXT PRIMARY KEY,business TEXT NOT NULL,revision INTEGER,admitted INTEGER NOT NULL DEFAULT 0)");
      store.prepare("INSERT INTO venture_assignments(jobId,business,revision,admitted) VALUES(?,?,?,0)")
        .run("job-a",seed.businessId,seed.authorityRevision);
      const cohort=predeclareVentureAutonomyCohort(store,{...seed,startsAt:start});
      beginVentureAutonomyAttempt(store,{cohortId:cohort.id,attemptId:"job-a:attempt-expired",jobId:"job-a",at:start+1});
    });
    markVentureAdmitted("job-a",start+30*86_400_000);
    const rows=operationStore(false,store=>({
      source:store.prepare("SELECT admitted FROM venture_assignments WHERE jobId='job-a'").pluck().get(),
      evidence:readVentureAutonomyCohorts(store),
    }));
    expect(rows.source).toBe(1);
    expect(rows.evidence).toMatchObject({availability:"incomplete",cohorts:[{attempts:[{outcome:"pending"}]}]});
  }finally{
    if(prior===undefined)delete process.env.ARCHIPELAGO_HOME;else process.env.ARCHIPELAGO_HOME=prior;
  }
});
