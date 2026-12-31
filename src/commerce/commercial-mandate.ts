import type Database from "better-sqlite3";
import {operationStore} from "./commercial-store.js";
import { createHash,randomUUID } from "node:crypto";
import {existsSync} from "node:fs";
import { join } from "node:path";
import { agentDirectory, fleetDirectory } from "../fleet-paths.js";
import { loadAgent } from "../local-config.js";
import { providerCapabilities } from "../inference/provider-capabilities.js";
import { readFinanceOverview } from "../manual-finance.js";
import { emergencyLockdownActive, fleetPaused } from "../state/fleet-state.js";
import { startCommercialClockIfReady } from "./commercial-launch-clock.js";

type Mandate = { launch:number; enabled:number; revision:number; binding:string; lastCheck:number|null; report:string|null;
  term_run_id?:string|null; term_version?:number|null; term_started_at?:number|null; expires_at?:number|null };
export {operationStore,withOperationReadSnapshot} from "./commercial-store.js";
const commercialTermVersion=1;
const commercialTermDays=30;
const day=86_400_000;
function current(db:Database.Database){
  return db.prepare<[],Mandate>("SELECT * FROM operation WHERE id=1").get();
}
export function commercialTermExpiresAt(startedAt:number){
  if(!Number.isSafeInteger(startedAt)||startedAt<0||!Number.isSafeInteger(startedAt+commercialTermDays*day))
    throw Error("Invalid commercial term start.");
  return startedAt+commercialTermDays*day;
}
export function commercialTermActive(term:{launch?:number;term_run_id?:string|null;term_version?:number|null;term_started_at?:number|null;expires_at?:number|null},now=Date.now()){
  return Number.isSafeInteger(now)&&now>=0&&typeof term.term_run_id==="string"&&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(term.term_run_id)&&
    term.term_version===commercialTermVersion&&Number.isSafeInteger(term.term_started_at)&&term.term_started_at!>=1&&now>=term.term_started_at!&&Number.isSafeInteger(term.launch)&&term.launch!<=term.term_started_at!&&
    term.term_started_at!<=Number.MAX_SAFE_INTEGER-commercialTermDays*day&&
    term.expires_at===term.term_started_at!+commercialTermDays*day&&now<term.expires_at;
}
export function commercialTermForActivation(prior:Mandate|undefined,now:number,runId=randomUUID()):Required<Pick<Mandate,"launch"|"term_run_id"|"term_version"|"term_started_at"|"expires_at">>{
  if(commercialTermActive(prior??{},now))return {launch:prior!.launch,term_run_id:prior!.term_run_id!,
    term_version:prior!.term_version!,term_started_at:prior!.term_started_at!,expires_at:prior!.expires_at!};
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(runId))throw Error("Invalid commercial run identity.");
  return {launch:prior?.launch??now,term_run_id:runId,term_version:commercialTermVersion,term_started_at:now,expires_at:commercialTermExpiresAt(now)};
}
export function commercialTermAllowsDeliveredOrder(order:{commercialRunId?:string|null;commercialTermVersion?:number|null;
  commercialTermStartedAt?:number|null;commercialTermExpiresAt?:number|null;issuedAt:number;transmittedAt?:number|null},now=Date.now()){
  const startedAt=order.commercialTermStartedAt,expiresAt=order.commercialTermExpiresAt,transmittedAt=order.transmittedAt;
  return typeof order.commercialRunId==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(order.commercialRunId)&&
    order.commercialTermVersion===commercialTermVersion&&Number.isSafeInteger(startedAt)&&startedAt!>=1&&
    startedAt!<=Number.MAX_SAFE_INTEGER-commercialTermDays*day&&expiresAt===startedAt!+commercialTermDays*day&&
    Number.isSafeInteger(order.issuedAt)&&order.issuedAt>=startedAt!&&order.issuedAt<expiresAt&&
    order.issuedAt<=Number.MAX_SAFE_INTEGER-90*day&&
    Number.isSafeInteger(transmittedAt)&&transmittedAt!>=order.issuedAt&&transmittedAt!<expiresAt&&Number.isSafeInteger(now)&&now>=transmittedAt!&&
    Number.isSafeInteger(now)&&now>=0&&now<order.issuedAt+90*day;
}
export function commercialTermAuthorizesOrder(mandate:Mandate|undefined,order:{commercialRunId?:string|null;commercialTermVersion?:number|null;
  commercialTermStartedAt?:number|null;commercialTermExpiresAt?:number|null;issuedAt:number},now=Date.now()){
  return mandate?.enabled===1&&commercialTermActive(mandate,now)&&order.commercialRunId===mandate.term_run_id&&
    order.commercialTermVersion===mandate.term_version&&order.commercialTermStartedAt===mandate.term_started_at&&
    order.commercialTermExpiresAt===mandate.expires_at&&Number.isSafeInteger(order.issuedAt)&&
    order.issuedAt>=mandate.term_started_at!&&order.issuedAt<=now&&order.issuedAt<mandate.expires_at!;
}
export function commercialMandate(){
  return existsSync(join(fleetDirectory(),"commercial-operation.db")) ? operationStore(false,current) : undefined;
}

