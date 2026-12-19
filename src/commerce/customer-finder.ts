import { recordBuyerObservationsInStore } from "./portfolio-buyers.js";
// A Finder is a deterministic, non-credentialed role. Its only output is a
// scoped evidence handoff. Paid source access remains with the source adapter.
import { createHash } from "node:crypto";
import { requestDisposition } from "./public-request-records.js";
import type Database from "better-sqlite3";
import type { Role } from "../skills/role-skills.js";
import { agentDirectory, loadAgent } from "../local-config.js";
import { approvedModelSpending } from "../inference/approved-model-spending.js";
import { fleetPaused } from "../state/fleet-state.js";
import { remainingMonthlyAllowance } from "../state/provider-usage.js";
import { commercialEnabled, operationStore } from "./commercial-mandate.js";
import { teamRoster, withCommercialJobs } from "./team-dispatch.js";
import { growthWorkerActive } from "./growth-service.js";

type Store = Database.Database;
type Assignment = {
  businessId:string; id:string; managerId:string; generation:number; paused:number;
};
export type FinderStatus = "active" | "paused" | "unavailable" | "unfunded" | "unprovisioned";
export type FinderAssignment = Omit<Assignment,"paused"> & { status:FinderStatus; locallyPaused:boolean; manifest:Role };
export type ProspectHandoff = {
  identity:string; aliases?:string[]; intentKey?:string; source:string; observedAt:number; fit:string; need:string;
  contact:"unknown"|"allowed"|"denied";
  disposition?:string; deadline?:number; permission?:string;
};

function schema(db:Store) {
  db.exec(`CREATE TABLE IF NOT EXISTS customer_finders(
    businessId TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, managerId TEXT NOT NULL,
    generation INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS customer_finder_history(
      id TEXT PRIMARY KEY, businessId TEXT NOT NULL, managerId TEXT NOT NULL,
      generation INTEGER NOT NULL, createdAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS finder_handoffs(
      businessId TEXT NOT NULL, identity TEXT NOT NULL, finderId TEXT NOT NULL,
      evidence TEXT NOT NULL, PRIMARY KEY(businessId,identity));
    CREATE TABLE IF NOT EXISTS finder_handoff_events(
      businessId TEXT NOT NULL, identity TEXT NOT NULL, source TEXT NOT NULL, observedAt INTEGER NOT NULL,
      finderId TEXT NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY(businessId,identity,source,observedAt));`);
}
function identity(businessId:string,generation:number) {
  return "finder-"+createHash("sha256").update(JSON.stringify([businessId,generation])).digest("hex").slice(0,24);
}
function record(db:Store, row:Assignment) {
  db.prepare("INSERT INTO customer_finder_history VALUES(?,?,?,?,?)")
    .run(row.id,row.businessId,row.managerId,row.generation,Date.now());
}
// Only a confirmed funded Team has a real Manager. Speculative ventures
// and proposed workers do not create Finder identities.
function operatingTeams(db:Store) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='ventures'").get()) return [];
  const find = db.prepare<[string,string],{id:string}>(
    "SELECT id FROM ventures WHERE key=? AND managerId=? AND state!='retired'");
  return teamRoster().flatMap(team => {
    const business = find.get(team.businessId,team.managerId);
    return business ? [{businessId:business.id,managerId:team.managerId}] : [];
  });
}
function describe(row:Assignment, teams:ReturnType<typeof operatingTeams>):FinderAssignment {
  let status:FinderStatus="active";
  if (row.paused || fleetPaused() || !commercialEnabled()) status="paused";
  else if (!teams.some(t=>t.businessId===row.businessId && t.managerId===row.managerId)) status="unavailable";
  else {
    try {
      if (!growthWorkerActive(row.managerId)) status="unfunded";
      else {
        const model=approvedModelSpending(loadAgent(agentDirectory(row.managerId))).monetary;
        if (model?.provider!=="openai" || !model.automatic) status="unfunded";
        else if (!withCommercialJobs(row.managerId,(_,db)=>
          remainingMonthlyAllowance(db,model.budget)>=model.budget.maxRequestNanos,true)) status="unfunded";
      }
    } catch { status="unavailable"; }
  }
  const {paused:_,...fields}=row;
  return {...fields,status,locallyPaused:!!row.paused,manifest:{business:row.businessId,role:"customer-finder",agent:row.id,skills:[]}};
}

