import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {readSales,withSales} from "../sales-store.js";
import {customerAcceptedBinding} from "./customer-checkout.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {readCustomerIdentity} from "./customer-independence.js";
import {serviceOrders} from "./service-orders.js";
import {approvedServiceIds} from "./service-mandate.js";
import {allServices} from "./service-catalog.js";
import {introductionRouteForCopy} from "./introduction-seller.js";

const has=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const day=86400000;
const customerKey=(sellerAbn:string,identity:string)=>JSON.stringify([sellerAbn,identity]);
type Thread={account:string;threadId:string;buyer:string;businessId:string};
function threadFor(reference:string):Thread|undefined{
  const thread=readSales(db=>{
    if(!has(db,"service_orders") || !has(db,"business_copies"))return;
    return db.prepare<[string],Thread>(`SELECT m.account,m.threadId,l.email buyer,c.id businessId
      FROM service_orders o JOIN sales_messages m ON m.id=o.messageId
      JOIN sales_leads l ON l.id=o.leadId JOIN business_copies c ON c.experimentId=o.experimentId
      WHERE o.reference=? AND m.state='sent' AND m.account IS NOT NULL AND m.threadId IS NOT NULL
      AND l.email IS NOT NULL`).get(reference);
  });
  if(!thread)return;
  const route=introductionRouteForCopy(thread.businessId,thread.account);
  return {...thread,businessId:route?.businessId??thread.businessId};
}

// Only independently settled and explicitly accepted deliveries establish a
// cohort. A quote, download or unverified receipt alone cannot establish one.
function evidence(){
  const orders=serviceOrders();
  const ledger=readCustomerPaymentLedger();
  return orders.map(order=>{
    const binding=customerAcceptedBinding(order.reference);
    const identity=readCustomerIdentity(order.reference);
    const payment=ledger.payments.find(p=>p.reference===order.reference && p.independentAt!==null &&
      p.business===binding?.business && p.cohort===String(order.experimentId) &&
      p.currency===order.currency && p.amountCents===order.priceCents && p.sellerAbn===binding?.seller.abn);
    const settled=!!payment && (payment.state==="settled" || payment.state==="refunded") && payment.netCents>0;
    return {order,binding,identity,payment,settled};
  });
}

export function retentionSnapshot(){
  const rows=evidence();
  const candidates=rows.flatMap(({order,binding,identity,settled})=>{
    if(!binding || !identity || !settled || !order.accepted || order.review || !order.transmittedAt ||
      !approvedServiceIds().includes(order.serviceId))return [];
    const thread=threadFor(order.reference);
    const service=allServices.find(s=>s.id===order.serviceId);
    if(!thread || !service)return [];
    const preference=readSales(db=>{
      if(has(db,"sales_suppressed") && db.prepare("SELECT 1 FROM sales_suppressed WHERE lower(email)=?").get(thread.buyer.toLowerCase()))
        return false;
      if(has(db,"sales_leads") && db.prepare("SELECT 1 FROM sales_leads WHERE lower(email)=? AND stage='declined'").get(thread.buyer.toLowerCase()))
        return false;
      if(!has(db,"communication_inbound"))return;
      const defect=db.prepare(`SELECT 1 FROM communication_inbound WHERE account=? AND threadId=? AND "from"=?
        AND (lower(text) LIKE '%defect%' OR lower(text) LIKE '%incorrect%' OR lower(text) LIKE '%broken%'
        OR lower(text) LIKE '%correction%' OR lower(text) LIKE '%refund%' OR lower(text) LIKE '%complaint%') LIMIT 1`)
        .get(thread.account,thread.threadId,thread.buyer);
      if(defect)return false;
      return db.prepare<[string,string,string],{text:string;receivedAt:number;id:string}>(`
        SELECT text,receivedAt,id FROM communication_inbound WHERE account=? AND threadId=? AND "from"=?
        ORDER BY receivedAt DESC,rowid DESC LIMIT 1`).get(thread.account,thread.threadId,thread.buyer);
    });
    if(preference===false)return [];
    const requested=preference && parseFollowUp(preference.text,preference.receivedAt);
    return [{reference:order.reference,serviceId:order.serviceId,businessId:thread.businessId,
      offer:service.name,scope:service.scope,permission:requested?"requested":"unknown",
      followUpOn:requested?new Date(requested).toISOString().slice(0,10):null,
      rationale:"Repeat the delivered "+service.name+" scope when the buyer has fresh authorised input."}];
  });
  const links=readSales(db=>has(db,"customer_repeat_links")?
    db.prepare<[],{reference:string;originalReference:string;cohort:string}>(`SELECT reference,originalReference,cohort FROM customer_repeat_links ORDER BY reference`).all():[])??[];
  // One-off orders have no scheduled renewal date. Report observed repeat
  // deliveries against their original order cohort without inventing one.
  const first=new Map<string,typeof rows[number]>();
  const orderGroups=new Map<string,{businessId:string;cohort:string;month:string;currency:"AUD"|"USD";
    paidBuyers:number;repeatBuyers:number;deliveredOrders:number;netCents:number;repeatCents:number}>();
  const repeated=new Set<string>();
  for(const row of [...rows].sort((a,b)=>a.order.issuedAt-b.order.issuedAt || a.order.reference.localeCompare(b.order.reference))){
    const {order,binding,identity,payment}=row;
    if(!binding || !identity || !payment || payment.independentAt===null || !order.transmittedAt ||
      !(order.recordedAcceptance || order.buyerAcceptance || order.accepted) || order.review ||
      !payment.history.some(h=>h.state==="settled" || h.state==="refunded"))continue;
    const key=customerKey(binding.seller.abn,identity);
    let original=first.get(key);
    if(!original){first.set(key,row);original=row;}
    const thread=threadFor(original.order.reference);
    if(!thread)continue;
    const cohort=String(original.order.experimentId),month=new Date(original.payment?.paidAt??original.order.issuedAt).toISOString().slice(0,7);
    const groupKey=JSON.stringify([thread.businessId,cohort,month,order.currency]);
    const group=orderGroups.get(groupKey)??{businessId:thread.businessId,cohort,month,currency:order.currency,
      paidBuyers:0,repeatBuyers:0,deliveredOrders:0,netCents:0,repeatCents:0};
    if(row.settled){
      group.deliveredOrders++;group.netCents+=payment.netCents;
      if(original===row)group.paidBuyers++;
      else{
        group.repeatCents+=payment.netCents;
        if(!repeated.has(key)){group.repeatBuyers++;repeated.add(key);}
      }
    }
    orderGroups.set(groupKey,group);
  }
  return {candidates,orderCohorts:[...orderGroups.values()],links:links.map(link=>{
    const row=rows.find(r=>r.order.reference===link.reference);
    const payment=row?.payment;
    const repeatCents=row?.settled && payment && payment.independentAt!==null ? payment.netCents : 0;
    return {...link,repeatCents,currency:row?.order.currency??null};
  })};
}

