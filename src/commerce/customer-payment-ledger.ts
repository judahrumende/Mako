import {subscriptionPayments} from "./subscriptions.js";
import {readCustomerIndependence} from "./customer-independence.js";
import {createHash} from "node:crypto";
import {readSales,withSales} from "../sales-store.js";
import {readFinanceDatabase,readFinanceProjection} from "../manual-finance.js";
import {financeReadSchema} from "../finance-read-schema.js";
import {readAdapterPayments} from "./customer-payment-adapters.js";
import {customerAcceptedBinding} from "./customer-checkout.js";
export {recordVerifiedCustomerPayment} from "./customer-payment-adapters.js";
export type {CustomerPaymentAdapter,CustomerPaymentTerms,VerifiedCustomerObservation} from "./customer-payment-adapters.js";

export type PaymentState="settled"|"held"|"disputed"|"refunded"|"reversed"|"unverified"|"partial"|"test";
export type PaymentHistory={observedAt:number;state:PaymentState;netCents:number};
export type CustomerPayment={
  reference:string;business:string;cohort:string;sellerAbn:string;currency:"AUD"|"USD";
  amountCents:number;refundedCents:number;reversedCents:number;netCents:number;
  paidAt:number;observedAt:number;timePrecision:"instant"|"date";state:PaymentState;
  provider:string;paymentId:string;bankStatementId:string|null;
  feeCents:number|null;city:string|null;history:PaymentHistory[];independentAt:number|null;
  cityLocation?:{city:string;latitude:number;longitude:number}|null;
  recurring?:{offerId:string;start:number;end:number};
};
export type PaymentReview={reference:string;reason:string};
type Binding={reference:string;business:string;experimentId:number;seller:{abn:string};amountCents:number;currency:"AUD"|"USD";acceptedAt:number};
type Checkout={reference:string;binding:string;bindingHash:string;provider:"stripe"|"paypal"|"bank"|"onlinepay";mode:"test"|"live"|"manual";sellerAccount:string;paymentId:string|null;state:string};
type Observation={id:number;at:number;state:string;evidence:string};
type Detail={requestStartedAt?:number;superseded?:boolean;paymentId?:string|null;balanceId?:string|null;
  payment?:{chargeId:string;paidAt:number|null;refundedCents:number;feeCents:number|null;settlementAvailable:boolean}|null};
