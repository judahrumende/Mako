import {revokeFinderGrants} from "./finder-grants.js";
import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import {join} from "node:path";
import type Database from "better-sqlite3";
import {openWorkspace} from "../agent/workspace.js";
import {agentDirectory,fleetDirectory,isAgentId} from "../fleet-paths.js";
import {loadAgent} from "../local-config.js";
import {approvedModelSpending} from "../inference/approved-model-spending.js";
import {remainingMonthlyAllowance} from "../state/provider-usage.js";
import {fleetPaused} from "../state/fleet-state.js";
import {commercialEnabled,operationStore} from "./commercial-mandate.js";
import {growthWorkerActive} from "./growth-service.js";
import {teamRoster,withCommercialJobs} from "./team-dispatch.js";

export const UNIVERSAL_ROLES = [
  "customer-finder","sales-assistant","delivery-coordinator","money-monitor","customer-care","offer-analyst",
] as const;
export type UniversalRole = typeof UNIVERSAL_ROLES[number];
export type BaselineStatus = "active" | "waiting" | "unavailable" | "paused" | "unfunded";
type Row = {assignmentId:string;businessId:string;managerId:string;role:UniversalRole;agentId:string;
  linkedAgentId:string|null;paused:number;resolution:string|null;createdAt:number};
export type BaselineAssignment = Omit<Row,"paused"|"resolution"> & {status:BaselineStatus;reason:string};
type Team = {businessId:string;managerId:string;key:string;members:string[]};
type Eligibility = {businessId:string;managerId:string;eligible:boolean;reason:string;status?:"paused"|"unavailable"|"unfunded"};

