import Database from "better-sqlite3";
import {hasSqliteTable as has} from "./sqlite-table.js";
import {existsSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {agentDirectory,fleetDirectory} from "../fleet-paths.js";
import {stateFile} from "../local-config.js";
import {fleetPaused} from "../state/fleet-state.js";
import {readUsage} from "../state/provider-usage.js";
import {JobStore,jobResolvedByOwner} from "../state/jobs.js";
import {withFleetLock} from "../dispatch-lock.js";
import {businessStackAssignment} from "../skills/business-stack.js";
import {operationStore,commercialEnabled} from "./commercial-mandate.js";
import {managedAgent,managedAgents,managedIdentityConfirmed,managedReportingCurrent} from "./managed-agent.js";
import {businessWorkMember} from "./team-dispatch.js";
import {cloneTeams} from "./clone-requests.js";
import {discoverySources} from "./discovery-sources.js";
import {sourceInventory} from "./discovery-scope.js";
import {assessBusinessStaffingNeeds,currentBusinessOperatingEvidence} from "./team-staffing-assessment.js";
import {settleRetiredManagedAllocationInTransaction} from "./managed-budget.js";

const windowMs=7*86400000;
const chief="chief-of-staff";
type State="draining"|"proposed"|"retained"|"authorized"|"retired";
type Snapshot={at:number;from:number;available:number;upcoming:number;completed:number;qualityIssues:number;
  costNanos:number;unconfirmedCost:boolean;obligations:string[];nextCheck:string;nextCheckAt:number;
  commitments:number|null;owner:string;paused:boolean};
type Drain={businessId:string;agentId:string;managerId:string;state:State;startedAt:number;
  snapshot:Snapshot;decision:string|null;decidedAt:number|null;basis?:string};
type Work={key:string;kind:string;subjectId:string;eligible:string;claimant:string|null;generation:number;
  jobId:string|null;state:string;dueAt:number;effectId:string};
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS managed_drains(
    agentId TEXT PRIMARY KEY,businessId TEXT NOT NULL,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS managed_drain_events(
    seq INTEGER PRIMARY KEY,agentId TEXT NOT NULL,at INTEGER NOT NULL,event TEXT NOT NULL,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS managed_handover(
    id TEXT PRIMARY KEY,businessId TEXT NOT NULL,fromId TEXT NOT NULL,toId TEXT NOT NULL,
    kind TEXT NOT NULL,subjectId TEXT NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL);`);
}
function validTime(now:number){
  if(!Number.isSafeInteger(now)||now<=0)throw Error("Invalid review time.");
}
function read(db:Database.Database,id:string):Drain|undefined{
  if(!has(db,"managed_drains"))return;
  const value=db.prepare("SELECT body FROM managed_drains WHERE agentId=?").pluck().get(id) as string|undefined;
  return value?JSON.parse(value) as Drain:undefined;
}
function save(db:Database.Database,d:Drain,now:number,event:string){
  schema(db);
  const body=JSON.stringify(d);
  db.prepare(`INSERT INTO managed_drains VALUES(?,?,?) ON CONFLICT(agentId) DO UPDATE SET body=excluded.body`)
    .run(d.agentId,d.businessId,body);
  db.prepare("INSERT INTO managed_drain_events(agentId,at,event,body) VALUES(?,?,?,?)").run(d.agentId,now,event,body);
}
function peerFor(businessId:string,id:string){
  const p=managedAgent(id);
  if(!p || p.businessId!==businessId || p.state!=="active" || !managedReportingCurrent(p) ||
     !managedIdentityConfirmed(p) || !businessStackAssignment(id) || id===p.managerId || id===chief)
    throw Error("An active managed specialist is required.");
  const linked=operationStore(false,db=>has(db,"baseline_assignments") &&
    !!db.prepare("SELECT 1 FROM baseline_assignments WHERE businessId=? AND (agentId=? OR linkedAgentId=?)")
      .get(businessId,id,id));
  if(linked)throw Error("Baseline coverage must be preserved.");
  return p;
}
function managerFor(manager:string,business:string,id:string){
  const p=peerFor(business,id);
  if(p.managerId!==manager || !businessWorkMember(business,manager,true))throw Error("Current Manager required.");
  return p;
}
function source(id:string){
  const db=new Database(stateFile(agentDirectory(id)),{fileMustExist:true,timeout:100});
  if(db.prepare("SELECT value FROM identity WHERE key='archipelago_id'").pluck().get()!==id){
    db.close();throw Error("Agent identity changed.");
  }
  return db;
}
function workRows(db:Database.Database,business:string):Work[]{
  return has(db,"business_work")?db.prepare<[string],Work>("SELECT * FROM business_work WHERE businessId=?").all(business):[];
}
function basis(db:Database.Database,business:string,manager:string,id:string){
  const operating=has(db,"business_operating_evidence")?db.prepare<[string,string],{revision:number;sourceRevision:string}>(
    "SELECT revision,sourceRevision FROM business_operating_evidence WHERE business=? AND manager=? ORDER BY revision DESC LIMIT 1")
    .get(business,manager):undefined;
  const work=workRows(db,business).filter(r=>r.claimant===id || (JSON.parse(r.eligible) as string[]).includes(id))
    .map(r=>[r.key,r.generation,r.state]).sort();
  return createHash("sha256").update(JSON.stringify([operating,work])).digest("hex");
}
function observe(db:Database.Database,business:string,id:string,now:number,owner:string):Snapshot{
  const from=now-windowMs;
  const rows=workRows(db,business);
  const upcoming=rows.filter(r=>["ready","assigned","started","blocked"].includes(r.state) &&
    ((JSON.parse(r.eligible) as string[]).includes(id)||r.claimant===id));
  const obligations:string[]=[];
  for(const r of rows){
    if(r.claimant===id && ["assigned","started","blocked"].includes(r.state))obligations.push("Work "+r.key+" requires completion or transfer.");
    if(r.claimant===id && has(db,"business_work_effects") &&
      db.prepare("SELECT 1 FROM business_work_effects WHERE effectId=? AND state='unknown'").get(r.effectId))
      obligations.push("Effect "+r.effectId+" requires reconciliation.");
  }
  if(has(db,"finder_peer_grants") && has(db,"discovery_attempts")){
    const requests=db.prepare<[string,string],{requestId:string}>(`SELECT DISTINCT g.requestId
      FROM finder_peer_grants g JOIN discovery_attempts a ON a.id=g.requestId
      WHERE g.businessId=? AND g.agentId=? AND
        (a.state='running' OR (a.reserved>0 AND a.state='uncertain'))`).all(business,id);
    for(const request of requests)obligations.push("Finder source request "+request.requestId+" requires reconciliation.");
  }
  if(has(db,"business_work_subjects")){
    const subjects=db.prepare<[string,string],{kind:string;subjectId:string}>(
      "SELECT kind,subjectId FROM business_work_subjects WHERE businessId=? AND ownerId=?").all(business,id);
    for(const s of subjects)obligations.push("Responsibility "+s.kind+":"+s.subjectId+" requires acknowledged transfer.");
  }
  if(has(db,"business_partitions") && has(db,"business_partition_attempts")){
    const plans=db.prepare<[],{body:string;reference:string;version:number}>(
      "SELECT reference,version,body FROM business_partitions WHERE state IN ('working','assembled')").all();
    for(const p of plans){
      const body=JSON.parse(p.body) as {businessId:string;assemblerId:string;releaseOwnerId:string};
      if(body.businessId!==business)continue;
      if(body.assemblerId===id || body.releaseOwnerId===id ||
        db.prepare("SELECT 1 FROM business_partition_attempts WHERE reference=? AND version=? AND agentId=?")
          .get(p.reference,p.version,id))obligations.push("Partition "+p.reference+" requires a reviewed handover.");
    }
  }
  const agent=source(id);
  try{
    const jobs=new JobStore(agent,false);
    const relevant=rows.filter(r=>r.claimant===id && r.jobId);
    const completed=relevant.filter(r=>r.state==="completed" && jobs.get(r.jobId!)?.state==="succeeded" &&
      !jobResolvedByOwner(jobs.get(r.jobId!)!));
    const recent=completed.filter(r=>(jobs.get(r.jobId!)?.finishedAt??0)>=from);
    const qualityIssues=relevant.filter(r=>{
      const j=jobs.get(r.jobId!);
      return !!j && (j.state==="needs_review" || j.state==="failed" || jobResolvedByOwner(j)) && (j.finishedAt??0)>=from;
    }).length;
    const usage=readUsage(agent);
    const pending=agent.prepare("SELECT 1 FROM agent_jobs WHERE state IN ('queued','running','needs_review') LIMIT 1").get();
    if(pending)obligations.push("Agent Jobs remain open.");
    if(usage.unresolved || agent.prepare("SELECT 1 FROM provider_usage WHERE status='actual' AND cost_nanos IS NULL LIMIT 1").get())
      obligations.push("Provider charges require reconciliation.");
    const credentials=join(agentDirectory(id),"credentials");
    if(existsSync(credentials) && readdirSync(credentials).length)obligations.push("Private account responsibility requires Owner review.");
    const costNanos=agent.prepare("SELECT COALESCE(SUM(cost_nanos),0) FROM provider_usage WHERE status='actual' AND started_at>=?")
      .pluck().get(new Date(from).toISOString()) as number;
    const paused=fleetPaused() || !!jobs.pauseReason() || !commercialEnabled() ||
      !businessWorkMember(business,owner,true) || !businessWorkMember(business,id);
    const role=managedAgent(id)?.role;
    const available=paused?0:managedAgents().filter(p=>p.businessId===business && p.role===role &&
      p.state==="active" && managedCapacityAllowsAdmission(business,p.id) && businessWorkMember(business,p.id)).length;
    const operating=currentBusinessOperatingEvidence(business,owner);
    const commitments=operating?operating.evidence.commitments
      .filter(c=>c.dueAt===null || c.dueAt<=now+windowMs).length:null;
    return {at:now,from,available,upcoming:upcoming.length,completed:recent.length,qualityIssues,commitments,
      costNanos,unconfirmedCost:!!usage.unresolved,obligations:[...new Set(obligations)],
      nextCheck:obligations.length?"Manager checks "+obligations[0]:"Manager reviews demand and authority.",
      nextCheckAt:now+86400000,owner,paused};
  }finally{agent.close();}
}
function roleTeam(business:string,id:string){
  const team=cloneTeams().find(t=>t.businessId===business);
  const role=team?.roles?.[id];
  return team && role ? {team,role} : undefined;
}
function otherCapacity(business:string,id:string){
  const scope=roleTeam(business,id);
  if(!scope)return [];
  const {team,role}=scope;
  const stores=(team as typeof team & {stores?:Record<string,string>}).stores;
  const rows=operationStore(false,db=>workRows(db,business));
  const busy=new Set(rows.filter(r=>r.claimant && ["assigned","started","blocked"].includes(r.state))
    .map(r=>stores?.[r.claimant!]??r.claimant!));
  const seen=new Set<string>();
  return team.agentIds.filter(other=>{
    const physical=stores?.[other]??other;
    if(other===id || team.roles?.[other]!==role || seen.has(physical) || busy.has(physical) ||
      !managedCapacityAllowsAdmission(business,other) || !businessWorkMember(business,physical))return false;
    seen.add(physical);
    return true;
  });
}
function demand(db:Database.Database,business:string,id:string,now:number){
  const scope=roleTeam(business,id);
  if(!scope)return false;
  const owned=has(db,"business_work_subjects")?db.prepare<[string],{kind:string;subjectId:string;ownerId:string|null}>(
    "SELECT kind,subjectId,ownerId FROM business_work_subjects WHERE businessId=?").all(business):[];
  const owners=new Map(owned.map(o=>[JSON.stringify([o.kind,o.subjectId]),o.ownerId]));
  const ready=workRows(db,business).filter(r=>r.kind!=="clone-rehearsal" && r.state==="ready" &&
    !owners.get(JSON.stringify([r.kind,r.subjectId])) &&
    (JSON.parse(r.eligible) as string[]).some(candidate=>scope.team.roles?.[candidate]===scope.role));
  const other=otherCapacity(business,id).length;
  if(ready.length>other)return true;
  if(scope.role!=="customer-finder")return false;
  const sources=discoverySources().filter(source=>
    (!source.candidates || source.candidates().includes(business)) && !!sourceInventory(source,business,now));
  const due=sources.filter(source=>{
    if(!has(db,"discovery_jobs"))return true;
    const job=db.prepare<[string,string],{state:string;nextRun:number}>(
      "SELECT state,nextRun FROM discovery_jobs WHERE businessId=? AND sourceId=?").get(business,source.id);
    return !job || job.state==="running" || job.state==="received" || job.state==="ready" && job.nextRun<=now;
  });
  return Math.min(4,due.length)>other;
}
export function managedCapacityAllowsAdmission(business:string,id:string){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return true;
  return operationStore(false,db=>{
    const d=read(db,id);
    return !d || d.businessId!==business || d.state==="retained";
  });
}
export function readManagedDrain(manager:string,business:string,id:string){
  const p=managedAgent(id);
  if(!p || p.businessId!==business || p.managerId!==manager && manager!==chief)throw Error("Drain scope denied.");
  return operationStore(false,db=>read(db,id));
}
export function beginManagedDrain(manager:string,business:string,id:string,now:number){
  validTime(now);managerFor(manager,business,id);
  return operationStore(true,db=>db.transaction(()=>{
    schema(db);
    const prior=read(db,id);
    if(prior && prior.state!=="retained")return prior;
    const d:Drain={businessId:business,agentId:id,managerId:manager,state:"draining",startedAt:now,
      snapshot:observe(db,business,id,now,manager),decision:null,decidedAt:null,basis:basis(db,business,manager,id)};
    save(db,d,now,"draining");return d;
  }).immediate());
}
function review(db:Database.Database,d:Drain,now:number){
  const snapshot=observe(db,d.businessId,d.agentId,now,d.managerId);
  const checks=db.prepare<[string,number,number],{at:number;body:string}>(`SELECT at,body FROM managed_drain_events
    WHERE agentId=? AND at>=? AND at<=? AND event IN ('draining','review') ORDER BY at,seq`)
    .all(d.agentId,d.startedAt,now);
  let last=d.startedAt;
  const continuous=checks.length>1 && checks.every(c=>{
    let value:unknown;
    try{value=JSON.parse(c.body) as unknown;}catch{return false;}
    if(!validReviewObservation(value,d,c.at))return false;
    const observed=value;
    if(c.at-last>2*86400000 || observed.snapshot.paused || observed.startedAt!==d.startedAt)return false;
    last=c.at;return true;
  }) && now-last<=2*86400000;
  if(!continuous || snapshot.paused || snapshot.commitments===null || now-d.startedAt<windowMs || demand(db,d.businessId,d.agentId,now) ||
    snapshot.obligations.length || snapshot.qualityIssues)
    throw Error("A sustained, settled review without returning demand is required.");
  return snapshot;
}
function validReviewObservation(value:unknown,expected:Drain,eventAt:number):value is Drain{
  if(!value || typeof value!=="object" || Array.isArray(value))return false;
  const d=value as Partial<Drain>;
  const s=d.snapshot as Partial<Snapshot>|undefined;
  const integer=(n:unknown,min=0)=>Number.isSafeInteger(n) && (n as number)>=min;
  return d.businessId===expected.businessId && d.agentId===expected.agentId && d.managerId===expected.managerId &&
    ["draining","proposed","retained","authorized","retired"].includes(d.state as string) &&
    integer(d.startedAt,1) && (d.decision===null || typeof d.decision==="string") &&
    (d.decidedAt===null || integer(d.decidedAt,1)) && !!s && typeof s==="object" && !Array.isArray(s) &&
    s.at===eventAt && Number.isSafeInteger(s.from) && integer(s.available) && integer(s.upcoming) && integer(s.completed) &&
    integer(s.qualityIssues) && integer(s.costNanos) && typeof s.unconfirmedCost==="boolean" &&
    Array.isArray(s.obligations) && s.obligations.every(reason=>typeof reason==="string") &&
    typeof s.nextCheck==="string" && integer(s.nextCheckAt,1) && s.owner===expected.managerId &&
    typeof s.paused==="boolean" && integer(s.commitments);
}
export function proposeManagedRetirement(manager:string,business:string,id:string,now:number){
  validTime(now);managerFor(manager,business,id);
  return operationStore(true,db=>db.transaction(()=>{
    const d=read(db,id);
    if(!d || d.managerId!==manager || d.businessId!==business || d.state!=="draining")throw Error("Drain required.");
    d.snapshot=review(db,d,now);d.state="proposed";save(db,d,now,"manager-handover");return d;
  }).immediate());
}
export function decideManagedRetirement(actor:string,business:string,id:string,decision:"retain"|"retire",now:number){
  validTime(now);
  if(actor!==chief || !["retain","retire"].includes(decision) || !commercialEnabled() || fleetPaused())
    throw Error("Current Chief decision required.");
  const d=readManagedDrain(actor,business,id);
  if(!d || d.state!=="proposed")throw Error("Manager handover required.");
  managerFor(d.managerId,business,id);
  const chiefDb=source(chief);
  try{
    const jobs=new JobStore(chiefDb,false);
    if(jobs.pauseReason() || jobs.reviews().length || readUsage(chiefDb).unresolved)throw Error("Chief requires review.");
  }finally{chiefDb.close();}
  return operationStore(true,db=>db.transaction(()=>{
    const live=read(db,id);
    if(!live || live.state!=="proposed" || live.managerId!==d.managerId)throw Error("Handover changed.");
    live.snapshot=decision==="retire"?review(db,live,now):observe(db,business,id,now,live.managerId);
    live.state=decision==="retire"?"authorized":"retained";
    live.decision=decision;live.decidedAt=now;live.basis=basis(db,business,live.managerId,id);save(db,live,now,"chief-"+decision);return live;
  }).immediate());
}
export async function executeManagedRetirement(manager:string,business:string,id:string,now:number){
  validTime(now);
  const result=await withFleetLock(fleetDirectory(),"worker-approval",async()=>{
    const prior=readManagedDrain(manager,business,id);
    if(prior?.state==="retired")return prior;
    managerFor(manager,business,id);
    if(!prior || prior.state!=="authorized" || prior.decision!=="retire")throw Error("Chief authorization required.");
    const agent=source(id);
    try{
      return agent.transaction(()=>{
        const jobs=new JobStore(agent,false);
        if(jobs.pauseReason() || jobs.reviews().length || readUsage(agent).unresolved ||
          agent.prepare("SELECT 1 FROM provider_usage WHERE status='actual' AND cost_nanos IS NULL LIMIT 1").get() ||
          agent.prepare("SELECT 1 FROM agent_jobs WHERE state IN ('queued','running','needs_review') LIMIT 1").get())
          throw Error("Agent obligations remain.");
        return operationStore(true,db=>db.transaction(()=>{
          const d=read(db,id);
          if(!d || d.state!=="authorized" || d.decision!=="retire")throw Error("Decision changed.");
          d.snapshot=review(db,d,now);
          const confirmedSpend=agent.prepare("SELECT COALESCE(SUM(cost_nanos),0) FROM provider_usage WHERE status='actual'")
            .pluck().get() as number;
          settleRetiredManagedAllocationInTransaction(db,id,confirmedSpend);
          db.prepare("UPDATE managed_agents SET state='retired',reason='Chief authorized retirement.' WHERE id=? AND state='active'").run(id);
          jobs.pause("Retired by Chief decision.");
          d.state="retired";save(db,d,now,"retired");return d;
        }).immediate());
      }).immediate();
    }finally{agent.close();}
  });
  if(!result)throw Error("Retirement is busy.");
  return result;
}
export function reconcileManagedDrains(now:number){
  validTime(now);
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return [];
  const drains=operationStore(false,db=>has(db,"managed_drains")?
    (db.prepare("SELECT body FROM managed_drains").pluck().all() as string[]).map(s=>JSON.parse(s) as Drain):[]);
  for(const d of drains){
    if(d.state==="retired"){
      try{
        const agent=source(d.agentId);
        try{agent.transaction(()=>{
          const jobs=new JobStore(agent,false);
          if(!jobs.pauseReason())jobs.pause("Retired by Chief decision.");
        }).immediate();}finally{agent.close();}
      }catch{/* Keep the retired identity unavailable until its store can be checked. */}
      continue;
    }
    if(d.state!=="draining" && d.state!=="proposed" && d.state!=="authorized")continue;
    try{
      operationStore(true,db=>db.transaction(()=>{
        const live=read(db,d.agentId);
        if(!live || live.state!==d.state)return;
        const snapshot=observe(db,d.businessId,d.agentId,now,d.managerId);
        if(!snapshot.paused && (live.snapshot.paused || now-live.snapshot.at>2*86400000 ||
          live.snapshot.commitments===null && snapshot.commitments!==null)){
          live.state="draining";live.startedAt=now;live.decision=null;live.decidedAt=null;
          live.snapshot=snapshot;save(db,live,now,"draining");
        }else if(!snapshot.paused && snapshot.commitments===null && live.state!=="draining"){
          live.state="draining";live.decision=null;live.decidedAt=null;
          live.snapshot=snapshot;save(db,live,now,"review");
        }else if(!snapshot.paused && demand(db,d.businessId,d.agentId,now)){
          live.state="retained";live.decision="demand-returned";live.decidedAt=now;
          live.basis=basis(db,d.businessId,d.managerId,d.agentId);
          live.snapshot=snapshot;save(db,live,now,"demand-returned");
        }else{
          const prior=live.snapshot;
          live.snapshot=snapshot;
          if(Math.floor(prior.at/86400000)!==Math.floor(now/86400000) || prior.paused!==snapshot.paused ||
            prior.commitments!==snapshot.commitments ||
            prior.upcoming!==snapshot.upcoming || prior.completed!==snapshot.completed ||
            prior.qualityIssues!==snapshot.qualityIssues || prior.costNanos!==snapshot.costNanos ||
            JSON.stringify(prior.obligations)!==JSON.stringify(snapshot.obligations))save(db,live,now,"review");
          else db.prepare("UPDATE managed_drains SET body=? WHERE agentId=?").run(JSON.stringify(live),live.agentId);
        }
      }).immediate());
    }catch{/* Preserve the last confirmed review while authority is unavailable. */}
  }
  return drains.length;
}

type Subject={kind:string;id:string};
type Transfer={id:string;businessId:string;fromId:string;toId:string;subject:Subject;
  work:{key:string;generation:number;revision:string;effectId:string}[];at:number;acknowledgedAt:number|null};
function transferable(db:Database.Database,business:string,from:string,subject:Subject){
  if(subject.kind==="clone-rehearsal")throw Error("Private rehearsal cannot be transferred.");
  if(!has(db,"business_work_subjects") || !has(db,"business_work"))throw Error("No scoped subject.");
  const owner=db.prepare<[string,string,string],{ownerId:string|null}>(`SELECT ownerId FROM business_work_subjects
    WHERE businessId=? AND kind=? AND subjectId=?`).get(business,subject.kind,subject.id);
  if(owner?.ownerId!==from)throw Error("Subject ownership changed.");
  const rows=db.prepare<[string,string,string],Work & {revision:string}>(`SELECT * FROM business_work
    WHERE businessId=? AND kind=? AND subjectId=? ORDER BY key`).all(business,subject.kind,subject.id);
  const pending=rows.filter(r=>!["completed","withdrawn"].includes(r.state));
  if(!rows.length || pending.some(r=>r.state!=="ready" || r.claimant || r.jobId ||
    !(JSON.parse(r.eligible) as string[]).some(candidate=>
      candidate===from || roleTeam(business,from)?.team.roles?.[candidate]===managedAgent(from)?.role) ||
    has(db,"business_work_effects") && db.prepare(
      "SELECT 1 FROM business_work_effects WHERE effectId=? AND state!='not-dispatched'").get(r.effectId)))
    throw Error("Only unclaimed work with no unresolved effect can be transferred.");
  return rows;
}
function successorFor(business:string,from:string,to:string){
  const p=peerFor(business,from);
  if(from===to || !businessWorkMember(business,to) || !managedCapacityAllowsAdmission(business,to) ||
    businessStackAssignment(to)?.role!==p.role || businessStackAssignment(to)?.business!==business)
    throw Error("An eligible successor for the same role is required.");
}
export function proposeManagedHandover(manager:string,business:string,from:string,to:string,subject:Subject,now:number){
  validTime(now);managerFor(manager,business,from);successorFor(business,from,to);
  return operationStore(true,db=>db.transaction(()=>{
    schema(db);
    const d=read(db,from);
    if(!d || !["draining","proposed"].includes(d.state))throw Error("Drain required.");
    const work=transferable(db,business,from,subject).map(({key,generation,revision,effectId})=>({key,generation,revision,effectId}));
    const id=createHash("sha256").update(JSON.stringify([business,from,to,subject,work])).digest("hex");
    const pending=db.prepare<[string,string,string,string],{id:string;body:string}>(`SELECT id,body FROM managed_handover
      WHERE businessId=? AND fromId=? AND kind=? AND subjectId=? AND state='proposed'`)
      .get(business,from,subject.kind,subject.id);
    if(pending){
      const prior=JSON.parse(pending.body) as Transfer;
      if(JSON.stringify(prior.work)===JSON.stringify(work)){
        if(prior.toId!==to)throw Error("A successor already has this handover.");
        return pending.id;
      }
      db.prepare("UPDATE managed_handover SET state='superseded' WHERE id=?").run(pending.id);
    }
    const transfer:Transfer={id,businessId:business,fromId:from,toId:to,subject,work,at:now,acknowledgedAt:null};
    db.prepare("INSERT OR IGNORE INTO managed_handover VALUES(?,?,?,?,?,?,?,'proposed')")
      .run(id,business,from,to,subject.kind,subject.id,JSON.stringify(transfer));
    return id;
  }).immediate());
}
export function acknowledgeManagedHandover(actor:string,business:string,id:string,now:number){
  validTime(now);
  return operationStore(true,db=>db.transaction(()=>{
    schema(db);
    const row=db.prepare<[string,string],{body:string;state:string}>(
      "SELECT body,state FROM managed_handover WHERE id=? AND businessId=?").get(id,business);
    if(!row)throw Error("Unknown handover.");
    const t=JSON.parse(row.body) as Transfer;
    if(actor!==t.toId)throw Error("Successor acknowledgement required.");
    if(row.state==="acknowledged")return t;
    if(row.state!=="proposed")throw Error("Handover is no longer current.");
    const drain=read(db,t.fromId);
    if(!drain || !["draining","proposed"].includes(drain.state) ||
      !businessWorkMember(business,drain.managerId,true))throw Error("Current Manager handover required.");
    successorFor(business,t.fromId,t.toId);
    const rows=transferable(db,business,t.fromId,t.subject);
    const work=rows.map(({key,generation,revision,effectId})=>({key,generation,revision,effectId}));
    if(JSON.stringify(work)!==JSON.stringify(t.work))throw Error("Handover evidence changed.");
    db.prepare("UPDATE business_work_subjects SET ownerId=? WHERE businessId=? AND kind=? AND subjectId=? AND ownerId=?")
      .run(actor,business,t.subject.kind,t.subject.id,t.fromId);
    for(const r of rows){
      if(r.state!=="ready")continue;
      const eligible=[...new Set([...(JSON.parse(r.eligible) as string[]).map(id=>id===t.fromId?actor:id),actor])];
      db.prepare("UPDATE business_work SET generation=generation+1,eligible=?,progress='Acknowledged handover' WHERE key=?")
        .run(JSON.stringify(eligible),r.key);
      db.prepare("INSERT INTO business_work_events(workKey,generation,at,event,evidence) VALUES(?,?,?,'handover',?)")
        .run(r.key,r.generation+1,now,id);
    }
    t.acknowledgedAt=now;
    db.prepare("UPDATE managed_handover SET body=?,state='acknowledged' WHERE id=?").run(JSON.stringify(t),id);
    return t;
  }).immediate());
}

export function acceptPendingManagedHandovers(business:string,successor:string,now:number){
  validTime(now);
  if(!businessWorkMember(business,successor))return;
  const ids=operationStore(false,db=>has(db,"managed_handover")?
    db.prepare<[string,string],{id:string}>("SELECT id FROM managed_handover WHERE businessId=? AND toId=? AND state='proposed'")
      .all(business,successor).map(r=>r.id):[]);
  for(const id of ids){
    try{acknowledgeManagedHandover(successor,business,id,now);}
    catch{/* A changed case requires a fresh Manager proposal. */}
  }
}
function proposeSafeHandovers(d:Drain,now:number){
  const successors=otherCapacity(d.businessId,d.agentId).filter(id=>{
    const binding=businessStackAssignment(id);
    return binding?.role===managedAgent(d.agentId)?.role && binding?.business===d.businessId;
  });
  if(!successors.length)return;
  const subjects=operationStore(false,db=>has(db,"business_work_subjects")?
    db.prepare<[string,string],{kind:string;subjectId:string}>(
      "SELECT kind,subjectId FROM business_work_subjects WHERE businessId=? AND ownerId=?")
      .all(d.businessId,d.agentId):[]);
  for(const subject of subjects){
    try{proposeManagedHandover(d.managerId,d.businessId,d.agentId,successors[0],
      {kind:subject.kind,id:subject.subjectId},now);}
    catch{/* Running or uncertain work retains its current owner. */}
  }
}

// The commercial cycle uses current operating evidence to stand down surplus
// specialists. A missing or stale operating record cannot authorize removal.
export async function reconcileManagedCapacity(now:number){
  validTime(now);
  reconcileManagedDrains(now);
  const results:Drain[]=[];
  const assessments=new Map<string,ReturnType<typeof assessBusinessStaffingNeeds>>();
  for(const p of managedAgents()){
    if(p.state!=="active")continue;
    try{
      if(!businessWorkMember(p.businessId,p.managerId,true))continue;
      let needed:boolean;
      if(p.origin.kind==="clone"){
        needed=operationStore(false,db=>demand(db,p.businessId,p.id,now)) || !otherCapacity(p.businessId,p.id).length;
      }else{
        let needs=assessments.get(p.businessId);
        if(!needs){
          needs=assessBusinessStaffingNeeds(p.businessId,p.managerId,now);
          assessments.set(p.businessId,needs);
        }
        const operating=needs[0]?.sourceRevisions.operating;
        if(!operating || !/^\d+$/.test(operating))continue;
        needed=needs.some(n=>n.role===p.role && n.decision!=="none") ||
          managedAgents().some(other=>other.businessId===p.businessId && other.role===p.role &&
            other.origin.kind==="clone" && other.state==="active") ||
          operationStore(false,db=>demand(db,p.businessId,p.id,now));
      }
      let d=readManagedDrain(p.managerId,p.businessId,p.id);
      if(needed){
        if(d && ["draining","proposed","authorized"].includes(d.state)){
          d=operationStore(true,db=>db.transaction(()=>{
            const live=read(db,p.id);
            if(!live || !["draining","proposed","authorized"].includes(live.state))return live;
            live.state="retained";live.decision="demand-returned";live.decidedAt=now;
            live.basis=basis(db,p.businessId,p.managerId,p.id);
            live.snapshot=observe(db,p.businessId,p.id,now,p.managerId);
            save(db,live,now,"demand-returned");return live;
          }).immediate());
          if(d)results.push(d);
        }
        continue;
      }
      if(d?.state==="retained" && d.basis===operationStore(false,db=>basis(db,p.businessId,p.managerId,p.id)))continue;
      if(!d && p.origin.kind==="clone" && now-p.createdAt<windowMs)continue;
      if(!d || d.state==="retained")d=beginManagedDrain(p.managerId,p.businessId,p.id,now);
      if(d.state==="draining"){
        proposeSafeHandovers(d,now);
        try{d=proposeManagedRetirement(p.managerId,p.businessId,p.id,now);}catch{results.push(d);continue;}
      }
      if(d.state==="proposed")d=decideManagedRetirement(chief,p.businessId,p.id,"retire",now);
      if(d.state==="authorized")d=await executeManagedRetirement(p.managerId,p.businessId,p.id,now);
      results.push(d);
    }catch{/* An unavailable review keeps the existing identity and obligations. */}
  }
  return results;
}
