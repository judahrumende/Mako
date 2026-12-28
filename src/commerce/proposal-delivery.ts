import {assertSalesContact} from "./buying-request-restrictions.js";
import {assertBusinessOfferReview} from "./commercial-offer-policy.js";
import type Database from "better-sqlite3";
import {readSales,withSales} from "../sales-store.js";
import {readFinanceOverview} from "../manual-finance.js";
import {businessSalesStatus} from "../integrations/business-sales.js";
import {fleetPaused} from "../state/fleet-state.js";
import {commercialEnabled} from "./commercial-mandate.js";
import {communicationMandate} from "./communication-mandate.js";
import {channelEligibility} from "./communication-channel.js";
import {queueCommunicationEffect,communicationEffects,type EffectSpec,type ResolveEffect} from "./communication-effects.js";
import {checkProposal,latestProposal} from "./service-proposals.js";
import {introductionRouteForCopy} from "./introduction-seller.js";

type DB=Database.Database;
type Draft={id:string;leadId:string;subject:string;body:string;state:string;replyId:string|null;
  sourceUrl:string;email:string;consentAt:number|null;consentExpiresAt:number|null;stage:string;experimentId:number;serviceId:string;
  businessId:string;threadId:string|null};
const table=(db:DB,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
function context(db:DB,id:string):Draft|undefined {
  if(!table(db,"business_copies") || !table(db,"service_quotes"))return;
  return db.prepare<[string],Draft>(`
    SELECT m.id,m.leadId,m.subject,m.body,m.state,m.replyId,l.sourceUrl,l.email,l.consentAt,l.consentExpiresAt,l.stage,
      q.experimentId,q.serviceId,c.id businessId,
      COALESCE((SELECT threadId FROM sales_messages p WHERE p.leadId=m.leadId AND p.state='sent'
        ORDER BY p.createdAt DESC LIMIT 1),
        (SELECT threadId FROM sales_inbound i WHERE i.leadId=m.leadId ORDER BY i.receivedAt DESC LIMIT 1)) threadId
    FROM sales_messages m JOIN sales_leads l ON l.id=m.leadId
    JOIN service_quotes q ON q.messageId=m.id JOIN business_copies c ON c.experimentId=q.experimentId
    WHERE m.id=?`).get(id);
}
export const resolveProposalDelivery:ResolveEffect=(db,spec)=>{
  const id=spec.slot.startsWith("proposal:")?spec.slot.slice(9):"";
  const d=context(db,id);
  const route=d && introductionRouteForCopy(d.businessId,spec.seller);
  if(!d || !["draft","sending"].includes(d.state) || !d.email || !d.consentAt || d.stage!=="qualified" ||
    (route?.businessId??d.businessId)!==spec.businessId || d.serviceId!==spec.offerId || d.email!==spec.recipient ||
    d.subject!==spec.subject || d.body!==spec.body || d.threadId!==spec.threadId ||
    (d.threadId?d.replyId:null)!==spec.replyId || spec.seller!==spec.mailbox ||
    spec.messageClass!==(d.threadId?"reply":"introduction"))throw Error("The approved proposal or conversation changed.");
  assertSalesContact(d);
  assertBusinessOfferReview(d.experimentId);
  const p=checkProposal(db,d.id,d.body,d.experimentId,d.serviceId);
  const scope=communicationMandate().scopes.find(s=>s.businessId===spec.businessId && s.seller===spec.seller);
  const channel=channelEligibility(spec.businessId,spec.seller,d.serviceId,scope?.revision??0);
  const box=businessSalesStatus(),budget=readFinanceOverview(null).budget;
  const suppressed=!!db.prepare("SELECT 1 FROM sales_suppressed WHERE email=?").get(d.email) ||
    !!db.prepare("SELECT 1 FROM sales_leads WHERE lower(email)=? AND stage='declined'").get(d.email);
  const expiry=d.consentExpiresAt??d.consentAt+30*86400000;
  return {businessId:spec.businessId,seller:spec.seller,offerId:d.serviceId,recipient:d.email,channel:"email",
    messageClass:spec.messageClass,permission:expiry>Date.now()?"confirmed":"unknown",...channel,
    disclosure:spec.body.includes(p.seller.name) && spec.body.includes("Reply stop to opt out."),
    owned:box.mailboxActive && box.email===spec.seller &&
      !!db.prepare("SELECT 1 FROM business_inboxes WHERE copyId=? AND account=?").get(d.businessId,spec.seller),
    optedOut:suppressed,termsUnchanged:true,
    fundsAvailable:budget.configured && budget.reserveShortfallCents===0 && budget.availableCents>0 &&
      !box.pending && box.reservedMills+box.costs.send<=box.allowanceMills,
    lockdownClear:!fleetPaused() && commercialEnabled()};
};
export const resolveProposalDispatch:ResolveEffect=(db,spec)=>{
  const id=spec.slot.startsWith("proposal:")?spec.slot.slice(9):"";
  const claim=db.prepare<[string],{account:string;state:string}>(
    "SELECT account,state FROM sales_messages WHERE id=?").get(id);
  if(claim?.state!=="sending" || claim.account!==spec.mailbox)
    throw Error("Approve and claim the exact proposal before dispatch.");
  return resolveProposalDelivery(db,spec);
};

// Standing authority applies only when explicitly configured for this Business
// and mailbox. The normal owner approval is still required for exact new terms.
export function queueApprovedProposal(id:string,account:string){
  const spec=readSales(db=>{
    const d=context(db,id);
    if(!d || !latestProposal(db,id))return null;
    const businessId=introductionRouteForCopy(d.businessId,account)?.businessId??d.businessId;
    const scope=communicationMandate().scopes.find(s=>s.businessId===businessId && s.seller===account);
    if(!scope)return null;
    const result:EffectSpec={businessId,seller:account,offerId:d.serviceId,recipient:d.email,
      messageClass:d.threadId?"reply":"introduction",mailbox:account,threadId:d.threadId,
      replyId:d.threadId?d.replyId:null,slot:"proposal:"+id,subject:d.subject,body:d.body};
    return result;
  });
  return spec?queueCommunicationEffect(spec,resolveProposalDelivery):null;
}
export function proposalDeliveryEffect(id:string){
  return communicationEffects().find(e=>e.spec.slot==="proposal:"+id &&
    ["sending","unconfirmed","sent"].includes(e.state));
}
// A denied ledger claim never called the provider. Only this recorded state
// can return the Sales draft to review. An uncertain send stays locked.
export function releaseBlockedProposal(id:string,effectId:string){
  return withSales(db=>db.transaction(()=>{
    if(!table(db,"communication_effects"))return false;
    const blocked=db.prepare<[string,string],{state:string}>(
      "SELECT state FROM communication_effects WHERE id=? AND slot=?").get(effectId,"proposal:"+id);
    if(blocked?.state!=="blocked")return false;
    return db.prepare(`UPDATE sales_messages SET state='draft',account=NULL,sentAt=NULL
      WHERE id=? AND state='sending' AND providerId IS NULL AND threadId IS NULL`).run(id).changes===1;
  }).immediate());
}
