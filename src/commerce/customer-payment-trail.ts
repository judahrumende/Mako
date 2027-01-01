import {createHash} from "node:crypto";
import {readFinanceDatabase} from "../manual-finance.js";
import {financeReadSchema} from "../finance-read-schema.js";
import {merchantVerificationMaxAge} from "../payment-evidence.js";
import {readSales} from "../sales-store.js";
import {readCustomerPaymentLedger, type CustomerPayment} from "./customer-payment-ledger.js";

type AdapterEvent={provider:string;eventKey:string;reference:string;revision:number;observedAt:number;payload:string};
type AdapterConflict={id:string;reference:string;reason:string;observedAt:number;mode:string};
type CheckoutObservation={id:number;reference:string;at:number;state:string;evidence:string;provider:string};
type CheckoutDetail={paymentId?:string|null;balanceId?:string|null;superseded?:boolean;
  payment?:{paidAt:number|null;refundedCents:number;feeCents:number|null;settlementAvailable:boolean;
    settlementCents?:number|null;settledAt?:number|null}|null};
type AdapterSnapshot={paymentId:string;eventId:string;revision:number;paidAt:number;eventAt?:number;state:string;
  capturedCents:number;refundedCents:number;reversedCents:number;feeCents:number|null;
  settlement?:{id:string;amountCents:number;effectiveAt:number}};

export type CustomerPaymentTrailRecord={
  id:string;kind:string;source:string;reference:string;business:string;currency:"AUD"|"USD";
  amountCents:number|null;effectiveAt:number|null;observedAt:number|null;status:string;correctionOf?:string;
  movement:"customer"|"bank"|"none";
};
export type CustomerPaymentTrailSummary={
  id:string;reference:string;business:string;currency:"AUD"|"USD";amountCents:number;netCents:number;
  state:string;status:string;bankStatus:string;
};
export type CustomerPaymentTrail={
  id:string;reference:string;business:string;currency:"AUD"|"USD";amountCents:number;customerNetCents:number;
  feeCents:number|null;bankNetCents:number|null;status:string;bankStatus:string;ownerPayoutStatus:"not-established";
  ownerPayoutLabel:string;review:string[];records:CustomerPaymentTrailRecord[];
};

