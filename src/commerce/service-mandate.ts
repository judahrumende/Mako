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

export type ServiceCostComponent={reference:string;category:"acquisition"|"fee";cents:number;sourceId:string;evidence:string;at:number};
export function recordServiceCostComponent(input:{reference:string;category:"acquisition"|"fee";cents:number;sourceId:string;evidence:string;approved:boolean}){
  const {reference,category,cents,sourceId}=input;
  const evidence=typeof input.evidence==="string"?input.evidence.trim():"";
  if(input.approved!==true || !reference || !["acquisition","fee"].includes(category) ||
     !Number.isSafeInteger(cents) || cents<0 || cents>100_000_000 ||
     typeof sourceId!=="string" || !/^[A-Z0-9][A-Z0-9._:-]{2,127}$/i.test(sourceId) || !evidence || evidence.length>500)
    throw Error("Confirm the acquisition or payment-fee amount and its Owner evidence.");
  return withFinanceDatabase(financeDb=>financeDb.transaction(()=>{
    const order=readSales(db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE name='service_orders'").get() &&
      db.prepare("SELECT 1 FROM service_orders WHERE reference=?").get(reference));
    if(!order)throw Error("Choose the originating service order.");
    return operationStore(true,db=>db.transaction(()=>{
      db.exec(`CREATE TABLE IF NOT EXISTS service_cost_components(
        sourceId TEXT PRIMARY KEY,reference TEXT NOT NULL,category TEXT NOT NULL,cents INTEGER NOT NULL,evidence TEXT NOT NULL,at INTEGER NOT NULL)`);
      const prior=db.prepare<[string],ServiceCostComponent>("SELECT * FROM service_cost_components WHERE sourceId=?").get(sourceId);
      if(prior){
        if(prior.reference!==reference || prior.category!==category || prior.cents!==cents || prior.evidence!==evidence)
          throw Error("Cost evidence source ID already records different evidence.");
        return prior;
      }
      const acceptedByFinance=["growth_acceptances","growth_card_acceptances"].some(table=>
        !!financeDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) &&
        !!financeDb.prepare(`SELECT 1 FROM ${table} WHERE reference=?`).get(reference));
      const acceptedBySales=readSales(salesDb=>[
        !!salesDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_delivery_acceptances'").get() &&
          !!salesDb.prepare("SELECT 1 FROM service_delivery_acceptances WHERE reference=?").get(reference),
        !!salesDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_milestone_acceptances'").get() &&
          !!salesDb.prepare("SELECT 1 FROM service_milestone_acceptances WHERE orderRef=?").get(reference)
      ].some(Boolean));
      if(acceptedByFinance || acceptedBySales)throw Error("Acquisition and fee evidence are pinned to the accepted sale.");
      const row={reference,category,cents,sourceId,evidence,at:Date.now()};
      db.prepare("INSERT INTO service_cost_components(sourceId,reference,category,cents,evidence,at) VALUES(?,?,?,?,?,?)")
        .run(sourceId,reference,category,cents,evidence,row.at);
      return row;
    }).immediate());
  }).immediate());
}
export function serviceCostComponents():Map<string,{acquisitionCents:number;feeCents:number;acquisitionRecorded:boolean;feeRecorded:boolean;entries:ServiceCostComponent[]}> {
  if(!present())return new Map();
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_cost_components'").get())return new Map();
    const result=new Map<string,{acquisitionCents:number;feeCents:number;acquisitionRecorded:boolean;feeRecorded:boolean;entries:ServiceCostComponent[]}>();
    for(const row of db.prepare<[],ServiceCostComponent>("SELECT * FROM service_cost_components ORDER BY at,sourceId").all()){
      if(row.category!=="acquisition" && row.category!=="fee")continue;
      const summary=result.get(row.reference)??{acquisitionCents:0,feeCents:0,acquisitionRecorded:false,feeRecorded:false,entries:[]};
      if(row.category==="acquisition"){summary.acquisitionCents+=row.cents;summary.acquisitionRecorded=true;}
      else {summary.feeCents+=row.cents;summary.feeRecorded=true;}
      summary.entries.push(row);result.set(row.reference,summary);
    }
    return result;
  });
}

