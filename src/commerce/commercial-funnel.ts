import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore,withOperationReadSnapshot} from "./commercial-mandate.js";
import {readSales} from "../sales-store.js";
import {qualifyProspect,type ProspectEvidence} from "./prospect-qualification.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {serviceCosts} from "./service-mandate.js";
import {sellerFor} from "./introduction-seller.js";
import {requestDisposition} from "./public-request-records.js";
import {directoryDisposition} from "./discovery-source-directory.js";
import {referralDisposition} from "./discovery-source-referrals.js";
import {signalDisposition} from "./discovery-source-signals.js";
import {tenderDisposition} from "./discovery-source-tenders.js";
import {marketplaceDisposition} from "./discovery-source-marketplace.js";
import {inboundDisposition} from "./discovery-inbound.js";
import {commercialAttribution,commercialScopes as scopes,type CommercialScope as Scope} from "./commercial-attribution.js";
import {serviceDeliveryAccepted} from "./service-delivery-evidence.js";
import {createHash} from "node:crypto";
import type Database from "better-sqlite3";

type DB=Database.Database;
const has=(db:DB,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const emailKey=(s:string)=>createHash("sha256").update("email:"+s.trim().toLowerCase()).digest("hex");
const stages=["discovery","qualification","permission","eligible exposure","engagement","calls","negotiation","quotes","accepted quote","pending payment","payment","delivery","repeat","refunds","profitability"] as const;
type Stage=typeof stages[number];
export type FunnelCohort={
  businessId:string;trialId:number|null;source:string|null;since:number|null;until:number;
  stages:{name:Stage;count:number|null}[];
  evidenceStrength:"inconclusive"|"observed";
  conversion:{exposed:number;paid:number}|null;
  priceUsdCents:{value:number;source:string;observedAt:number}|null;
  conversionObservedAt:number|null;
  priceEvidenceState?:"current"|"unknown"|"stale"|"currency-mismatched"|"conflicting";
  effort:{minutes:number|null;ownerMinutes:number|null;elapsedMinutes:number|null};
  financial:{
    currency:"AUD";acquisitionCents:number|null;orderCostCents:number|null;feeCents:number|null;
    taxCents:number|null;contributionBeforeSharedCents:number|null;
    settlement:{observations:number;minMs:number|null;maxMs:number|null};
  };
  costs:{currency:"AUD";attributableCents:number|null};
  receipts:{currency:"AUD";netCents:number|null};
  bottleneck:{stage:string;reason:string;nextTest:string};
};
export type ScopedBuyerExposureEvidence={complete:boolean;count:number;buyerIds:string[]};
function validate(now:number){
  if(!Number.isSafeInteger(now)||now<=0)throw Error("Invalid funnel time.");
}
function diagnosis(counts:Record<Stage,number|null>):FunnelCohort["bottleneck"]{
  const choose=(stage:Stage,reason:string,nextTest:string)=>({stage,reason,nextTest});
  // A later verified event can exist without a recorded earlier event.
  // Diagnose the furthest evidenced step before considering upstream gaps.
  if(counts.payment){
    if((counts.delivery??0)<counts.payment)return choose("delivery","Verified payments exceed buyers with recorded delivery.","Review paid orders without verified delivery and measure successful delivery on the next eligible order.");
    if(counts.profitability===null)return choose("profitability","Contribution costs are incomplete.","Record attributable costs for delivered orders and calculate contribution.");
    if(!counts.profitability)return choose("profitability","No positive contribution is evidenced.","Measure actual delivery and acquisition costs against the next settled order.");
    return choose("repeat","Positive contribution is recorded. Repeat demand needs observation.","Measure voluntary repeat purchases from the same independent buyers.");
  }
  if(counts["accepted quote"])return choose("payment","Accepted quotes have no active verified settlement. Pending payments remain separate.","Check the exact accepted orders against settlement evidence and measure paid conversion.");
  if(counts.quotes)return choose("accepted quote","Sent quotes have no recorded acceptance.","Measure acceptance of one approved quote revision over its validity window.");
  if(counts.engagement)return choose("quotes","Engaged buyers have no recorded sent quote.","Review engaged buyers for supported scope and measure eligible quotes.");
  if(counts["eligible exposure"])return choose("engagement","No linked replies to confirmed exposure are recorded.","Measure replies from one permitted exposure cohort over a fixed observation window.");
  if(counts.qualification)return choose("eligible exposure","Qualified buyers have no confirmed permitted exposure.","Check permission and seller scope for a small qualified cohort before any contact.");
  if(counts.discovery)return choose("qualification","No recorded buyers currently qualify.","Review a sample of discovered buyers against the approved offer and measure qualification.");
  return choose("discovery","No attributed buyers have been recorded.","Measure one permitted source for distinct relevant buyers.");
}
function emptyCounts():Record<Stage,number|null>{
  return Object.fromEntries(stages.map(s=>[s,["calls","negotiation","profitability"].includes(s)?null:0])) as Record<Stage,number|null>;
}
// Source disposition is resolved again at read time. A withdrawn or expired
// source cannot remain a qualified buyer merely because its old snapshot said so.
function disposition(business:string,p:ProspectEvidence,now:number){
  const readers=[requestDisposition,directoryDisposition,referralDisposition,signalDisposition,tenderDisposition,marketplaceDisposition,inboundDisposition];
  for(const read of readers){
    const result=read(business,p.source,now);
    if(result)return result.disposition;
  }
  return p.disposition;
}
type Effect={recipient:string;spec:string|null;evidence:string|null;claimedAt:number;receipt:string|null};
// Share the read-only Sales snapshot and expensive financial projections for
// this one synchronous funnel read. Nothing is retained between requests.
function withFunnelRead<T>(action:(read:FunnelRead)=>T):T{
  const create=(sales:DB|undefined):FunnelRead=>{
    let costs:ReturnType<typeof serviceCosts>|undefined;
    let ledger:ReturnType<typeof readCustomerPaymentLedger>|undefined;
    return {sales,costs:()=>costs??=serviceCosts(),ledger:(now)=>ledger??=readCustomerPaymentLedger(now)};
  };
  const result=readSales(sales=>({value:action(create(sales))}));
  return result?result.value:action(create(undefined));
}
type FunnelRead={sales:DB|undefined;costs:()=>ReturnType<typeof serviceCosts>;
  ledger:(now:number)=>ReturnType<typeof readCustomerPaymentLedger>};
function evidence(operations:DB,scope:Scope,now:number,read:FunnelRead){
  const db=read.sales;
  if(db){
    const effects=has(db,"communication_effects")?db.prepare<[string,number],Effect>(`
      SELECT recipient,spec,evidence,claimedAt,receipt FROM communication_effects
      WHERE businessId=? AND state='sent' AND claimedAt<=?`).all(scope.businessId,now):[];
    const inbound=has(db,"communication_inbound")?db.prepare<[number],{
      account:string;threadId:string;from:string;receivedAt:number
    }>('SELECT account,threadId,"from",receivedAt FROM communication_inbound WHERE receivedAt<=?').all(now):[];
    return {effects,inbound,...commercialAttribution(scope,now,db,operations)};
  }
  return {effects:[] as Effect[],inbound:[] as {account:string;threadId:string;from:string;receivedAt:number}[],
    ...commercialAttribution(scope,now,undefined,operations)};
}
type Obs={buyer:string;sourceId:string;at:number;evidence:string|null;suppressed:number;review:number};
type Group={source:string|null;trialId:number|null;rows:Obs[]};
function observationQuery(db:DB):string|null{
  if(!["acquisition_observations","portfolio_buyers","finder_qualification_sources","portfolio_buyer_keys"]
    .every(t=>has(db,t)))return null;
  // The event hash binds the earliest admission to its original source.
  db.function("funnel_event", (business:string,buyer:string,raw:string)=>{
    try{
      const p=JSON.parse(raw) as ProspectEvidence;
      return createHash("sha256").update(JSON.stringify([business,buyer,p.source,p.observedAt,p.intentKey??null])).digest("hex");
    }catch{return "";}
  });
  db.function("funnel_trial", (raw:string|null,service:string|null,approved:number|null,trial:number|null,at:number)=>{
    try{
      const p=raw?JSON.parse(raw) as ProspectEvidence:undefined;
      return p && service===p.offerId && approved!==null && at>=approved?trial:null;
    }catch{return null;}
  });
  const origin=has(db,"finder_handoff_events")?`(SELECT h.evidence FROM finder_handoff_events h
    WHERE h.businessId=r.business AND h.identity=r.buyer
      AND funnel_event(h.businessId,h.identity,h.evidence)=r.event LIMIT 1)`:
    `(SELECT s.evidence FROM finder_qualification_sources s WHERE s.businessId=r.business
      AND s.buyer=r.buyer AND funnel_event(s.businessId,s.buyer,s.evidence)=r.event LIMIT 1)`;
  return `WITH scopes AS (
    SELECT json_extract(value,'$.businessId') businessId,json_extract(value,'$.trialId') trialId,
      json_extract(value,'$.serviceId') serviceId,json_extract(value,'$.approvedAt') approvedAt FROM json_each(?)
  ), ranked AS (
    SELECT o.*,row_number() OVER(PARTITION BY o.business,o.buyer ORDER BY o.at,o.event) rn
    FROM acquisition_observations o JOIN scopes s ON s.businessId=o.business WHERE o.at<=? AND o.relevant=1
  ), resolved AS (
    SELECT r.business,r.buyer,r.sourceId,r.at,b.suppressed,b.review,s.trialId,s.serviceId,s.approvedAt,
      (SELECT q.evidence FROM finder_qualification_sources q WHERE q.businessId=r.business
        AND q.buyer=r.buyer AND q.source=json_extract(${origin},'$.source') LIMIT 1) evidence
    FROM ranked r JOIN portfolio_buyers b ON b.id=r.buyer JOIN scopes s ON s.businessId=r.business
    WHERE r.rn=1
  ), classified AS (
    SELECT *,funnel_trial(evidence,serviceId,approvedAt,trialId,at) cohortTrial FROM resolved
  )`;
}
function groupedObservations(db:DB,scope:Scope,now:number,identities?:Group[],selected?:readonly Pick<CommercialFunnelScope,"trialId"|"source">[]):Map<string,Group>{
  const groups=new Map<string,Group>();
  const key=(trial:number|null,source:string|null)=>JSON.stringify([trial,source]);
  if(identities)for(const g of identities)groups.set(key(g.trialId,g.source),{...g,rows:[]});
  const query=observationQuery(db);
  const rows=query?db.prepare<[string,number,string|null,string|null],Obs & {cohortTrial:number|null}>(`${query}
    SELECT buyer,sourceId,at,evidence,suppressed,review,cohortTrial FROM classified
    WHERE ? IS NULL OR EXISTS(SELECT 1 FROM json_each(?) x
      WHERE json_extract(x.value,'$.trialId') IS cohortTrial AND json_extract(x.value,'$.source') IS sourceId)
    ORDER BY buyer`).all(
      JSON.stringify([scope]),now,selected?JSON.stringify(selected):null,selected?JSON.stringify(selected):null):[];
  for(const r of rows){
    const k=key(r.cohortTrial,r.sourceId);
    const g=groups.get(k)??{source:r.sourceId,trialId:r.cohortTrial,rows:[]};
    g.rows.push(r);groups.set(k,g);
  }
  if(!groups.size)groups.set("empty",{source:null,trialId:scope.trialId,rows:[]});
  return groups;
}
function pageIdentities(db:DB,businesses:Scope[],now:number):Map<string,Group[]>{
  const result=new Map<string,Group[]>(businesses.map(b=>[b.businessId,[]]));
  const query=observationQuery(db);
  if(query && businesses.length){
    const rows=db.prepare<[string,number],{business:string;cohortTrial:number|null;sourceId:string}>(`${query}
      SELECT business,cohortTrial,sourceId FROM classified
      GROUP BY business,cohortTrial,sourceId ORDER BY business,min(buyer)`).all(JSON.stringify(businesses),now);
    for(const r of rows)result.get(r.business)!.push({trialId:r.cohortTrial,source:r.sourceId,rows:[]});
  }
  for(const b of businesses)if(!result.get(b.businessId)!.length)
    result.get(b.businessId)!.push({trialId:b.trialId,source:null,rows:[]});
  return result;
}
// Only the buyer's acceptance of the latest released version counts. A
// correction supersedes both the original portal and manual acceptance.
function deliveryAccepted(db:DB,reference:string,transmittedAt:number,bank:boolean,now:number){
  const correction=has(db,"buyer_corrections")?db.prepare<[string,number],{version:number;transmittedAt:number|null}>(`
    SELECT version,transmittedAt FROM buyer_corrections WHERE reference=? AND state='released'
      AND releasedAt<=? ORDER BY version DESC LIMIT 1`).get(reference,now):undefined;
  const sent=correction?correction.transmittedAt:transmittedAt;
  if(sent===null || sent<transmittedAt || sent>now)return false;
  if(has(db,"buyer_delivery_acceptance") && db.prepare(`SELECT 1 FROM buyer_delivery_acceptance
    WHERE reference=? AND version=? AND at BETWEEN ? AND ?`).get(reference,correction?.version??1,sent,now))return true;
  if(correction)return false;
  return (has(db,"service_delivery_acceptances") && !!db.prepare(`SELECT 1 FROM service_delivery_acceptances
    WHERE reference=? AND acceptedAt BETWEEN ? AND ?`).get(reference,sent,now)) ||
    (bank && serviceDeliveryAccepted(reference,now));
}
function snapshot(db:DB,scope:Scope,now:number,read:FunnelRead,selected?:readonly Pick<CommercialFunnelScope,"trialId"|"source">[],
  groups=groupedObservations(db,scope,now),captureBuyerEvidence?:(source:string|null,trialId:number|null,evidence:ScopedBuyerExposureEvidence)=>void):FunnelCohort[]{
  const selectedGroups=selected?[...groups.values()].filter(g=>selected.some(s=>g.trialId===s.trialId && g.source===s.source)):[...groups.values()];
  if(!selectedGroups.length)return [];
  const ev=evidence(db,scope,now,read);
  const keyLookup=has(db,"portfolio_buyer_keys") && has(db,"portfolio_buyers")?db.prepare<[string,string],{
    buyer:string;owner:string|null;review:number;suppressed:number}>(`SELECT k.buyer,b.owner,b.review,b.suppressed
      FROM portfolio_buyer_keys k JOIN portfolio_buyers b ON b.id=k.buyer WHERE k.key IN (?,?)`):null;
  const buyerFor=(email:string,requireCurrentPermission=false)=>{
    const normalized="email:"+email.trim().toLowerCase();
    const matches=keyLookup?.all(emailKey(email),createHash("sha256").update("email:"+normalized).digest("hex"))??[];
    const distinct=new Map(matches.map(row=>[row.buyer,row]));
    const buyer=distinct.size===1?[...distinct.values()][0]:undefined;
    return buyer && buyer.owner===scope.businessId && (!requireCurrentPermission || (buyer.review===0 && !buyer.suppressed))
      ?buyer.buyer:undefined;
  };
  const costs=read.costs();
  const ledger=ev.orders.length?read.ledger(now):{payments:[],review:[]};
  const attempts=has(db,"discovery_attempts")?db.prepare<[string,number],{
    sourceId:string;cost:number|null;state:string
  }>("SELECT sourceId,cost,state FROM discovery_attempts WHERE businessId=? AND createdAt<=? AND state!='not-dispatched'")
    .all(scope.businessId,now):[];
  const time=scope.trialId!==null && read.sales && has(read.sales,"demand_time")?
    read.sales.prepare<[number],{minutes:number|null}>("SELECT sum(minutes) minutes FROM demand_time WHERE experimentId=?")
      .get(scope.trialId)?.minutes??null:null;
  return selectedGroups.map(g=>{
    const counts=emptyCounts();
    const buyers=new Map(g.rows.filter(r=>!r.review).map(r=>[r.buyer,r]));
    counts.discovery=buyers.size;
    let qualified=0,unknown=false;
    const qualifiedBuyers=new Set<string>();
    for(const r of buyers.values()){
      try{
        if(!r.evidence){unknown=true;continue;}
        const p=JSON.parse(r.evidence) as ProspectEvidence;
        const current=disposition(scope.businessId,p,now);
        if(qualifyProspect({...p,disposition:current},now).state==="qualified"){
          qualified++;
          if(p.contact!=="denied")qualifiedBuyers.add(r.buyer);
        }
      }catch{unknown=true;}
    }
    counts.qualification=unknown?null:qualified;
    // Recipient permission is a separate Owner attestation. Source licences,
    // public research and qualification never establish it.
    const seller=sellerFor(scope.businessId);
    const grants=has(db,"introduction_permissions")?db.prepare<[string],{buyerId:string;body:string}>(`
      SELECT buyerId,body FROM introduction_permissions WHERE businessId=? ORDER BY seq`).all(scope.businessId):[];
    type PermissionGrant={businessId:string;buyerId:string;offerId:string;recipient:string;evidence:string;
      expiresAt:number;revision:number;enabled:number;sellerRevision:number};
    const latestGrant=new Map<string,PermissionGrant>();
    const grantHistory=new Map<string,Map<number,PermissionGrant>>();
    for(const row of grants){
      const p=JSON.parse(row.body) as PermissionGrant;
      latestGrant.set(row.buyerId,p);
      const history=grantHistory.get(row.buyerId)??new Map<number,PermissionGrant>();
      history.set(p.revision,p);
      grantHistory.set(row.buyerId,history);
    }
    const permitted=new Map<string,{recipient:string;revision:number;expiresAt:number;sellerRevision:number}>();
    for(const [buyerId,p] of latestGrant){
      if(seller?.enabled && p.enabled && p.businessId===scope.businessId && p.buyerId===buyerId &&
        p.offerId===seller.offerId && p.sellerRevision===seller.revision && p.expiresAt>now &&
        p.evidence && qualifiedBuyers.has(p.buyerId) && !buyers.get(p.buyerId)?.suppressed &&
        (JSON.parse(buyers.get(p.buyerId)?.evidence??"{}") as ProspectEvidence).offerId===p.offerId &&
        buyerFor(p.recipient,true)===p.buyerId)permitted.set(p.buyerId,{recipient:p.recipient.toLowerCase(),revision:p.revision,
          expiresAt:p.expiresAt,sellerRevision:p.sellerRevision});
    }
    counts.permission=permitted.size;
    const exposed=new Set<string>(),engaged=new Set<string>(),exposureAt=new Map<string,number>();
    let latestExposureAt:number|null=null,effectsUnknown=false;
    for(const e of ev.effects){
      let spec:{businessId?:string;seller?:string;recipient?:string;offerId?:string};
      try{
        if(!e.spec)throw Error("Missing effect spec.");
        spec=JSON.parse(e.spec);
      }catch{effectsUnknown=true;continue;}
      if(!spec || typeof spec!=="object" || Array.isArray(spec) || typeof spec.businessId!=="string" ||
         typeof spec.seller!=="string" || typeof spec.recipient!=="string" || typeof spec.offerId!=="string"){
        effectsUnknown=true;continue;
      }
      if(spec.businessId!==scope.businessId){effectsUnknown=true;continue;}
      // A well-formed effect for another seller or offer is known to be outside
      // this cohort. Missing proof for the current seller/offer is unknown.
      if(spec.seller!==seller?.seller || spec.offerId!==seller?.offerId)continue;
      let proof:{introduction?:{buyerId?:string;permissionRevision?:number;permissionExpiresAt?:number;sellerBindingRevision?:number}};
      let receipt:{id?:string;threadId?:string};
      try{
        if(!e.evidence || !e.receipt)throw Error("Missing effect proof or receipt.");
        proof=JSON.parse(e.evidence);receipt=JSON.parse(e.receipt);
      }catch{effectsUnknown=true;continue;}
      const introduction=proof && typeof proof==="object" && !Array.isArray(proof)?proof.introduction:undefined;
      if(!proof || typeof proof!=="object" || Array.isArray(proof) || !receipt || typeof receipt!=="object" || Array.isArray(receipt) ||
         !introduction || typeof introduction.buyerId!=="string" || !Number.isSafeInteger(introduction.permissionRevision) ||
         !Number.isSafeInteger(introduction.permissionExpiresAt) || !Number.isSafeInteger(introduction.sellerBindingRevision) ||
         typeof receipt.id!=="string" || !receipt.id || typeof receipt.threadId!=="string" || !receipt.threadId){
        effectsUnknown=true;continue;
      }
      const buyer=buyerFor(e.recipient);
      const permission=buyer?grantHistory.get(buyer)?.get(Number(introduction.permissionRevision)):undefined;
      if(spec.recipient!==e.recipient || !buyer || !buyers.has(buyer) || !permission ||
         permission.enabled!==1 || permission.businessId!==scope.businessId || permission.buyerId!==buyer ||
         permission.recipient.toLowerCase()!==e.recipient.toLowerCase() || permission.offerId!==spec.offerId ||
         permission.expiresAt!==introduction.permissionExpiresAt || permission.expiresAt<=e.claimedAt ||
         permission.sellerRevision!==introduction.sellerBindingRevision ||
         introduction.buyerId!==buyer || introduction.sellerBindingRevision!==seller.revision)continue;
      const prospect=buyers.get(buyer)?.evidence;
      if(!prospect || (JSON.parse(prospect) as ProspectEvidence).offerId!==spec.offerId)continue;
      exposed.add(buyer);
      latestExposureAt=Math.max(latestExposureAt??e.claimedAt,e.claimedAt);
      exposureAt.set(buyer,Math.min(exposureAt.get(buyer)??Infinity,e.claimedAt));
      if(ev.inbound.some(i=>i.account===spec.seller && i.threadId===receipt.threadId &&
        i.from.toLowerCase()===e.recipient.toLowerCase() && i.receivedAt>=e.claimedAt))engaged.add(buyer);
    }
    // A sent, scoped quote is itself evidence of exposure. Its buyer must
    // belong to this source cohort and the exact Business and trial.
    const quoted=new Set<string>();
    for(const q of ev.quotes){
      if(g.trialId===scope.trialId && buyers.has(q.buyerId))quoted.add(q.buyerId);
    }
    counts["eligible exposure"]=exposed.size;
    const effectColumns=read.sales && has(read.sales,"communication_effects")
      ?new Set(read.sales.prepare<[],{name:string}>("PRAGMA table_info(communication_effects)").all().map(c=>c.name)):new Set<string>();
    const buyerEvidenceComplete=!unknown && !effectsUnknown && !!read.sales && effectColumns.has("evidence") && !!seller?.enabled && !!keyLookup &&
      has(db,"introduction_permissions") && !!observationQuery(db);
    captureBuyerEvidence?.(g.source,g.trialId,{complete:buyerEvidenceComplete,
      count:buyerEvidenceComplete?exposed.size:0,buyerIds:buyerEvidenceComplete?[...exposed].sort():[]});
    counts.engagement=engaged.size;
    counts.quotes=quoted.size;
    const accepted=new Set<string>(),paid=new Set<string>(),pending=new Set<string>(),delivered=new Set<string>(),refunded=new Set<string>();
    const paidCounts=new Map<string,number>();
    let net=0,hasPayment=false,otherCurrency=false,profitUnknown=false,costUnknown=false;
    const converted=new Set<string>();
    let conversionUnknown=false;
    const contributions=new Map<string,number>();
    let direct=0,fees=0,tax=0,financialKnown=true,orderKnown=true,feeKnown=true,taxKnown=true;
    const settlementTimes:number[]=[];
    const prices:{value:number|null;observedAt:number}[]=[];
    let stalePrice=false,otherPriceCurrency=false;
    const sourceAttempts=attempts.filter(a=>a.sourceId===g.source);
    const singleSource=[...groups.values()].filter(x=>x.source===g.source).length===1;
    const sourceCost=singleSource && sourceAttempts.length && sourceAttempts.every(a=>Number.isSafeInteger(a.cost) && a.cost!>=0 && ["received","complete","failed","superseded"].includes(a.state))
      ?sourceAttempts.reduce((n,a)=>n+a.cost!,0):null;
    for(const o of ev.orders){
      if(g.trialId!==scope.trialId)continue;
      const buyer=o.buyerId;
      if(!buyer || !buyers.has(buyer))continue;
      accepted.add(buyer);
      const orderCost=costs.get(o.reference);
      const validCost=Number.isSafeInteger(orderCost) && orderCost!>=0;
      if(!validCost){financialKnown=false;orderKnown=false;}
      else direct+=orderCost!;

      if(o.currency!=="USD")otherPriceCurrency=true;
      if(now-o.acceptedAt>=30*86400000)stalePrice=true;
      if(o.acceptedAt<=now && now-o.acceptedAt<30*86400000)prices.push({
        value:o.currency==="USD" && Number.isSafeInteger(o.priceCents) && o.priceCents>0?o.priceCents:null,
        observedAt:o.acceptedAt});
      const payment=ledger.payments.find(x=>x.reference===o.reference && x.cohort===String(scope.trialId) &&
        x.business===o.brand && x.sellerAbn===o.sellerAbn && x.currency===o.currency && x.amountCents===o.priceCents);
      if(payment && ["held","partial","unverified"].includes(payment.state))pending.add(buyer);
      if(!payment || payment.independentAt===null || payment.independentAt>now){
        financialKnown=false;feeKnown=false;taxKnown=false;
        continue;
      }
      if(payment.currency!=="AUD" || payment.feeCents===null || !Number.isSafeInteger(payment.feeCents) ||
        payment.feeCents<0){financialKnown=false;feeKnown=false;}
      else fees+=payment.feeCents;
      if(payment.refundedCents>0 || payment.reversedCents>0)refunded.add(buyer);
      if(!["settled","refunded","reversed"].includes(payment.state)){
        financialKnown=false;taxKnown=false;continue;
      }
      if(payment.netCents<=0)continue;
      const contactAt=exposureAt.get(buyer);
      if(contactAt!==undefined){
        const settlement=payment.history.find(h=>["settled","refunded"].includes(h.state) && h.netCents>0);
        const observedSettlementAt=settlement?.observedAt??null;
        if(payment.timePrecision!=="instant" || observedSettlementAt===null)conversionUnknown=true;
        else if(payment.paidAt>=contactAt && observedSettlementAt>=contactAt && observedSettlementAt<=now){
          converted.add(buyer);
          settlementTimes.push(observedSettlementAt-contactAt);
        }
      }
      paid.add(buyer);paidCounts.set(buyer,(paidCounts.get(buyer)??0)+1);
      const acceptedDelivery=!o.review && o.transmittedAt!==null && read.sales &&
        deliveryAccepted(read.sales,o.reference,o.transmittedAt,payment.provider==="bank",now);
      if(acceptedDelivery)delivered.add(buyer);
      if(payment.currency!=="AUD"){profitUnknown=true;costUnknown=true;otherCurrency=true;taxKnown=false;continue;}
      hasPayment=true;net+=payment.netCents;
      if(payment.refundedCents || payment.reversedCents || !Number.isSafeInteger(o.gstCents) ||
        o.gstCents<0 || o.gstCents>o.priceCents){financialKnown=false;taxKnown=false;}
      else tax+=o.gstCents;
      const cost=costs.get(o.reference);
      if(cost===undefined || payment.feeCents===null){costUnknown=true;profitUnknown=true;}
      if(acceptedDelivery){
        if(cost!==undefined && payment.feeCents!==null)
          contributions.set(buyer,(contributions.get(buyer)??0)+payment.netCents-cost-payment.feeCents-o.gstCents);
      }else financialKnown=false;
    }
    counts["accepted quote"]=accepted.size;counts.payment=paid.size;counts.delivery=delivered.size;
    counts["pending payment"]=pending.size;
    counts.repeat=[...paidCounts.values()].filter(n=>n>1).length;counts.refunds=refunded.size;
    // Allocate known source costs evenly across delivered buyers. Until all
    // relevant costs are recorded, positive contribution remains unknown.
    const contribution=financialKnown && !otherCurrency && sourceCost!==null &&
      [net,direct,fees,tax,sourceCost].every(Number.isSafeInteger)
      ?net-direct-fees-tax-sourceCost:null;
    const deliveredContribution=[...contributions.values()].reduce((n,v)=>n+v,0);
    const overhead=contribution===null?null:deliveredContribution-contribution;
    counts.profitability=profitUnknown || overhead===null?null:
      [...contributions.values()].filter(n=>n-overhead/Math.max(1,contributions.size)>0).length;
    const since=g.rows.length?g.rows.reduce((n,r)=>Math.min(n,r.at),now):null;
    const priceUsdCents=prices.length && prices[0].value!==null && new Set(prices.map(p=>p.value)).size===1?{
      value:prices[0].value!,observedAt:Math.max(...prices.map(p=>p.observedAt)),
      source:"Accepted scoped USD proposals · "+scope.businessId+" · trial "+g.trialId}:null;
    return {businessId:scope.businessId,trialId:g.trialId,source:g.source,since,until:now,
      stages:stages.map(name=>({name,count:counts[name]})),
      evidenceStrength:exposed.size<10?"inconclusive" as const:"observed" as const,
      conversion:conversionUnknown?null:{exposed:exposed.size,paid:converted.size},
      priceUsdCents,conversionObservedAt:latestExposureAt,
      priceEvidenceState:priceUsdCents?"current":
        otherPriceCurrency?"currency-mismatched":prices.length>1?"conflicting":stalePrice?"stale":"unknown",
      effort:{minutes:groups.size===1 && g.trialId!==null?time??null:null,ownerMinutes:null,
        elapsedMinutes:since===null?null:Math.floor((now-since)/60000)},
      financial:{currency:"AUD" as const,acquisitionCents:sourceCost,
        orderCostCents:orderKnown?direct:null,feeCents:feeKnown?fees:null,
        taxCents:taxKnown?tax:null,contributionBeforeSharedCents:contribution,
        settlement:{observations:settlementTimes.length,minMs:settlementTimes.length?Math.min(...settlementTimes):null,
          maxMs:settlementTimes.length?Math.max(...settlementTimes):null}},
      costs:{currency:"AUD" as const,attributableCents:sourceCost===null||!orderKnown||!feeKnown||costUnknown
        ?null:sourceCost+direct+fees},
      receipts:{currency:"AUD" as const,netCents:otherCurrency?null:hasPayment?net:g.trialId===null?null:0},
      bottleneck:diagnosis(counts)};
  });
}
export function readCommercialFunnel(now=Date.now()):{availability:"available"|"unavailable";cohorts:FunnelCohort[]}{
  validate(now);
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return {availability:"available",cohorts:[]};
  try{return withOperationReadSnapshot(()=>operationStore(false,db=>{
    const businesses=scopes(db);
    return {availability:"available" as const,cohorts:businesses.length?withFunnelRead(read=>businesses.flatMap(s=>snapshot(db,s,now,read))):[]};
  }));}
  catch{return {availability:"unavailable",cohorts:[]};}
}
export type CommercialFunnelScope={businessId:string;trialId:number|null;source:string|null};
/** Enumerate only observed non-null source identities for one bound Business trial. */
export function readScopedCommercialSources(businessId:string,trialId:number,now=Date.now()):
  {availability:"available"|"unavailable";sources:string[]}{
  validate(now);
  if(!businessId || !Number.isSafeInteger(trialId))return {availability:"unavailable",sources:[]};
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return {availability:"available",sources:[]};
  try{return operationStore(false,db=>{
    const business=scopes(db,businessId).find(s=>s.businessId===businessId && s.trialId===trialId);
    if(!business)return {availability:"available" as const,sources:[]};
    const sources=[...groupedObservations(db,business,now).values()]
      .filter(group=>group.trialId===trialId && typeof group.source==="string" && !!group.source)
      .map(group=>group.source as string);
    return {availability:"available" as const,sources};
  });}catch{return {availability:"unavailable",sources:[]};}
}
/** Read one Business and return only the requested trial and source. */
export function readScopedCommercialFunnel(scope:CommercialFunnelScope,now=Date.now()):
  ReturnType<typeof readCommercialFunnel>{
  validate(now);
  if(!scope || typeof scope.businessId!=="string" || !scope.businessId ||
    scope.trialId!==null && (!Number.isSafeInteger(scope.trialId) || scope.trialId<0) ||
    scope.source!==null && (typeof scope.source!=="string" || !scope.source))
    throw Error("Invalid commercial cohort scope.");
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return {availability:"available",cohorts:[]};
  try{
    return operationStore(false,db=>{
      const business=scopes(db,scope.businessId)[0];
      const cohorts=business?withFunnelRead(read=>snapshot(db,business,now,read,[scope])):[];
      return {availability:"available" as const,cohorts};
    });
  }catch{return {availability:"unavailable",cohorts:[]};}
}

// Internal join seam for a verified Business/trial/source binding. Buyer IDs
// are canonical local identifiers and must not be included in prompts or UI.
export function readScopedCommercialBuyerExposureEvidence(scope:CommercialFunnelScope,now=Date.now()):ScopedBuyerExposureEvidence{
  validate(now);
  const trialId=scope?.trialId;
  if(!scope || typeof scope.businessId!=="string" || !scope.businessId ||
    typeof trialId!=="number" || !Number.isSafeInteger(trialId) ||
    typeof scope.source!=="string" || !scope.source)
    return {complete:false,count:0,buyerIds:[]};
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return {complete:false,count:0,buyerIds:[]};
  try{return withOperationReadSnapshot(()=>operationStore(false,db=>{
    if(!has(db,"discovery_trial_bindings"))return {complete:false,count:0,buyerIds:[]};
    const bindings=db.prepare<[string,number],{trialId:number;serviceId:string}>(`
      SELECT trialId,serviceId FROM discovery_trial_bindings
      WHERE businessId=? AND trialId=? AND enabled=1`).all(scope.businessId,trialId);
    // Sent-effect evidence has no durable trial/source ID. If this Business
    // has multiple enabled trials, no effect can be attributed safely to one.
    const competingBindings=db.prepare<[string,number],{count:number}>(`
      SELECT count(*) count FROM discovery_trial_bindings
      WHERE businessId=? AND enabled=1 AND trialId<>?`).get(scope.businessId,trialId)?.count??0;
    if(bindings.length!==1 || competingBindings>0)return {complete:false,count:0,buyerIds:[]};
    const business=scopes(db,scope.businessId).find(s=>s.businessId===scope.businessId && s.trialId===trialId);
    if(!business)return {complete:false,count:0,buyerIds:[]};
    let result:ScopedBuyerExposureEvidence={complete:false,count:0,buyerIds:[]};
    const identities=[{source:scope.source,trialId,rows:[]}];
    const groups=groupedObservations(db,business,now,identities,[scope]);
    return withFunnelRead(read=>{
      snapshot(db,business,now,read,[scope],groups,(source,trialId,evidence)=>{
        if(source===scope.source && trialId===scope.trialId)result=evidence;
      });
      return result;
    });
  }));}catch{return {complete:false,count:0,buyerIds:[]};}
}
// Enumerate identities before calculating evidence. Only the requested page
// receives the expensive per-cohort projection.
export function readCommercialFunnelPage(offset:number,limit:number,now=Date.now(),
  ownerScope?:{businessId:string;managerId:string}){
  validate(now);
  if(!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(limit) || limit<1)
    throw Error("Invalid funnel page.");
  const empty={availability:"available" as const,total:0,cohorts:[] as FunnelCohort[]};
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return empty;
  try{
    return withOperationReadSnapshot(()=>operationStore(false,db=>{
      const businesses=scopes(db,ownerScope?.businessId);
      if(ownerScope && !businesses.some(b=>b.managerId===ownerScope.managerId))throw Error("Manager scope denied.");
      const observations=pageIdentities(db,businesses,now);
      const identities=businesses.flatMap(b=>observations.get(b.businessId)!.map(g=>({business:b,trialId:g.trialId,source:g.source})));
      const selected=identities.slice(offset,offset+limit);
      const byBusiness=new Map<Scope,typeof selected>();
      for(const g of selected){
        const entries=byBusiness.get(g.business)??[];
        entries.push(g);byBusiness.set(g.business,entries);
      }
      const cohorts=withFunnelRead(read=>[...byBusiness].flatMap(([business,entries])=>{
        const groups=groupedObservations(db,business,now,observations.get(business.businessId)!,entries);
        return snapshot(db,business,now,read,entries,groups);
      }));
      return {availability:"available" as const,total:identities.length,cohorts};
    }));
  }catch{return {availability:"unavailable" as const,total:0,cohorts:[] as FunnelCohort[]};}
}
export function managerCommercialFunnel(businessId:string,managerId:string,now=Date.now()):FunnelCohort[] {
  validate(now);
  return operationStore(false,db=>{
    const scope=scopes(db).find(s=>s.businessId===businessId && s.managerId===managerId);
    if(!scope)throw Error("Manager scope denied.");
    return withFunnelRead(read=>snapshot(db,scope,now,read));
  });
}
export function managerCommercialFunnelContext(managerId:string){
  try{
    if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return "";
    const business=operationStore(false,db=>scopes(db).find(s=>s.managerId===managerId)?.businessId);
    return business?JSON.stringify(managerCommercialFunnel(business,managerId).map(({until,effort,...c})=>
      ({...c,effort:{minutes:effort.minutes,ownerMinutes:effort.ownerMinutes}}))):"";
  }catch{return "";}
}

// Keep the Chief's review stable across clock ticks. No identities, message
// content, or private source text are included in this aggregate summary.
export function chiefCommercialFunnel(now=Date.now()){
  const result=readCommercialFunnel(now);
  return {availability:result.availability,totalCohorts:result.cohorts.length,
    cohorts:result.cohorts.slice(0,20).map(({businessId,trialId,source,stages,evidenceStrength,conversion,costs,receipts,financial,bottleneck})=>
      ({businessId,trialId,source,stages,evidenceStrength,conversion,costs,receipts,financial,bottleneck}))};
}

// The Manager can trace a quote to its order without receiving private buyer
// or message content. These links confer no payment, contact or release rights.
export function managerCommercialOrderAttributions(businessId:string,managerId:string,now=Date.now()){
  validate(now);
  return withOperationReadSnapshot(()=>operationStore(false,db=>{
    const scope=scopes(db,businessId).find(s=>s.businessId===businessId && s.managerId===managerId);
    if(!scope)throw Error("Manager scope denied.");
    return readSales(sales=>commercialAttribution(scope,now,sales,db).orders.map(
      ({buyerId,brand,sellerAbn,gstCents,...link})=>link))??[];
  }));
}

// Transmission remains distinct from buyer acceptance and active settlement.
export function commercialDeliveryReferences(businessId:string,managerId:string,now=Date.now()){
  return managerCommercialOrderAttributions(businessId,managerId,now)
    .filter(o=>!o.review && o.transmittedAt!==null).map(o=>o.reference);
}
export function commercialDeliveryScopes(){
  return operationStore(false,db=>scopes(db).filter(s=>s.trialId!==null)
    .map(({businessId,managerId})=>({businessId,managerId})));
}

// Accepted orders are attributable before transmission, using the same seller,
// trial and accepted-proposal evidence as the delivery funnel.
export function commercialAcceptedOrderReferences(businessId:string,managerId:string,now:number){
  return managerCommercialOrderAttributions(businessId,managerId,now)
    .filter(o=>!o.review).map(o=>o.reference);
}
