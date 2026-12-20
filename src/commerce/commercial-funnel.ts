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
import type {Proposal} from "./service-proposals.js";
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
type Scope={businessId:string;managerId:string;trialId:number|null;serviceId:string|null;approvedAt:number|null};
function scopes(db:DB,businessId?:string):Scope[]{
  if(!has(db,"customer_finders") || !has(db,"ventures"))return [];
  const bindings=has(db,"discovery_trial_bindings")?"discovery_trial_bindings":
    "(SELECT NULL businessId,NULL trialId,NULL serviceId,NULL approvedAt WHERE 0)";
  return db.prepare<[string|null,string|null],Scope>(`SELECT f.businessId,f.managerId,b.trialId,b.serviceId,b.approvedAt
    FROM customer_finders f JOIN ventures v ON v.id=f.businessId AND v.managerId=f.managerId
    LEFT JOIN ${bindings} b ON b.businessId=f.businessId AND b.enabled=1
    WHERE v.state!='retired' AND (? IS NULL OR f.businessId=?) ORDER BY f.businessId`.replace("AND b.enabled=1",has(db,"discovery_trial_bindings")?"AND b.enabled=1":"")).all(businessId??null,businessId??null);
}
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
type Effect={recipient:string;spec:string;claimedAt:number;receipt:string};
type Quote={messageId:string;leadId:string;email:string;sentAt:number;priceCents:number;terms:string};
type Order={reference:string;leadId:string;messageId:string;experimentId:number;serviceId:string;
  priceCents:number;gstCents:number;issuedAt:number;transmittedAt:number|null;review:number;terms:string;acceptedAt:number};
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
function evidence(scope:Scope,now:number,read:FunnelRead){
  const db=read.sales;
  if(db){
    const effects=has(db,"communication_effects")?db.prepare<[string,number],Effect>(`
      SELECT recipient,spec,claimedAt,receipt FROM communication_effects
      WHERE businessId=? AND state='sent' AND receipt IS NOT NULL AND claimedAt<=?`).all(scope.businessId,now):[];
    const inbound=has(db,"communication_inbound")?db.prepare<[number],{
      account:string;threadId:string;from:string;receivedAt:number
    }>('SELECT account,threadId,"from",receivedAt FROM communication_inbound WHERE receivedAt<=?').all(now):[];
    // The explicit seller binding connects a Business to its own copy. A
    // matching service or shared seller alone cannot establish attribution.
    const seller=sellerFor(scope.businessId);
    const candidate=seller?.enabled && has(db,"business_copies") && has(db,"business_inboxes")?
      db.prepare<[string],{id:string;brand:string;template:string;account:string}>(`
        SELECT c.id,c.brand,c.template,i.account FROM business_copies c
        JOIN business_inboxes i ON i.copyId=c.id WHERE c.id=?`).get(seller.copyId):undefined;
    const copy=candidate && candidate.account===seller?.seller && candidate.template===scope.serviceId &&
      seller.offerId===scope.serviceId?candidate:undefined;
    let quotes:Quote[]=[],orders:Order[]=[];
    if(scope.trialId!==null && copy && seller && has(db,"service_quotes") && has(db,"service_proposals") &&
       has(db,"sales_messages") && has(db,"sales_leads")){
      quotes=db.prepare<[number,number],Quote>(`
        SELECT q.messageId,m.leadId,l.email,m.sentAt,q.priceCents,p.terms
        FROM service_quotes q JOIN sales_messages m ON m.id=q.messageId JOIN sales_leads l ON l.id=m.leadId
        JOIN service_proposals p ON p.messageId=q.messageId
        WHERE q.experimentId=? AND m.state='sent' AND m.sentAt<=?
          AND p.revision=(SELECT max(x.revision) FROM service_proposals x WHERE x.messageId=q.messageId)
          AND json_extract(p.terms,'$.leadId')=m.leadId
          AND json_extract(p.terms,'$.serviceId')=q.serviceId
          AND json_extract(p.terms,'$.experimentId')=q.experimentId
          AND json_extract(p.terms,'$.priceCents')=q.priceCents
      `).all(scope.trialId,now).filter(q=>{
        const p=JSON.parse(q.terms) as Proposal;
        return p.brand===copy.brand && p.serviceId===scope.serviceId &&
          p.recipient?.toLowerCase()===q.email?.toLowerCase();
      });
      if(has(db,"service_orders") && has(db,"accepted_proposals")){
        orders=db.prepare<[number,number],Order>(`
          SELECT o.reference,o.leadId,o.messageId,o.experimentId,o.serviceId,o.priceCents,o.issuedAt,
            o.gstCents,o.transmittedAt,o.review,p.terms,p.acceptedAt
          FROM service_orders o JOIN accepted_proposals p ON p.reference=o.reference AND p.messageId=o.messageId
            AND p.replyId=o.replyId
          WHERE o.experimentId=? AND p.acceptedAt<=? AND o.issuedAt<=p.acceptedAt
        `).all(scope.trialId,now).filter(o=>{
          const p=JSON.parse(o.terms) as Proposal;
          return p.brand===copy.brand && p.serviceId===scope.serviceId && p.experimentId===scope.trialId &&
            p.leadId===o.leadId && p.priceCents===o.priceCents && o.serviceId===scope.serviceId &&
            quotes.some(q=>q.messageId===o.messageId && q.leadId===o.leadId &&
              q.priceCents===o.priceCents && q.email?.toLowerCase()===p.recipient?.toLowerCase() &&
              q.terms===o.terms);
        });
      }
    }
    return {effects,inbound,quotes,orders};
  }
  return {effects:[] as Effect[],inbound:[] as {account:string;threadId:string;from:string;receivedAt:number}[],
    quotes:[] as Quote[],orders:[] as Order[]};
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
function snapshot(db:DB,scope:Scope,now:number,read:FunnelRead,selected?:readonly Pick<CommercialFunnelScope,"trialId"|"source">[],
  groups=groupedObservations(db,scope,now)):FunnelCohort[]{
  const selectedGroups=selected?[...groups.values()].filter(g=>selected.some(s=>g.trialId===s.trialId && g.source===s.source)):[...groups.values()];
  if(!selectedGroups.length)return [];
  const ev=evidence(scope,now,read);
  const keyLookup=has(db,"portfolio_buyer_keys")?db.prepare<[string],{buyer:string}>(
    "SELECT buyer FROM portfolio_buyer_keys WHERE key=?"):null;
  const buyerFor=(email:string)=>keyLookup?.get(emailKey(email))?.buyer;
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
      SELECT p.buyerId,p.body FROM introduction_permissions p WHERE p.businessId=?
      AND p.seq=(SELECT max(x.seq) FROM introduction_permissions x
        WHERE x.businessId=p.businessId AND x.buyerId=p.buyerId)`).all(scope.businessId):[];
    const permitted=new Set<string>();
    for(const row of grants){
      const p=JSON.parse(row.body) as {businessId:string;buyerId:string;offerId:string;recipient:string;
        evidence:string;expiresAt:number;enabled:number;sellerRevision:number};
      if(seller?.enabled && p.enabled && p.businessId===scope.businessId && p.buyerId===row.buyerId &&
        p.offerId===seller.offerId && p.sellerRevision===seller.revision && p.expiresAt>now &&
        p.evidence && qualifiedBuyers.has(p.buyerId) && !buyers.get(p.buyerId)?.suppressed &&
        (JSON.parse(buyers.get(p.buyerId)?.evidence??"{}") as ProspectEvidence).offerId===p.offerId &&
        buyerFor(p.recipient)===p.buyerId)permitted.add(p.buyerId);
    }
    counts.permission=permitted.size;
    const exposed=new Set<string>(),engaged=new Set<string>(),exposureAt=new Map<string,number>();
    let latestExposureAt:number|null=null;
    for(const e of ev.effects){
      const spec=JSON.parse(e.spec) as {businessId:string;seller:string;recipient:string;offerId:string};
      const receipt=JSON.parse(e.receipt) as {id:string;threadId:string};
      const buyer=buyerFor(e.recipient);
      if(spec.businessId!==scope.businessId || spec.recipient!==e.recipient || !buyer || !buyers.has(buyer) ||
         !receipt.id || !receipt.threadId)continue;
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
      if(g.trialId!==scope.trialId || !q.email)continue;
      const buyer=buyerFor(q.email);
      if(buyer && buyers.has(buyer))quoted.add(buyer);
    }
    counts["eligible exposure"]=exposed.size;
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
      const p=JSON.parse(o.terms) as Proposal;
      const buyer=buyerFor(p.recipient);
      if(!buyer || !buyers.has(buyer))continue;
      accepted.add(buyer);
      const orderCost=costs.get(o.reference);
      const validCost=Number.isSafeInteger(orderCost) && orderCost!>=0;
      if(!validCost){financialKnown=false;orderKnown=false;}
      else direct+=orderCost!;

      if(p.currency!=="USD")otherPriceCurrency=true;
      if(now-o.acceptedAt>=30*86400000)stalePrice=true;
      if(o.acceptedAt<=now && now-o.acceptedAt<30*86400000)prices.push({
        value:p.currency==="USD" && Number.isSafeInteger(p.priceCents) && p.priceCents>0?p.priceCents:null,
        observedAt:o.acceptedAt});
      const payment=ledger.payments.find(x=>x.reference===o.reference && x.cohort===String(scope.trialId) &&
        x.business===p.brand && x.currency===p.currency && x.amountCents===p.priceCents);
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
      if(payment.currency!=="AUD"){profitUnknown=true;costUnknown=true;otherCurrency=true;taxKnown=false;continue;}
      hasPayment=true;net+=payment.netCents;
      if(payment.refundedCents || payment.reversedCents || !Number.isSafeInteger(o.gstCents) ||
        o.gstCents<0 || o.gstCents>o.priceCents){financialKnown=false;taxKnown=false;}
      else tax+=o.gstCents;
      const cost=costs.get(o.reference);
      if(cost===undefined || payment.feeCents===null){costUnknown=true;profitUnknown=true;}
      // Transmission is a transport event. Separate acceptance is required.
      const acceptedDelivery=!!read.sales && has(read.sales,"service_delivery_acceptances") &&
        !!read.sales.prepare("SELECT 1 FROM service_delivery_acceptances WHERE reference=? AND acceptedAt<=?")
          .get(o.reference,now);
      // Bank orders record acceptance in the finance ledger.
      const bankAccepted=payment.provider==="bank" && !o.review && o.transmittedAt!==null &&
        serviceDeliveryAccepted(o.reference,now);
      if(!o.review && o.transmittedAt!==null && o.transmittedAt<=now && (acceptedDelivery || bankAccepted)){
        delivered.add(buyer);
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

// References are returned only after the same Business, seller copy, trial and
// accepted proposal bindings used by the commercial funnel have been checked.
export function commercialDeliveryReferences(businessId:string,managerId:string,now=Date.now()){
  validate(now);
  const scope=operationStore(false,db=>scopes(db).find(s=>s.businessId===businessId && s.managerId===managerId));
  if(!scope)throw Error("Manager scope denied.");
  return withFunnelRead(read=>evidence(scope,now,read)).orders.filter(o=>o.transmittedAt!==null && o.transmittedAt<=now && !o.review)
    .map(o=>o.reference);
}
export function commercialDeliveryScopes(){
  return operationStore(false,db=>scopes(db).filter(s=>s.trialId!==null)
    .map(({businessId,managerId})=>({businessId,managerId})));
}

// Accepted orders are attributable before transmission, using the same seller,
// trial and accepted-proposal evidence as the delivery funnel.
export function commercialAcceptedOrderReferences(businessId:string,managerId:string,now:number){
  validate(now);
  const scope=operationStore(false,db=>scopes(db).find(s=>s.businessId===businessId && s.managerId===managerId));
  if(!scope)throw Error("Manager scope denied.");
  return withFunnelRead(read=>evidence(scope,now,read)).orders
    .filter(o=>!o.review && o.issuedAt<=now).map(o=>o.reference);
}