export function reconcileCustomerFinders(includeStatus=true):FinderAssignment[] {
  return operationStore(true,db=>{
    schema(db);
    const teams=operatingTeams(db);
    return db.transaction(()=>{
      for (const team of teams) {
        const existing=db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(team.businessId);
        if (!existing) {
          const row={...team,id:identity(team.businessId,1),generation:1,paused:0};
          db.prepare("INSERT INTO customer_finders VALUES(@businessId,@id,@managerId,@generation,@paused)").run(row);
          record(db,row);
        } else if (existing.managerId!==team.managerId) {
          const row={...existing,...team,generation:existing.generation+1};
          row.id=identity(row.businessId,row.generation);
          db.prepare("UPDATE customer_finders SET id=@id,managerId=@managerId,generation=@generation WHERE businessId=@businessId").run(row);
          record(db,row);
        }
      }
      if (!includeStatus) return [];
      return teams.map(t=>describe(db.prepare<[string],Assignment>(
        "SELECT * FROM customer_finders WHERE businessId=?").get(t.businessId)!,teams));
    }).immediate();
  });
}

// Reading never creates a role. A missing assignment remains visible until
// the scheduler has reconciled the operating Team.
export function finderAssignment(businessId:string):FinderAssignment|undefined {
  try {
    return operationStore(false,db=>{
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get()) return;
      const row=db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(businessId);
      return row && describe(row,operatingTeams(db));
    });
  } catch { return undefined; }
}

export function finderStatus(offset=0) {
  if (!Number.isSafeInteger(offset) || offset<0) throw Error("Invalid page.");
  return operationStore(false,db=>{
    const teams=operatingTeams(db);
    const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get();
    return {total:teams.length,items:teams.slice(offset,offset+20).map(t=> {
      const row=!!exists && db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(t.businessId);
      return row ? describe(row,teams) : {...t,status:"unprovisioned" as const};
    })};
  });
}

export function pauseCustomerFinder(businessId:string,paused:boolean) {
  if (typeof paused!=="boolean") throw Error("Choose a pause state.");
  return operationStore(true,db=>{
    schema(db);
    if (!db.prepare("UPDATE customer_finders SET paused=? WHERE businessId=?").run(+paused,businessId).changes)
      throw Error("Unknown Finder.");
    return finderAssignment(businessId);
  });
}

// Rotation invalidates old leases while retaining evidence and source keys.
export function replaceCustomerFinder(businessId:string) {
  return operationStore(true,db=>{
    schema(db);
    const teams=operatingTeams(db);
    if (!teams.some(t=>t.businessId===businessId)) throw Error("No operating Team.");
    return db.transaction(()=>{
      const old=db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(businessId);
      if (!old) throw Error("Unknown Finder.");
      const row={...old,generation:old.generation+1};
      row.id=identity(businessId,row.generation);
      db.prepare("UPDATE customer_finders SET id=@id,generation=@generation WHERE businessId=@businessId").run(row);
      record(db,row);
      return describe(row,teams);
    }).immediate();
  });
}

function validText(value:unknown,max:number):value is string {
  return typeof value==="string" && value.length>0 && value.length<=max && !/[\x00-\x1f]/.test(value);
}