// Bind the approval to the receiving account and Chief's existing API limits.
// No account details or keys are exposed to the browser or copied to this store.
export function commercialChecks(){
  const blockers:string[]=[];
  if(process.env.ARCHIPELAGO_FIXTURE_URL || process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN) blockers.push("Use the main local workspace.");
  if(fleetPaused()) blockers.push("Resume fleet automation.");
  if(emergencyLockdownActive()) blockers.push("Emergency lockdown is active.");
  const {bank,budget}=readFinanceOverview(null);
  if(!bank) blockers.push("Save the approved receiving account in Finance.");
  if(!budget.configured || budget.reserveCents<1000 || budget.reserveShortfallCents!==0)
    blockers.push("Fund the budget and protect at least A$10 in Finance.");
  let limits;
  try{
    const dir=agentDirectory("chief-of-staff");
    const config=loadAgent(dir);
    const cap=providerCapabilities(config,dir);
    if(cap.canAuthorizeWork && cap.policy.monetary?.provider==="openai") limits=cap.policy.monetary.budget;
    else blockers.push("Enable capped OpenAI API jobs for the Chief.");
  }catch{blockers.push("Set up the Chief of Staff.");}
  const binding=createHash("sha256").update(JSON.stringify([bank,limits])).digest("hex");
  return {blockers,binding,limits};
}
export function commercialEnabled(now=Date.now()){
  try{
    const m=commercialMandate();
    if(m?.enabled!==1||!commercialTermActive(m,now)) return false;
    const check=commercialChecks();
    return check.blockers.length===0 && check.binding===m.binding;
  }catch{return false;}
}
export function decideOperation(enable:boolean,revision:number,confirmation:boolean,now=Date.now()){
  if(enable && confirmation!==true) throw Error("Owner approval required.");
  if(!Number.isSafeInteger(now)||now<1)throw Error("Invalid operation time.");
  return operationStore(true,db=>db.transaction(()=>{
    const prior=current(db);
    if((prior?.revision??0)!==revision) throw Error("Operation changed. Refresh before continuing.");
    let binding=prior?.binding;
    let launch=prior?.launch??now;
    let runId=prior?.term_run_id??null;
    let termVersion=prior?.term_version??null;
    let termStartedAt=prior?.term_started_at??null;
    let expiresAt=prior?.expires_at??null;
    if(enable){
      const checks=commercialChecks();
      if(checks.blockers.length) throw Error("Complete setup first.");
      binding=checks.binding;
      const term=commercialTermForActivation(prior,now);
      launch=term.launch;runId=term.term_run_id;termVersion=term.term_version;
      termStartedAt=term.term_started_at;expiresAt=term.expires_at;
    }
    if(!binding) throw Error("No operation to stop.");
    db.prepare("INSERT INTO decisions VALUES(?,?,?,?)").run(revision+1,now,+enable,binding);
    db.prepare(`INSERT INTO operation(id,launch,enabled,revision,binding,lastCheck,report,term_run_id,term_version,term_started_at,expires_at)
      VALUES(1,?,?,?,?,NULL,NULL,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET launch=excluded.launch,enabled=excluded.enabled,revision=excluded.revision,
      binding=excluded.binding,lastCheck=NULL,report=NULL,term_run_id=excluded.term_run_id,
      term_version=excluded.term_version,term_started_at=excluded.term_started_at,expires_at=excluded.expires_at`)
      .run(launch,+enable,revision+1,binding,runId,termVersion,termStartedAt,expiresAt);
  }).immediate());
  if(enable) startCommercialClockIfReady(now);
}
export function saveOperationReport(revision:number,now:number,report:unknown){
  operationStore(true,db=>db.prepare("UPDATE operation SET lastCheck=?,report=? WHERE revision=? AND enabled=1")
    .run(now,JSON.stringify(report),revision));
}
