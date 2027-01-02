import Database from "better-sqlite3";
import {lstatSync} from "node:fs";
import {agentDirectory,stateFile} from "../local-config.js";
import {operationStore} from "./commercial-store.js";
import {fleetPaused} from "../state/fleet-state.js";
import {teamRoster} from "./team-dispatch.js";
import {assessWorkload,noWorkDeadline,type WorkUnit,type WorkCapacity,type Observation,type WorkloadAssessment} from "./workload-assessment.js";

export type WorkloadTeam={businessId:string;managerId:string;agentIds:string[];roles?:Record<string,string>;approvedCapacity?:WorkCapacity[]};
type Team=WorkloadTeam;
export type WorkloadScope={businessId:string;requesterId:string;role:string};
export type WorkloadPlan={units:(WorkUnit & {ownerId:string})[];capacity:WorkCapacity[]};
type JobEvidence={id:string;state:string;started:number|null;finished:number|null;workMs:number;failureKind:string|null};
function drainingAgents(db:Database.Database,businessId:string){
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_drains'").get())return new Set<string>();
  const rows=db.prepare<[string],{agentId:string;body:string}>(
    "SELECT agentId,body FROM managed_drains WHERE businessId=?").all(businessId);
  return new Set(rows.filter(row=>{
    try{
      const drain=JSON.parse(row.body) as {businessId?:unknown;agentId?:unknown;state?:unknown};
      return drain.businessId!==businessId || drain.agentId!==row.agentId || drain.state!=="retained";
    }catch{return true;}
  }).map(row=>row.agentId));
}
function retainDrainObligations(capacity:WorkCapacity[],draining:Set<string>){
  // Keep a draining Agent's commitments visible while reserving its whole window from new demand.
  return capacity.map(c=>draining.has(c.agentId)?{...c,unavailable:[...c.unavailable,{start:c.start,end:c.end}]}:c);
}
function init(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS workload_plans(
    business TEXT NOT NULL,requester TEXT NOT NULL,role TEXT NOT NULL,body TEXT NOT NULL,
    PRIMARY KEY(business,requester,role));
    CREATE TABLE IF NOT EXISTS workload_assessments(
    seq INTEGER PRIMARY KEY,business TEXT NOT NULL,requester TEXT NOT NULL,role TEXT NOT NULL,
    revision TEXT NOT NULL,reason TEXT NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS workload_assessment_scope ON workload_assessments(business,requester,role,seq);`);
}
function jobs(id:string){
  const file=stateFile(agentDirectory(id));
  if(!lstatSync(file).isFile())throw Error("Invalid agent store");
  const db=new Database(file,{readonly:true,fileMustExist:true,timeout:100});
  try{
    if(db.prepare("SELECT value FROM identity WHERE key='archipelago_id'").pluck().get()!==id)
      throw Error("Changed agent identity");
    const cols=new Set((db.pragma("table_info(agent_jobs)") as {name:string}[]).map(c=>c.name));
    const field=(name:string)=>cols.has(name)?name:"NULL";
    const items=db.prepare(`SELECT id,state,${field("started_at")} started,${field("finished_at")} finished,
      COALESCE(${field("work_ms")},0) workMs,${field("failure_kind")} failureKind FROM agent_jobs`).all() as JobEvidence[];
    const paused=!!db.prepare("SELECT 1 FROM kv WHERE key='archipelago_pause'").get() ||
      items.some(j=>j.state==="needs_review");
    return {items,paused};
  }finally{db.close();}
}
function validatePlan(plan:WorkloadPlan,scope:WorkloadScope,team:Team){
  const members=new Set(team.agentIds);
  if(!plan || !Array.isArray(plan.units)||!Array.isArray(plan.capacity)||
    new Set(plan.units.map(u=>u.id)).size!==plan.units.length ||
    new Set(plan.capacity.map(c=>c.agentId)).size!==plan.capacity.length)throw Error("Invalid workload plan");
  const number=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
  if(plan.units.some(u=>!members.has(u.ownerId)||!u.id||!u.kind||!number(u.arrivedAt)||
      !(u.dueAt===null||number(u.dueAt))||!(u.estimateMs===null||number(u.estimateMs))||
      typeof u.independent!=="boolean"||
      !(u.blocker===null||["buyer input","serial review","provider throttling","funding","carrier outage","paused","other"].includes(u.blocker)))||
    plan.capacity.some(c=>c.businessId!==scope.businessId||c.role!==scope.role||!members.has(c.agentId)||
      (team.roles && team.roles[c.agentId]!==scope.role)||c.kind!=="active"||!number(c.start)||!number(c.end)||c.end<c.start||!number(c.observedAt)||!c.source||
      !Array.isArray(c.unavailable)||!Array.isArray(c.commitments)||
      [...c.unavailable,...c.commitments].some(i=>!number(i.start)||!number(i.end)||i.end<i.start)))
    throw Error("Invalid workload evidence");
}
// The dispatch queue is the production source for transferable work. A claimed
// item or a subject with an established owner cannot become clone demand.
function queueAssessment(db:Database.Database,team:Team,scope:WorkloadScope,now:number,storeFor:(team:Team,id:string)=>string){
  if(!team.roles || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='business_work'").get())
    throw Error("No scoped workload evidence");
  type QueueRow={key:string;kind:string;action:string;eligible:string;claimant:string|null;jobId:string|null;
    state:string;dueAt:number;ownerId:string|null};
  const rows=db.prepare<[string],QueueRow>(`SELECT w.key,w.kind,w.action,w.eligible,w.claimant,w.jobId,w.state,w.dueAt,s.ownerId
    FROM business_work w JOIN business_work_subjects s
      ON s.businessId=w.businessId AND s.kind=w.kind AND s.subjectId=w.subjectId
    WHERE w.businessId=? ORDER BY w.key`).all(scope.businessId);
  const stores=new Map(team.agentIds.map(id=>[id,jobs(storeFor(team,id))]));
  const draining=drainingAgents(db,scope.businessId);
  const roleMembers=team.agentIds.filter(id=>team.roles?.[id]===scope.role);
  const observations:Observation[]=[];
  for(const row of rows){
    // A peer's onboarding exercise measures that peer alone. It cannot
    // establish the service time of transferable Business work.
    if(row.kind==="clone-rehearsal")continue;
    if(row.state!=="completed"||!row.claimant||!row.jobId||!roleMembers.some(id=>id===row.claimant || storeFor(team,id)===row.claimant && (JSON.parse(row.eligible) as string[]).includes(id)))continue;
    const job=[...stores.values()].flatMap(s=>s.items).find(j=>j.id===row.jobId);
    if(job?.state==="succeeded" && job.finished!==null && job.workMs>0)
      observations.push({kind:row.action,durationMs:job.workMs,finishedAt:job.finished});
  }
  const day=Math.floor(now/86400000)*86400000;
  const end=Math.max(day+86400000,...rows.filter(r=>r.dueAt!==noWorkDeadline).map(r=>r.dueAt));
  const scoped=rows.filter(r=>r.kind!=="clone-rehearsal" && (JSON.parse(r.eligible) as string[]).some(id=>roleMembers.includes(id)) &&
    !r.ownerId && !["order","thread"].includes(r.kind));
  const undated=new Set(scoped.filter(r=>r.dueAt===noWorkDeadline).map(r=>r.key));
  const transitions=db.prepare<[],{workKey:string;at:number;event:string}>(
    "SELECT workKey,at,event FROM business_work_events WHERE event IN ('arrived','completed') ORDER BY sequence").all()
    .filter(e=>undated.has(e.workKey));
  const arrivals=new Map(transitions.filter(e=>e.event==="arrived").map(e=>[e.workKey,e.at]));
  const events=transitions.map(e=>({at:e.at,kind:e.event==="arrived"?"arrival" as const:"completion" as const}));
  const privateReservations=new Set<{start:number;end:number}>();
  const capacity=roleMembers.map(id=>{
    const store=stores.get(id)!;
    const physical=storeFor(team,id);
    const unknownRunning=store.items.some(j=>j.state==="running" &&
      !rows.some(r=>r.claimant===physical && r.jobId===j.id));
    const commitments=rows.filter(r=>r.claimant && storeFor(team,r.claimant)===physical &&
      ["assigned","started","blocked"].includes(r.state)).map(r=>{
      // Private work still occupies its claimant's capacity. Without a
      // transferable estimate, reserve the remaining window conservatively.
      const samples=observations.filter(o=>r.kind!=="clone-rehearsal" && o.kind===r.action).map(o=>o.durationMs).sort((a,b)=>a-b);
      const job=store.items.find(j=>j.id===r.jobId);
      const start=job?.started??day;
      const interval={start,end:start+(samples[Math.floor(samples.length/2)]??Math.max(0,end-start))};
      if(r.kind==="clone-rehearsal")privateReservations.add(interval);
      return interval;
    });
    const current={businessId:scope.businessId,agentId:id,role:scope.role,start:day,end,
      observedAt:store.paused||unknownRunning||fleetPaused()?-1:day,
      source:"Scoped dispatch queue and current Agent availability",kind:"active" as const,
      unavailable:[],commitments};
    return retainDrainObligations([current],draining)[0];
  });
  // Logical baseline roles may share a physical Manager. Count that store once.
  const seen=new Set<string>();
  const unique=capacity.filter(c=>{
    const physical=storeFor(team,c.agentId);
    if(seen.has(physical))return false;
    seen.add(physical);return true;
  });
  const units=rows.filter(r=>r.kind!=="clone-rehearsal" && ["ready","blocked"].includes(r.state) &&
      (JSON.parse(r.eligible) as string[]).includes(scope.requesterId))
    .map(r=>{
      const samples=observations.filter(o=>o.kind===r.action).map(o=>o.durationMs).sort((a,b)=>a-b);
      const job=r.jobId?[...stores.values()].flatMap(s=>s.items).find(j=>j.id===r.jobId):undefined;
      const blocked=r.state==="blocked";
      const blocker=r.ownerId || ["order","thread"].includes(r.kind)?"serial review" as const:
        job?.failureKind==="budget"?"funding" as const:
        job?.failureKind==="definitive-throttle"?"provider throttling" as const:
        job?.state==="needs_review"?"other" as const:
        blocked?"other" as const:null;
      return {id:r.key,kind:r.action,dueAt:r.dueAt===noWorkDeadline?null:r.dueAt,
        estimateMs:samples.length?samples[Math.floor(samples.length/2)]:null,arrivedAt:arrivals.get(r.key)??day,
        independent:!r.ownerId && !["order","thread"].includes(r.kind),blocker};
    });
  // The exercise has no transferable duration estimate. Keep its claimant
  // occupied, and require a shortage even if that capacity becomes free now.
  const privateInFlight=rows.some(r=>r.kind==="clone-rehearsal" && r.claimant &&
    roleMembers.includes(r.claimant) && ["assigned","started","blocked"].includes(r.state));
  const input={...scope,now,units,capacity:unique,observations,events};
  if(privateInFlight){
    const optimistic=assessWorkload({...input,capacity:unique.map(c=>({...c,
      commitments:c.commitments.filter(i=>!privateReservations.has(i))}))});
    if(optimistic.recommendation==="clone"){
      // Preserve actual reservations in the evidence, while sizing only the
      // independent shortage that remains even with the peer immediately free.
      return {...assessWorkload(input),provenWindows:optimistic.windows,evidenceChange:"Current scoped dispatch queue."};
    }
  }
  const uncertainty=privateInFlight?["Duration of in-flight private rehearsal"]:[];
  return {...assessWorkload({...input,uncertainty}),evidenceChange:"Current scoped dispatch queue."};
}
export function createWorkloadEvidence(resolveTeams:()=>Team[]=teamRoster, storeFor:(team:Team,id:string)=>string=(_,id)=>id){
  function teamFor(scope:WorkloadScope,actorId:string){
    const team=resolveTeams().find(t=>t.businessId===scope.businessId);
    if(!team||!team.agentIds.includes(scope.requesterId)||
      (team.roles && team.roles[scope.requesterId]!==scope.role)||
      (actorId!==scope.requesterId&&actorId!==team.managerId))throw Error("Workload access denied");
    return team;
  }
  return {
    recordPlan(actorId:string,scope:WorkloadScope,plan:WorkloadPlan){
      const team=teamFor(scope,actorId);
      if(actorId!==team.managerId)throw Error("Manager required");
      validatePlan(plan,scope,team);
      const byOwner=new Map(team.agentIds.map(id=>[id,new Set(jobs(storeFor(team,id)).items.map(j=>j.id))]));
      if(plan.units.some(u=>(team.roles && team.roles[u.ownerId]!==scope.role)||!byOwner.get(u.ownerId)?.has(u.id)))throw Error("Unknown scoped Job");
      operationStore(true,db=>{init(db);db.prepare(`INSERT INTO workload_plans VALUES(?,?,?,?)
        ON CONFLICT(business,requester,role) DO UPDATE SET body=excluded.body`)
        .run(scope.businessId,scope.requesterId,scope.role,JSON.stringify(plan));});
    },
    read(actorId:string,scope:WorkloadScope,now:number,transaction?:Database.Database):WorkloadAssessment & {evidenceChange:string}{
      const team=teamFor(scope,actorId);
      if(!Number.isSafeInteger(now)||now<0)throw Error("Invalid assessment time");
      const readPlan=(db:Database.Database)=>{
        if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='workload_plans'").get())return undefined;
        const row=db.prepare("SELECT body FROM workload_plans WHERE business=? AND requester=? AND role=?")
          .get(scope.businessId,scope.requesterId,scope.role) as {body:string}|undefined;
        return row?JSON.parse(row.body) as WorkloadPlan:undefined;
      };
      const plan=transaction?readPlan(transaction):operationStore(false,readPlan);
      if(!plan){
        const readQueue=(db:Database.Database)=>queueAssessment(db,team,scope,now,storeFor);
        return transaction?readQueue(transaction):operationStore(false,readQueue);
      }
      validatePlan(plan,scope,team);
      const stores=new Map(team.agentIds.map(id=>[id,jobs(storeFor(team,id))]));
      const records=new Map([...stores].map(([id,store])=>[id,new Map(store.items.map(j=>[j.id,j]))]));
      const paused=fleetPaused();
      const draining=transaction?drainingAgents(transaction,scope.businessId):
        operationStore(false,db=>drainingAgents(db,scope.businessId));
      const observations:Observation[]=[],events:{at:number;kind:"arrival"|"completion"}[]=[];
      const additions=(team.approvedCapacity??[]).filter(c=>c.businessId===scope.businessId&&c.role===scope.role&&c.kind==="approved");
      const capacity=retainDrainObligations([...plan.capacity,...additions]
        .filter(c=>!paused && !stores.get(c.agentId)?.paused)
        .map(c=>({...c,commitments:[...c.commitments]})),draining);
      const units:WorkUnit[]=[];
      for(const u of plan.units){
        const job=records.get(u.ownerId)?.get(u.id);
        if(!job)throw Error("Missing scoped Job");
        events.push({at:u.arrivedAt,kind:"arrival"});
        if(job.state==="succeeded"&&job.finished!==null){
          events.push({at:job.finished,kind:"completion"});
          if(job.workMs>0)observations.push({kind:u.kind,durationMs:job.workMs,finishedAt:job.finished});
        }
        if(job.state==="running"){
          const c=capacity.find(c=>c.agentId===u.ownerId);
          const duration=u.estimateMs;
          if(c && duration!==null && job.started!==null)
            c.commitments.push({start:job.started,end:Math.max(now,job.started+duration)});
          else if(c) c.observedAt=-1;
        }else if(job.state==="queued" || job.state==="needs_review"){
          const blocker=u.blocker ?? (job.failureKind==="definitive-throttle"?"provider throttling":
            job.failureKind==="budget"?"funding":paused||stores.get(u.ownerId)?.paused?"paused":null);
          units.push({...u,blocker});
        }
      }
      const result=assessWorkload({...scope,now,units,capacity,observations,events});
      const recordChange=(db:Database.Database)=>{
        init(db);
        return db.transaction(()=>{
          const prior=db.prepare(`SELECT revision,body,reason FROM workload_assessments
            WHERE business=? AND requester=? AND role=? ORDER BY seq DESC LIMIT 1`)
            .get(scope.businessId,scope.requesterId,scope.role) as {revision:string;body:string;reason:string}|undefined;
          if(prior?.revision===result.revision)return prior.reason;
          const old=prior?JSON.parse(prior.body) as typeof result:undefined;
          const reason=!old?"First scoped workload observation.":
            JSON.stringify(old.blockers)!==JSON.stringify(result.blockers)?"Job blockers changed.":
            JSON.stringify(old.independent)!==JSON.stringify(result.independent)?"Independent queue changed.":
            JSON.stringify(old.windows)!==JSON.stringify(result.windows)?"Deadlines, durations or available capacity changed.":
            "Capacity or historical observations changed.";
          db.prepare(`INSERT INTO workload_assessments(business,requester,role,revision,reason,body)
            VALUES(?,?,?,?,?,?)`).run(scope.businessId,scope.requesterId,scope.role,result.revision,reason,JSON.stringify(result));
          return reason;
        }).immediate();
      };
      const change=transaction?recordChange(transaction):operationStore(true,recordChange);
      return {...result,evidenceChange:change};
    }
  };
}
export const workloadEvidence=createWorkloadEvidence();