// The identity and original cohort are pinned once. A later refund changes
// revenue, while the historical relationship remains available for audit.
export function reconcileCustomerRepeats(){
  const rows=evidence().sort((a,b)=>a.order.issuedAt-b.order.issuedAt || a.order.reference.localeCompare(b.order.reference));
  const first=new Map<string,typeof rows[number]>();
  const links:{reference:string;originalReference:string;cohort:string}[]=[];
  for(const row of rows){
    if(!row.binding || !row.identity)continue;
    // Require the same verified seller and Owner-verified buyer organization.
    // The original order supplies the cohort even when a later trial differs.
    const key=customerKey(row.binding.seller.abn,row.identity);
    const original=first.get(key);
    if(original){
      links.push({reference:row.order.reference,originalReference:original.order.reference,cohort:String(original.order.experimentId)});
    }else if(row.settled && row.order.accepted && !row.order.review && row.order.transmittedAt){
      first.set(key,row);
    }
  }
  if(!links.length)return;
  withSales(db=>db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS customer_repeat_links(
      reference TEXT PRIMARY KEY,originalReference TEXT NOT NULL,cohort TEXT NOT NULL,recordedAt INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS repeat_link_no_update BEFORE UPDATE ON customer_repeat_links BEGIN SELECT RAISE(ABORT,'Immutable link'); END;
      CREATE TRIGGER IF NOT EXISTS repeat_link_no_delete BEFORE DELETE ON customer_repeat_links BEGIN SELECT RAISE(ABORT,'Immutable link'); END;`);
    const insert=db.prepare("INSERT OR IGNORE INTO customer_repeat_links VALUES(?,?,?,?)");
    for(const link of links)insert.run(link.reference,link.originalReference,link.cohort,Date.now());
  }).immediate());
}

function parseFollowUp(text:string,receivedAt:number){
  const match=/^Please follow up on (\d{4}-\d{2}-\d{2})[.!]?$/i.exec(text.trim());
  if(!match)return null;
  const at=Date.parse(match[1]);
  if(!Number.isFinite(at) || new Date(at).toISOString().slice(0,10)!==match[1] ||
    at<receivedAt-day || at>receivedAt+30*day)return null;
  return at;
}

// Called from the existing scoped inbound dispatcher. A dated buyer request
// authorises one follow-up on the original thread, subject to all normal gates.
export function deliveredFollowUp(db:Database.Database,event:{account:string;threadId:string;from:string;id:string;text:string;receivedAt:number},
  businessId:string,offerId:string):{slot:string;answer:string}|undefined{
  const matches=serviceOrders().filter(o=>{
    const t=threadFor(o.reference);
    return t?.account===event.account && t.threadId===event.threadId && t.buyer.toLowerCase()===event.from &&
      t.businessId===businessId && o.serviceId===offerId;
  });
  if(!matches.length)return;
  const order=matches.sort((a,b)=>b.issuedAt-a.issuedAt)[0];
  const row=evidence().find(r=>r.order.reference===order.reference);
  const due=parseFollowUp(event.text,event.receivedAt);
  if(!row?.identity || !row.settled || !order.accepted || order.review || !order.transmittedAt ||
     event.receivedAt<order.transmittedAt || !due || Date.now()<due || Date.now()>due+day ||
     !approvedServiceIds().includes(offerId))throw Error("Delivered follow-up needs verified delivery and current buyer permission.");
  const prior=has(db,"communication_inbound")?db.prepare<[string,string,string],{text:string}>(`
    SELECT text FROM communication_inbound WHERE account=? AND threadId=? AND "from"=?`)
    .all(event.account,event.threadId,event.from):[];
  if(prior.some(r=>/\b(?:defect|incorrect|broken|correction|refund|complaint)\b/i.test(r.text)))
    throw Error("Resolve the reported defect before offering repeat work.");
  const service=allServices.find(s=>s.id===offerId);
  if(!service)throw Error("Service unavailable.");
  return {slot:"retention:"+hash(JSON.stringify([businessId,order.reference,event.from])),
    answer:"Following up as requested about "+service.name+". We can offer another "+service.name+
      " for AUD $"+(service.priceCents/100).toFixed(2)+" with fresh authorised input. Please reply if you would like a new quote."};
}
