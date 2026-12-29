import {ventureCapacity} from "./venture-capacity.js";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { demandStore } from "../sales-demand.js";
import { withSales } from "../sales-store.js";
import { fleetDirectory } from "../fleet-paths.js";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { commercialEnabled, operationStore } from "./commercial-mandate.js";
import {ensureVentureAutonomySchema,resolveVentureAutonomyAttempt} from "./autonomy-cohorts.js";

export type VentureInput = {
  key:string; name:string; brief:string; managerId?:string; startedAt:number;
  exposure:number; netCents:number|null; pending:boolean; completed:boolean;
  priority:number; evidence:string; deliverySummary?:string; orders?:number; minutes?:number; endedAt?:number; automatic?:boolean; recommendation?:string; stopped?:boolean; resolved?:boolean;
};
export type Venture = Omit<VentureInput,"managerId"|"pending"|"completed"> & {
  id:string; managerId:string; state:"active"|"profitable"|"retired"; reason:string;
  predecessor:string|null; successor:string|null; lesson:string|null; generation:number;
  jobId:string|null; eligible:number; checked:number; retiredAt:number|null;
};
const hour=3600000;
const digest=(key:string)=>createHash("sha256").update(key).digest("hex").slice(0,24);
type Store=Database.Database;

function init(db:Store){
  db.exec(`CREATE TABLE IF NOT EXISTS ventures(
    key TEXT NOT NULL, id TEXT PRIMARY KEY, managerId TEXT NOT NULL,
    name TEXT NOT NULL, brief TEXT NOT NULL, startedAt INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('active','profitable','retired')),
    netCents INTEGER, exposure INTEGER NOT NULL, priority REAL NOT NULL, evidence TEXT NOT NULL,
    reason TEXT NOT NULL, predecessor TEXT UNIQUE, successor TEXT UNIQUE, lesson TEXT,
    generation INTEGER NOT NULL, jobId TEXT UNIQUE, eligible INTEGER NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0, retiredAt INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS active_scope ON ventures(key) WHERE state!='retired';
    CREATE INDEX IF NOT EXISTS prior_scope ON ventures(key,retiredAt);
    CREATE UNIQUE INDEX IF NOT EXISTS active_manager ON ventures(managerId) WHERE state!='retired';
    CREATE TABLE IF NOT EXISTS venture_observed(business TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS venture_assignments(
      jobId TEXT PRIMARY KEY, business TEXT NOT NULL, revision INTEGER, admitted INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS by_business ON venture_assignments(business);
    CREATE TABLE IF NOT EXISTS venture_clock(id INTEGER PRIMARY KEY CHECK(id=1), at INTEGER);
  `);
}
function summary(db:Store){
  const counts=db.prepare<[],{active:number;retired:number;profitable:number}>(`
    SELECT count(*) FILTER(WHERE state!='retired') active,
    count(*) FILTER(WHERE state='profitable') profitable,
    count(*) FILTER(WHERE state='retired') retired FROM ventures`).get()!;
  return {...counts,capacity:ventureCapacity()};
}
export function venturePage(view="active",offset=0){
  if(!["active","retired"].includes(view)||!Number.isSafeInteger(offset)||offset<0) throw Error("Invalid page");
  return operationStore(true,db=>{
    init(db);
    return db.transaction(()=>({...summary(db),offset,items:db.prepare(`
      SELECT id,name,managerId,state,netCents,reason,lesson,predecessor,successor,
        (SELECT a.jobId FROM venture_assignments a WHERE a.business=ventures.id AND a.admitted=1
          ORDER BY a.rowid DESC LIMIT 1) jobId,generation
      FROM ventures WHERE (state='retired')=? ORDER BY retiredAt DESC,state DESC,priority DESC,id LIMIT 10 OFFSET ?
    `).all(+(view==="retired"),offset)}))();
  });
}
export function ventureSummary(){
  return operationStore(true,db=>{init(db);return summary(db);});
}

function evaluate(input:VentureInput, now:number, busy:boolean){
  const reason=retentionReason(input,now,busy);
  return reason && input.deliverySummary ? reason+" "+input.deliverySummary : reason;
}

