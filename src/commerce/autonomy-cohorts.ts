import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {operationStore} from "./commercial-store.js";

const period=30*86_400_000;
const text=(value:unknown,max=240):value is string=>typeof value==="string"&&value.trim().length>0&&value.length<=max;
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const has=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);

export type VentureAutonomyCohortSeed={businessId:string;generation:number;task:string;route:string;
  authorityRevision:number;capabilityVersion:string;eligibilityRuleVersion:string;startsAt:number};
export type VentureAutonomyCohort=VentureAutonomyCohortSeed&{id:string;endsAt:number;predeclaredAt:number};
export type VentureAutonomyAttempt={attemptId:string;jobId:string;cohortId:string;at:number;
  outcome:"pending"|"rejected-before-dispatch"|"admitted"|"uncertain";reason:string|null};
export type VentureAutonomyRead=VentureAutonomyCohort&{denominator:number;attempts:VentureAutonomyAttempt[];
  denominatorComplete:boolean;coverage:"complete"|"incomplete";coverageReasons:string[]};
export type VentureAutonomyStoreRead={availability:"available"|"incomplete";cohorts:VentureAutonomyRead[];reasons:string[]};

/** Install the additive, versioned owner-store migration. Call only on an existing write path. */
export function ensureVentureAutonomySchema(db:Database.Database){
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE IF NOT EXISTS venture_autonomy_schema(version INTEGER PRIMARY KEY CHECK(version=1));
    INSERT OR IGNORE INTO venture_autonomy_schema(version) VALUES(1);
    CREATE TABLE IF NOT EXISTS venture_autonomy_cohorts(
      id TEXT PRIMARY KEY,businessId TEXT NOT NULL,generation INTEGER NOT NULL,task TEXT NOT NULL,route TEXT NOT NULL,
      authorityRevision INTEGER NOT NULL,capabilityVersion TEXT NOT NULL,eligibilityRuleVersion TEXT NOT NULL,
      startsAt INTEGER NOT NULL,endsAt INTEGER NOT NULL,predeclaredAt INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS venture_autonomy_cohort_scope ON venture_autonomy_cohorts
      (businessId,generation,task,route,authorityRevision,capabilityVersion,eligibilityRuleVersion,startsAt,endsAt);
    CREATE TABLE IF NOT EXISTS venture_autonomy_attempts(
      attemptId TEXT PRIMARY KEY,cohortId TEXT NOT NULL REFERENCES venture_autonomy_cohorts(id),jobId TEXT NOT NULL,
      at INTEGER NOT NULL,source TEXT NOT NULL,sourceId TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS venture_autonomy_attempt_cohort ON venture_autonomy_attempts(cohortId,at,attemptId);
    CREATE TABLE IF NOT EXISTS venture_autonomy_attempt_events(
      eventId TEXT PRIMARY KEY,attemptId TEXT NOT NULL REFERENCES venture_autonomy_attempts(attemptId),
      outcome TEXT NOT NULL CHECK(outcome IN ('rejected-before-dispatch','admitted','uncertain')),
      at INTEGER NOT NULL,reason TEXT);
    CREATE INDEX IF NOT EXISTS venture_autonomy_attempt_event_attempt ON venture_autonomy_attempt_events(at,attemptId);
    CREATE TRIGGER IF NOT EXISTS venture_autonomy_cohorts_no_update BEFORE UPDATE ON venture_autonomy_cohorts
      BEGIN SELECT RAISE(ABORT,'Autonomy cohort definitions are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS venture_autonomy_cohorts_no_delete BEFORE DELETE ON venture_autonomy_cohorts
      BEGIN SELECT RAISE(ABORT,'Autonomy cohort definitions are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS venture_autonomy_attempts_no_update BEFORE UPDATE ON venture_autonomy_attempts
      BEGIN SELECT RAISE(ABORT,'Autonomy attempts are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS venture_autonomy_attempts_no_delete BEFORE DELETE ON venture_autonomy_attempts
      BEGIN SELECT RAISE(ABORT,'Autonomy attempts are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS venture_autonomy_attempt_events_no_update BEFORE UPDATE ON venture_autonomy_attempt_events
      BEGIN SELECT RAISE(ABORT,'Autonomy evidence is append only'); END;
    CREATE TRIGGER IF NOT EXISTS venture_autonomy_attempt_events_no_delete BEFORE DELETE ON venture_autonomy_attempt_events
      BEGIN SELECT RAISE(ABORT,'Autonomy evidence is append only'); END;`);
  const versions=db.prepare<[],{version:number}>("SELECT version FROM venture_autonomy_schema ORDER BY version").all();
  if(versions.length!==1||versions[0]?.version!==1)throw Error("Autonomy cohort schema version requires review.");
}

function validate(seed:VentureAutonomyCohortSeed){
  if(!seed||!text(seed.businessId)||!Number.isSafeInteger(seed.generation)||seed.generation<1||
    !text(seed.task,120)||!text(seed.route,200)||!Number.isSafeInteger(seed.authorityRevision)||seed.authorityRevision<0||
    !text(seed.capabilityVersion,256)||!text(seed.eligibilityRuleVersion,120)||
    !Number.isSafeInteger(seed.startsAt)||seed.startsAt<=0||!Number.isSafeInteger(seed.startsAt+period))
    throw Error("Invalid frozen Autonomy cohort definition.");
}

export function predeclareVentureAutonomyCohort(db:Database.Database,seed:VentureAutonomyCohortSeed):VentureAutonomyCohort{
  validate(seed);ensureVentureAutonomySchema(db);
  return db.transaction(()=>{
    const endsAt=seed.startsAt+period;
  const overlap=db.prepare<[string,number,string,string,number,string,string,number,number],VentureAutonomyCohort>(`SELECT id,
    businessId,generation,task,route,authorityRevision,capabilityVersion,eligibilityRuleVersion,startsAt,endsAt,predeclaredAt
    FROM venture_autonomy_cohorts WHERE businessId=? AND generation=? AND task=? AND route=? AND authorityRevision=?
      AND capabilityVersion=? AND eligibilityRuleVersion=? AND startsAt<? AND endsAt>? ORDER BY startsAt DESC LIMIT 1`)
    .get(seed.businessId,seed.generation,seed.task,seed.route,seed.authorityRevision,seed.capabilityVersion,
      seed.eligibilityRuleVersion,endsAt,seed.startsAt);
    if(overlap){
      if(overlap.startsAt<=seed.startsAt)return overlap;
      throw Error("Autonomy cohort clock moved backwards.");
    }
    const id="autonomy-"+digest(["mako-autonomy-v1",seed.businessId,seed.generation,seed.task,seed.route,
      seed.authorityRevision,seed.capabilityVersion,seed.eligibilityRuleVersion,seed.startsAt]).slice(0,32);
    db.prepare(`INSERT OR IGNORE INTO venture_autonomy_cohorts(id,businessId,generation,task,route,authorityRevision,
      capabilityVersion,eligibilityRuleVersion,startsAt,endsAt,predeclaredAt) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,seed.businessId,seed.generation,seed.task,seed.route,seed.authorityRevision,seed.capabilityVersion,
        seed.eligibilityRuleVersion,seed.startsAt,endsAt,seed.startsAt);
    const row=db.prepare<[string],VentureAutonomyCohort>(`SELECT id,businessId,generation,task,route,authorityRevision,
      capabilityVersion,eligibilityRuleVersion,startsAt,endsAt,predeclaredAt FROM venture_autonomy_cohorts WHERE id=?`).get(id);
    if(!row||row.id!==id||row.businessId!==seed.businessId||row.generation!==seed.generation||row.task!==seed.task||
      row.route!==seed.route||row.authorityRevision!==seed.authorityRevision||row.capabilityVersion!==seed.capabilityVersion||
      row.eligibilityRuleVersion!==seed.eligibilityRuleVersion||row.startsAt!==seed.startsAt||row.endsAt!==endsAt||
      row.predeclaredAt!==seed.startsAt)
      throw Error("Conflicting frozen Autonomy cohort identity.");
    return row;
  }).immediate();
}

export function beginVentureAutonomyAttempt(db:Database.Database,input:{cohortId:string;attemptId:string;jobId:string;at:number}){
  if(!text(input.cohortId)||!text(input.attemptId,320)||!text(input.jobId,240)||!Number.isSafeInteger(input.at)||input.at<=0)
    throw Error("Invalid Autonomy attempt.");
  ensureVentureAutonomySchema(db);
  const cohort=db.prepare<[string],VentureAutonomyCohort>(`SELECT id,businessId,generation,task,route,authorityRevision,
    capabilityVersion,eligibilityRuleVersion,startsAt,endsAt,predeclaredAt FROM venture_autonomy_cohorts WHERE id=?`).get(input.cohortId);
  if(!cohort||input.at<cohort.startsAt||input.at>=cohort.endsAt)throw Error("Autonomy attempt is outside its frozen cohort.");
  if(!has(db,"venture_assignments"))throw Error("Venture admission source is unavailable.");
  const source=db.prepare<[string],{business:string;revision:number|null}>(
    "SELECT business,revision FROM venture_assignments WHERE jobId=?").get(input.jobId);
  if(!source||source.business!==cohort.businessId)
    throw Error("Venture assignment does not match the frozen cohort.");
  const existing=db.prepare<[string],VentureAutonomyAttempt>(`SELECT a.attemptId,a.jobId,a.cohortId,a.at,
    COALESCE((SELECT e.outcome FROM venture_autonomy_attempt_events e WHERE e.attemptId=a.attemptId ORDER BY e.at DESC,e.eventId DESC LIMIT 1),'pending') outcome,
    (SELECT e.reason FROM venture_autonomy_attempt_events e WHERE e.attemptId=a.attemptId ORDER BY e.at DESC,e.eventId DESC LIMIT 1) reason
    FROM venture_autonomy_attempts a WHERE a.attemptId=?`).get(input.attemptId);
  if(existing){
    if(existing.cohortId!==input.cohortId||existing.jobId!==input.jobId||existing.at!==input.at)
      throw Error("Conflicting Autonomy attempt identity.");
    return existing;
  }
  db.prepare("INSERT INTO venture_autonomy_attempts(attemptId,cohortId,jobId,at,source,sourceId) VALUES(?,?,?,?,?,?)")
    .run(input.attemptId,input.cohortId,input.jobId,input.at,"venture_assignments",input.jobId);
  return {...input,outcome:"pending" as const,reason:null};
}

export function resolveVentureAutonomyAttempt(db:Database.Database,input:{attemptId:string;
  outcome:"rejected-before-dispatch"|"admitted"|"uncertain";at:number;reason:string|null}){
  if(!text(input.attemptId,320)||!Number.isSafeInteger(input.at)||input.at<=0||
    input.reason!==null&&!text(input.reason,500))throw Error("Invalid Autonomy attempt outcome.");
  return db.transaction(()=>{
    ensureVentureAutonomySchema(db);
    const attempt=db.prepare<[string],{attemptId:string;cohortId:string;jobId:string;at:number}>(
      "SELECT attemptId,cohortId,jobId,at FROM venture_autonomy_attempts WHERE attemptId=?").get(input.attemptId);
    if(!attempt)throw Error("Unknown Autonomy attempt.");
    const bounds=db.prepare<[string],{endsAt:number}>("SELECT endsAt FROM venture_autonomy_cohorts WHERE id=?").get(attempt.cohortId);
    if(!bounds||input.at<attempt.at||input.at>=bounds.endsAt)throw Error("Autonomy outcome is outside the frozen cohort.");
    if(input.outcome==="admitted"){
      if(!has(db,"venture_assignments"))throw Error("Venture admission source is unavailable.");
      const source=db.prepare<[string],{admitted:number}>(
        "SELECT admitted FROM venture_assignments WHERE jobId=?").get(attempt.jobId);
      if(source?.admitted!==1)throw Error("Venture admission owner has not confirmed this Job.");
    }
    const eventId="outcome:"+attempt.attemptId+":"+input.outcome;
    const prior=db.prepare<[string],{attemptId:string;outcome:string;at:number;reason:string|null}>(
      "SELECT attemptId,outcome,at,reason FROM venture_autonomy_attempt_events WHERE eventId=?").get(eventId);
    if(prior){
      if(prior.attemptId!==attempt.attemptId||prior.outcome!==input.outcome||prior.at!==input.at||prior.reason!==input.reason)
        throw Error("Conflicting Autonomy outcome identity.");
      return;
    }
    const latest=db.prepare<[string],{outcome:string}>("SELECT outcome FROM venture_autonomy_attempt_events WHERE attemptId=? ORDER BY at DESC,eventId DESC LIMIT 1").get(attempt.attemptId);
    if(latest&&latest.outcome!==input.outcome)throw Error("Autonomy outcome cannot be revised.");
    db.prepare("INSERT INTO venture_autonomy_attempt_events(eventId,attemptId,outcome,at,reason) VALUES(?,?,?,?,?)")
      .run(eventId,attempt.attemptId,input.outcome,input.at,input.reason);
  }).immediate();
}

export function readVentureAutonomyCohort(db:Database.Database,id:string):VentureAutonomyRead|undefined{
  if(!has(db,"venture_autonomy_schema")||!has(db,"venture_autonomy_cohorts")||
    !has(db,"venture_autonomy_attempts")||!has(db,"venture_autonomy_attempt_events"))return undefined;
  const cohort=db.prepare<[string],VentureAutonomyCohort>(`SELECT id,businessId,generation,task,route,authorityRevision,
    capabilityVersion,eligibilityRuleVersion,startsAt,endsAt,predeclaredAt FROM venture_autonomy_cohorts WHERE id=?`).get(id);
  if(!cohort)return undefined;
  const coverageReasons:string[]=[];
  const versions=db.prepare<[],{version:number}>("SELECT version FROM venture_autonomy_schema ORDER BY version").all();
  if(versions.length!==1||versions[0]?.version!==1)coverageReasons.push("Venture Autonomy schema version is unsupported.");
  // This slice records attempts at the venture dispatch boundary. It does not
  // yet enumerate every eligible and excluded candidate for the full period.
  coverageReasons.push("Eligible candidate and exclusion enumeration is not proven by this foundation slice.");
  if(!has(db,"venture_assignments"))coverageReasons.push("Venture assignment source is unavailable.");
  const attempts=db.prepare<[string],Omit<VentureAutonomyAttempt,"outcome"|"reason">>(
    "SELECT attemptId,jobId,cohortId,at FROM venture_autonomy_attempts WHERE cohortId=? ORDER BY at,attemptId").all(id);
  const result:VentureAutonomyAttempt[]=attempts.map(attempt=>{
    let assignment:{business:string;revision:number|null;admitted:number}|undefined;
    if(has(db,"venture_assignments"))assignment=db.prepare<[string],{business:string;revision:number|null;admitted:number}>(
      "SELECT business,revision,admitted FROM venture_assignments WHERE jobId=?").get(attempt.jobId);
    if(!assignment||assignment.business!==cohort.businessId||assignment.revision!==cohort.authorityRevision)
      coverageReasons.push(`Venture assignment source missing or mismatched for ${attempt.attemptId}.`);
    const events=db.prepare<[string],{outcome:VentureAutonomyAttempt["outcome"];reason:string|null}>(
      "SELECT outcome,reason FROM venture_autonomy_attempt_events WHERE attemptId=? ORDER BY at,eventId").all(attempt.attemptId);
    if(events.length>1)coverageReasons.push(`Conflicting attempt outcomes for ${attempt.attemptId}.`);
    const event=events.at(-1);
    if(!event)coverageReasons.push(`Attempt ${attempt.attemptId} has no terminal evidence.`);
    if(event?.outcome==="admitted"&&assignment?.admitted!==1)
      coverageReasons.push(`Admission source does not confirm ${attempt.attemptId}.`);
    if(event?.outcome==="rejected-before-dispatch"&&assignment?.admitted===1)
      coverageReasons.push(`Rejected attempt conflicts with the admission source for ${attempt.attemptId}.`);
    return {...attempt,outcome:event?.outcome??"pending",reason:event?.reason??null};
  });
  return {...cohort,denominator:attempts.length,attempts:result,denominatorComplete:false,
    coverage:coverageReasons.length?"incomplete":"complete",
    coverageReasons:[...new Set(coverageReasons)]};
}

/** Pure read: an absent migration or empty cohort store is explicitly incomplete. */
export function readVentureAutonomyCohorts(db:Database.Database):VentureAutonomyStoreRead{
  if(!has(db,"venture_autonomy_schema")||!has(db,"venture_autonomy_cohorts")||
    !has(db,"venture_autonomy_attempts")||!has(db,"venture_autonomy_attempt_events"))
    return {availability:"incomplete",cohorts:[],reasons:["Venture Autonomy cohort schema is unavailable."]};
  const versions=db.prepare<[],{version:number}>("SELECT version FROM venture_autonomy_schema ORDER BY version").all();
  if(versions.length!==1||versions[0]?.version!==1)
    return {availability:"incomplete",cohorts:[],reasons:["Venture Autonomy schema version is unsupported."]};
  const ids=db.prepare<[],{id:string}>("SELECT id FROM venture_autonomy_cohorts ORDER BY startsAt,id").all();
  if(!ids.length)return {availability:"incomplete",cohorts:[],reasons:["No frozen Venture Autonomy cohort is recorded."]};
  const cohorts=ids.map(row=>readVentureAutonomyCohort(db,row.id)).filter((row):row is VentureAutonomyRead=>!!row);
  const reasons=cohorts.flatMap(row=>row.coverageReasons);
  return {availability:reasons.length?"incomplete":"available",cohorts,reasons:[...new Set(reasons)]};
}

/** Pre-dispatch write on the existing commercial-cycle path; never called by a read route. */
export function beginCurrentVentureAutonomyAttempt(input:{businessId:string;generation:number;jobId:string;
  authorityRevision:number;capabilityVersion:string;at:number}){
  return operationStore(true,db=>{
    ensureVentureAutonomySchema(db);
    return db.transaction(()=>{
    if(!has(db,"venture_assignments"))throw Error("Venture admission source is unavailable.");
    const source=db.prepare<[string],{business:string;revision:number|null}>(
      "SELECT business,revision FROM venture_assignments WHERE jobId=?").get(input.jobId);
    if(!source)throw Error("Venture admission source is unavailable.");
    if(source.business!==input.businessId)throw Error("Venture assignment belongs to a different Business.");
    const base={businessId:source.business,generation:input.generation,task:"private-validation-draft",
      route:"commercial-cycle:venture-work",authorityRevision:input.authorityRevision,
      capabilityVersion:input.capabilityVersion,eligibilityRuleVersion:"venture-admission-v1"};
    const existing=db.prepare<[string,number,string,string,number,string,string,number,number],VentureAutonomyCohort>(`SELECT id,businessId,
      generation,task,route,authorityRevision,capabilityVersion,eligibilityRuleVersion,startsAt,endsAt,predeclaredAt
      FROM venture_autonomy_cohorts WHERE businessId=? AND generation=? AND task=? AND route=? AND authorityRevision=?
        AND capabilityVersion=? AND eligibilityRuleVersion=? AND startsAt<=? AND endsAt>? ORDER BY startsAt DESC LIMIT 1`)
    .get(base.businessId,base.generation,base.task,base.route,base.authorityRevision,base.capabilityVersion,
        base.eligibilityRuleVersion,input.at,input.at);
    const cohort=existing??predeclareVentureAutonomyCohort(db,{...base,startsAt:input.at});
    const pending=db.prepare<[string,string],{attemptId:string}>(`SELECT a.attemptId FROM venture_autonomy_attempts a
      WHERE a.cohortId=? AND a.jobId=? AND NOT EXISTS
        (SELECT 1 FROM venture_autonomy_attempt_events e WHERE e.attemptId=a.attemptId)
      ORDER BY a.at,a.attemptId LIMIT 1`).get(cohort.id,input.jobId);
    const sourceRevisionMismatch=source.revision!==input.authorityRevision;
    if(pending)return {cohortId:cohort.id,attemptId:pending.attemptId,sourceRevisionMismatch};
    const attemptId="venture-attempt-"+digest([cohort.id,input.jobId,input.at]).slice(0,32);
    const terminal=db.prepare<[string,string],{outcome:string}>(`SELECT e.outcome FROM venture_autonomy_attempt_events e
      JOIN venture_autonomy_attempts a ON a.attemptId=e.attemptId
      WHERE a.attemptId=? AND a.cohortId=? ORDER BY e.at,e.eventId LIMIT 1`).get(attemptId,cohort.id);
    if(terminal)return {cohortId:cohort.id,attemptId,alreadyResolved:true,sourceRevisionMismatch};
    beginVentureAutonomyAttempt(db,{cohortId:cohort.id,attemptId,jobId:input.jobId,at:input.at});
    return {cohortId:cohort.id,attemptId,sourceRevisionMismatch};
    }).immediate();
  });
}

export function resolveCurrentVentureAutonomyAttempt(input:{attemptId:string;outcome:"rejected-before-dispatch"|"admitted"|"uncertain";
  at:number;reason:string|null}){
  return operationStore(true,db=>{
    ensureVentureAutonomySchema(db);
    return db.transaction(()=>resolveVentureAutonomyAttempt(db,input)).immediate();
  });
}
