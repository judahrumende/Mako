import {createHash} from "node:crypto";
import {readSales,withSales} from "../sales-store.js";
import type {CustomerPayment,PaymentReview,PaymentState} from "./customer-payment-ledger.js";

export type CustomerPaymentTerms={
  reference:string;business:string;cohort:string;sellerAbn:string;currency:"AUD"|"USD";amountCents:number;
};
// A trusted adapter retrieves both the accepted order and authenticated provider
// evidence. It must never construct this from browser-supplied payment fields.
export type VerifiedCustomerObservation={
  terms:CustomerPaymentTerms;
  source:Pick<CustomerPaymentTerms,"reference"|"sellerAbn"|"currency"|"amountCents">;
  paymentId:string;eventId:string;revision:number;paidAt:number;eventAt?:number;timePrecision?:"instant"|"date";mode:"live"|"test";
  independent:boolean;state:PaymentState;capturedCents:number;refundedCents:number;
  reversedCents:number;feeCents:number|null;
  settlement?:{id:string;amountCents:number;effectiveAt:number};
  // Only an authorised city and its public centroid. Never a street address.
  location?:{city:string;latitude:number;longitude:number;authorization:string};
};
export type CustomerPaymentAdapter={
  provider:string;
  // revision must order authoritative cumulative snapshots of this payment.
  verify:(locator:string)=>Promise<VerifiedCustomerObservation>;
};
type Stored={provider:string;paymentKey:string;eventKey:string;reference:string;revision:number;observedAt:number;payload:string};
type Conflict={reference:string;reason:string;observedAt:number;mode:"live"|"test"};
const exists=(db:import("better-sqlite3").Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const id=(s:unknown):s is string=>typeof s==="string" && s.trim()===s && s.length>0 && s.length<=200 && !/[\x00-\x1f\x7f]/.test(s);
const cents=(n:unknown):n is number=>Number.isSafeInteger(n) && (n as number)>=0;
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");

export async function recordVerifiedCustomerPayment(adapter:CustomerPaymentAdapter,locator:string){
  if(!id(adapter.provider)||!id(locator))throw Error("Invalid payment adapter or locator.");
  const o=await adapter.verify(locator), t=o.terms, s=o.source, now=Date.now();
  if(!t || !s || ![t.reference,t.business,t.cohort,t.sellerAbn,o.paymentId,o.eventId].every(id) ||
    !/^\d{11}$/.test(t.sellerAbn) || !["AUD","USD"].includes(t.currency) ||
    !cents(t.amountCents) || !t.amountCents || !cents(o.revision) ||
    !cents(o.paidAt) || !o.paidAt || o.paidAt>now || (o.eventAt!==undefined && (!cents(o.eventAt) || !o.eventAt || o.eventAt>now)) ||
    (o.timePrecision!==undefined && !["instant","date"].includes(o.timePrecision)) || !["live","test"].includes(o.mode) ||
    typeof o.independent!=="boolean" || !["settled","held","disputed","refunded","reversed","unverified","partial","test"].includes(o.state) ||
    !cents(o.capturedCents) || o.capturedCents>t.amountCents || !cents(o.refundedCents) ||
    !cents(o.reversedCents) || o.refundedCents+o.reversedCents>o.capturedCents ||
    (o.state==="reversed" && (!o.reversedCents || o.refundedCents+o.reversedCents!==o.capturedCents)) ||
    (o.state==="refunded" && !o.refundedCents) ||
    (o.feeCents!==null && !cents(o.feeCents)) ||
    (o.settlement!==undefined && (!o.settlement || !id(o.settlement.id) || !cents(o.settlement.amountCents) ||
      !cents(o.settlement.effectiveAt) || !o.settlement.effectiveAt || o.settlement.effectiveAt>now)) ||
    (o.location && (!id(o.location.city) || !/^[\p{L}\p{M} .'-]{1,100}$/u.test(o.location.city) ||
      !id(o.location.authorization) || !Number.isFinite(o.location.latitude) || Math.abs(o.location.latitude)>90 ||
      !Number.isFinite(o.location.longitude) || Math.abs(o.location.longitude)>180)) || s.reference!==t.reference ||
    s.sellerAbn!==t.sellerAbn || s.currency!==t.currency || s.amountCents!==t.amountCents)
    throw Error("Verified payment does not match accepted terms.");
  // Serialize a fixed field order so equivalent adapter responses replay identically.
  const payload=JSON.stringify({terms:{reference:t.reference,business:t.business,cohort:t.cohort,
    sellerAbn:t.sellerAbn,currency:t.currency,amountCents:t.amountCents},paymentId:o.paymentId,eventId:o.eventId,
    revision:o.revision,paidAt:o.paidAt,...(o.eventAt===undefined?{}:{eventAt:o.eventAt}),mode:o.mode,independent:o.independent,state:o.state,
    capturedCents:o.capturedCents,refundedCents:o.refundedCents,reversedCents:o.reversedCents,feeCents:o.feeCents,
    ...(o.settlement?{settlement:{id:o.settlement.id,amountCents:o.settlement.amountCents,effectiveAt:o.settlement.effectiveAt}}:{}),
    location:o.location?{city:o.location.city,latitude:o.location.latitude,longitude:o.location.longitude,authorization:o.location.authorization}:null,...(o.timePrecision==="date"?{timePrecision:"date"}:{})});
  const paymentKey=hash(JSON.stringify([adapter.provider,t.sellerAbn,o.mode,o.paymentId]));
  const eventKey=hash(JSON.stringify([adapter.provider,t.sellerAbn,o.mode,o.eventId]));
  const result=withSales(db=>db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS customer_adapter_events(
      eventKey TEXT PRIMARY KEY,paymentKey TEXT NOT NULL,provider TEXT NOT NULL,reference TEXT NOT NULL,
      revision INTEGER NOT NULL,observedAt INTEGER NOT NULL,payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS customer_adapter_payment ON customer_adapter_events(paymentKey,revision);
      CREATE TABLE IF NOT EXISTS customer_adapter_conflicts(
        id TEXT PRIMARY KEY,reference TEXT NOT NULL,reason TEXT NOT NULL,observedAt INTEGER NOT NULL,mode TEXT NOT NULL);`);
    const same=db.prepare<[string],Stored>("SELECT * FROM customer_adapter_events WHERE eventKey=?").get(eventKey);
    const related=db.prepare<[string,string,string],Stored>("SELECT * FROM customer_adapter_events WHERE paymentKey=? OR (reference=? AND json_extract(payload,'$.mode')=?)").all(paymentKey,t.reference,o.mode);
    const conflict=(same && same.payload!==payload) || related.some(r=>{
      const p=JSON.parse(r.payload) as VerifiedCustomerObservation;
      return r.paymentKey!==paymentKey || JSON.stringify(p.terms)!==JSON.stringify(JSON.parse(payload).terms) ||
        (r.revision===o.revision && r.payload!==payload) || p.paidAt!==o.paidAt || (p.timePrecision??"instant")!==(o.timePrecision??"instant");
    });
    if(conflict){
      const reason="Conflicting payment identity or revision.";
      db.prepare("INSERT OR IGNORE INTO customer_adapter_conflicts VALUES(?,?,?,?,?)")
        .run(hash(eventKey+payload),t.reference,reason,now,o.mode);
      for(const prior of related){
        db.prepare("INSERT OR IGNORE INTO customer_adapter_conflicts VALUES(?,?,?,?,?)")
          .run(hash(eventKey+prior.payload),prior.reference,reason,now,o.mode);
      }
      if(same){
        const prior=JSON.parse(same.payload) as VerifiedCustomerObservation;
        db.prepare("INSERT OR IGNORE INTO customer_adapter_conflicts VALUES(?,?,?,?,?)")
          .run(hash(eventKey+same.payload),prior.terms.reference,reason,now,o.mode);
      }
      return "conflict" as const;
    }
    if(same)return "duplicate" as const;
    db.prepare("INSERT INTO customer_adapter_events VALUES(?,?,?,?,?,?,?)")
      .run(eventKey,paymentKey,adapter.provider,t.reference,o.revision,now,payload);
    return "recorded" as const;
  }).immediate());
  if(result==="conflict")throw Error("Conflicting payment evidence requires review.");
  return result;
}

function status(o:VerifiedCustomerObservation):{state:PaymentState;netCents:number}{
  if(o.mode==="test")return {state:"test",netCents:0};
  if(!o.independent)return {state:"unverified",netCents:0};
  if(o.state==="settled" || o.state==="refunded" || o.state==="reversed"){
    if(o.capturedCents!==o.terms.amountCents)return {state:"partial",netCents:0};
    const net=o.capturedCents-o.refundedCents-o.reversedCents;
    return {state:o.reversedCents>0?"reversed":o.refundedCents>0?"refunded":"settled",netCents:net};
  }
  return {state:o.state,netCents:0};
}
export function readAdapterPayments(now:number,reference?:string):{payments:CustomerPayment[];review:PaymentReview[]}{
  const payments:CustomerPayment[]=[],review:PaymentReview[]=[];
  const data=readSales(db=>({
    events:exists(db,"customer_adapter_events")?db.prepare<[number,string|null,string|null],Stored>(
      "SELECT * FROM customer_adapter_events WHERE observedAt<=? AND (? IS NULL OR reference=?) ORDER BY observedAt,revision").all(now,reference??null,reference??null):[],
    conflicts:exists(db,"customer_adapter_conflicts")?db.prepare<[number,string|null,string|null],Conflict>(
      "SELECT * FROM customer_adapter_conflicts WHERE observedAt<=? AND (? IS NULL OR reference=?)").all(now,reference??null,reference??null):[],
  }));
  if(!data)return {payments,review};
  review.push(...data.conflicts.filter(c=>c.mode==="live").map(({reference,reason})=>({reference,reason})));
  const blocked=new Set(data.conflicts.filter(c=>c.mode==="live").map(c=>c.reference));
  const groups=new Map<string,Stored[]>();
  for(const e of data.events){const a=groups.get(e.paymentKey)??[];a.push(e);groups.set(e.paymentKey,a);}
  for(const group of groups.values()){
    const latest=group.reduce((a,b)=>a.revision>b.revision?a:b);
    const o=JSON.parse(latest.payload) as VerifiedCustomerObservation,t=o.terms;
    const history:CustomerPayment["history"]=[];
    let revision=-1;
    for(const e of [...group].sort((a,b)=>a.revision-b.revision || a.eventKey.localeCompare(b.eventKey))){
      if(e.revision<=revision)continue;
      revision=e.revision;
      const v=JSON.parse(e.payload) as VerifiedCustomerObservation;
      history.push({observedAt:e.observedAt,...status(v)});
    }
    const current=o.mode==="live" && blocked.has(t.reference)?{state:"unverified" as const,netCents:0}:status(o);
    if(["held","disputed","unverified","partial"].includes(current.state))
      review.push({reference:t.reference,reason:"Payment requires review."});
    payments.push({...t,...current,refundedCents:o.refundedCents,reversedCents:o.reversedCents,paidAt:o.paidAt,
      observedAt:latest.observedAt,timePrecision:o.timePrecision??"instant",provider:latest.provider,paymentId:o.paymentId,
      bankStatementId:null,feeCents:o.feeCents,city:o.location?.city??null,
      independentAt:o.independent && !blocked.has(t.reference)?group.find(e=>{
        const v=JSON.parse(e.payload) as VerifiedCustomerObservation;
        return v.independent && (v.state==="settled" || v.state==="refunded");
      })?.observedAt??null:null,
      cityLocation:o.location?{city:o.location.city,latitude:o.location.latitude,longitude:o.location.longitude}:null,history});
  }
  return {payments,review};
}