function retentionReason(input:VentureInput, now:number, busy:boolean){
  const {netCents,startedAt,exposure,completed,pending}=input;
  const age=now-startedAt;
  if(pending || busy) return "Keep open until commitments and work are resolved.";
  if(input.resolved && input.key.startsWith("method-") && netCents===null)return null;
  if(netCents===null) return "Waiting for verified earnings and costs.";
  if(netCents>0) return "Retain positive contribution before shared costs.";
  if(input.automatic && input.stopped && age>=14*24*hour && !completed && netCents===0)return null;
  if(age<48*hour) return "Collecting initial evidence.";
  if(!completed || exposure<1) return "Inconclusive trial. Check reach and outstanding responses.";
  if(age<72*hour) return "Review margins and conversion at 72 hours.";
  return null;
}

// One immediate transaction owns both sides of succession. A missing source
// suspends work. It is never evidence of failure or permission to reuse a slot.
export function reconcileVentures(inputs:VentureInput[],now:number,
  jobPending:(id:string)=>boolean=()=>true, revision?:number){
  if(!Number.isSafeInteger(now)||now<=0)throw Error("Invalid review time");
  const seen=new Set<string>();
  for(const i of inputs){
    if(!i.key.trim()||i.key.length>200||seen.has(i.key)||!i.name.trim()||
       !Number.isSafeInteger(i.startedAt)||i.startedAt<=0||i.startedAt>now||
       !Number.isSafeInteger(i.exposure)||i.exposure<0||!Number.isFinite(i.priority)||
       typeof i.pending!=="boolean"||typeof i.completed!=="boolean"||
       (i.netCents!==null&&!Number.isSafeInteger(i.netCents))) throw Error("Invalid business evidence");
    seen.add(i.key);
  }
  return operationStore(true,db=>{
    init(db);
    return db.transaction(()=>{
      if(revision!==undefined&&!db.prepare("SELECT 1 FROM operation WHERE enabled=1 AND revision=?").get(revision))
        throw Error("Mandate changed");
      if(db.prepare("SELECT 1 FROM venture_clock WHERE at>?").get(now))throw Error("Stale review");
      db.prepare("INSERT OR REPLACE INTO venture_clock VALUES(1,?)").run(now);
      const old=new Map(db.prepare<[],Venture>("SELECT * FROM ventures WHERE state!='retired'").all().map(v=>[v.key,v]));
      // A new funded approval can reuse a method after closure. A prior
      // demand experiment or a replay of the old funding can never return.
      const known=db.prepare("SELECT 1 FROM ventures WHERE key=? AND retiredAt>=?");
      const insert=db.prepare(`INSERT INTO ventures
        (key,id,managerId,name,brief,startedAt,state,netCents,exposure,priority,evidence,reason,predecessor,lesson,generation,eligible)
        VALUES(@key,@id,@managerId,@name,@brief,@startedAt,@state,@netCents,@exposure,@priority,@evidence,@reason,@predecessor,@lesson,@generation,@eligible)`);
      const update=db.prepare(`UPDATE ventures SET state=@state,netCents=@netCents,exposure=@exposure,
        evidence=@evidence,priority=@priority,reason=@reason,eligible=@eligible,managerId=@managerId,
        name=@name,brief=@brief,retiredAt=@retiredAt,lesson=@lesson WHERE key=@key AND state!='retired'`);
      const missing=db.prepare("UPDATE ventures SET eligible=0,netCents=NULL,state='active',reason='Evidence unavailable. Work paused.' WHERE key=? AND state!='retired'");
      for(const v of old.values()) if(!seen.has(v.key))missing.run(v.key);
      const fresh:VentureInput[]=[];
      for(const i of inputs){
        const v=old.get(i.key);
        if(!v){if(!known.get(i.key,i.key.startsWith("method-")?i.startedAt:0))fresh.push(i);continue;}
        const reason=evaluate(i,now,!!v.jobId && evaluate(i,now,false)===null && jobPending(v.jobId));
        const retired=reason===null;
        const inconclusive=i.automatic && !i.completed && i.netCents===0;
        const lesson=inconclusive?"Insufficient exposure. Find new evidence of buyer interest before repeating this test.":i.resolved?"Funded assignment completed. Preserve delivery records and require a fresh funded assignment.":i.netCents===0
          ? "No net return after "+i.exposure+" offers. Validate a different buyer need before repeating the offer."
          : "Loss of "+Math.abs(i.netCents??0)+" AUD cents. Recheck cost and price before repeating this model.";
        const row={...i,managerId:i.managerId??v.managerId,
          state:retired?"retired":!i.pending&&(i.netCents??0)>0?"profitable":"active",
          reason:reason?(i.recommendation?reason+" "+i.recommendation:reason):(inconclusive?"Expired without enough evidence.":i.resolved?"Funded assignment closed.":"Completed trial without a positive return."),eligible:+(!retired&&!i.pending&&!i.completed&&!i.stopped&&!i.automatic),
          retiredAt:retired?now:null,lesson:retired?lesson:v.lesson};
        if(Object.entries(row).some(([k,x])=>k in v && v[k as keyof Venture]!==x))update.run(row);
      }
      let room=Math.max(0,ventureCapacity()-summary(db).active);
      const openings=db.prepare<[number],Pick<Venture,"id"|"lesson"|"generation">>(
        "SELECT id,lesson,generation FROM ventures WHERE state='retired' AND successor IS NULL ORDER BY retiredAt,id LIMIT ?").all(room);
      const observed=db.prepare("INSERT OR IGNORE INTO venture_observed VALUES(?)");
      const link=db.prepare("UPDATE ventures SET successor=? WHERE id=?");
      const assigned=db.prepare("SELECT 1 FROM ventures WHERE managerId=? AND state!='retired'");
      let index=0;
      for(const i of fresh.sort((a,b)=>b.priority-a.priority||a.key.localeCompare(b.key))){
        if(!room)break;
        const hash=digest(i.key.startsWith("method-")?JSON.stringify([i.key,i.startedAt]):i.key),id="business-"+hash,managerId=i.managerId??"mgr-"+hash;
        if(assigned.get(managerId))continue;
        const reason=evaluate(i,now,false);
        const previous=reason===null||i.stopped||(i.pending&&!i.managerId)?undefined:openings[index];
        insert.run({...i,id,managerId,state:!i.pending&&(i.netCents??0)>0?"profitable":"active",
          reason:reason?(i.recommendation?reason+" "+i.recommendation:reason):"Reviewing completed trial.",predecessor:previous?.id??null,lesson:previous?.lesson??null,
          generation:(previous?.generation??0)+1,eligible:+(!i.pending&&!i.completed&&!i.stopped&&!i.automatic)});
        if(!i.stopped && !i.completed && !i.automatic)observed.run(id);
        if(previous){link.run(id,previous.id);index++;}
        room--;
      }
      return summary(db);
    }).immediate();
  });
}

