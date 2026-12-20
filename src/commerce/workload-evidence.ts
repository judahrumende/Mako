import Database from "better-sqlite3";
import {lstatSync} from "node:fs";
import {agentDirectory,stateFile} from "../local-config.js";
import {operationStore} from "./commercial-store.js";
import {fleetPaused} from "../state/fleet-state.js";
import {teamRoster} from "./team-dispatch.js";
import {assessWorkload,type WorkUnit,type WorkCapacity,type Observation} from "./workload-assessment.js";

export type WorkloadTeam={businessId:string;managerId:string;agentIds:string[];roles?:Record<string,string>;approvedCapacity?:WorkCapacity[]};
type Team=WorkloadTeam;
export type WorkloadScope={businessId:string;requesterId:string;role:string};
export type WorkloadPlan={units:(WorkUnit & {ownerId:string})[];capacity:WorkCapacity[]};
type JobEvidence={id:string;state:string;started:number|null;finished:number|null;workMs:number;failureKind:string|null};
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
      !(u.blocker===null||["buyer input","serial review","provider throttling","funding","carrier outage","other"].includes(u.blocker)))||
    plan.capacity.some(c=>c.businessId!==scope.businessId||c.role!==scope.role||!members.has(c.agentId)||
      (team.roles && team.roles[c.agentId]!==scope.role)||c.kind!=="active"||!number(c.start)||!number(c.end)||c.end<c.start||!number(c.observedAt)||!c.source||
      !Array.isArray(c.unavailable)||!Array.isArray(c.commitments)||
      [...c.unavailable,...c.commitments].some(i=>!number(i.start)||!number(i.end)||i.end<i.start)))
    throw Error("Invalid workload evidence");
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
    read(actorId:string,scope:WorkloadScope,now:number){
      const team=teamFor(scope,actorId);
      if(!Number.isSafeInteger(now)||now<0)throw Error("Invalid assessment time");
      const plan=operationStore(false,db=>{
        if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='workload_plans'").get())return undefined;
        const row=db.prepare("SELECT body FROM workload_plans WHERE business=? AND requester=? AND role=?")
          .get(scope.businessId,scope.requesterId,scope.role) as {body:string}|undefined;
        return row?JSON.parse(row.body) as WorkloadPlan:undefined;
      });
      if(!plan)throw Error("No scoped workload evidence");
      validatePlan(plan,scope,team);
      const stores=new Map(team.agentIds.map(id=>[id,jobs(storeFor(team,id))]));
      const records=new Map([...stores].map(([id,store])=>[id,new Map(store.items.map(j=>[j.id,j]))]));
      const paused=fleetPaused();
      const observations:Observation[]=[],events:{at:number;kind:"arrival"|"completion"}[]=[];
      const additions=(team.approvedCapacity??[]).filter(c=>c.businessId===scope.businessId&&c.role===scope.role&&c.kind==="approved");
      const capacity=[...plan.capacity,...additions].filter(c=>!paused && !stores.get(c.agentId)?.paused)
        .map(c=>({...c,commitments:[...c.commitments]}));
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
      const change=operationStore(true,db=>{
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
      });
      return {...result,evidenceChange:change};
    }
  };
}
export const workloadEvidence=createWorkloadEvidence();
