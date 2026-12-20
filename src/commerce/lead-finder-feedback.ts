import {existsSync} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {fleetDirectory} from "../fleet-paths.js";
import {customerAcceptedBinding} from "./customer-checkout.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";

const has=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const emailKey=(email:string)=>createHash("sha256").update("email:"+email.trim().toLowerCase()).digest("hex");

// Bounded recent accepted references, joined by Business trial and exact buyer
// identity. Only active independently verified receipts enter the paid sample.
export function leadPaidFeedback(db:Database.Database,businessId:string,now:number) {
  const file=join(fleetDirectory(),"sales.db");
  if(!existsSync(file) || !has(db,"discovery_trial_bindings") || !has(db,"portfolio_buyer_keys") ||
    !has(db,"portfolio_buyer_seen"))return {available:false as const};
  let refs:{reference:string;buyer:string;offer:string}[];
  db.prepare("ATTACH DATABASE ? AS lead_sales").run(file);
  try {
    if(!db.prepare("SELECT 1 FROM lead_sales.sqlite_master WHERE name='accepted_proposals'").get())
      return {available:false as const};
    db.function("lead_email_key",(email:string|null)=>typeof email==="string"?emailKey(email):"");
    refs=db.prepare<[string,number],{reference:string;buyer:string;offer:string}>(`
      SELECT DISTINCT p.reference,s.buyer,json_extract(p.terms,'$.serviceId') offer
      FROM lead_sales.accepted_proposals p
      JOIN discovery_trial_bindings t ON t.trialId=json_extract(p.terms,'$.experimentId')
      JOIN portfolio_buyer_keys k ON k.key=lead_email_key(json_extract(p.terms,'$.recipient'))
      JOIN portfolio_buyer_seen s ON s.business=t.businessId AND s.buyer=k.buyer
      JOIN portfolio_buyers b ON b.id=s.buyer AND b.review=0
      WHERE s.business=? AND p.acceptedAt<=? ORDER BY p.acceptedAt DESC,p.reference DESC LIMIT 20
    `).all(businessId,now);
  } finally {db.exec("DETACH DATABASE lead_sales");}
  const buyers=new Map<string,{currency:string;net:number;orders:number;offers:Set<string>}>();
  let unresolved=0;
  for(const r of refs){
    const binding=customerAcceptedBinding(r.reference);
    if(!binding || binding.fulfilment!==r.offer){unresolved++;continue;}
    const payment=readCustomerPaymentLedger(now,r.reference).payments.find(p=>p.reference===r.reference);
    if(!payment || !["settled","refunded"].includes(payment.state) || payment.netCents<=0){unresolved++;continue;}
    const key=r.buyer+":"+payment.currency;
    const b=buyers.get(key)??{currency:payment.currency,net:0,orders:0,offers:new Set<string>()};
    b.net+=payment.netCents;b.orders++;b.offers.add(r.offer);buyers.set(key,b);
  }
  return {available:true as const,scope:"latest 20 accepted references",references:refs.length,
    unresolved,paidBuyerCurrencyGroups:buyers.size,groups:["AUD","USD"].map(currency=>{
      const group=[...buyers.values()].filter(b=>b.currency===currency).sort((a,b)=>b.net-a.net);
      const q=Math.floor(group.length/4);
      const summarize=(slice:typeof group)=>({buyers:slice.length,netCents:slice.reduce((n,b)=>n+b.net,0),
        repeatBuyers:slice.filter(b=>b.orders>1).length,
        offers:[...new Set(slice.flatMap(b=>[...b.offers]))].sort()});
      return {currency,buyers:group.length,top:q?summarize(group.slice(0,q)):null,
        bottom:q?summarize(group.slice(-q)):null};
    })};
}