// Bind before the queue write. A crash on either side reuses the original
// identity. A proposal is a private draft, never an approved acquisition test.
export function nextVenture(now:number,jobId:(v:Venture)=>string,revision?:number){
  return operationStore(true,db=>db.transaction(()=>{
    const v=db.prepare<[],Venture>(`SELECT * FROM ventures WHERE eligible=1 AND state!='retired'
      AND NOT EXISTS(SELECT 1 FROM venture_assignments a WHERE a.business=ventures.id AND a.admitted=1)
      ORDER BY checked,state DESC,priority DESC,id LIMIT 1`).get();
    if(!v)return;
    v.jobId=jobId(v);
    bind(db,v.jobId,v.id,revision);
    db.prepare("UPDATE ventures SET checked=?,jobId=? WHERE id=?").run(now,v.jobId,v.id);
    return v;
  }).immediate());
}

// Keep the assignment's provider costs attached to its exact approved test.
// Never let a later approval inherit an earlier job.
export function linkVentureTrial(v:Venture){
  if(!v.key.startsWith("demand:"))return;
  withSales(db=>db.transaction(()=>{
    const demand=demandStore(db,Number(v.key.slice(7)));
    const current=demand.requireActive();
    if(v.key!=="demand:"+current.id || !v.jobId)throw Error("Demand test changed");
    demand.linkJob(v.jobId,null);
    if(!db.prepare("SELECT 1 FROM demand_job_links WHERE jobId=? AND experimentId=?").get(v.jobId,current.id))
      throw Error("Assignment attribution unavailable");
  }).immediate());
}

function bind(db:Store,id:string,business:string,revision?:number){
  db.prepare(`INSERT INTO venture_assignments(jobId,business,revision) VALUES(?,?,?)
    ON CONFLICT(jobId) DO UPDATE SET revision=excluded.revision WHERE admitted=0 AND business=excluded.business`)
    .run(id,business,revision??null);
}

