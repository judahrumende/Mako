import {createHash} from "node:crypto";
import {readSales,withSales} from "../sales-store.js";
import {customerAcceptedBinding} from "./customer-checkout.js";

const exists=(db:import("better-sqlite3").Database,name:string)=>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const normalized=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,"");

// The Owner verifies the buyer's independent legal identity against the accepted
// order. This does not change the order, its settlement or its release authority.
export function recordCustomerIndependence(input:{reference:string;buyerIdentity:string;evidence:string;
  independent:boolean;approved:boolean;supersedes:number|null},now=Date.now()){
  if(!input || input.approved!==true || typeof input.independent!=="boolean" ||
    typeof input.reference!=="string" || typeof input.buyerIdentity!=="string" ||
    !normalized(input.buyerIdentity) || input.buyerIdentity.length>200 ||
    typeof input.evidence!=="string" || !input.evidence.trim() || input.evidence.length>200)
    throw Error("Confirm the buyer identity and independence evidence.");
  const b=customerAcceptedBinding(input.reference);
  if(!b || normalized(b.buyer)===normalized(b.seller.contact) || [b.seller.abn,b.seller.name,b.seller.contact].some(s=>
    normalized(s)===normalized(input.buyerIdentity)))
    throw Error("Buyer must be distinct from the seller.");
  const binding=createHash("sha256").update(JSON.stringify(b)).digest("hex");
  return withSales(db=>db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS customer_independence(
      id INTEGER PRIMARY KEY,reference TEXT NOT NULL,binding TEXT NOT NULL,buyerIdentity TEXT NOT NULL,
      evidence TEXT NOT NULL,independent INTEGER NOT NULL,at INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS independence_no_update BEFORE UPDATE ON customer_independence BEGIN SELECT RAISE(ABORT,'Immutable evidence'); END;
      CREATE TRIGGER IF NOT EXISTS independence_no_delete BEFORE DELETE ON customer_independence BEGIN SELECT RAISE(ABORT,'Immutable evidence'); END;`);
    const prior=db.prepare<[string],{id:number}>("SELECT id FROM customer_independence WHERE reference=? ORDER BY id DESC LIMIT 1").get(input.reference);
    if((prior?.id??null)!==input.supersedes)throw Error("Independence evidence changed. Refresh first.");
    return Number(db.prepare("INSERT INTO customer_independence(reference,binding,buyerIdentity,evidence,independent,at) VALUES(?,?,?,?,?,?)")
      .run(input.reference,binding,input.buyerIdentity.trim(),input.evidence.trim(),+input.independent,now).lastInsertRowid);
  }).immediate());
}

export function readCustomerIndependence(reference:string,now:number){
  const binding=customerAcceptedBinding(reference);
  if(!binding)return {at:null,id:null};
  const hash=createHash("sha256").update(JSON.stringify(binding)).digest("hex");
  return readSales(db=>{
    if(!exists(db,"customer_independence"))return {at:null,id:null};
    const row=db.prepare<[string,number],{id:number;binding:string;independent:number;at:number}>(
      "SELECT id,binding,independent,at FROM customer_independence WHERE reference=? AND at<=? ORDER BY id DESC LIMIT 1"
    ).get(reference,now);
    return {at:row?.binding===hash && row.independent===1?row.at:null,id:row?.id??null};
  })??{at:null,id:null};
}

// A stable, private identity key for linking independently verified orders.
export function readCustomerIdentity(reference:string,now=Date.now()){
  const binding=customerAcceptedBinding(reference);
  if(!binding)return null;
  const hash=createHash("sha256").update(JSON.stringify(binding)).digest("hex");
  return readSales(db=>{
    if(!exists(db,"customer_independence"))return null;
    const row=db.prepare<[string,number],{binding:string;independent:number;buyerIdentity:string}>(
      "SELECT binding,independent,buyerIdentity FROM customer_independence WHERE reference=? AND at<=? ORDER BY id DESC LIMIT 1"
    ).get(reference,now);
    return row?.binding===hash && row.independent===1
      ?createHash("sha256").update(row.buyerIdentity.trim().toLowerCase()).digest("hex"):null;
  })??null;
}
