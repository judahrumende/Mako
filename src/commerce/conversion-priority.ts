import type Database from "better-sqlite3";
import {createHash} from "node:crypto";
import {readSales} from "../sales-store.js";
import {customerAcceptedBinding} from "./customer-checkout.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";

const has=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const emailKey=(email:string)=>createHash("sha256").update("email:"+email.trim().toLowerCase()).digest("hex");

// These weights order existing research candidates only. They cannot qualify a
// prospect, grant contact authority, spend money or change an approved offer.
export function conversionPriority(db:Database.Database,businessId:string,now:number){
  const offers=new Map<string,{enquiries:number;paidOrders:number;net:{AUD:number;USD:number};priority:number}>();
  const row=(id:string)=>{
    let v=offers.get(id);
    if(!v){v={enquiries:0,paidOrders:0,net:{AUD:0,USD:0},priority:0};offers.set(id,v);}
    return v;
  };
  if(!Number.isSafeInteger(now)||now<=0||!has(db,"finder_handoff_events"))return {available:false as const,offers};
  // Count original inbox enquiries once per buyer and offer. Other sources
  // (including referrals) can also use sourceKind=inbound.
  const enquiries=db.prepare<[string,number,number],{offer:string;n:number}>(`
    SELECT offer,count(DISTINCT identity) n FROM (
      SELECT identity,json_extract(evidence,'$.offerId') offer FROM finder_handoff_events
      WHERE businessId=? AND observedAt BETWEEN ? AND ?
      AND json_extract(evidence,'$.sourceKind')='inbound'
      AND json_extract(evidence,'$.source') LIKE 'inbound:%'
      AND json_extract(evidence,'$.fitEvidence')='supported'
    ) WHERE offer IS NOT NULL GROUP BY offer`).all(businessId,Math.max(1,now-90*86400000),now);
  for(const e of enquiries)row(e.offer).enquiries=e.n;
  const finish=(available:boolean)=>{
    if(!available)for(const value of offers.values()){
      value.paidOrders=0;value.net={AUD:0,USD:0};
    }
    const total={AUD:0,USD:0};
    for(const value of offers.values()){
      total.AUD+=value.net.AUD;total.USD+=value.net.USD;
    }
    for(const value of offers.values()){
      // Currency amounts remain separate and are never treated as equivalent.
      const revenueShare=Math.max(total.AUD?value.net.AUD/total.AUD:0,total.USD?value.net.USD/total.USD:0);
      value.priority=Math.min(3,Math.log1p(value.enquiries)/2+Math.log1p(value.paidOrders)+revenueShare/2);
    }
    return {available,offers};
  };
  if(!has(db,"discovery_trial_bindings")||!has(db,"portfolio_buyer_keys")||
     !has(db,"portfolio_buyer_seen")||!has(db,"portfolio_buyers"))return finish(false);
  let refs:{reference:string;offer:string;trial:number;recipient:string}[]|undefined;
  try{
    const trials=db.prepare<[string],{trialId:number}>(
      "SELECT trialId FROM discovery_trial_bindings WHERE businessId=?").all(businessId);
    refs=readSales(sales=>{
      if(!has(sales,"accepted_proposals"))return undefined;
      return sales.prepare<[string,number,number],{reference:string;offer:string;trial:number;recipient:string}>(`
        SELECT reference,json_extract(terms,'$.serviceId') offer,
          json_extract(terms,'$.experimentId') trial,json_extract(terms,'$.recipient') recipient
        FROM accepted_proposals WHERE json_extract(terms,'$.experimentId') IN (SELECT value FROM json_each(?))
          AND acceptedAt BETWEEN ? AND ? ORDER BY acceptedAt DESC,reference DESC LIMIT 100
      `).all(JSON.stringify(trials.map(t=>t.trialId)),Math.max(1,now-90*86400000),now);
    });
  }catch{return finish(false);}
  if(!refs)return finish(false);
  const linked=db.prepare<[string,string],{ok:number}>(`
    SELECT 1 ok FROM portfolio_buyer_keys k JOIN portfolio_buyer_seen s ON s.buyer=k.buyer
    JOIN portfolio_buyers b ON b.id=s.buyer AND b.review=0
    WHERE k.key=? AND s.business=? LIMIT 1`);
  for(const ref of refs){
    if(typeof ref.recipient!=="string" || !linked.get(emailKey(ref.recipient),businessId))continue;
    try{
      const binding=customerAcceptedBinding(ref.reference);
      if(!binding || binding.experimentId!==ref.trial || binding.fulfilment!==ref.offer)continue;
      const payment=readCustomerPaymentLedger(now,ref.reference).payments.find(p=>p.reference===ref.reference);
      if(!payment || !["settled","refunded"].includes(payment.state)||!Number.isSafeInteger(payment.netCents)||
         payment.netCents<=0||(payment.currency!=="AUD"&&payment.currency!=="USD"))continue;
      const value=row(ref.offer);
      value.paidOrders++;
      value.net[payment.currency]+=payment.netCents;
    }catch{return finish(false);}
  }
  return finish(true);
}