type Bank={reference:string;agent:string;statementId:string;amountCents:number;receivedAt:number;confirmedAt:number;reversedAt:number|null};
type Match={reference:string;paymentId:string;statementId:string;sellerAbn:string;at:number};
const exists=(db:import("better-sqlite3").Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const validAmount=(n:unknown):n is number=>Number.isSafeInteger(n) && (n as number)>=0;
const sydneyDay=(at:number)=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(at);
function binding(row:Checkout):Binding|null{
  try{
    const b=JSON.parse(row.binding) as Binding;
    return digest(row.binding)===row.bindingHash && b.reference===row.reference &&
      !!b.business && Number.isSafeInteger(b.experimentId) && /^\d{11}$/.test(b.seller?.abn??"") &&
      validAmount(b.amountCents) && b.amountCents>0 && ["AUD","USD"].includes(b.currency) &&
      Number.isSafeInteger(b.acceptedAt)?b:null;
  }catch{return null;}
}
function bankRows(reference?:string):Map<string,Bank>{
  return readFinanceDatabase(db=>{
    const schema=financeReadSchema(db);
    if(!schema.paymentEvidenceAvailable || !db.prepare("SELECT 1 FROM pragma_table_info('bank_receipts') WHERE name='statementId'").get())
      return new Map<string,Bank>();
    return new Map(db.prepare<[string],Bank>(schema.sql(`SELECT r.reference,r.agent,r.statementId,r.amountCents,r.receivedAt,r.confirmedAt,v.reversedAt
      FROM bank_receipts r LEFT JOIN bank_reversals v USING(reference) ${reference?"WHERE r.reference=?":"WHERE ? IS NULL"}`)).all(reference??null as unknown as string).map(r=>[r.reference,r]));
  })??new Map<string,Bank>();
}

// The bank ledger remains the authority for bank deposits. Matching never creates one.
// A match is an explicit Owner assertion about an existing exact bank observation.
export function matchCustomerBankEvidence(input:{reference:string;paymentId:string;statementId:string;sellerAbn:string;approved:boolean}){
  if(input.approved!==true)throw Error("Confirm the bank evidence match.");
  const bank=bankRows().get(input.reference);
  const identity=readFinanceProjection((_db,f)=>f.businessIdentity());
  const row=readSales(db=>exists(db,"customer_checkouts")?db.prepare<[string],Checkout>(
    "SELECT * FROM customer_checkouts WHERE reference=?").get(input.reference):undefined);
  const b=row&&binding(row);
  const verified=readCustomerPaymentLedger().payments.find(p=>p.reference===input.reference && (["stripe","paypal","onlinepay"].includes(p.provider)) &&
    p.paymentId===input.paymentId && (p.state==="settled" || p.state==="refunded" || (p.provider==="onlinepay" && p.state==="held")));
  const matchesAmount=!!b && !!verified && (bank?.amountCents===b.amountCents ||
    (verified.feeCents!==null && bank?.amountCents===b.amountCents-verified.feeCents));
  if(!row || !b || !["stripe","paypal","onlinepay"].includes(row.provider) || row.mode!=="live" || !row.paymentId ||
    row.paymentId!==input.paymentId || b.currency!=="AUD" || b.seller.abn!==input.sellerAbn ||
    identity?.abn!==input.sellerAbn || !bank || bank.agent!=="chief-of-staff" ||
    bank.statementId!==input.statementId || !matchesAmount ||
    sydneyDay(bank.receivedAt)<sydneyDay(b.acceptedAt) || bank.reversedAt!==null ||
    !(row.provider==="onlinepay"?row.state==="captured": ["settled","refunded"].includes(row.state)))throw Error("Bank and provider evidence do not match.");
  return withSales(db=>db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS customer_bank_matches(
      reference TEXT PRIMARY KEY,paymentId TEXT UNIQUE NOT NULL,statementId TEXT UNIQUE NOT NULL,sellerAbn TEXT NOT NULL,at INTEGER NOT NULL)`);
    const prior=db.prepare<[string],Match>("SELECT * FROM customer_bank_matches WHERE reference=?").get(input.reference);
    if(prior){
      if(prior.paymentId!==input.paymentId || prior.statementId!==input.statementId || prior.sellerAbn!==input.sellerAbn)
        throw Error("Conflicting bank match.");
      return prior;
    }
    db.prepare("INSERT INTO customer_bank_matches VALUES(?,?,?,?,?)")
      .run(input.reference,input.paymentId,input.statementId,input.sellerAbn,Date.now());
    return db.prepare<[string],Match>("SELECT * FROM customer_bank_matches WHERE reference=?").get(input.reference)!;
  }).immediate());
}

export type CheckoutObservationRow={id:number;at:number;state:string;evidence:string};
export type OrderedCheckoutObservation={row:CheckoutObservationRow;data:Detail;key:number};
// Shared chronology for persisted checkout polls, independent of row insertion order.
// Order is the request start the poll recorded (recording time only as a fallback). Explicitly superseded
// and unparsable rows are skipped. Same-start rows with identical material payloads count once; differing
// payloads are reported as conflicts and never applied, so no order is guessed.
export function orderCheckoutObservations(rows:CheckoutObservationRow[]):{
  applied:OrderedCheckoutObservation[];conflicts:Array<{key:number;observedAt:number}>;
}{
  const groups=new Map<number,{entries:OrderedCheckoutObservation[];digests:Set<string>;observedAt:number}>();
  for(const row of rows){
    let data:Detail;
    try{data=JSON.parse(row.evidence) as Detail;}catch{continue;}
    if(!data || typeof data!=="object" || data.superseded)continue;
    const started=data.requestStartedAt;
    const key=typeof started==="number" && Number.isSafeInteger(started)?started:row.at;
    const material=digest(JSON.stringify([row.state,data.paymentId??null,data.balanceId??null,data.payment??null]));
    const group=groups.get(key)??{entries:[],digests:new Set<string>(),observedAt:row.at};
    group.entries.push({row,data,key});
    group.digests.add(material);
    group.observedAt=Math.max(group.observedAt,row.at);
    groups.set(key,group);
  }
  const applied:OrderedCheckoutObservation[]=[],conflicts:Array<{key:number;observedAt:number}>=[];
  for(const key of [...groups.keys()].sort((a,b)=>a-b)){
    const group=groups.get(key)!;
    if(group.digests.size>1){conflicts.push({key,observedAt:group.observedAt});continue;}
    // Identical material payloads: keep the earliest recorded row, chosen by observation time, not insertion.
    applied.push(group.entries.reduce((first,entry)=>entry.row.at<first.row.at?entry:first));
  }
  return {applied,conflicts};
}

export function readCustomerPaymentLedger(now=Date.now(),reference?:string):{payments:CustomerPayment[];review:PaymentReview[]}{
  const payments:CustomerPayment[]=[],review:PaymentReview[]=[];
  const issue=(reference:string,reason:string)=>{review.push({reference,reason});};
  const data=readSales(db=>{
    const rows=exists(db,"customer_checkouts")?db.prepare<[string|null,string|null],Checkout>("SELECT * FROM customer_checkouts WHERE (? IS NULL OR reference=?) ORDER BY reference").all(reference??null,reference??null):[];
    const legacy=exists(db,"service_orders")?db.prepare<[string|null,string|null],{reference:string}>("SELECT reference FROM service_orders WHERE (? IS NULL OR reference=?) ORDER BY reference").all(reference??null,reference??null):[];
    const observations=exists(db,"customer_checkout_observations")?db.prepare<[string|null,string|null],Observation & {reference:string}>(
      "SELECT * FROM customer_checkout_observations WHERE (? IS NULL OR reference=?) ORDER BY id").all(reference??null,reference??null):[];
    const matches=exists(db,"customer_bank_matches")?db.prepare<[number,string|null,string|null],Match>("SELECT * FROM customer_bank_matches WHERE at<=? AND (? IS NULL OR reference=?)").all(now,reference??null,reference??null):[];
    return {rows,observations,matches,legacy};
  });
  if(!data)return readAdapterPayments(now,reference);
  const bank=bankRows(reference);
  // Earlier invoices may have a confirmed bank receipt but no checkout row.
  // Only an exact accepted proposal supplies the seller and currency.
  for(const {reference} of data.legacy){
    if(data.rows.some(r=>r.reference===reference) || !bank.has(reference))continue;
    const b=customerAcceptedBinding(reference);
    if(!b || b.currency!=="AUD"){issue(reference,"Legacy bank invoice lacks verified seller and currency.");continue;}
    const json=JSON.stringify(b);
    data.rows.push({reference,binding:json,bindingHash:digest(json),provider:"bank",mode:"manual",
      sellerAccount:b.seller.abn,paymentId:null,state:"open"});
  }
  const seen=new Set<string>();
  for(const row of data.rows){
    const b=binding(row),ref=row.reference;
    if(!b){issue(ref,"Invalid accepted seller or order binding.");continue;}
    const receipt=bank.get(ref);
    if(row.provider==="bank"){
      if(row.mode!=="manual" || row.sellerAccount!==b.seller.abn || b.currency!=="AUD"){
        issue(ref,"Unsupported bank route.");continue;
      }
      if(!receipt)continue;
      if(receipt.confirmedAt>now)continue;
      if(receipt.agent!=="chief-of-staff" || receipt.amountCents!==b.amountCents ||
        !receipt.statementId || sydneyDay(receipt.receivedAt)<sydneyDay(b.acceptedAt) || receipt.receivedAt>now ||
        receipt.confirmedAt>now){issue(ref,"Bank evidence does not match the accepted order.");continue;}
      const key="bank:"+receipt.statementId;
      if(seen.has(key)){issue(ref,"Bank evidence is already attributed.");continue;}
      seen.add(key);
      const reversed=receipt.reversedAt!==null && receipt.reversedAt<=now;
      const history:PaymentHistory[]=[{observedAt:receipt.confirmedAt,state:"settled",netCents:b.amountCents}];
      if(reversed)history.push({observedAt:receipt.reversedAt!,state:"reversed",netCents:0});
      payments.push({reference:ref,business:b.business,cohort:String(b.experimentId),sellerAbn:b.seller.abn,
        currency:b.currency,amountCents:b.amountCents,refundedCents:0,reversedCents:reversed?b.amountCents:0,
        netCents:reversed?0:b.amountCents,paidAt:receipt.receivedAt,observedAt:reversed?receipt.reversedAt!:receipt.confirmedAt,
        timePrecision:"date",state:reversed?"reversed":"settled",provider:"bank",paymentId:receipt.statementId,
        bankStatementId:receipt.statementId,feeCents:null,city:null,history,independentAt:readCustomerIndependence(ref,now).at});
      continue;
    }
    if(row.mode!=="live"){issue(ref,"Test checkout excluded.");continue;}
    const obs=data.observations.filter(o=>o.reference===ref && o.at<=now);
    const ordered=orderCheckoutObservations(obs);
    const conflicted=ordered.conflicts.length>0;
    if(conflicted)issue(ref,"Conflicting checkout observations require review.");
    let original:Detail["payment"]|undefined, latest:Detail|undefined, latestState:PaymentState="unverified";
    const history:PaymentHistory[]=[];
    let paidAt:number|undefined,refund=0,fee:number|null=null,paymentId:string|null=null,available=false;
    for(const {row:o,data:d} of ordered.applied){
      latest=d;
      if(d.payment && d.paymentId && d.paymentId===row.paymentId){
        original=d.payment;paymentId=d.paymentId;
        if(validAmount(d.payment.paidAt) && d.payment.paidAt>=Math.floor(b.acceptedAt/1000)*1000 && d.payment.paidAt<=now)paidAt=d.payment.paidAt;
        refund=d.payment.refundedCents; fee=d.payment.feeCents;available=d.payment.settlementAvailable;
      }
      const state:PaymentState=o.state==="settled"?"settled":o.state==="refunded"?"refunded":
        o.state==="disputed"?"disputed":o.state==="reversed"?"reversed":
        ["held","captured","authorised"].includes(o.state)?"held":"unverified";
      latestState=state;
      const valid=!!d.payment && d.paymentId===row.paymentId && validAmount(d.payment.refundedCents) &&
        d.payment.refundedCents<=b.amountCents && d.payment.settlementAvailable;
      const net=valid && (state==="settled" || state==="refunded")?b.amountCents-d.payment!.refundedCents:0;
      if(!history.length || history[history.length-1].state!==state || history[history.length-1].netCents!==net)
        history.push({observedAt:o.at,state,netCents:net});
    }
    if(!original || !paymentId || paidAt===undefined){
      if(row.paymentId || row.state==="settled" || row.state==="unverified")
        issue(ref,"Payment identity or payment time is unverified.");
      continue;
    }
    const key=row.provider+":"+row.sellerAccount+":"+paymentId;
    if(seen.has(key)){issue(ref,"Provider payment is already attributed.");continue;}
    seen.add(key);
    if(!validAmount(refund) || refund>b.amountCents){issue(ref,"Invalid refund amount.");continue;}
    // The most recent verification controls eligibility. An error suspends it.
    if(!latest?.payment || !available)latestState="unverified";
    if(latestState==="unverified" || latestState==="held" || latestState==="disputed")issue(ref,"Payment requires verification or release.");
    let bankStatementId:string|null=null;
    const match=data.matches.find(m=>m.reference===ref);
    if(match && receipt && match.paymentId===paymentId && match.sellerAbn===b.seller.abn &&
      match.statementId===receipt.statementId && receipt.agent==="chief-of-staff" &&
      (receipt.amountCents===b.amountCents || (fee!==null && receipt.amountCents===b.amountCents-fee)) &&
      sydneyDay(receipt.receivedAt)>=sydneyDay(b.acceptedAt) && receipt.receivedAt<=now &&
      receipt.confirmedAt<=now && b.currency==="AUD"){
      bankStatementId=receipt.statementId;
      if(row.provider==="onlinepay" && row.state==="captured" && latest?.payment?.settlementAvailable){
        latestState="settled";
        history.push({observedAt:Math.max(match.at,receipt.confirmedAt),state:"settled",netCents:b.amountCents});
      }
      if(receipt.reversedAt!==null && receipt.reversedAt<=now){
        latestState="reversed";
        history.push({observedAt:Math.max(receipt.reversedAt,match.at),state:"reversed",netCents:0});
        history.sort((a,b)=>a.observedAt-b.observedAt);
      }
    }else if(receipt){issue(ref,"Bank evidence has no verified provider match.");}
    // Conflicting same-time evidence cannot prove a settled or reversed state.
    if(conflicted)latestState="unverified";
    const reversedCents=latestState==="reversed"?b.amountCents-refund:0;
    const netCents=latestState==="settled" || latestState==="refunded"?b.amountCents-refund:0;
    payments.push({reference:ref,business:b.business,cohort:String(b.experimentId),sellerAbn:b.seller.abn,currency:b.currency,
      amountCents:b.amountCents,refundedCents:refund,reversedCents,netCents,paidAt,observedAt:history.at(-1)?.observedAt??0,
      timePrecision:"instant",state:latestState,provider:row.provider,paymentId,bankStatementId,feeCents:fee,city:null,history,independentAt:readCustomerIndependence(ref,now).at});
  }
  const extra=readAdapterPayments(now,reference);
  review.push(...extra.review);
  for(const p of extra.payments){
    const duplicate=payments.find(x=>x.reference===p.reference);
    if(duplicate){
      if(p.state==="test")continue;
      if(duplicate.state==="test"){payments.splice(payments.indexOf(duplicate),1,p);continue;}
      duplicate.netCents=0;duplicate.state="unverified";
      review.push({reference:p.reference,reason:"Multiple payment sources claim this order."});
    }else payments.push(p);
  }
  // Recurring invoices are individual orders. Never count a second source
  // claiming the same invoice or payment identity.
  for(const p of subscriptionPayments(now,reference)){
    const duplicate=payments.find(x=>x.reference===p.reference);
    if(duplicate){
      duplicate.netCents=0;duplicate.state="unverified";
      issue(p.reference,"Multiple payment sources claim this recurring invoice.");
    }else payments.push(p);
  }
  const identities=new Map<string,CustomerPayment>();
  for(const p of payments){
    if(p.state==="test")continue;
    const key=JSON.stringify([p.provider,p.sellerAbn,p.paymentId]);
    const previous=identities.get(key);
    if(previous && previous.reference!==p.reference){
      previous.state=p.state="unverified";previous.netCents=p.netCents=0;
      issue(previous.reference,"Provider payment identity is attributed to multiple orders.");
      issue(p.reference,"Provider payment identity is attributed to multiple orders.");
    }else identities.set(key,p);
  }
  return {payments,review};
}

// Preserve the original view known at the deadline and the separately corrected
// view using evidence available now. Date-only payments crossing a cutoff need
// review by the caller before being counted.
export function customerReceiptsAt(deadline:number,knownAt=Date.now()){
  const ledger=readCustomerPaymentLedger(knownAt);
  const payments=ledger.payments.filter(p=>{
    if(p.paidAt>deadline)return false;
    if(p.timePrecision==="date" && sydneyDay(p.paidAt)===sydneyDay(deadline)){
      ledger.review.push({reference:p.reference,reason:"Payment date spans the deadline."});
      return false;
    }
    return true;
  });
  return {payments,review:ledger.review};
}
