import type Database from "better-sqlite3";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-store.js";
import type {UniversalRole} from "./baseline-roster.js";

export type CaseBinding={jobId:string;caseId:string;revision:string;role:UniversalRole;agentId:string;managerId:string;businessId:string};
const has=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
export function hasCaseJob(jobId:string){
  if(!/^(commercial-work-|commercial-team-case-)/.test(jobId) || !existsSync(join(fleetDirectory(),"commercial-operation.db")))return false;
  return operationStore(false,db=>has(db,"universal_case_jobs") &&
    !!db.prepare("SELECT 1 FROM universal_case_jobs WHERE jobId=?").get(jobId));
}
export function currentIntake(db:Database.Database,id:string){
  return !has(db,"universal_intake") || !db.prepare("SELECT 1 FROM universal_intake WHERE caseId=? AND active=0").get(id);
}
export function currentCaseBinding(jobId:string):CaseBinding|undefined{
  if(!/^(commercial-work-|commercial-team-case-)/.test(jobId) || !existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  return operationStore(false,db=>{
    if(!has(db,"universal_case_jobs") || !has(db,"baseline_assignments"))return;
    const b=db.prepare<[string],CaseBinding>("SELECT * FROM universal_case_jobs WHERE jobId=?").get(jobId);
    if(!b || !currentIntake(db,b.caseId))return;
    const valid=db.prepare(`SELECT 1 FROM universal_cases c JOIN baseline_assignments a
      ON a.businessId=c.businessId AND a.managerId=c.managerId
      WHERE c.id=? AND c.revision=? AND c.businessId=? AND c.managerId=?
        AND a.role=? AND a.agentId=? AND a.paused=0 AND a.resolution IS NULL`)
      .get(b.caseId,b.revision,b.businessId,b.managerId,b.role,b.agentId);
    if(!valid)return;
    if(b.role==="customer-finder" && has(db,"customer_finders") &&
      db.prepare("SELECT 1 FROM customer_finders WHERE businessId=? AND paused=1").get(b.businessId))return;
    return b;
  });
}
