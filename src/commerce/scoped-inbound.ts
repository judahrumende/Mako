import {conversationRestriction,buyingRequestRestriction} from "./buying-request-restrictions.js";
import {deliveredFollowUp} from "./customer-retention.js";
import {serviceInput} from "./service-samples.js";
import { suppressBuyerContact } from "./portfolio-buyers.js";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { withSales, readSales, salesEmail, type Inbound } from "../sales-store.js";
import { commercialEnabled } from "./commercial-mandate.js";
import { communicationMandate } from "./communication-mandate.js";
import { channelEligibility } from "./communication-channel.js";
import {
  queueCommunicationEffect, dispatchCommunicationEffect, reconcileCommunicationEffect, communicationEffects,
  type EffectSpec, type ResolveEffect, type EffectReceipt,
} from "./communication-effects.js";
import { products } from "./products/index.js";
import { allServices, fulfilService, verifyService } from "./service-catalog.js";
import { approvedServiceIds } from "./service-mandate.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { readFinanceOverview } from "../manual-finance.js";
import { fleetPaused } from "../state/fleet-state.js";
import type { SalesLease } from "../dispatch-lock.js";
import type { BusinessInbound } from "../integrations/business-sales.js";
import { introductionSellerRoute, introductionRouteForCopy } from "./introduction-seller.js";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex").slice(0,40);
const optOut=/\b(?:unsubscribe|stop (?:emailing|contacting|sending)|do not (?:contact|email)|don't (?:contact|email)|not interested|remove (?:me|us))\b|^\s*(?:please\s+)?(?:stop|opt out)[.!\s]*$/i;
type Event=BusinessInbound & {account:string};
type Route={businessId:string;brand:string;offerId:string};

// Called only with authenticated provider messages from the original inbox.
// Save provider identity and thread together before any routing or planning.
export function recordScopedInbound(account:string,message:BusinessInbound) {
  if (!communicationMandate().scopes.some(s=>s.enabled && s.seller===account.toLowerCase())) return;
  let from:string;
  try { account=salesEmail(account); from=salesEmail(message.from); } catch { return; }
  if (from===account || !message.id || !message.threadId || message.id.length>512 || message.threadId.length>512 ||
      !Number.isSafeInteger(message.receivedAt) || message.receivedAt<0 || message.receivedAt>Date.now() ||
      typeof message.text!=="string" || !message.text.trim() || message.text.length>8000 ||
      typeof message.subject!=="string" || message.subject.length>150) return;
  withSales(db=>db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS communication_inbound(
      account TEXT NOT NULL,id TEXT NOT NULL,threadId TEXT NOT NULL,"from" TEXT NOT NULL,
      subject TEXT NOT NULL,text TEXT NOT NULL,receivedAt INTEGER NOT NULL,PRIMARY KEY(account,id));
      CREATE INDEX IF NOT EXISTS communication_inbound_thread ON communication_inbound(account,threadId,receivedAt);
      CREATE TABLE IF NOT EXISTS communication_inbound_reviews(
        account TEXT NOT NULL,id TEXT NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(account,id));`);
    const prior=db.prepare<[string,string],Event>('SELECT *,account FROM communication_inbound WHERE account=? AND id=?').get(account,message.id);
    if(prior) {
      if(prior.threadId!==message.threadId || prior.from!==from || prior.text!==message.text || prior.subject!==message.subject ||
          prior.receivedAt!==message.receivedAt) throw Error("Conflicting inbound identity. Review the original mailbox.");
      return;
    }
    db.prepare('INSERT INTO communication_inbound VALUES(?,?,?,?,?,?,?)')
      .run(account,message.id,message.threadId,from,message.subject,message.text,message.receivedAt);
    if(optOut.test(message.text) || optOut.test(message.subject)) {
      suppressBuyerContact(from,message.receivedAt);
      db.prepare("INSERT OR IGNORE INTO sales_suppressed VALUES (?,?)").run(from,message.receivedAt);
      db.prepare("UPDATE sales_leads SET stage='declined' WHERE lower(email)=?").run(from);
    }
  }).immediate());
}

function table(db:Database.Database,name:string){
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
function routeFor(db:Database.Database,event:Event):Route {
  if(!table(db,"business_copies") || !table(db,"demand_parallel_leads") || !table(db,"demand_experiments"))
    throw Error("No assigned Business for this enquiry.");
  const routes=new Map<string,Route>();
  const add=(r:Route)=>{
    const bound=introductionRouteForCopy(r.businessId,event.account);
    const route=bound && bound.offerId===r.offerId?bound:r;
    routes.set(route.businessId,route);
  };
  // A sent conversation must belong to exactly one Business and the original
  // mailbox and buyer. Another mailbox or buyer cannot inherit its authority.
  const sent=db.prepare<[string,string,string],Route>(`
    SELECT c.id businessId,c.brand,c.experimentId,t.serviceId offerId
    FROM sales_messages m JOIN sales_leads l ON l.id=m.leadId
      JOIN demand_parallel_leads a ON a.leadId=l.id JOIN demand_experiments t ON t.id=a.experimentId
      JOIN business_copies c ON c.experimentId=t.id
    WHERE m.state='sent' AND m.account=? AND m.threadId=? AND lower(l.email)=?
      AND m.sentAt IS NOT NULL AND t.closedAt IS NULL AND t.serviceId IS NOT NULL
  `).all(event.account,event.threadId,event.from);
  sent.forEach(add);
  // Previously sent automatic messages can establish the same thread.
  if(table(db,"communication_effects")) {
    const effects=db.prepare<[string],{spec:string;receipt:string}>(`
      SELECT spec,receipt FROM communication_effects WHERE state='sent' AND receipt IS NOT NULL
        AND recipient=?`).all(event.from);
    for(const e of effects){
      const s=JSON.parse(e.spec) as EffectSpec, receipt=JSON.parse(e.receipt) as EffectReceipt;
      if(s.mailbox!==event.account || receipt.threadId!==event.threadId)continue;
      if(s.slot.startsWith("intro:")){
        const route=introductionSellerRoute(s.businessId,event.account);
        if(route && route.offerId===s.offerId && s.seller===event.account)routes.set(route.businessId,route);
        continue;
      }
      const r=db.prepare<[string,string],Route>(`SELECT c.id businessId,c.brand,c.experimentId,t.serviceId offerId
        FROM business_copies c JOIN demand_experiments t ON t.id=c.experimentId
        WHERE c.id=? AND t.serviceId=? AND t.closedAt IS NULL`).get(s.businessId,s.offerId);
      if(r)add(r);
    }
  }
  // New enquiries must explicitly name one saved Business. A name in the
  // subject of an earlier message anchors later messages on the same thread.
  const thread=db.prepare<[string,string],Event>(`
    SELECT * FROM communication_inbound WHERE account=? AND threadId=? ORDER BY receivedAt,rowid
  `).all(event.account,event.threadId);
  if(thread.some(m=>m.from!==event.from)) throw Error("Ambiguous conversation participants.");
  for(const m of thread) {
    const brand=/^\s*\[([^\]]+)\]/.exec(m.subject)?.[1];
    if(!brand)continue;
    const matches=db.prepare<[string],Route>(`
      SELECT c.id businessId,c.brand,c.experimentId,t.serviceId offerId
      FROM business_copies c JOIN demand_experiments t ON t.id=c.experimentId
      WHERE c.identity=? AND t.closedAt IS NULL AND t.serviceId IS NOT NULL
    `).all(brand.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," "));
    matches.forEach(add);
    if(!matches.length) throw Error("The named Business could not be resolved.");
  }
  if(routes.size!==1) throw Error(routes.size ? "Ambiguous Business routing." : "No assigned Business for this enquiry.");
  const route=[...routes.values()][0];
  if(!approvedServiceIds().includes(route.offerId)) throw Error("The service is no longer approved.");
  return route;
}

// Only the current message on an unambiguously routed thread is visible.
export function routedBusinessInquiries(now:number){
  return readSales(db=>{
    if(!table(db,"communication_inbound"))return [];
    const rows=db.prepare<[],Event>(`SELECT i.* FROM communication_inbound i
      WHERE NOT EXISTS(SELECT 1 FROM communication_inbound n WHERE n.account=i.account AND n.threadId=i.threadId
        AND (n.receivedAt>i.receivedAt OR (n.receivedAt=i.receivedAt AND n.rowid>i.rowid)))`).all();
    return rows.flatMap(event=>{
      if(event.receivedAt>now || optOut.test(event.text) || optOut.test(event.subject))return [];
      try{return [{...routeFor(db,event),id:event.id,receivedAt:event.receivedAt,text:event.text}];}
      catch{return [];}
    });
  })??[];
}

type Intent={kind:"reply"|"sample"|"follow-up";due?:number;answer:string};
// Full-message matching keeps arbitrary buyer text from becoming instructions
// or promises. Anything beyond these bounded questions needs review.
function intent(text:string):Intent {
  const q=text.trim().toLowerCase().replace(/[.!?]+$/,"").trim();
  if(/^(?:what is (?:the |your )?price|how much (?:does it cost|is it)|what does it cost)$/.test(q))
    return {kind:"reply",answer:"price"};
  if(/^(?:what (?:input|inputs|files) (?:do you need|are required)|what do you need)$/.test(q))
    return {kind:"reply",answer:"input"};
  if(/^(?:can you (?:share|send|show) (?:me |us )?(?:a |an )?sample|please (?:share|send|show) (?:a |an )?sample)$/.test(q))
    return {kind:"sample",answer:"sample"};
  if(/^(?:too expensive|that is too expensive|the price is too high)$/.test(q))
    return {kind:"reply",answer:"objection"};
  const follow=/^please follow up on (\d{4}-\d{2}-\d{2})$/.exec(q);
  if(follow) {
    const due=Date.parse(follow[1]);
    if(Number.isFinite(due) && new Date(due).toISOString().slice(0,10)===follow[1])
      return {kind:"follow-up",answer:"follow-up",due};
  }
  throw Error("The enquiry needs a reviewed response. No unsupported promises or new terms are permitted.");
}

function assertCommercialReply(db:Database.Database,event:Event,route:Route){
  const block=conversationRestriction(db,event.account,event.threadId,event.from) ??
    buyingRequestRestriction({businessId:route.businessId,recipient:event.from,offerId:route.offerId});
  if(block)throw Error(block.label+". "+block.nextAction+".");
}
function plan(db:Database.Database,event:Event):EffectSpec {
  if(!commercialEnabled() || fleetPaused()) throw Error("Commercial operation is paused or unconfirmed.");
  const latest=db.prepare<[string,string],Event>(`SELECT * FROM communication_inbound WHERE account=? AND threadId=?
    ORDER BY receivedAt DESC,rowid DESC LIMIT 1`).get(event.account,event.threadId);
  if(!latest || latest.id!==event.id) throw Error("A newer enquiry superseded this response.");
  if(optOut.test(event.text) || optOut.test(event.subject)) throw Error("Recipient opted out.");
  const route=routeFor(db,event);
  assertCommercialReply(db,event,route);
  const service=allServices.find(s=>s.id===route.offerId);
  if(!service) throw Error("The service is unavailable.");
  let i:Intent;
  try { i=intent(event.text); }
  catch(error) {
    const decision=inboundDecision(db,event.account,event.id);
    if(!decision || decision.state!=="approved" || decision.revision!==inboundBinding(db,event).revision)throw error;
    i={kind:"reply",answer:decision.response};
  }
  if(i.due!==undefined && (i.due>Date.now() || i.due<event.receivedAt-86400000 || i.due>event.receivedAt+30*86400000))
    throw Error("The requested follow-up is not due within the permitted period.");
  if(i.due!==undefined && Date.now()>i.due+86400000) throw Error("The requested follow-up date has passed.");
  const retention=i.kind==="follow-up"?deliveredFollowUp(db,event,route.businessId,route.offerId):undefined;
  let answer:string;
  if(i.answer==="clarify") answer="Could you confirm whether the listed scope meets your needs? We cannot commit to additional guarantees or terms.";
  else if(i.answer==="scope") answer="We can offer the listed scope at AUD $"+(service.priceCents/100).toFixed(2)+
    ". Please confirm if that meets your needs. Additional commitments require a separate review.";
  else if(i.answer==="price") answer="The listed price for "+service.name+" is AUD $"+(service.priceCents/100).toFixed(2)+".";
  else if(i.answer==="input") answer=service.inputGuide;
  else if(i.answer==="objection") answer="The listed price for "+service.name+" is AUD $"+(service.priceCents/100).toFixed(2)+
    ". We cannot offer a discount through this conversation.";
  else if(i.answer==="sample") {
    const example=fulfilService(service.id,serviceInput(service.id));
    if(!verifyService(service.id,serviceInput(service.id),example)) throw Error("The sample could not be verified.");
    answer="Here is a built-in example, using fictional input.\n"+example.content.slice(0,1800);
  } else if(retention) answer=retention.answer;
  else answer="Following up as requested about "+service.name+". Please let us know if you have a question about the listed scope.";
  const subject=event.subject.startsWith("Re: ")?event.subject:"Re: "+event.subject;
  return {businessId:route.businessId,seller:event.account,offerId:route.offerId,recipient:event.from,
    messageClass:i.kind,mailbox:event.account,threadId:event.threadId,replyId:event.id,
    slot:retention?.slot??"in:"+hash(JSON.stringify([event.account,event.id])),subject,
    body:[route.brand+" · "+event.account,answer,service.scope,
      "Reply stop to opt out."].join("\n\n")};
}

// Built-in examples contain no customer data. The service catalogue verifies
// the generated output before it is included in a message.

function addressKey(email:string) {
  const [local,domain]=email.toLowerCase().split("@");
  if(!local || !domain)return email.toLowerCase();
  const plain=local.split("+")[0];
  return domain==="gmail.com" || domain==="googlemail.com" ? plain.replace(/\./g,"")+"@gmail.com" : plain+"@"+domain;
}
function eventFor(db:Database.Database,spec:EffectSpec) {
  if(!spec.replyId || !spec.threadId || !table(db,"communication_inbound")) throw Error("Original enquiry is missing.");
  const event=db.prepare<[string,string,string],Event>(`
    SELECT * FROM communication_inbound WHERE account=? AND id=? AND threadId=?
  `).get(spec.mailbox,spec.replyId,spec.threadId);
  if(!event || event.from!==spec.recipient)throw Error("Original enquiry does not match the recipient.");
  return event;
}
export const resolveScopedInbound:ResolveEffect=(db,spec)=>{
  const event=eventFor(db,spec);
  const expected=plan(db,event);
  const matches=(Object.keys(expected) as (keyof EffectSpec)[]).every(key=>expected[key]===spec[key]);
  const scope=communicationMandate().scopes.find(s=>s.businessId===spec.businessId && s.seller===spec.seller);
  const channel=channelEligibility(spec.businessId,spec.seller,spec.offerId,scope?.revision??0);
  const mailbox=businessSalesStatus();
  const budget=readFinanceOverview(null).budget;
  const key=addressKey(spec.recipient);
  const blockedAddresses=db.prepare<[],{email:string}>(`
    SELECT email FROM sales_suppressed
    UNION SELECT email FROM sales_leads WHERE stage='declined' AND email IS NOT NULL
  `).all();
  let suppressed=blockedAddresses.some(row=>addressKey(row.email)===key);
  if(!suppressed && table(db,"demand_organizations")) {
    const organizations=db.prepare<[],{email:string;organization:string;stage:string}>(`
      SELECT l.email,COALESCE(o.organizationId,l.id) organization,l.stage
      FROM sales_leads l LEFT JOIN demand_organizations o ON o.leadId=l.id WHERE l.email IS NOT NULL
    `).all();
    const related=new Set(organizations.filter(l=>addressKey(l.email)===key).map(l=>l.organization));
    suppressed=organizations.some(l=>related.has(l.organization) &&
      (l.stage==="declined" || blockedAddresses.some(b=>addressKey(b.email)===addressKey(l.email))));
  }
  return {businessId:spec.businessId,seller:spec.seller,offerId:spec.offerId,recipient:spec.recipient,
    channel:"email",messageClass:spec.messageClass,permission:"confirmed",...channel,
    disclosure:spec.body.includes(spec.seller) && spec.body.includes("Reply stop to opt out."),
    owned:mailbox.mailboxActive && mailbox.email===spec.mailbox && spec.seller===spec.mailbox,
    optedOut:suppressed,termsUnchanged:matches,
    fundsAvailable:budget.configured && budget.reserveShortfallCents===0 && budget.availableCents>0 &&
      !mailbox.pending && mailbox.reservedMills+mailbox.costs.send<=mailbox.allowanceMills,
    lockdownClear:!fleetPaused() && commercialEnabled()};
};

export type ScopedInboundAdapter = {
  readThread:(lease:SalesLease,threadId:string,record:(message:BusinessInbound)=>void)=>Promise<void>;
  send:(lease:SalesLease,spec:EffectSpec,id:string)=>Promise<EffectReceipt>;
  confirm:(lease:SalesLease,spec:EffectSpec,id:string)=>Promise<EffectReceipt|null>;
};
// Exact quote acceptances already enter the Sales reply and order review
// workflow. Do not also classify them as requests for a new conversation.
function quoteAcceptance(db:Database.Database,event:Event){
  if(!table(db,"service_proposals") || !table(db,"service_quotes"))return false;
  const line=event.text.split(/\r?\n/,1)[0].trim();
  return !!db.prepare(`SELECT 1 FROM sales_replies r
    JOIN sales_messages m ON m.leadId=r.leadId AND m.state='sent' AND m.kind='quote'
    JOIN service_proposals p ON p.messageId=m.id
    JOIN service_quotes q ON q.messageId=m.id
    WHERE r.id=? AND lower(r."from")=? AND m.account=? AND m.threadId=?
      AND r.receivedAt>=m.sentAt AND r.receivedAt<=q.expiresAt
      AND json_extract(p.terms,'$.acceptance')=?
      AND p.revision=(SELECT MAX(revision) FROM service_proposals WHERE messageId=m.id)
  `).get(event.id,event.from,event.account,event.threadId,line);
}
function review(db:Database.Database,event:Event,reason:string) {
  db.prepare(`INSERT INTO communication_inbound_reviews VALUES(?,?,?,?)
    ON CONFLICT(account,id) DO UPDATE SET reason=excluded.reason,at=excluded.at`)
    .run(event.account,event.id,reason,Date.now());
}
// Run under the existing Sales lease. The caller supplies the real provider
// adapter. Tests supply a disposable mailbox with the same contract.
export async function runScopedInbound(lease:SalesLease,adapter:ScopedInboundAdapter) {
  // Reconciliation reads the original provider identity even after revocation.
  // It cannot create or resend a message.
  for (const effect of communicationEffects().filter(e=>(e.spec.slot.startsWith("in:") || e.spec.slot.startsWith("retention:")) &&
      ["sending","unconfirmed"].includes(e.state))) {
    try {
      if (businessSalesStatus().email===effect.spec.mailbox)
        await reconcileCommunicationEffect(lease,effect.id,(s,id)=>adapter.confirm(lease,s,id));
    } catch { /* The original effect remains available for review. */ }
  }
  if(!communicationMandate().enabled || !commercialEnabled() || fleetPaused()) return;
  const events=readSales(db=>{
    if(!table(db,"communication_inbound"))return [] as Event[];
    return db.prepare<[],Event>(`SELECT * FROM communication_inbound ORDER BY receivedAt DESC,rowid DESC`).all();
  })??[];
  const processed=new Set<string>();
  for(const event of events) {
    const thread=JSON.stringify([event.account,event.threadId]);
    if(processed.has(thread))continue;
    processed.add(thread);
    if(readSales(db=>quoteAcceptance(db,event)))continue;
    let spec:EffectSpec|undefined;
    try {
      spec=withSales(db=>plan(db,event));
      const existing=communicationEffects().find(e=>e.spec.businessId===spec!.businessId &&
        e.spec.seller===spec!.seller && e.spec.slot===spec!.slot);
      if(existing && ["sent","superseded","blocked"].includes(existing.state))continue;
      if(existing && ["sending","unconfirmed"].includes(existing.state)) {
        await reconcileCommunicationEffect(lease,existing.id,(s,id)=>adapter.confirm(lease,s,id));
        continue;
      }
      const effect=existing??queueCommunicationEffect(spec,resolveScopedInbound);
      // Refresh the original thread immediately before dispatch. A withdrawal
      // or new question observed here invalidates the saved draft.
      await adapter.readThread(lease,event.threadId,m=>recordScopedInbound(event.account,m));
      await dispatchCommunicationEffect(lease,effect.id,resolveScopedInbound,(s,id)=>adapter.send(lease,s,id));
      withSales(db=>review(db,event,"Sent the scoped response."));
    } catch(error) {
      const reason=error instanceof Error ? error.message : "Review this enquiry.";
      withSales(db=>review(db,event,reason));
    }
  }
}
export function scopedInboundReviews() {
  return readSales(db=>{
    if(!table(db,"communication_inbound_reviews"))return [];
    return db.prepare<[],Event & {reason:string;at:number}>(`
      SELECT i.*,r.reason,r.at FROM communication_inbound_reviews r
      JOIN communication_inbound i ON i.account=r.account AND i.id=r.id ORDER BY r.at DESC LIMIT 100
    `).all();
  })??[];
}

// An owner can select a bounded response for an enquiry that the automatic
// classifier could not handle. The existing effect ledger owns dispatch and
// reconciliation, including the permission check immediately before sending.
type InboundDecision={state:"approved"|"declined";revision:string;response:"clarify"|"scope"};
function inboundDecision(db:Database.Database,account:string,id:string){
  if(!table(db,"inbound_deal_decisions"))return;
  return db.prepare<[string,string],InboundDecision>(
    "SELECT state,revision,response FROM inbound_deal_decisions WHERE account=? AND id=?").get(account,id);
}
function inboundBinding(db:Database.Database,event:Event){
  const route=routeFor(db,event);
  assertCommercialReply(db,event,route);
  const latest=db.prepare<[string,string],{id:string}>(`SELECT id FROM communication_inbound
    WHERE account=? AND threadId=? ORDER BY receivedAt DESC,rowid DESC LIMIT 1`).get(event.account,event.threadId);
  const service=allServices.find(s=>s.id===route.offerId);
  const scope=communicationMandate().scopes.find(s=>s.businessId===route.businessId && s.seller===event.account);
  const channel=channelEligibility(route.businessId,event.account,route.offerId,scope?.revision??0);
  const deadline=event.receivedAt+86400000;
  const permitted=latest?.id===event.id && !optOut.test(event.text) && !optOut.test(event.subject) &&
    !!scope?.enabled && scope.scope.expiresAt>Date.now() && scope.scope.offerId===route.offerId &&
    scope.scope.recipients.includes(event.from) && scope.scope.classes.includes("reply") &&
    channel.lawful && channel.platformAllowed && commercialEnabled() && !fleetPaused() && deadline>Date.now() && !!service;
  return {route,service,deadline,permitted,revision:hash(JSON.stringify([event,route,service,scope,channel,deadline]))};
}
export function inboundDealExceptions(){
  return readSales(db=>{
    if(!table(db,"communication_inbound_reviews"))return [];
    const events=db.prepare<[],Event>(`SELECT i.* FROM communication_inbound_reviews r
      JOIN communication_inbound i ON i.account=r.account AND i.id=r.id
      WHERE r.reason LIKE 'The enquiry needs a reviewed response.%' ORDER BY i.receivedAt DESC LIMIT 100`).all();
    return events.flatMap(event=>{
      if(inboundDecision(db,event.account,event.id))return [];
      try{
        const b=inboundBinding(db,event);
        return [{id:event.id,account:event.account,businessId:b.route.businessId,buyer:event.from,
          service:b.service?.name??b.route.offerId,sample:"/api/commercial-operation/example/"+b.route.offerId,
          deadline:b.deadline,revision:b.revision,current:b.permitted,
          callBrief:"Buyer enquiry: "+event.text.slice(0,1000),
          evidence:{source:"Original mailbox thread "+event.threadId,detail:event.subject,
            reason:"The enquiry requests terms outside the supported automatic responses."},
          recommendation:"Ask the buyer to confirm the listed scope. Do not accept new guarantees.",
          consequence:"Approval queues a bounded clarification. The scheduler rechecks permission before sending. Declining sends nothing."}];
      }catch{return [];}
    });
  })??[];
}
export function decideInboundDeal(input:{id:string;account:string;revision:string;decision:"approve"|"decline"|"revise";
  confirmed:boolean;response?:"clarify"|"scope"}){
  return withSales(db=>db.transaction(()=>{
    if(input.confirmed!==true || !["approve","decline","revise"].includes(input.decision) ||
      !table(db,"communication_inbound"))throw Error("Review the enquiry.");
    const event=db.prepare<[string,string],Event>(
      "SELECT * FROM communication_inbound WHERE account=? AND id=?").get(input.account,input.id);
    if(!event || inboundDecision(db,input.account,input.id))throw Error("This enquiry has already been decided.");
    const review=table(db,"communication_inbound_reviews") && db.prepare<[string,string],{reason:string}>(
      "SELECT reason FROM communication_inbound_reviews WHERE account=? AND id=?").get(input.account,input.id);
    if(!review || !review.reason.startsWith("The enquiry needs a reviewed response."))throw Error("Review the current enquiry.");
    const b=inboundBinding(db,event);
    if(!b.permitted || b.revision!==input.revision)throw Error("This enquiry is stale or no longer permitted.");
    const response=input.decision==="revise"?input.response:"clarify";
    if(response!=="clarify" && response!=="scope")throw Error("Choose a supported response.");
    db.exec(`CREATE TABLE IF NOT EXISTS inbound_deal_decisions(
      account TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,state TEXT NOT NULL,
      response TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(account,id))`);
    const state=input.decision==="decline"?"declined" as const:"approved" as const;
    db.prepare("INSERT INTO inbound_deal_decisions VALUES(?,?,?,?,?,?)")
      .run(input.account,input.id,b.revision,state,response,Date.now());
    return {state};
  }).immediate());
}
