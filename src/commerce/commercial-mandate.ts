import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { agentDirectory, fleetDirectory } from "../fleet-paths.js";
import { loadAgent } from "../local-config.js";
import { providerCapabilities } from "../inference/provider-capabilities.js";
import { readFinanceOverview } from "../manual-finance.js";
import { fleetPaused } from "../state/fleet-state.js";
import { startCommercialClockIfReady } from "./commercial-launch-clock.js";

type Mandate = { launch:number; enabled:number; revision:number; binding:string; lastCheck:number|null; report:string|null };
const file = () => join(fleetDirectory(),"commercial-operation.db");
// Synchronous, read-only projections may reuse a single connection for nested
// readers. Writes always use their own connection and never join this scope.
let readSnapshot:Database.Database|undefined;
export function withOperationReadSnapshot<T>(action:()=>T):T{
  if(readSnapshot)return action();
  return operationStore(false,db=>db.transaction(()=>{
    readSnapshot=db;
    try{return action();}finally{readSnapshot=undefined;}
  })());
}
export function operationStore<T>(write:boolean, action:(db:Database.Database)=>T) {
  if(!write && readSnapshot)return action(readSnapshot);
  if (existsSync(file()) && !lstatSync(file()).isFile()) throw Error("Check the operation store.");
  if(write) mkdirSync(fleetDirectory(),{recursive:true,mode:0o700});
  const db=new Database(file(),{readonly:!write});
  try{
    if(write) db.exec(`CREATE TABLE IF NOT EXISTS operation (
      id INTEGER PRIMARY KEY CHECK(id=1), launch INTEGER NOT NULL, enabled INTEGER NOT NULL,
      revision INTEGER NOT NULL, binding TEXT NOT NULL, lastCheck INTEGER, report TEXT);
      CREATE TABLE IF NOT EXISTS decisions(revision INTEGER PRIMARY KEY, at INTEGER, enabled INTEGER, binding TEXT);`);
    return action(db);
  }finally{db.close();}
}
function current(db:Database.Database){
  return db.prepare<[],Mandate>("SELECT * FROM operation WHERE id=1").get();
}
export function commercialMandate(){
  return existsSync(file()) ? operationStore(false,current) : undefined;
}

// Bind the approval to the receiving account and Chief's existing API limits.
// No account details or keys are exposed to the browser or copied to this store.
export function commercialChecks(){
  const blockers:string[]=[];
  if(process.env.ARCHIPELAGO_FIXTURE_URL || process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN) blockers.push("Use the main local workspace.");
  if(fleetPaused()) blockers.push("Resume fleet automation.");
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
export function commercialEnabled(){
  try{
    const m=commercialMandate();
    if(m?.enabled!==1) return false;
    const check=commercialChecks();
    return check.blockers.length===0 && check.binding===m.binding;
  }catch{return false;}
}
export function decideOperation(enable:boolean,revision:number,confirmation:boolean,now=Date.now()){
  if(enable && confirmation!==true) throw Error("Owner approval required.");
  return operationStore(true,db=>db.transaction(()=>{
    const prior=current(db);
    if((prior?.revision??0)!==revision) throw Error("Operation changed. Refresh before continuing.");
    let binding=prior?.binding;
    if(enable){
      const checks=commercialChecks();
      if(checks.blockers.length) throw Error("Complete setup first.");
      binding=checks.binding;
    }
    if(!binding) throw Error("No operation to stop.");
    db.prepare("INSERT INTO decisions VALUES(?,?,?,?)").run(revision+1,now,+enable,binding);
    db.prepare(`INSERT INTO operation VALUES(1,?,?,?,?,NULL,NULL)
      ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision,
      binding=excluded.binding, lastCheck=NULL, report=NULL`).run(now,+enable,revision+1,binding);
  }).immediate());
  if(enable) startCommercialClockIfReady(now);
}
export function saveOperationReport(revision:number,now:number,report:unknown){
  operationStore(true,db=>db.prepare("UPDATE operation SET lastCheck=?,report=? WHERE revision=? AND enabled=1")
    .run(now,JSON.stringify(report),revision));
}
