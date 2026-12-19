import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { readCustomerPaymentLedger } from "./customer-payment-ledger.js";

type Credit={reference:string;netCents:number};
export type BankAttestation={
  evidence:string;at:number;openingCents:number;outsideInCents:number;outsideOutCents:number;
  withdrawalsCents:number;obligationsCents:number;makoDebitsCents:number;credits:Credit[];
  balanceCents:number;supersedes:string|null;approved:boolean;
};
type Saved=BankAttestation & {id:string;recordedAt:number};
const file=()=>join(fleetDirectory(),"portfolio-bank-evidence.db");
const unknown=()=>({source:"unknown" as const,at:null,balanceCents:null,openingCents:null,
  outsideInCents:null,outsideOutCents:null,withdrawalsCents:null,obligationsCents:null,
  makoAttributionCents:null,requiresReview:false,id:null});
const validCents=(n:unknown):n is number=>Number.isSafeInteger(n) && (n as number)>=0;
function open(write:boolean){
  if(existsSync(file()) && !lstatSync(file()).isFile())throw Error("Bank evidence store unavailable.");
  if(write)mkdirSync(fleetDirectory(),{recursive:true,mode:0o700});
  return new Database(file(),{readonly:!write});
}
export function readBankEvidence(now=Date.now()){
  if(!existsSync(file()))return unknown();
  const db=open(false);
  try{
    const row=db.prepare<[number,number],{id:string;payload:string}>("SELECT id,payload FROM statements WHERE recordedAt<=? AND json_extract(payload,'$.at')<=? ORDER BY rowid DESC LIMIT 1").get(now,now);
    if(!row)return unknown();
    const saved=JSON.parse(row.payload) as Saved;
    if(saved.recordedAt>now || saved.at>now)return unknown();
    let requiresReview=false;
    try{
      const payments=readCustomerPaymentLedger(now).payments;
      requiresReview=saved.credits.some(c=>{
        const p=payments.find(p=>p.reference===c.reference && p.currency==="USD" && p.independentAt!==null &&
          (p.state==="settled" || p.state==="refunded"));
        return !p || p.feeCents===null || p.netCents-p.feeCents!==c.netCents;
      });
    }catch{requiresReview=true;}
    return {source:"owner-attested" as const,id:row.id,at:saved.at,balanceCents:saved.balanceCents,requiresReview,
      openingCents:saved.openingCents,outsideInCents:saved.outsideInCents,outsideOutCents:saved.outsideOutCents,
      withdrawalsCents:saved.withdrawalsCents,obligationsCents:saved.obligationsCents,
      makoAttributionCents:saved.credits.reduce((n,c)=>n+c.netCents,0)-saved.makoDebitsCents};
  }finally{db.close();}
}

// Records an Owner's statement reconciliation. It cannot move money or grant authority.
// Credits must match distinct verified customer payments and their known fees.
export function recordBankEvidence(input:BankAttestation,now=Date.now()){
  if(!input || input.approved!==true || typeof input.evidence!=="string" ||
    !input.evidence.trim() || input.evidence.length>200 || !Number.isSafeInteger(input.at) ||
    input.at<=0 || input.at>now || !Array.isArray(input.credits) || input.credits.length>10000 ||
    ![input.openingCents,input.outsideInCents,input.outsideOutCents,input.withdrawalsCents,
      input.obligationsCents,input.makoDebitsCents,input.balanceCents].every(validCents) ||
    !(input.supersedes===null || typeof input.supersedes==="string"))
    throw Error("Confirm a complete USD bank statement reconciliation.");
  const payments=readCustomerPaymentLedger(input.at).payments;
  const seen=new Set<string>();
  for(const c of input.credits){
    if(!c || typeof c.reference!=="string" || seen.has(c.reference) || !validCents(c.netCents))
      throw Error("Invalid or duplicate customer credit.");
    seen.add(c.reference);
    const p=payments.find(p=>p.reference===c.reference && p.currency==="USD" && p.independentAt!==null &&
      (p.state==="settled" || p.state==="refunded") && p.paidAt<=input.at);
    if(!p || p.feeCents===null || p.netCents-p.feeCents!==c.netCents)
      throw Error("Credit must match verified USD customer evidence and known fees.");
  }
  const credits=input.credits.map(c=>({reference:c.reference,netCents:c.netCents})).sort((a,b)=>a.reference.localeCompare(b.reference));
  const creditTotal=credits.reduce((n,c)=>n+c.netCents,0);
  const balance=input.openingCents+input.outsideInCents-input.outsideOutCents-input.withdrawalsCents+
    creditTotal-input.makoDebitsCents;
  if(!Number.isSafeInteger(creditTotal) || !Number.isSafeInteger(balance) || balance!==input.balanceCents)
    throw Error("Statement balance does not reconcile.");
  const payload={evidence:input.evidence.trim(),at:input.at,openingCents:input.openingCents,
    outsideInCents:input.outsideInCents,outsideOutCents:input.outsideOutCents,withdrawalsCents:input.withdrawalsCents,
    obligationsCents:input.obligationsCents,makoDebitsCents:input.makoDebitsCents,credits,
    balanceCents:input.balanceCents,supersedes:input.supersedes,approved:true};
  const digest=createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const db=open(true);
  try{
    db.exec(`CREATE TABLE IF NOT EXISTS statements(id TEXT PRIMARY KEY,recordedAt INTEGER NOT NULL,payload TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS statements_no_update BEFORE UPDATE ON statements BEGIN SELECT RAISE(ABORT,'Immutable statement'); END;
      CREATE TRIGGER IF NOT EXISTS statements_no_delete BEFORE DELETE ON statements BEGIN SELECT RAISE(ABORT,'Immutable statement'); END;`);
    return db.transaction(()=>{
      const prior=db.prepare<[string]>("SELECT id FROM statements WHERE id=?").get(digest);
      if(prior)return {id:digest};
      const latest=db.prepare<[],{id:string;payload:string}>("SELECT id,payload FROM statements ORDER BY rowid DESC LIMIT 1").get();
      if((latest?.id??null)!==input.supersedes || (latest && JSON.parse(latest.payload).at>input.at))
        throw Error("Bank evidence changed. Review the latest statement first.");
      const saved={...payload,id:digest,recordedAt:now};
      db.prepare("INSERT INTO statements VALUES(?,?,?)").run(digest,now,JSON.stringify(saved));
      return {id:digest};
    }).immediate();
  }finally{db.close();}
}
