import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {sellerFor} from "./introduction-seller.js";
import type {Proposal} from "./service-proposals.js";

type DB=Database.Database;
const has=(db:DB,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
export type CommercialScope={businessId:string;managerId:string;trialId:number|null;serviceId:string|null;approvedAt:number|null};
export function commercialScopes(db:DB,businessId?:string):CommercialScope[]{
  if(!has(db,"customer_finders") || !has(db,"ventures"))return [];
  const bindings=has(db,"discovery_trial_bindings")?"discovery_trial_bindings":
    "(SELECT NULL businessId,NULL trialId,NULL serviceId,NULL approvedAt,NULL enabled WHERE 0)";
  return db.prepare<[string|null,string|null],CommercialScope>(`SELECT f.businessId,f.managerId,b.trialId,b.serviceId,b.approvedAt
    FROM customer_finders f JOIN ventures v ON v.id=f.businessId AND v.managerId=f.managerId
    LEFT JOIN ${bindings} b ON b.businessId=f.businessId AND b.enabled=1
    WHERE v.state!='retired' AND (? IS NULL OR f.businessId=?) ORDER BY f.businessId`).all(businessId??null,businessId??null);
}

type Quote={messageId:string;leadId:string;email:string;sentAt:number;priceCents:number;revision:number;
  expiresAt:number;terms:string;body:string;quoteCurrency:string|null};
type OrderRow={reference:string;leadId:string;messageId:string;experimentId:number;serviceId:string;
  priceCents:number;gstCents:number;issuedAt:number;transmittedAt:number|null;review:number;
  terms:string;revision:number;acceptedAt:number;scope:string;sender:string;reply:string;receivedAt:number};
type Order=Pick<OrderRow,"reference"|"messageId"|"revision"|"serviceId"|"priceCents"|"gstCents"|"acceptedAt"|"transmittedAt"> & {
  businessId:string;copyId:string;trialId:number;currency:Proposal["currency"];review:boolean;
  buyerId:string;brand:string;sellerAbn:string;
};
type Attribution={quotes:{buyerId:string}[];orders:Order[]};

// Retain ambiguity when current and legacy contact keys name different buyers.
// Neither an email match nor a prior contact claim conveys permission.
function resolveBuyer(db:DB,businessId:string){
  if(!has(db,"portfolio_buyer_keys") || !has(db,"portfolio_buyers"))return ()=>undefined;
  const lookup=db.prepare<[string,string],{id:string;review:number;owner:string|null}>(`
    SELECT DISTINCT b.id,b.review,b.owner FROM portfolio_buyer_keys k
    JOIN portfolio_buyers b ON b.id=k.buyer WHERE k.key IN (?,?)`);
  const hash=(text:string)=>createHash("sha256").update(text).digest("hex");
  return (email:string)=>{
    const key="email:"+email.trim().toLowerCase();
    const buyers=lookup.all(hash(key),hash("email:"+key));
    const b=buyers[0];
    return buyers.length===1 && b.review===0 && (!b.owner || b.owner===businessId)?b.id:undefined;
  };
}

// Historical evidence only. Never consult current offer availability or require
// an open trial to recognise its original quote. No settlement or release grant.
export function commercialAttribution(scope:CommercialScope,now:number,db:DB|undefined,operations:DB):Attribution{
  const empty:Attribution={quotes:[],orders:[]};
  if(!db || scope.trialId===null || !scope.serviceId || scope.approvedAt===null || scope.approvedAt>now)return empty;
  const seller=sellerFor(scope.businessId);
  if(!seller || seller.enabled!==1 || seller.businessId!==scope.businessId || !seller.seller ||
    !seller.copyId || seller.offerId!==scope.serviceId || !Number.isSafeInteger(seller.revision) || seller.revision<1)return empty;
  if(!["business_copies","business_inboxes","demand_experiments","demand_parallel_leads",
    "service_quotes","service_proposals","sales_messages","sales_leads"].every(t=>has(db,t)))return empty;

  // The transport can be shared. Both the copy and the assigned lead must
  // belong to this exact trial, even when another trial sells the same service.
  const copy=db.prepare<[string,string,number,string],{brand:string}>(`
    SELECT c.brand FROM business_copies c JOIN business_inboxes i ON i.copyId=c.id
    JOIN demand_experiments t ON t.id=c.experimentId AND t.serviceId=c.template
    WHERE c.id=? AND i.account=? AND c.experimentId=? AND c.template=?`)
    .get(seller.copyId,seller.seller,scope.trialId,scope.serviceId);
  if(!copy?.brand)return empty;
  const buyerFor=resolveBuyer(operations,scope.businessId);
  const intake=has(db,"business_intake")?"business_intake":"(SELECT NULL leadId,NULL copyId WHERE 0)";
  const candidates=db.prepare<[number,string,string,number,number,string],Quote>(`
    SELECT q.messageId,p.revision,m.leadId,l.email,m.sentAt,q.priceCents,p.terms,q.expiresAt,m.body,m.quoteCurrency
    FROM service_quotes q JOIN sales_messages m ON m.id=q.messageId JOIN sales_leads l ON l.id=m.leadId
    JOIN demand_parallel_leads a ON a.leadId=m.leadId AND a.experimentId=q.experimentId
    JOIN service_proposals p ON p.messageId=q.messageId AND p.leadId=m.leadId AND p.experimentId=q.experimentId
    WHERE q.experimentId=? AND q.serviceId=? AND m.account=? AND m.kind='quote' AND m.state='sent'
      AND m.sentAt BETWEEN ? AND ? AND m.sentAt<=q.expiresAt
      AND NOT EXISTS(SELECT 1 FROM ${intake} i WHERE i.leadId=m.leadId AND i.copyId IS NOT ?)
      AND p.revision=(SELECT max(x.revision) FROM service_proposals x WHERE x.messageId=q.messageId)
  `).all(scope.trialId,scope.serviceId,seller.seller,scope.approvedAt,now,seller.copyId).filter(q=>{
    let p:Proposal;
    try{p=JSON.parse(q.terms);}catch{return false;}
    return !!p && /^\d{11}$/.test(p.seller?.abn??"") && p.messageId===q.messageId && Number.isSafeInteger(q.revision) && q.revision>0 &&
      p.revision===q.revision && p.leadId===q.leadId && p.experimentId===scope.trialId &&
      p.brand===copy.brand && p.serviceId===scope.serviceId && p.body===q.body && p.expiresAt===q.expiresAt &&
      Number.isSafeInteger(q.priceCents) && q.priceCents>0 && p.priceCents===q.priceCents &&
      (p.currency==="AUD" || p.currency==="USD") && (!q.quoteCurrency || p.currency===q.quoteCurrency) &&
      !!q.email && typeof p.recipient==="string" && p.recipient.toLowerCase()===q.email.toLowerCase();
  });
  const quotes=candidates.flatMap(q=>{
    const buyerId=buyerFor(q.email);
    return buyerId?[{messageId:q.messageId,buyerId,quote:q}]:[];
  });
  const attributed=quotes.map(({buyerId})=>({buyerId}));
  if(!quotes.length || !has(db,"service_orders") || !has(db,"accepted_proposals") || !has(db,"sales_replies"))
    return {quotes:attributed,orders:[]};
  const byMessage=new Map(quotes.map(q=>[q.messageId,q]));
  const orders:Order[]=[];
  const rows=db.prepare<[number,string,number],OrderRow>(`
    SELECT o.reference,o.leadId,o.messageId,o.experimentId,o.serviceId,o.priceCents,o.issuedAt,
      o.gstCents,o.transmittedAt,o.review,p.terms,p.revision,p.acceptedAt,o.scope,
      r."from" sender,r.text reply,r.receivedAt
    FROM service_orders o JOIN accepted_proposals p ON p.reference=o.reference AND p.messageId=o.messageId
      AND p.replyId=o.replyId
    JOIN sales_replies r ON r.id=o.replyId AND r.leadId=o.leadId AND r.receivedAt<=o.issuedAt
    WHERE o.experimentId=? AND o.serviceId=? AND p.acceptedAt<=? AND o.issuedAt<=p.acceptedAt
  `).all(scope.trialId,scope.serviceId,now);
  for(const o of rows){
    const match=byMessage.get(o.messageId);
    if(!match)continue;
    const q=match.quote;
    if(q.revision!==o.revision || q.leadId!==o.leadId || q.priceCents!==o.priceCents || q.terms!==o.terms)
      continue;
    const proposal=JSON.parse(q.terms) as Proposal;
    if(!o.reference || !o.scope || o.scope!==proposal.scope || o.receivedAt<q.sentAt ||
      o.receivedAt>q.expiresAt || o.sender?.toLowerCase()!==q.email.toLowerCase() ||
      !proposal.acceptance || o.reply?.split(/\r?\n/,1)[0].trim()!==proposal.acceptance)continue;
    orders.push({businessId:scope.businessId,copyId:seller.copyId,trialId:o.experimentId,serviceId:o.serviceId,
      messageId:o.messageId,revision:o.revision,reference:o.reference,acceptedAt:o.acceptedAt,
      currency:proposal.currency,priceCents:o.priceCents,gstCents:o.gstCents,review:o.review!==0,
      buyerId:match.buyerId,brand:proposal.brand,sellerAbn:proposal.seller.abn,
      transmittedAt:o.transmittedAt!==null && o.transmittedAt>=o.acceptedAt && o.transmittedAt<=now?o.transmittedAt:null});
  }
  return {quotes:attributed,orders};
}