// The source adapter supplies independently verified evidence and permission.
// Batches share one authority check. Identity stays stable across replacements.
export function handoffProspects(businessId:string,finderId:string,prospects:ProspectHandoff[]) {
  if (!Array.isArray(prospects) || !prospects.length || prospects.length>500) throw Error("Invalid batch.");
  for (const p of prospects) {
    if (!p || !validText(p.identity,160) || !validText(p.source,500) ||
      !validText(p.fit,1000) || !validText(p.need,1000) ||
      !Number.isSafeInteger(p.observedAt) || p.observedAt<=0 || p.observedAt>Date.now() ||
      !["unknown","allowed","denied"].includes(p.contact)) throw Error("Invalid prospect evidence.");
  }
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const row=db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(businessId);
      if (!row || row.id!==finderId || describe(row,operatingTeams(db)).status!=="active")
        throw Error("Finder authority unavailable.");
      const event=db.prepare("INSERT OR IGNORE INTO finder_handoff_events VALUES(?,?,?,?,?,?)");
      const current=db.prepare("INSERT OR IGNORE INTO finder_handoffs VALUES(?,?,?,?)");
      const refresh=db.prepare(`UPDATE finder_handoffs SET finderId=?, evidence=?
        WHERE businessId=? AND identity=? AND json_extract(evidence,'$.observedAt')<=?`);
      const matches=recordBuyerObservationsInStore(db,businessId,prospects);
      let inserted=0;
      for (const [i,p] of prospects.entries()) {
        const match=matches[i];
        const evidence=JSON.stringify({...p,disposition:match.disposition});
        if(match.disposition==="review")continue;
        if (!event.run(businessId,match.buyer,p.source,p.observedAt,finderId,evidence).changes) continue;
        if (current.run(businessId,match.buyer,finderId,evidence).changes) inserted++;
        else refresh.run(finderId,evidence,businessId,match.buyer,p.observedAt);
      }
      return {inserted};
    }).immediate();
  });
}
export function handoffProspect(businessId:string,finderId:string,p:ProspectHandoff) {
  return handoffProspects(businessId,finderId,[p]);
}

// This is the Manager's scoped read. The Finder has no cross-Business read,
// sending, quoting, purchasing or publication interface.
function describeEvidence(businessId:string,evidence:string):ProspectHandoff {
  const p=JSON.parse(evidence) as ProspectHandoff;
  return {...p,...requestDisposition(businessId,p.source)};
}
export function managerProspects(businessId:string,managerId:string,offset=0):ProspectHandoff[] {
  if (!Number.isSafeInteger(offset) || offset<0) throw Error("Invalid page.");
  return operationStore(false,db=>{
    if (!operatingTeams(db).some(t=>t.businessId===businessId && t.managerId===managerId))
      throw Error("Manager scope denied.");
    return db.prepare<[string,number],{evidence:string}>("SELECT evidence FROM finder_handoffs WHERE businessId=? ORDER BY rowid LIMIT 100 OFFSET ?")
      .all(businessId,offset).map(r=>describeEvidence(businessId,r.evidence));
  });
}

// Retain separate source windows even when the current buyer is deduplicated.
export function managerProspectHistory(businessId:string,managerId:string,offset=0):ProspectHandoff[]{
  if(!Number.isSafeInteger(offset) || offset<0)throw Error("Invalid page.");
  return operationStore(false,db=>{
    if(!operatingTeams(db).some(t=>t.businessId===businessId && t.managerId===managerId))
      throw Error("Manager scope denied.");
    return db.prepare<[string,number],{evidence:string}>(
      "SELECT evidence FROM finder_handoff_events WHERE businessId=? ORDER BY rowid DESC LIMIT 100 OFFSET ?")
      .all(businessId,offset).map(r=>describeEvidence(businessId,r.evidence));
  });
}

// Only the owning Manager's commercial review receives this bounded snapshot.
// The source text is untrusted evidence and confers no contact authority.
export function managerFinderContext(managerId:string):string {
  try {
    return operationStore(false,db=>{
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='finder_handoffs'").get()) return "";
      const team=operatingTeams(db).find(t=>t.managerId===managerId);
      if (!team) return "";
      const rows=db.prepare<[string],{evidence:string}>(
        "SELECT evidence FROM finder_handoffs WHERE businessId=? ORDER BY rowid DESC LIMIT 20").all(team.businessId);
      return rows.length ? JSON.stringify(rows.map(r=>describeEvidence(team.businessId,r.evidence))) : "";
    });
  } catch { return ""; }
}