const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0,16).toUpperCase();
const safeReference=(kind:string,value:unknown)=>`${kind}-${digest(value)}`;
const tableExists=(db:import("better-sqlite3").Database,name:string)=>!!db.prepare(
  "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const providerName=(provider:string)=>({stripe:"Stripe",paypal:"PayPal",onlinepay:"OnlinePay",etsy:"Etsy",bank:"Bank transfer"}[provider]??"Payment provider");
const statusLabel=(state:string)=>({settled:"Confirmed",refunded:"Refunded",reversed:"Reversed",held:"Held",
  disputed:"Disputed",unverified:"Needs verification",partial:"Partial payment",test:"Test evidence"}[state]??"Needs review");
const validObject=(value:unknown):Record<string,unknown>|null=>{
  if(typeof value!=="string")return null;
  try{const parsed:unknown=JSON.parse(value);return parsed && typeof parsed==="object" && !Array.isArray(parsed)?parsed as Record<string,unknown>:null;}
  catch{return null;}
};
function trailId(payment:CustomerPayment){
  return `payment-${digest([payment.provider,payment.sellerAbn,payment.reference,payment.paymentId])}`;
}
function customerSources(reference:string,now:number){
  return readSales(db=>{
    const events:AdapterEvent[]=tableExists(db,"customer_adapter_events")?db.prepare<[number,string],AdapterEvent>(
      "SELECT provider,eventKey,reference,revision,observedAt,payload FROM customer_adapter_events WHERE observedAt<=? AND reference=?")
      .all(now,reference):[];
    const conflicts:AdapterConflict[]=tableExists(db,"customer_adapter_conflicts")?db.prepare<[number,string],AdapterConflict>(
      "SELECT id,reference,reason,observedAt,mode FROM customer_adapter_conflicts WHERE observedAt<=? AND reference=?")
      .all(now,reference):[];
    const checkout:CheckoutObservation[]=tableExists(db,"customer_checkouts") && tableExists(db,"customer_checkout_observations")?
      db.prepare<[string,number],CheckoutObservation>(`SELECT o.id,o.reference,o.at,o.state,o.evidence,c.provider
        FROM customer_checkout_observations o JOIN customer_checkouts c USING(reference)
        WHERE o.reference=? AND o.at<=? ORDER BY o.id`).all(reference,now):[];
    return {events,conflicts,checkout};
  });
}

type BankReceipt={reference:string;agent:string;statementId:string;amountCents:number;receivedAt:number;confirmedAt:number;reversedAt:number|null};
type BankAllocation={reference:string;batchReference:string;transactionId:string;grossCents:number;feeCents:number;active:number;verifiedAt:number;agent:string};
type BankAdjustment={statementId:string;reference:string;refundCents:number;feeCents:number;receivedAt:number;observedAt:number|null;batchReference:string|null};
type BankEvidence={available:boolean;matched:boolean;receipt?:BankReceipt;allocation?:BankAllocation;amountCents:number|null;
  adjustments:BankAdjustment[];reason:string|null};
function bankEvidence(payment:CustomerPayment,now:number):BankEvidence{
  const empty=(available:boolean,reason:string|null):BankEvidence=>({available,matched:false,amountCents:null,adjustments:[],reason});
  const result=readFinanceDatabase(db=>{
    const schema=financeReadSchema(db);
    if(!schema.paymentEvidenceAvailable)return empty(false,"Bank payment records are incomplete.");
    const hasReceipts=tableExists(db,"bank_receipts");
    const hasRoutes=tableExists(db,"bank_card_routes");
    const hasAllocations=tableExists(db,"bank_card_allocations");
    const hasAdjustments=tableExists(db,"bank_card_adjustments");
    const hasTimes=tableExists(db,"card_adjustment_times");
    const hasReversals=tableExists(db,"bank_reversals");
    if(!hasReceipts)return empty(false,"Bank payment records are unavailable.");

    const allocation:BankAllocation|undefined=hasRoutes && hasAllocations?db.prepare<[string],BankAllocation>(
      "SELECT a.reference,a.batchReference,a.transactionId,a.grossCents,a.feeCents,a.active,a.verifiedAt,r.agent " +
      "FROM bank_card_allocations a JOIN bank_card_routes r USING(reference) WHERE a.reference=? AND r.amountCents=a.grossCents")
      .get(payment.reference):undefined;
    const hasPaymentAdjustment=hasAdjustments && !!db.prepare<[string,number],{one:number}>(
      "SELECT 1 AS one FROM bank_card_adjustments WHERE reference=? AND receivedAt<=? LIMIT 1").get(payment.reference,now);
    const exactCard=!!allocation && allocation.agent==="chief-of-staff" && (allocation.active===1 || hasPaymentAdjustment) &&
      allocation.verifiedAt>=now-merchantVerificationMaxAge && allocation.verifiedAt<=now &&
      allocation.transactionId===payment.paymentId && allocation.grossCents===payment.amountCents &&
      allocation.feeCents>=0 && allocation.feeCents<allocation.grossCents && payment.feeCents===allocation.feeCents;
    const direct=hasReceipts?db.prepare<[string],BankReceipt>(`SELECT r.reference,r.agent,r.statementId,r.amountCents,r.receivedAt,r.confirmedAt,
      ${hasReversals?"v.reversedAt":"NULL AS reversedAt"} FROM bank_receipts r ${hasReversals?"LEFT JOIN bank_reversals v USING(reference)":""}
      WHERE r.reference=?`).get(payment.reference):undefined;
    const cardReceipt=exactCard?db.prepare<[string],BankReceipt>(`SELECT r.reference,r.agent,r.statementId,r.amountCents,r.receivedAt,r.confirmedAt,
      ${hasReversals?"v.reversedAt":"NULL AS reversedAt"} FROM bank_receipts r ${hasReversals?"LEFT JOIN bank_reversals v USING(reference)":""}
      WHERE r.reference=?`).get(allocation!.batchReference):undefined;
    const isDirect=payment.provider==="bank" && !!direct && direct.statementId===payment.paymentId;
    const receipt=isDirect?direct:exactCard?cardReceipt:undefined;
    const providerReady=payment.state==="settled" || payment.state==="refunded" || payment.state==="reversed";
    const matched=!!receipt && (isDirect || exactCard) && providerReady && receipt.agent==="chief-of-staff" &&
      receipt.receivedAt<=now && receipt.confirmedAt<=now;
    const adjustments:BankAdjustment[]=matched && hasAdjustments?db.prepare<[string,number],Omit<BankAdjustment,"observedAt"> & {observedAt:number|null}>(
      `SELECT d.statementId,d.reference,d.refundCents,d.feeCents,d.receivedAt,
        ${hasTimes?"t.at":"NULL"} AS observedAt,d.batchReference
       FROM bank_card_adjustments d ${hasTimes?"LEFT JOIN card_adjustment_times t USING(statementId)":""}
       WHERE d.reference=? AND d.receivedAt<=? ORDER BY d.receivedAt,d.statementId`).all(payment.reference,now).map(row=>({
         ...row,observedAt:row.observedAt!==null && row.observedAt<=now?row.observedAt:null,
       })):[];
    const reversedAt=receipt?.reversedAt!==null && receipt?.reversedAt!==undefined && receipt.reversedAt<=now?receipt.reversedAt:null;
    const amountCents=isDirect?(receipt?.amountCents??null):exactCard?allocation!.grossCents-allocation!.feeCents:null;
    return {available:true,matched,receipt:receipt?{...receipt,reversedAt}:undefined,allocation:exactCard?allocation:undefined,
      amountCents:matched?amountCents:null,adjustments,reason:matched?null:!providerReady?"Provider settlement is not confirmed.":allocation?"Bank allocation does not match this customer payment.":
        direct?"Bank receipt has no verified customer payment match.":"No matching bank settlement is recorded."};
  });
  return result??empty(false,"Bank payment records are unavailable.");
}

// Internal chronological key (request start for checkout polls). Not part of the public record.
const orderKeys=new WeakMap<CustomerPaymentTrailRecord,number>();
function addRecord(records:CustomerPaymentTrailRecord[],input:Omit<CustomerPaymentTrailRecord,"id"|"reference"> &
  {sourceIdentity:unknown;referenceKind:string;orderAt?:number}){
  const {sourceIdentity,referenceKind,orderAt,...fields}=input;
  const id=safeReference(referenceKind,sourceIdentity);
  const record={...fields,id,reference:id};
  records.push(record);
  if(orderAt!==undefined)orderKeys.set(record,orderAt);
  return id;
}

function adapterRecords(payment:CustomerPayment,source:ReturnType<typeof customerSources>,records:CustomerPaymentTrailRecord[]){
  const events=source?.events.filter(event=>event.provider===payment.provider && event.reference===payment.reference)
    .sort((a,b)=>a.revision-b.revision || a.eventKey.localeCompare(b.eventKey))??[];
  let previousCapture=0,previousRefund=0,previousReversal=0,previousFee:number|null=null;
  let captureId:string|undefined,lastRefundId:string|undefined,lastReversalId:string|undefined,lastFeeId:string|undefined;
  const settlementIds=new Set<string>();
  for(const event of events){
    const raw=validObject(event.payload) as (AdapterSnapshot & {settlement?:AdapterSnapshot["settlement"]})|null;
    if(!raw || raw.paymentId!==payment.paymentId)continue;
    const state=statusLabel(raw.state);
    const base={source:providerName(event.provider),business:payment.business,currency:payment.currency,
      observedAt:event.observedAt,status:state,movement:"customer" as const,sourceIdentity:[event.provider,event.eventKey]};
    if(raw.capturedCents>0 && previousCapture===0){
      captureId=addRecord(records,{...base,kind:"capture",referenceKind:"CAP",amountCents:raw.capturedCents,
        effectiveAt:raw.paidAt,sourceIdentity:[event.provider,event.eventKey,"capture"]});
    }else if(raw.capturedCents!==previousCapture){
      captureId=addRecord(records,{...base,kind:"capture-correction",referenceKind:"CAP",amountCents:raw.capturedCents-previousCapture,
        effectiveAt:raw.eventAt??null,correctionOf:captureId,sourceIdentity:[event.provider,event.eventKey,"capture"]});
    }
    previousCapture=raw.capturedCents;
    if(raw.feeCents!==null && raw.feeCents!==previousFee){
      const delta=previousFee===null?raw.feeCents:raw.feeCents-previousFee;
      lastFeeId=addRecord(records,{...base,kind:previousFee===null?"provider-fee":"provider-fee-correction",
        referenceKind:"FEE",amountCents:-delta,effectiveAt:raw.settlement?.effectiveAt??raw.eventAt??null,
        ...(previousFee===null?{}:{correctionOf:lastFeeId}),sourceIdentity:[event.provider,raw.settlement?.id??event.eventKey,"fee",event.revision]});
    }
    previousFee=raw.feeCents;
    if(raw.settlement && !settlementIds.has(raw.settlement.id)){
      settlementIds.add(raw.settlement.id);
      addRecord(records,{...base,kind:"provider-settlement",referenceKind:"SET",amountCents:raw.settlement.amountCents,
        effectiveAt:raw.settlement.effectiveAt,movement:"none",sourceIdentity:[event.provider,raw.settlement.id]});
    }
    if(raw.refundedCents!==previousRefund){
      const delta=raw.refundedCents-previousRefund;
      lastRefundId=addRecord(records,{...base,kind:delta>0?"customer-refund":"customer-refund-correction",referenceKind:"REF",
        amountCents:-delta,effectiveAt:raw.eventAt??null,correctionOf:lastRefundId??captureId,
        sourceIdentity:[event.provider,event.eventKey,"refund"]});
      previousRefund=raw.refundedCents;
    }
    if(raw.reversedCents!==previousReversal){
      const delta=raw.reversedCents-previousReversal;
      lastReversalId=addRecord(records,{...base,kind:delta>0?"customer-reversal":"customer-reversal-correction",referenceKind:"REV",
        amountCents:-delta,effectiveAt:raw.eventAt??null,correctionOf:lastReversalId??captureId,
        sourceIdentity:[event.provider,event.eventKey,"reversal"]});
      previousReversal=raw.reversedCents;
    }
  }
  for(const conflict of source?.conflicts.filter(row=>row.mode==="live")??[]){
    addRecord(records,{source:"Payment provider",business:payment.business,currency:payment.currency,kind:"conflict",
      amountCents:null,effectiveAt:null,observedAt:conflict.observedAt,status:"Conflicting source payload needs review.",movement:"none",
      referenceKind:"CONFLICT",sourceIdentity:conflict.id});
  }
}

type CheckoutEntry={row:CheckoutObservation;data:CheckoutDetail;key:number};
// Chronology comes from the request start that the poll recorded (the same freshness the writer uses),
// falling back to the recording time only for rows without one. Explicitly superseded rows are skipped.
// Same-start rows with identical material payloads count once; differing payloads are a conflict, not a guess.
function orderedCheckoutEntries(payment:CustomerPayment,source:ReturnType<typeof customerSources>){
  const groups=new Map<number,{entries:CheckoutEntry[];digests:Set<string>;observedAt:number}>();
  for(const row of source?.checkout.filter(row=>row.reference===payment.reference)??[]){
    const data=validObject(row.evidence) as (CheckoutDetail & {requestStartedAt?:unknown})|null;
    if(!data || data.superseded || data.paymentId!==payment.paymentId || !data.payment)continue;
    const started=data.requestStartedAt;
    const key=typeof started==="number" && Number.isSafeInteger(started)?started:row.at;
    const material=digest([row.state,data.balanceId??null,data.payment]);
    const group=groups.get(key)??{entries:[],digests:new Set<string>(),observedAt:row.at};
    group.entries.push({row,data:data as CheckoutDetail,key});
    group.digests.add(material);
    group.observedAt=Math.max(group.observedAt,row.at);
    groups.set(key,group);
  }
  const applied:CheckoutEntry[]=[],conflicts:Array<{key:number;observedAt:number}>=[];
  for(const key of [...groups.keys()].sort((a,b)=>a-b)){
    const group=groups.get(key)!;
    if(group.digests.size>1)conflicts.push({key,observedAt:group.observedAt});
    else applied.push(group.entries[0]!);
  }
  return {applied,conflicts};
}

function checkoutRecords(payment:CustomerPayment,source:ReturnType<typeof customerSources>,records:CustomerPaymentTrailRecord[]){
  const {applied,conflicts}=orderedCheckoutEntries(payment,source);
  for(const conflict of conflicts){
    addRecord(records,{orderAt:conflict.key,kind:"conflict",source:"Payment provider",business:payment.business,currency:payment.currency,
      amountCents:null,effectiveAt:null,observedAt:conflict.observedAt,status:"Conflicting checkout observations need review.",
      movement:"none",referenceKind:"CONFLICT",sourceIdentity:["checkout-conflict",payment.paymentId,conflict.key]});
  }
  let captureId:string|undefined,refund=0,refundId:string|undefined,reversed=0,reversalId:string|undefined,
    fee:number|null=null,feeId:string|undefined;
  const settlements=new Set<string>();
  for(const {row,data,key} of applied){
    const current=data.payment!;
    const push=(input:Parameters<typeof addRecord>[1])=>addRecord(records,{...input,orderAt:key});
    const sourceLabel=providerName(row.provider);
    const state=statusLabel(row.state);
    if(captureId===undefined && current.paidAt!==null){
      captureId=push({kind:"capture",source:sourceLabel,business:payment.business,currency:payment.currency,
        amountCents:payment.amountCents,effectiveAt:current.paidAt,observedAt:row.at,status:state,movement:"customer",
        referenceKind:"CAP",sourceIdentity:[row.provider,payment.paymentId,"capture"]});
    }
    if(current.feeCents!==null && current.feeCents!==fee){
      const delta=fee===null?current.feeCents:current.feeCents-fee;
      feeId=push({kind:fee===null?"provider-fee":"provider-fee-correction",source:sourceLabel,
        business:payment.business,currency:payment.currency,amountCents:-delta,effectiveAt:current.settledAt??null,
        observedAt:row.at,status:state,movement:"customer",referenceKind:"FEE",
        ...(fee===null?{}:{correctionOf:feeId}),sourceIdentity:[row.provider,payment.paymentId,"fee",key]});
      fee=current.feeCents;
    }
    if(current.settlementCents!==undefined && current.settlementCents!==null && data.balanceId &&
      !settlements.has(data.balanceId)){
      settlements.add(data.balanceId);
      push({kind:"provider-settlement",source:sourceLabel,business:payment.business,currency:payment.currency,
        amountCents:current.settlementCents,effectiveAt:current.settledAt??null,observedAt:row.at,status:state,movement:"none",
        referenceKind:"SET",sourceIdentity:[row.provider,data.balanceId]});
    }
    if(current.refundedCents!==refund){
      const delta=current.refundedCents-refund;
      refundId=push({kind:delta>0?"customer-refund":"customer-refund-correction",source:sourceLabel,business:payment.business,
        currency:payment.currency,amountCents:-delta,effectiveAt:null,observedAt:row.at,status:state,movement:"customer",
        correctionOf:refundId??captureId,referenceKind:"REF",sourceIdentity:[row.provider,payment.paymentId,"refund",key]});
      refund=current.refundedCents;
    }
    const currentReversal=row.state==="reversed"?payment.amountCents-current.refundedCents:0;
    if(currentReversal!==reversed){
      const delta=currentReversal-reversed;
      reversalId=push({kind:delta>0?"customer-reversal":"customer-reversal-correction",source:sourceLabel,
        business:payment.business,currency:payment.currency,amountCents:-delta,effectiveAt:null,observedAt:row.at,
        status:row.state==="reversed"?"Reversed":"Reversal corrected",movement:"customer",
        correctionOf:reversalId??captureId,referenceKind:"REV",sourceIdentity:[row.provider,payment.paymentId,"reversal",key]});
      reversed=currentReversal;
    }
  }
}

function bankRecords(payment:CustomerPayment,now:number,records:CustomerPaymentTrailRecord[]){
  const bank=bankEvidence(payment,now);
  if(!bank.available)return {bankNetCents:null,status:"Unavailable"};
  if(!bank.matched || !bank.receipt || bank.amountCents===null)return {bankNetCents:null,status:bank.reason??"Not matched"};
  const receipt=bank.receipt;
  const paymentAmount=bank.amountCents;
  const receiptId=addRecord(records,{kind:"bank-receipt",source:"Bank statement",business:payment.business,currency:payment.currency,
    amountCents:paymentAmount,effectiveAt:receipt.receivedAt,observedAt:receipt.confirmedAt,
    status:receipt.reversedAt===null?"Matched to provider settlement; counted once":"Matched, then reversed",
    movement:"bank",referenceKind:"BANK",sourceIdentity:[receipt.statementId,payment.reference]});
  let bankNetCents=paymentAmount;
  if(receipt.reversedAt!==null){
    addRecord(records,{kind:"bank-reversal",source:"Bank statement",business:payment.business,currency:payment.currency,
      amountCents:-paymentAmount,effectiveAt:receipt.reversedAt,observedAt:receipt.reversedAt,status:"Reversed",
      movement:"bank",correctionOf:receiptId,referenceKind:"REV",sourceIdentity:[receipt.statementId,"reversal"]});
    bankNetCents=0;
  }
  for(const adjustment of bank.adjustments){
    if(adjustment.batchReference && adjustment.batchReference!==receipt.reference)continue;
    if(adjustment.refundCents>0){
      addRecord(records,{kind:"bank-refund",source:"Bank statement",business:payment.business,currency:payment.currency,
        amountCents:-adjustment.refundCents,effectiveAt:adjustment.receivedAt,observedAt:adjustment.observedAt,
        status:"Confirmed bank refund",movement:"bank",correctionOf:receiptId,referenceKind:"BANK-REFUND",
        sourceIdentity:adjustment.statementId});
      bankNetCents-=adjustment.refundCents;
    }
    if(adjustment.feeCents>0){
      addRecord(records,{kind:"bank-fee",source:"Bank statement",business:payment.business,currency:payment.currency,
        amountCents:-adjustment.feeCents,effectiveAt:adjustment.receivedAt,observedAt:adjustment.observedAt,
        status:"Confirmed bank fee",movement:"bank",correctionOf:receiptId,referenceKind:"BANK-FEE",
        sourceIdentity:adjustment.statementId});
      bankNetCents-=adjustment.feeCents;
    }
  }
  if(!Number.isSafeInteger(bankNetCents) || bankNetCents<0)return {bankNetCents:null,status:"Conflicting bank movements"};
  return {bankNetCents,status:"Matched"};
}

function buildTrail(payment:CustomerPayment,now:number):CustomerPaymentTrail{
  const id=trailId(payment),source=customerSources(payment.reference,now),records:CustomerPaymentTrailRecord[]=[];
  adapterRecords(payment,source,records);
  checkoutRecords(payment,source,records);
  const bank=bankRecords(payment,now,records);
  // Stable sort: records with no effective time keep their chronological build order, so corrections follow the entries they correct.
  // Stable: same-key records keep their source build order; checkout polls use request start, not recording time.
  records.sort((a,b)=>(orderKeys.get(a)??a.effectiveAt??a.observedAt??Number.MAX_SAFE_INTEGER)-(orderKeys.get(b)??b.effectiveAt??b.observedAt??Number.MAX_SAFE_INTEGER));
  const review=readCustomerPaymentLedger(now,payment.reference).review.map(item=>item.reason);
  const status=payment.state==="unverified" && review.length?"Conflict needs review":statusLabel(payment.state);
  return {id,reference:safeReference("ORDER",[payment.provider,payment.reference]),business:payment.business,currency:payment.currency,
    amountCents:payment.amountCents,customerNetCents:payment.netCents,feeCents:payment.feeCents,bankNetCents:bank.bankNetCents,
    status,bankStatus:bank.status,ownerPayoutStatus:"not-established",
    ownerPayoutLabel:"Owner payout is not established by customer payment evidence.",review,records};
}

export function customerPaymentTrail(now=Date.now()):{payments:CustomerPaymentTrailSummary[]} {
  const payments=readCustomerPaymentLedger(now).payments.filter(payment=>payment.state!=="test");
  return {payments:payments.map(payment=>({id:trailId(payment),reference:safeReference("ORDER",[payment.provider,payment.reference]),
    business:payment.business,currency:payment.currency,amountCents:payment.amountCents,netCents:payment.netCents,
    state:payment.state,status:payment.state==="unverified"?"Needs review":statusLabel(payment.state),
    bankStatus:(()=>{const bank=bankEvidence(payment,now);return bank.reason??(bank.matched?"Matched":"Not matched");})()}))};
}

export function customerPaymentTrailDetail(id:string,now=Date.now()):CustomerPaymentTrail|null {
  const payment=readCustomerPaymentLedger(now).payments.find(candidate=>candidate.state!=="test" && trailId(candidate)===id);
  return payment?buildTrail(payment,now):null;
}
