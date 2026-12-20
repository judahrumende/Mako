import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { readSales } from "../sales-store.js";
import { operationStore } from "./commercial-mandate.js";
import { services as original, allServices as services } from "./service-catalog.js";

const originalRevision=createHash("sha256").update(JSON.stringify(original)).digest("hex");
export const catalogueRevision = createHash("sha256").update(JSON.stringify(services)).digest("hex");
const present=()=>existsSync(join(fleetDirectory(),"commercial-operation.db"));

// An unknown catalogue or invalid selection cannot prove Owner withdrawal.
export function serviceDecision(){
  const empty={ids:[] as string[],version:0,recognized:false};
  if(!present())return empty;
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_decisions'").get())return empty;
    const row=db.prepare<[],{version:number;catalogue:string;ids:string}>(
      "SELECT * FROM service_decisions ORDER BY version DESC LIMIT 1").get();
    if(!row)return empty;
    const catalogue=row.catalogue===catalogueRevision?services:row.catalogue===originalRevision?original:undefined;
    let ids:unknown;
    try{ids=JSON.parse(row.ids);}catch{ids=null;}
    const recognized=!!catalogue && Array.isArray(ids) && new Set(ids).size===ids.length &&
      ids.every(id=>typeof id==="string" && catalogue.some(s=>s.id===id));
    return {version:row.version,recognized,ids:(catalogue??[]).filter(s=>Array.isArray(ids)&&ids.includes(s.id)).map(s=>s.id)};
  });
}
export function serviceMandate(){
  const {ids,version}=serviceDecision();
  return {ids,version};
}
export const approvedServiceIds=()=>serviceMandate().ids;

export function selectServices(ids:string[],version:number,catalogue:string,confirmed:boolean){
  if(confirmed!==true || !Array.isArray(ids) || new Set(ids).size!==ids.length ||
     ids.some(id=>!services.some(s=>s.id===id)) || catalogue!==catalogueRevision)
    throw Error("Review the current services and prices.");
  operationStore(true,db=>db.transaction(()=>{
    db.exec("CREATE TABLE IF NOT EXISTS service_decisions(version INTEGER PRIMARY KEY,catalogue TEXT,ids TEXT,at INTEGER)");
    if(db.prepare("SELECT COALESCE(MAX(version),0) FROM service_decisions").pluck().get()!==version)
      throw Error("Service choices changed. Refresh before saving.");
    db.prepare("INSERT INTO service_decisions VALUES(?,?,?,?)").run(version+1,catalogue,JSON.stringify(ids),Date.now());
  }).immediate());
}

// Owner-entered costs are analysis inputs only. They confer no spending or payout authority.
export function recordServiceCost(reference:string,cents:number,evidence:string){
  if(!Number.isSafeInteger(cents)||cents<0||typeof evidence!=="string"||!evidence.trim()||evidence.length>500)
    throw Error("Record all verified costs and a supporting reference.");
  // Use the same finance lock as acceptance so no later edit can race its cost snapshot.
  withFinanceDatabase(fd=>fd.transaction(()=>{
    const order=readSales(db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE name='service_orders'").get() &&
      db.prepare("SELECT 1 FROM service_orders WHERE reference=?").get(reference));
    if(!order)throw Error("Choose the originating service order.");
    const accepted=!!fd.prepare("SELECT 1 FROM growth_acceptances WHERE reference=? UNION ALL SELECT 1 FROM growth_card_acceptances WHERE reference=?").get(reference,reference) ||
      !!readSales(db=>
        (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='service_delivery_acceptances'").get() &&
          db.prepare("SELECT 1 FROM service_delivery_acceptances WHERE reference=?").get(reference)) ||
        (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='service_milestone_acceptances'").get() &&
          db.prepare("SELECT 1 FROM service_milestone_acceptances WHERE orderRef=?").get(reference)));
    operationStore(true,db=>{
      db.exec("CREATE TABLE IF NOT EXISTS service_costs(id INTEGER PRIMARY KEY,reference TEXT,cents INTEGER,evidence TEXT,at INTEGER)");
      const prior=db.prepare<[string],{cents:number;evidence:string}>(
        "SELECT cents,evidence FROM service_costs WHERE reference=? ORDER BY id DESC LIMIT 1").get(reference);
      if(prior?.cents===cents && prior.evidence===evidence.trim())return;
      if(accepted && prior)throw Error("Delivery costs are pinned to the accepted sale.");
      db.prepare("INSERT INTO service_costs(reference,cents,evidence,at) VALUES(?,?,?,?)").run(reference,cents,evidence.trim(),Date.now());
    });
  }).immediate());
}
export function serviceCosts():Map<string,number>{
  if(!present())return new Map();
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_costs'").get())return new Map();
    return new Map(db.prepare<[],{reference:string;cents:number}>("SELECT reference,cents FROM service_costs ORDER BY id").all().map(r=>[r.reference,r.cents]));
  });
}