export function markVentureAdmitted(jobId:string,at=Date.now()){
  operationStore(true,db=>{
    ensureVentureAutonomySchema(db);
    db.transaction(()=>{
      const changed=db.prepare("UPDATE venture_assignments SET admitted=1 WHERE jobId=?").run(jobId).changes;
      if(changed!==1)return;
      const pending=db.prepare<[string,number,number],{attemptId:string}>(`SELECT a.attemptId FROM venture_autonomy_attempts a
        JOIN venture_autonomy_cohorts c ON c.id=a.cohortId
        WHERE a.jobId=? AND a.at<=? AND c.endsAt>?
          AND NOT EXISTS(SELECT 1 FROM venture_autonomy_attempt_events e WHERE e.attemptId=a.attemptId)
        ORDER BY a.at,a.attemptId`).all(jobId,at,at);
      for(const attempt of pending)resolveVentureAutonomyAttempt(db,{attemptId:attempt.attemptId,
        outcome:"admitted",at,reason:null});
    }).immediate();
  });
}

export function proposeSuccessor(now:number,jobId:(v:Venture)=>string,revision:number){
  return operationStore(true,db=>db.transaction(()=>{
    if(summary(db).active>=ventureCapacity())return;
    // Only one pending proposal per vacancy. Do not spend on imported history.
    const prior=db.prepare<[number],Venture>(`SELECT v.* FROM ventures v JOIN operation o ON o.id=1
      WHERE v.state='retired' AND v.successor IS NULL AND v.key LIKE 'demand:%'
        AND EXISTS(SELECT 1 FROM venture_observed WHERE business=v.id) AND o.enabled=1 AND o.revision=?
        AND NOT EXISTS(SELECT 1 FROM venture_assignments a WHERE a.business=v.id
          AND a.jobId IS NOT v.jobId AND a.admitted=1)
      ORDER BY v.retiredAt,v.id LIMIT 1`).get(revision);
    if(!prior)return;
    const id="proposal-"+digest(prior.id);
    const change=prior.netCents===0
      ? "Change the buyer segment. Seek explicit inbound interest in a recurring problem the approved service can solve."
      : "Narrow the service scope. Calculate a break-even price including delivery and review time.";
    const v:Venture={...prior,id,key:id,managerId:"mgr-"+digest(id),state:"active",startedAt:now,
      name:"Private successor proposal for "+prior.name,brief:change+" Draft a changed hypothesis, market, channel, loss limit and comparison criterion. No active test or permission to contact buyers.",
      evidence:"Previous trial only: "+prior.evidence,netCents:null,exposure:0,
      generation:prior.generation+1,predecessor:prior.id,retiredAt:null,jobId:null};
    v.jobId=jobId(v);
    bind(db,v.jobId,prior.id,revision);
    return v;
  }).immediate());
}

export function ventureJobActive(jobId:string){
  try{
    if(!commercialEnabled())return false;
    const scope=operationStore(false,db=>db.prepare<[string],{key:string;revision:number|null;proposal:number}>(`
    SELECT v.key,a.revision,(v.jobId IS NOT a.jobId) AS proposal FROM venture_assignments a JOIN ventures v ON a.business=v.id
    LEFT JOIN operation o ON o.id=1
    WHERE a.jobId=? AND (a.revision IS NULL OR (o.enabled=1 AND o.revision=a.revision))
      AND ((v.jobId=a.jobId AND v.eligible=1 AND v.state!='retired')
        OR (v.jobId IS NOT a.jobId AND v.state='retired' AND v.successor IS NULL))`).get(jobId));
    if(!scope)return false;
    if(scope.revision===null || scope.proposal || !scope.key.startsWith("demand:"))return true;
    return withSales(db=>{
      const current=demandStore(db,Number(scope.key.slice(7))).requireActive();
      return scope.key==="demand:"+current.id &&
        !!db.prepare("SELECT 1 FROM demand_job_links WHERE jobId=? AND experimentId=?").get(jobId,current.id);
    });
  }
  catch{return false;}
}
export function ventureTeamAllowed(key:string){
  try{
    if(!lstatSync(join(fleetDirectory(),"commercial-operation.db"),{throwIfNoEntry:false}))return true;
    return operationStore(false,db=>!db.prepare("SELECT 1 FROM sqlite_master WHERE name='ventures'").get()||
    !!db.prepare("SELECT 1 FROM ventures WHERE key=? AND state!='retired'").get(key));}
  catch{return false;}
}
