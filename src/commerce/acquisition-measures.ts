import {existsSync} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-mandate.js";
import {finderAssignment} from "./customer-finder.js";
import {discoveryCapacity,type DiscoverySource} from "./discovery-scheduler.js";
import {qualifyProspect,type ProspectEvidence} from "./prospect-qualification.js";
import {approvedServiceIds} from "./service-mandate.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";

const DAY=86400000, TARGET=100_000;
const has=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const emailKey=(email:string)=>createHash("sha256").update("email:"+email.trim().toLowerCase()).digest("hex");
function dayBounds(now:number){
  if(!Number.isSafeInteger(now)||now<=0||now>8640000000000000-DAY)throw Error("Invalid UTC time.");
  const start=Math.floor(now/DAY)*DAY;
  return {start,end:start+DAY};
}
// Only the first relevant admission in the chosen scope earns a day credit.
const credited=`SELECT f.business,f.buyer,f.at FROM acquisition_first f
  WHERE f.at>=@start AND f.at<@end AND f.at<=@now
  AND (@business IS NULL OR f.business=@business)
  AND (@business IS NOT NULL OR NOT EXISTS(
    SELECT 1 FROM acquisition_first earlier WHERE earlier.buyer=f.buyer AND earlier.at<f.at))`;
function operatingCount(db:Database.Database){
  if(!has(db,"customer_finders")||!has(db,"ventures"))return 0;
  return db.prepare<[],{n:number}>(`SELECT count(*) n FROM customer_finders f
    JOIN ventures v ON v.id=f.businessId AND v.managerId=f.managerId WHERE v.state!='retired'`).get()!.n;
}
// Counts describe the first-relevant UTC cohort. Qualification and permission
// are evaluated at the requested time, so they may change without new credit.
function cohort(db:Database.Database,business:string|null,now:number){
  const {start,end}=dayBounds(now);
  if(!has(db,"acquisition_first"))return {raw:0,distinctRelevant:0,qualified:0,contactable:0,duplicates:0,renewed:0,irrelevant:0};
  const args={business,start,end,now};
  const raw=db.prepare<typeof args,{raw:number;relevant:number;renewed:number}>(`SELECT count(*) raw,
    coalesce(sum(relevant),0) relevant,coalesce(sum(disposition='renewed'),0) renewed
    FROM acquisition_observations WHERE at>=@start AND at<@end AND at<=@now
    AND (@business IS NULL OR business=@business)`).get(args)!;
  const first=db.prepare<typeof args,{n:number}>(`WITH credited AS (${credited})
    SELECT count(DISTINCT f.buyer) n FROM credited f JOIN portfolio_buyers b ON b.id=f.buyer
    WHERE b.review=0`).get(args)?.n??0;
  let qualified=0,contactable=0;
  if(has(db,"finder_qualification_sources") && has(db,"portfolio_buyers")){
    const approved=new Set(approvedServiceIds());
    db.function("acq_qualification",(raw:string,disposition:string|null,suppressed:number)=>{
      const p=JSON.parse(raw) as ProspectEvidence;
      if(disposition && disposition!=="eligible")p.disposition=disposition;
      const q=qualifyProspect(p,now);
      return q.state==="qualified"?(p.contact==="allowed" && !suppressed?2:1):0;
    });
    // Source status is read from its current record, including withdrawals.
    const requests=has(db,"public_request_observations")?`
      (SELECT CASE WHEN x.disposition='eligible' AND (x.deadline<=@now OR x.observedAt<@now-2592000000)
        THEN 'expired' WHEN x.disposition='eligible' AND NOT acq_approved(x.serviceId)
        THEN 'service no longer approved' ELSE x.disposition END
       FROM public_request_observations x WHERE x.businessId=s.businessId AND x.source=s.source
       ORDER BY x.seq DESC LIMIT 1)`:"NULL";
    const directory=has(db,"directory_observations")?`
      (SELECT CASE WHEN x.disposition='eligible' AND x.observedAt<@now-2592000000
        THEN 'expired' ELSE x.disposition END FROM directory_observations x
        WHERE x.businessId=s.businessId AND x.source=s.source ORDER BY x.seq DESC LIMIT 1)`:"NULL";
    const referrals=has(db,"referral_observations")?`
      (SELECT CASE WHEN g.enabled IS NULL OR g.enabled=0 OR g.revision!=x.revision THEN 'withdrawn'
        WHEN NOT acq_approved(x.purpose) THEN 'service no longer approved'
        WHEN x.disposition='eligible' AND x.observedAt<@now-2592000000 THEN 'expired'
        ELSE x.disposition END FROM referral_observations x LEFT JOIN referral_grants g
        ON g.businessId=x.businessId AND g.partnerId=x.partnerId AND g.purpose=x.purpose
        WHERE x.businessId=s.businessId AND x.source=s.source ORDER BY x.seq DESC LIMIT 1)`:"NULL";
    db.function("acq_approved",(id:string)=>+approved.has(id));
    const q=db.prepare<typeof args,{qualified:number;contactable:number}>(`WITH credited AS (${credited}),
      scored AS (SELECT s.buyer,acq_qualification(s.evidence,coalesce(${requests},${directory},${referrals}),b.suppressed) score
        FROM credited f JOIN finder_qualification_sources s ON s.businessId=f.business AND s.buyer=f.buyer
        JOIN portfolio_buyers b ON b.id=s.buyer AND b.review=0),
      best AS (SELECT buyer,max(score) score FROM scored GROUP BY buyer)
      SELECT coalesce(sum(score>=1),0) qualified,coalesce(sum(score=2),0) contactable FROM best`).get(args)!;
    qualified=q.qualified;contactable=q.contactable;
  }
  return {raw:raw.raw,distinctRelevant:first,qualified,contactable,
    duplicates:Math.max(0,raw.relevant-first),renewed:raw.renewed,irrelevant:raw.raw-raw.relevant};
}
function outcomes(db:Database.Database,business:string|null,now:number){
  const {start,end}=dayBounds(now);
  const file=join(fleetDirectory(),"sales.db");
  if(!existsSync(file)||!has(db,"acquisition_first")||!has(db,"portfolio_buyer_keys"))
    return {contacted:0,paying:0,outcomesComplete:true};
  // Only SELECTs are issued against the attached sales database.
  db.prepare("ATTACH DATABASE ? AS acq_sales").run(file);
  try{
    db.function("acq_email_key",emailKey);
    const salesHas=(name:string)=>!!db.prepare("SELECT 1 FROM acq_sales.sqlite_master WHERE type='table' AND name=?").get(name);
    const args={business,start,end,now};
    const contacted=salesHas("communication_effects")?db.prepare<typeof args,{n:number}>(`
      WITH firsts AS (${credited})
      SELECT count(DISTINCT f.buyer) n FROM acq_sales.communication_effects e
      JOIN portfolio_buyer_keys k ON k.key=acq_email_key(e.recipient)
      JOIN firsts f ON f.business=e.businessId AND f.buyer=k.buyer
      JOIN portfolio_buyers b ON b.id=f.buyer AND b.review=0
      WHERE e.state='sent' AND e.receipt IS NOT NULL AND e.claimedAt<=@now AND f.at>=@start AND f.at<@end
        AND f.at<=@now AND (@business IS NULL OR f.business=@business)`).get(args)!.n:0;
    if(!salesHas("accepted_proposals") || !has(db,"discovery_trial_bindings"))
      return {contacted,paying:0,outcomesComplete:true};
    // Bound each read by a keyset page. Keep only the current buyer in memory.
    // Verify each exact reference through the payment ledger, including reversals.
    const page=db.prepare<[{business:string|null;start:number;end:number;now:number;buyer:string;ref:string}],{reference:string;buyer:string}>(`
      WITH firsts AS (${credited})
      SELECT DISTINCT p.reference,f.buyer FROM acq_sales.accepted_proposals p
      JOIN discovery_trial_bindings t ON t.trialId=json_extract(p.terms,'$.experimentId')
      JOIN firsts f ON f.business=t.businessId
      JOIN portfolio_buyer_keys k ON k.buyer=f.buyer AND k.key=acq_email_key(json_extract(p.terms,'$.recipient'))
      JOIN portfolio_buyers b ON b.id=f.buyer AND b.review=0
      WHERE (f.buyer,p.reference)>(@buyer,@ref)
      ORDER BY f.buyer,p.reference LIMIT 100`);
    let buyer="",ref="",lastPaid="",paying=0;
    for(;;){
      const rows=page.all({...args,buyer,ref});
      for(const r of rows){
        if(r.buyer!==lastPaid){
          const payment=readCustomerPaymentLedger(now,r.reference).payments.find(p=>p.reference===r.reference);
          if(payment && ["settled","refunded"].includes(payment.state) && payment.netCents>0){
            paying++;lastPaid=r.buyer;
          }
        }
        buyer=r.buyer;ref=r.reference;
      }
      if(rows.length<100)break;
    }
    return {contacted,paying,outcomesComplete:true};
  } finally {db.exec("DETACH DATABASE acq_sales");}
}
function pace(counts:ReturnType<typeof cohort>,target:number,now:number){
  const {start,end}=dayBounds(now);
  const hoursRemaining=(end-now)/3600000;
  const hoursElapsed=(now-start)/3600000;
  return {...counts,target,hoursRemaining,elapsedHours:hoursElapsed,
    targetPerHour:target/24,actualPerHour:hoursElapsed>0?counts.distinctRelevant/hoursElapsed:null,
    shortfall:Math.max(0,target-counts.distinctRelevant),
    requiredPerHour:hoursRemaining>0?Math.max(0,target-counts.distinctRelevant)/hoursRemaining:null};
}
function sourceCosts(db:Database.Database,businessId:string,now:number){
  if(!has(db,"discovery_attempts"))return {sourceCostCents:0,sourceReservedCents:0};
  const {start,end}=dayBounds(now);
  return db.prepare<[string,number,number,number],{sourceCostCents:number;sourceReservedCents:number}>(`
    SELECT coalesce(sum(cost),0) sourceCostCents,
      coalesce(sum(CASE WHEN cost IS NULL THEN reserved ELSE 0 END),0) sourceReservedCents
    FROM discovery_attempts WHERE businessId=? AND createdAt>=? AND createdAt<? AND createdAt<=?
      AND state!='not-dispatched'`).get(businessId,start,end,now)!;
}
export function managerAcquisition(businessId:string,managerId:string,now=Date.now(),sourcesOverride?:readonly DiscoverySource[]){
  const f=finderAssignment(businessId);
  if(!f || f.managerId!==managerId)throw Error("Manager scope denied.");
  const sources=discoveryCapacity(businessId,managerId,now,sourcesOverride);
  return operationStore(false,db=>{
    const c=cohort(db,businessId,now), result=pace(c,TARGET,now);
    const yieldRows=has(db,"acquisition_first")?db.prepare<[{business:string;start:number;end:number}],{sourceId:string;n:number}>(`
      SELECT o.sourceId,count(DISTINCT o.buyer) n FROM acquisition_observations o
      JOIN acquisition_first f ON f.business=o.business AND f.buyer=o.buyer AND f.at=o.at
      WHERE o.business=@business AND o.at>=@start AND o.at<@end AND o.relevant=1 GROUP BY o.sourceId`)
      .all({business:businessId,...dayBounds(now)}):[];
    const capacity=sources.map(s=>{
      const yieldPerPage=s.completedPages? (yieldRows.find(r=>r.sourceId===s.id)?.n??0)/s.completedPages:null;
      const estimatedNew=yieldPerPage===null?null:Math.min(s.remaining??Infinity,Math.floor(s.usablePages*yieldPerPage));
      return {...s,yieldPerPage,estimatedNew};
    });
    const projectedAdditional=capacity.reduce((sum,s)=>sum+(s.estimatedNew??0),0);
    const limitingSource=capacity.find(s=>s.reason)?.id??capacity[0]?.id??null;
    return {...result,...outcomes(db,businessId,now),sources:capacity,
      ...sourceCosts(db,businessId,now),limitingSource,
      projectedAdditional,expectedShortfall:Math.max(0,result.shortfall-projectedAdditional),
      alternatives:capacity.filter(s=>s.id!==limitingSource && s.reason===null).map(s=>s.id)
        .concat(["Evaluate another permitted source or revise the target."])};
  });
}
export function portfolioAcquisition(now=Date.now()){
  dayBounds(now);
  return operationStore(false,db=>{
    const businesses=operatingCount(db);
    return {...pace(cohort(db,null,now),businesses*TARGET,now),...outcomes(db,null,now),businesses};
  });
}

// Manager context is scoped to the assigned Business. The caller includes this
// informational snapshot in the existing Manager review.
export function managerAcquisitionContext(managerId:string):string {
  try {
    const business=operationStore(false,db=>has(db,"customer_finders")
      ? db.prepare<[string],{businessId:string}>("SELECT businessId FROM customer_finders WHERE managerId=?").get(managerId)?.businessId
      : undefined);
    return business?JSON.stringify(managerAcquisition(business,managerId)):"";
  } catch { return ""; }
}