export type ServiceLabor={reference:string;minutes:number;hourlyCents:number;costCents:number;sourceId:string;evidence:string;at:number};
export function recordServiceLabor(input:{reference:string;minutes:number;hourlyCents:number;sourceId:string;evidence:string;approved:boolean}){
  const {reference,minutes,hourlyCents,sourceId}=input;
  const evidence=typeof input.evidence==="string"?input.evidence.trim():"";
  const noLabor=minutes===0 && hourlyCents===0;
  if(input.approved!==true || !reference || !Number.isSafeInteger(minutes) || minutes<0 || minutes>24*60 ||
     (minutes===0)!==(hourlyCents===0) ||
     !Number.isSafeInteger(hourlyCents) || (noLabor?false:hourlyCents<1) || hourlyCents>100_000_000 ||
     typeof sourceId!=="string" || !/^[A-Z0-9][A-Z0-9._:-]{2,127}$/i.test(sourceId) || !evidence || evidence.length>500)
    throw Error("Confirm actual Owner time, rate and supporting evidence.");
  const costCents=noLabor?0:Math.ceil(minutes*hourlyCents/60);
  return withFinanceDatabase(financeDb=>financeDb.transaction(()=>{
    const order=readSales(db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE name='service_orders'").get() &&
      db.prepare("SELECT 1 FROM service_orders WHERE reference=?").get(reference));
    if(!order)throw Error("Choose the originating service order.");
    return operationStore(true,db=>db.transaction(()=>{
      db.exec(`CREATE TABLE IF NOT EXISTS service_owner_labor(
        sourceId TEXT PRIMARY KEY,reference TEXT NOT NULL,minutes INTEGER NOT NULL,hourlyCents INTEGER NOT NULL,
        costCents INTEGER NOT NULL,evidence TEXT NOT NULL,at INTEGER NOT NULL)`);
      const prior=db.prepare<[string],ServiceLabor>("SELECT * FROM service_owner_labor WHERE sourceId=?").get(sourceId);
      if(prior){
        if(prior.reference!==reference || prior.minutes!==minutes || prior.hourlyCents!==hourlyCents || prior.evidence!==evidence)
          throw Error("Owner time source ID already records different work.");
        return prior;
      }
      const acceptedByFinance=["growth_acceptances","growth_card_acceptances"].some(table=>
        !!financeDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) &&
        !!financeDb.prepare(`SELECT 1 FROM ${table} WHERE reference=?`).get(reference));
      const acceptedBySales=readSales(salesDb=>[
        !!salesDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_delivery_acceptances'").get() &&
          !!salesDb.prepare("SELECT 1 FROM service_delivery_acceptances WHERE reference=?").get(reference),
        !!salesDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_milestone_acceptances'").get() &&
          !!salesDb.prepare("SELECT 1 FROM service_milestone_acceptances WHERE orderRef=?").get(reference)
      ].some(Boolean));
      if(acceptedByFinance || acceptedBySales)throw Error("Owner time is pinned to the accepted sale.");
      const row={reference,minutes,hourlyCents,costCents,sourceId,evidence,at:Date.now()};
      db.prepare("INSERT INTO service_owner_labor(sourceId,reference,minutes,hourlyCents,costCents,evidence,at) VALUES(?,?,?,?,?,?,?)")
        .run(sourceId,reference,minutes,hourlyCents,costCents,evidence,row.at);
      return row;
    }).immediate());
  }).immediate());
}
export function serviceLabor():Map<string,{minutes:number;costCents:number;entries:ServiceLabor[]}>{
  if(!present())return new Map();
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_owner_labor'").get())return new Map();
    const result=new Map<string,{minutes:number;costCents:number;entries:ServiceLabor[]}>();
    for(const row of db.prepare<[],ServiceLabor>("SELECT * FROM service_owner_labor ORDER BY at,sourceId").all()){
      const summary=result.get(row.reference)??{minutes:0,costCents:0,entries:[]};
      summary.minutes+=row.minutes;summary.costCents+=row.costCents;summary.entries.push(row);
      result.set(row.reference,summary);
    }
    return result;
  });
}