const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0,24);
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS baseline_assignments(
    assignmentId TEXT PRIMARY KEY,businessId TEXT NOT NULL,managerId TEXT NOT NULL,role TEXT NOT NULL,
    agentId TEXT NOT NULL UNIQUE,linkedAgentId TEXT UNIQUE,paused INTEGER NOT NULL DEFAULT 0,
    resolution TEXT,createdAt INTEGER NOT NULL,UNIQUE(businessId,role));
    CREATE TABLE IF NOT EXISTS baseline_history(
      assignmentId TEXT PRIMARY KEY,businessId TEXT NOT NULL,managerId TEXT NOT NULL,
      role TEXT NOT NULL,agentId TEXT NOT NULL,createdAt INTEGER NOT NULL);`);
}
function has(db:Database.Database,table:string){
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}
function businesses(db:Database.Database):Team[]{
  if(!has(db,"ventures"))return [];
  const roster=teamRoster();
  return db.prepare<[string],{businessId:string;managerId:string;key:string;index:number}>(`
    SELECT v.id businessId,v.managerId,v.key,CAST(r.key AS INTEGER) AS "index"
    FROM json_each(?) r JOIN ventures v ON v.key=json_extract(r.value,'$.businessId')
      AND v.managerId=json_extract(r.value,'$.managerId')
    WHERE v.state!='retired' AND v.managerId IS NOT NULL ORDER BY v.id
  `).all(JSON.stringify(roster)).map(v=>({...v,members:roster[v.index].agentIds}));
}
function eligibility(team:Team):Eligibility{
  const result=(eligible:boolean,reason:string,status?:Eligibility["status"]):Eligibility=>({businessId:team.businessId,managerId:team.managerId,eligible,reason,status});
  if(fleetPaused() || !commercialEnabled())return result(false,"Commercial operation is paused.","paused");
  try{
    if(!growthWorkerActive(team.managerId))return result(false,"Manager funding is unavailable.","unfunded");
    const config=loadAgent(agentDirectory(team.managerId));
    const model=approvedModelSpending(config).monetary;
    if(model?.provider!=="openai" || !model.automatic)return result(false,"Manager has no approved automatic API allowance.","unfunded");
    const funded=withCommercialJobs(team.managerId,(_,db)=>remainingMonthlyAllowance(db,model.budget)>=model.budget.maxRequestNanos,true);
    return funded ? result(true,"Manager is eligible.") : result(false,"Manager allowance is exhausted.","unfunded");
  }catch(error){
    return error instanceof Error && error.message==="Agent paused"
      ? result(false,"Manager is paused or requires review.","paused")
      : result(false,"Manager is unavailable.","unavailable");
  }
}
type ManifestRole = {business:string;role:string;agent:string};
function legacyRoles():ManifestRole[]{
  const root=fleetDirectory();
  if(!existsSync(join(root,"skill-roles.json")))return [];
  const data:unknown=JSON.parse(openWorkspace(root,512*1024).read("skill-roles.json"));
  if(!data || typeof data!=="object" || !("roles" in data) || !Array.isArray(data.roles))throw Error("Review role manifest.");
  return data.roles.filter((r):r is ManifestRole=>!!r && typeof r==="object" &&
    typeof r.business==="string" && typeof r.role==="string" && typeof r.agent==="string" && isAgentId(r.agent));
}
function describe(row:Row,team:Team|undefined,finderPaused:boolean,access?:Eligibility):BaselineAssignment{
  const {paused,resolution,...fields}=row;
  const state=(status:BaselineStatus,reason:string):BaselineAssignment=>({...fields,status,reason});
  if(paused || finderPaused || fleetPaused())return state("paused","Assignment or commercial operation is paused.");
  if(!team || team.managerId!==row.managerId)return state("unavailable","Business or Manager changed. Review reporting lines.");
  access ??= eligibility(team);
  if(!access.eligible)return state(access.status??"unavailable",access.reason);
  if(resolution)return state("unavailable",resolution);
  if(row.linkedAgentId){
    if(!team.members.includes(row.linkedAgentId))return state("unavailable","Linked Agent is no longer assigned to this Manager.");
    try{
      const linked=row.linkedAgentId;
      const running=withCommercialJobs(linked,jobs=>!!jobs.running(),true);
      return running ? state("active","Assigned Agent has running work.") : state("waiting","Assigned Agent is waiting for work.");
    }catch(error){
      return state(error instanceof Error && error.message==="Agent paused"?"paused":"unavailable",
        "Assigned Agent is paused or unavailable.");
    }
  }
  return state("waiting","Baseline role is available for scoped Manager work.");
}

// One assignment per Business and role. Existing assignments and handoffs are
// never replaced by reconciliation, including when a Manager changes.
export function reconcileBaselineTeams(now:number):BaselineAssignment[]{
  if(!Number.isSafeInteger(now)||now<=0)throw Error("Invalid review time.");
  operationStore(true,db=>{
    schema(db);
    const teams=businesses(db);
    for(const team of teams){
      if(!eligibility(team).eligible)continue;
      db.transaction(()=>{
        const current=db.prepare<[string,string,string]>(
          "SELECT 1 FROM ventures WHERE id=? AND managerId=? AND key=? AND state!='retired'")
          .get(team.businessId,team.managerId,team.key);
        if(!current || !eligibility(team).eligible)return;
        let manifest:ManifestRole[];
        try{manifest=legacyRoles();}catch{return;}
        const finder=has(db,"customer_finders") ? db.prepare<[string,string],{id:string}>(
          "SELECT id FROM customer_finders WHERE businessId=? AND managerId=?").get(team.businessId,team.managerId) : undefined;
        for(const role of UNIVERSAL_ROLES){
          if(db.prepare("SELECT 1 FROM baseline_assignments WHERE businessId=? AND role=?").get(team.businessId,role))continue;
          const candidates=[...new Set(manifest.filter(r=>
            (r.business===team.businessId || r.business===team.key) && r.role===role &&
              team.members.includes(r.agent)).map(r=>r.agent))];
          const linkedAgentId=candidates.length===1?candidates[0]:null;
          const resolution=candidates.length>1?"Multiple legacy Agents match this role. Resolve the assignment.":null;
          const assignmentId=role==="customer-finder" && finder ? finder.id : "baseline-"+hash([team.businessId,role]);
          const agentId=linkedAgentId ?? (role==="customer-finder" && finder ? finder.id : "role-"+hash([team.businessId,role]));
          const row={assignmentId,businessId:team.businessId,managerId:team.managerId,role,agentId,
            linkedAgentId,paused:0,resolution,createdAt:now};
          db.prepare(`INSERT INTO baseline_assignments
            VALUES(@assignmentId,@businessId,@managerId,@role,@agentId,@linkedAgentId,@paused,@resolution,@createdAt)`).run(row);
          db.prepare(`INSERT INTO baseline_history VALUES(@assignmentId,@businessId,@managerId,@role,@agentId,@createdAt)`).run(row);
        }
      }).immediate();
    }
  });
  return baselineRoster();
}
export function baselineRoster(businessId?:string):BaselineAssignment[]{
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return [];
  return operationStore(false,db=>{
    if(!has(db,"baseline_assignments"))return [];
    const teams=new Map(businesses(db).map(t=>[t.businessId,t]));
    const rows=db.prepare<[string|null,string|null],Row>(`SELECT * FROM baseline_assignments
      WHERE (? IS NULL OR businessId=?) ORDER BY businessId,role`).all(businessId??null,businessId??null);
    const access=new Map<string,Eligibility>();
    for(const id of new Set(rows.map(row=>row.businessId))){
      const team=teams.get(id);
      if(team)access.set(id,eligibility(team));
    }
    const pausedFinders=new Set(has(db,"customer_finders") ? db.prepare<[],{businessId:string}>(
      "SELECT businessId FROM customer_finders WHERE paused=1").all().map(r=>r.businessId) : []);
    return rows.map(row=>describe(row,teams.get(row.businessId),
      row.role==="customer-finder" && pausedFinders.has(row.businessId),access.get(row.businessId)));
  });
}
export function baselineTeamEligibility():Eligibility[]{
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return [];
  return operationStore(false,db=>{
    if(!has(db,"ventures"))return [];
    const teams=new Map(businesses(db).map(t=>[t.businessId,t]));
    return db.prepare<[],{id:string;managerId:string;key:string}>(
      "SELECT id,managerId,key FROM ventures WHERE state!='retired' ORDER BY id").all().map(v=>{
      const team=teams.get(v.id);
      return team?eligibility(team):{businessId:v.id,managerId:v.managerId,eligible:false,
        reason:"No confirmed funded Manager for this Business."};
    });
  });
}
export function setBaselinePaused(businessId:string,role:UniversalRole,paused:boolean){
  if(!UNIVERSAL_ROLES.includes(role) || typeof paused!=="boolean")throw Error("Invalid baseline assignment.");
  operationStore(true,db=>{
    schema(db);
    db.transaction(()=>{
      const result=db.prepare("UPDATE baseline_assignments SET paused=? WHERE businessId=? AND role=?").run(+paused,businessId,role);
      if(!result.changes)throw Error("Baseline assignment not found.");
      if(role==="customer-finder" && paused)revokeFinderGrants(db,businessId);
      if(role==="customer-finder" && has(db,"customer_finders"))
        db.prepare("UPDATE customer_finders SET paused=? WHERE businessId=?").run(+paused,businessId);
    }).immediate();
  });
}

// Resolve an ambiguous legacy match only to a currently assigned, explicitly
// identified Agent. The original assignment and its history keep their IDs.
export function resolveBaselineMatch(businessId:string,role:UniversalRole,agentId:string){
  if(!UNIVERSAL_ROLES.includes(role) || !isAgentId(agentId))throw Error("Invalid baseline assignment.");
  operationStore(true,db=>db.transaction(()=>{
    schema(db);
    const row=db.prepare<[string,string],Row>("SELECT * FROM baseline_assignments WHERE businessId=? AND role=?").get(businessId,role);
    const team=businesses(db).find(t=>t.businessId===businessId && t.managerId===row?.managerId);
    const match=team && legacyRoles().some(r=>(r.business===businessId || r.business===team.key) && r.role===role && r.agent===agentId);
    if(!row?.resolution || !team || !eligibility(team).eligible || !team.members.includes(agentId) || !match)
      throw Error("No eligible legacy match.");
    db.prepare("UPDATE baseline_assignments SET linkedAgentId=?,resolution=NULL WHERE assignmentId=?").run(agentId,row.assignmentId);
  }).immediate());
}
