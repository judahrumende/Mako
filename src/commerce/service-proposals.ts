import {agreedMilestones,type Milestone} from "./service-milestones.js";
import {saveDealException,approvedException,checkExceptionRevision,exceptionRecord,type RequestedTerms} from "./deal-exception-records.js";
import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {readSales,withSales} from "../sales-store.js";
import {readFinanceProjection, type BusinessIdentity} from "../manual-finance.js";
import {allServices} from "./service-catalog.js";
import {approvedServiceIds} from "./service-mandate.js";
import {brandForTrial} from "./business-copies.js";
import {quotedEdition, requestedEdition} from "./service-quotes.js";
import {commercialDraftVariant} from "./commercial-offer-policy.js";
import {assertServiceAvailable} from "./service-quarantine.js";
import {buyerOfferReviewContext} from "./offer-validation.js";

type DB=Database.Database;
type Capacity={serviceId:string;minutes:number;hourlyCents:number;otherCents:number;
  availableMinutes:number;turnaroundHours:number;validUntil:number;evidence:string;approved:boolean;
  currency?:"AUD"|"USD";maxPriceCents?:number;taxBps?:number;taxEvidence?:string};
export type Proposal={messageId:string;revision:number;leadId:string;experimentId:number;serviceId:string;
  seller:BusinessIdentity;brand:string;recipient:string;currency:"AUD"|"USD";priceCents:number;floorCents:number;taxEvidence?:string;approvedTaxCents?:number;
  scope:string;inputs:string;exclusions:string;turnaroundHours:number;minutes:number;capacityRevision:number;
  deliveryBy?:string;
  milestones?:Milestone[];
  quoteEvidence?:{checkedAt:number;offer:ReturnType<typeof buyerOfferReviewContext>;
    capacity:{revision:number;recordedAt:number;availableMinutes:number;usedMinutes:number;availableSlots:number;
      floorCents:number;minutes:number;validUntil:number;evidence:string}};
  expiresAt:number;acceptance:string;body:string;exceptionId?:number;experimentVariant?:"message"|"next step"};
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const has=(db:DB,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
export function proposalSchema(db:DB){
  db.exec(`CREATE TABLE IF NOT EXISTS proposal_capacity(
    revision INTEGER PRIMARY KEY,serviceId TEXT NOT NULL,terms TEXT NOT NULL,recordedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS service_proposals(
      messageId TEXT NOT NULL,revision INTEGER NOT NULL,leadId TEXT NOT NULL,experimentId INTEGER NOT NULL,
      terms TEXT NOT NULL,PRIMARY KEY(messageId,revision));
    CREATE INDEX IF NOT EXISTS proposal_lead ON service_proposals(leadId,revision);
    CREATE TABLE IF NOT EXISTS proposal_exceptions(
      id INTEGER PRIMARY KEY,leadId TEXT NOT NULL,messageId TEXT NOT NULL,reason TEXT NOT NULL,
      recommendation TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS accepted_proposals(
      reference TEXT PRIMARY KEY,messageId TEXT UNIQUE NOT NULL,revision INTEGER NOT NULL,
      replyId TEXT UNIQUE NOT NULL,terms TEXT NOT NULL,acceptedAt INTEGER NOT NULL)`);
}

export function recordProposalCapacity(input:Capacity){
  const service=allServices.find(s=>s.id===input.serviceId);
  const numbers=[input.minutes,input.hourlyCents,input.otherCents,input.availableMinutes,input.turnaroundHours,input.validUntil];
  if(input.approved!==true || !service || !approvedServiceIds().includes(service.id) ||
    numbers.some(n=>!Number.isSafeInteger(n)||n<0) ||
    input.minutes>1000000 || input.availableMinutes>1000000 || input.hourlyCents>100000000 || input.otherCents>100000000 ||
    input.minutes<service.minutes || input.hourlyCents<1 || input.turnaroundHours<1 ||
    input.turnaroundHours>168 || input.validUntil<=Date.now() ||
    typeof input.evidence!=="string" || !input.evidence.trim() || input.evidence.length>1000 ||
    (input.currency!==undefined && input.currency!=="AUD" && input.currency!=="USD") ||
    (input.currency==="USD" && (!Number.isSafeInteger(input.maxPriceCents) || input.maxPriceCents!<1 ||
      input.maxPriceCents!>100000000 || !Number.isSafeInteger(input.taxBps) || input.taxBps!<0 || input.taxBps!>10000 ||
      typeof input.taxEvidence!=="string" || !input.taxEvidence.trim() || input.taxEvidence.length>1000)))
    throw Error("Confirm measured delivery costs, time and available capacity.");
  return withSales(db=>db.transaction(()=>{
    proposalSchema(db);
    return Number(db.prepare("INSERT INTO proposal_capacity(serviceId,terms,recordedAt) VALUES(?,?,?)")
      .run(service.id,JSON.stringify(input),Date.now()).lastInsertRowid);
  }).immediate());
}

function capacity(db:DB,serviceId:string,exclude?:string,currency:"AUD"|"USD"="AUD",now=Date.now()){
  if(!has(db,"proposal_capacity"))throw Error("Record current delivery cost and capacity evidence.");
  const row=db.prepare<[string,string],{revision:number;terms:string;recordedAt:number}>(
    "SELECT revision,terms,recordedAt FROM proposal_capacity WHERE serviceId=? AND COALESCE(json_extract(terms,'$.currency'),'AUD')=? ORDER BY revision DESC LIMIT 1").get(serviceId,currency);
  const identity=readFinanceProjection((_db,f)=>f.businessIdentity());
  if(!row || !identity)throw Error("Confirm seller identity and delivery cost evidence.");
  const c=JSON.parse(row.terms) as Capacity;
  if(c.validUntil<=now)throw Error("Delivery cost and capacity evidence expired.");
  const cost=Math.ceil(c.minutes*c.hourlyCents/60)+c.otherCents;
  const taxBps=currency==="USD"?c.taxBps!:identity.gst==="registered-taxable"?1000:0;
  const floorCents=Math.ceil(cost*(10000+taxBps)/10000);
  let used=0;
  const lead=exclude?db.prepare<[string],{leadId:string}>("SELECT leadId FROM sales_messages WHERE id=?").get(exclude)?.leadId:undefined;
  // Every dispatched, unexpired offer can become an obligation. Count each
  // message once and replace its reservation with the resulting order.
  if(has(db,"service_proposals")){
    const rows=db.prepare<[string],{terms:string}>(`
      SELECT p.terms FROM service_proposals p JOIN sales_messages m ON m.id=p.messageId
      WHERE p.revision=(SELECT MAX(p2.revision) FROM service_proposals p2 WHERE p2.messageId=p.messageId)
      AND m.state IN ('sending','unconfirmed','sent') AND m.leadId<>?
      AND NOT EXISTS(SELECT 1 FROM accepted_proposals a WHERE a.messageId=p.messageId)`).all(lead??"");
    for(const r of rows){const p=JSON.parse(r.terms) as Proposal;if(p.serviceId===serviceId && p.expiresAt>now)used+=Math.max(p.minutes,c.minutes);}
  }
  if(has(db,"service_orders")){
    const columns=db.prepare<[],{name:string}>("PRAGMA table_info(service_orders)").all();
    const outstanding=columns.some(c=>c.name==="transmittedAt")?"(transmittedAt IS NULL OR review=1)":"1";
    const rows=db.prepare<[string],{messageId:string}>(`SELECT messageId FROM service_orders WHERE serviceId=? AND ${outstanding}`)
      .all(serviceId);
    const service=allServices.find(s=>s.id===serviceId)!;
    for(const order of rows){
      const p=has(db,"accepted_proposals")?db.prepare<[string],{terms:string}>(
        "SELECT terms FROM accepted_proposals WHERE messageId=?").get(order.messageId):undefined;
      used+=Math.max(c.minutes,p?(JSON.parse(p.terms) as Proposal).minutes:service.minutes);
    }
  }
  return {revision:row.revision,recordedAt:row.recordedAt,identity,c,floorCents,used,availableSlots:Math.max(0,Math.floor((c.availableMinutes-used)/c.minutes))};
}

export type OpportunityCapacityEvidence={
  revision:number;recordedAt:number;validUntil:number;availableMinutes:number;usedMinutes:number;
  minutesPerOrder:number;availableSlots:number;floorCents:number;queueCount:number;
  routeP95Ms:number;routeSampleCount:number;routeSource:"measured-p95"|"approved-turnaround-bound";
};
/** Read current saved route capacity and conservative route timing without reserving a slot. */
export function readOpportunityCapacity(serviceId:string,now=Date.now()):OpportunityCapacityEvidence{
  if(typeof serviceId!=="string"||!serviceId||!Number.isSafeInteger(now)||now<=0)
    throw Error("Choose a valid opportunity route and time.");
  return withSales(db=>{
    const current=capacity(db,serviceId,undefined,"AUD",now);
    const columns=has(db,"service_orders")?db.prepare<[],{name:string}>("PRAGMA table_info(service_orders)").all():[];
    const hasTransmission=columns.some(column=>column.name==="transmittedAt");
    const samples=hasTransmission?db.prepare<[string,number,number],{duration:number}>(`
      SELECT transmittedAt-issuedAt duration FROM service_orders
      WHERE serviceId=? AND review=0 AND transmittedAt IS NOT NULL AND transmittedAt>=issuedAt
        AND issuedAt>=? AND transmittedAt<=?
      ORDER BY transmittedAt-issuedAt`).all(serviceId,now-90*86_400_000,now).map(row=>row.duration):[];
    const measured=samples.length>=20;
    const p95=measured?samples[Math.ceil(samples.length*.95)-1]:current.c.turnaroundHours*3_600_000;
    if(!Number.isSafeInteger(p95)||p95<=0)throw Error("Current route timing evidence is unavailable.");
    return {revision:current.revision,recordedAt:current.recordedAt,validUntil:current.c.validUntil,
      availableMinutes:current.c.availableMinutes,usedMinutes:current.used,minutesPerOrder:current.c.minutes,
      availableSlots:current.availableSlots,floorCents:current.floorCents,
      queueCount:Math.ceil(current.used/current.c.minutes),routeP95Ms:p95,routeSampleCount:samples.length,
      routeSource:measured?"measured-p95":"approved-turnaround-bound"};
  });
}
// A dispatched proposal reserves capacity until its order is delivered. Recheck
// the current assessment without repricing or replacing the accepted contract.
export function checkOrderCapacity(db:DB,p:Proposal,alreadyTransmitted:boolean){
  const {c,used}=capacity(db,p.serviceId,p.messageId,p.currency);
  if(used+(alreadyTransmitted?Math.max(c.minutes,p.minutes):0)>c.availableMinutes)
    throw Error("Delivery capacity requires review.");
}
export function proposalFloor(serviceId:string){
  return withSales(db=>{const {floorCents,availableSlots}=capacity(db,serviceId);return {floorCents,availableSlots};});
}
export function latestProposal(db:DB,messageId:string):Proposal|undefined{
  if(!has(db,"service_proposals"))return;
  const row=db.prepare<[string],{terms:string}>("SELECT terms FROM service_proposals WHERE messageId=? ORDER BY revision DESC LIMIT 1").get(messageId);
  return row?JSON.parse(row.terms):undefined;
}

function build(db:DB, messageId:string, leadId:string, experimentId:number, serviceId:string,
  expiresAt:number, priceCents:number, turnaroundHours:number,currency:"AUD"|"USD"="AUD",exceptionId?:number,
  variant?:"message"|"next step"|null,stages?:unknown,deliveryBy?:string):Proposal{
  assertServiceAvailable(db,serviceId);
  const service=allServices.find(s=>s.id===serviceId);
  if(!service || !approvedServiceIds().includes(serviceId))throw Error("Service is outside the approved catalogue.");
  const {revision:capacityRevision,recordedAt,identity,c,floorCents,used,availableSlots}=capacity(db,serviceId,messageId,currency);
  if(!availableSlots)throw Error("Delivery capacity is already committed.");
  if(!Number.isSafeInteger(priceCents)||priceCents<floorCents||priceCents>100000000||
    (exceptionId===undefined && priceCents>(currency==="USD"?c.maxPriceCents!:service.priceCents)))
    throw Error("Price is below the viable floor or above the approved catalogue price.");
  if(!Number.isSafeInteger(turnaroundHours)||turnaroundHours<c.turnaroundHours||turnaroundHours>168)
    throw Error("Delivery timing is outside the supported commitment.");
  if(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||expiresAt>c.validUntil)
    throw Error("Proposal expiry exceeds the current capacity review.");
  if(deliveryBy!==undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryBy) ||
    !Number.isFinite(Date.parse(deliveryBy+"T00:00:00.000Z")) ||
    new Date(deliveryBy+"T00:00:00.000Z").toISOString().slice(0,10)!==deliveryBy ||
    Date.parse(deliveryBy+"T23:59:59.999Z")<=Date.now() ||
    Date.parse(deliveryBy+"T23:59:59.999Z")<Date.now()+turnaroundHours*3_600_000 ||
    Date.parse(deliveryBy+"T23:59:59.999Z")>c.validUntil))
    throw Error("Choose a future delivery date in UTC.");
  const lead=db.prepare<[string],{email:string}>("SELECT email FROM sales_leads WHERE id=?").get(leadId);
  if(!lead?.email)throw Error("Confirm the buyer.");
  const revision=Number(db.prepare<[string],{n:number}>(
    "SELECT COALESCE(MAX(revision),0) n FROM service_proposals WHERE leadId=?").get(leadId)!.n)+1;
  const edition=quotedEdition(db,messageId);
  const brand=brandForTrial(db,experimentId,!edition);
  const exclusions="One specified deliverable only. No additional work, custom guarantees or changes to the agreed scope.";
  const base={messageId,revision,leadId,experimentId,serviceId,seller:identity,brand,recipient:lead.email,
    currency,priceCents,floorCents,...(currency==="USD"?{taxEvidence:c.taxEvidence!,
      approvedTaxCents:Math.round(priceCents*c.taxBps!/(10000+c.taxBps!))}:{}),scope:service.scope,inputs:edition?"Fixed edition. No source material required.":service.inputGuide,
    exclusions,turnaroundHours,minutes:c.minutes,capacityRevision,expiresAt,...(deliveryBy?{deliveryBy}:{}),
    ...(exceptionId===undefined?{}:{exceptionId})};
  const milestones=stages===undefined?undefined:agreedMilestones(serviceId,priceCents,stages);
  const token=hash(JSON.stringify([base,edition??null,...(variant?[variant]:[]),...(milestones?[milestones]:[])])).slice(0,20);
  const acceptance=`I accept ${serviceId} ${currency} $${(priceCents/100).toFixed(2)} proposal ${revision} ${token}`;
  const body=[(brand?brand+" · ":"")+service.name+" · "+currency+" $"+(priceCents/100).toFixed(2),
    ...(variant==="message"?["Here is the scope and price for your requested work."]:[]),
    "Proposal "+revision+" · Seller: "+identity.name+" · ABN "+identity.abn+" · "+identity.contact,
    "Scope: "+service.scope,"Inputs: "+base.inputs,...(edition?[edition.title,edition.summary]:[
      "Provide only authorised material. Remove sensitive personal data. Maximum 64 KiB."]),
    "Exclusions: "+exclusions,
    ...(milestones?milestones.map((m,i)=>"Stage "+(i+1)+" · "+m.label+" · "+currency+" $"+(m.amountCents/100).toFixed(2)+" · "+m.filename+" · "+m.checksum):[]),
    ...(milestones?["Each stage unlocks after its exact payment settles and earlier stages are released."]:[]),
    ...(deliveryBy?["Delivery by "+deliveryBy+" (UTC). One delivery slot reserved."]:
      ["Delivery within "+turnaroundHours+" hours after confirmed payment and approved input. One delivery slot reserved."]),
    variant==="next step"?"To proceed, reply with the exact first line below. The delivered file must meet the scope and input specification.":
      "Acceptance requires the exact first line below. The delivered file must meet the scope and input specification.",
    acceptance,"Valid until "+new Date(expiresAt).toISOString()+" (UTC). Reply stop to opt out."].join("\n\n");
  const checkedAt=Date.now();
  const offer=buyerOfferReviewContext(db,experimentId,leadId,checkedAt);
  const quoteEvidence={checkedAt,offer,capacity:{revision:capacityRevision,recordedAt,availableMinutes:c.availableMinutes,
    usedMinutes:used,availableSlots,floorCents,minutes:c.minutes,validUntil:c.validUntil,evidence:c.evidence}};
  return {...base,acceptance,body,quoteEvidence,...(milestones?{milestones}:{}),...(variant?{experimentVariant:variant}:{})};
}
function save(db:DB,p:Proposal){
  db.prepare("INSERT INTO service_proposals VALUES(?,?,?,?,?)")
    .run(p.messageId,p.revision,p.leadId,p.experimentId,JSON.stringify(p));
}
// Called while creating a normal Sales draft. A missing assessment leaves a
// visible draft which cannot be dispatched until the owner reviews capacity.
export function initializeProposal(db:DB,messageId:string,leadId:string,experimentId:number,serviceId:string,expiresAt:number){
  proposalSchema(db);
  if(latestProposal(db,messageId))return;
  let p:Proposal;
  try{
    const {c}=capacity(db,serviceId,messageId);
    const service=allServices.find(s=>s.id===serviceId)!;
    p=build(db,messageId,leadId,experimentId,serviceId,Math.min(expiresAt,c.validUntil),service.priceCents,c.turnaroundHours,"AUD",undefined,commercialDraftVariant(experimentId));
  }catch{return;}
  save(db,p);
  db.prepare("UPDATE sales_messages SET body=?,quoteExpiresAt=? WHERE id=?").run(p.body,p.expiresAt,messageId);
  db.prepare("UPDATE service_quotes SET expiresAt=? WHERE messageId=?").run(p.expiresAt,messageId);
}

export function reviseServiceProposal(input:{messageId:string;priceCents:number;turnaroundHours:number;approved:boolean;deliveryBy?:string;
  currency?:"AUD"|"USD";claims?:unknown;commitments?:unknown;milestones?:unknown}){
  return withSales(db=>db.transaction(()=>{
    proposalSchema(db);
    const row=db.prepare<[string],{leadId:string;state:string;experimentId:number;serviceId:string;expiresAt:number}>(`
      SELECT m.leadId,m.state,q.experimentId,q.serviceId,q.expiresAt FROM sales_messages m
      JOIN service_quotes q ON q.messageId=m.id WHERE m.id=?`).get(input.messageId);
    if(!row || row.state!=="draft" || input.approved!==true)throw Error("Choose an approved unsent service draft.");
    let p:Proposal;
    try{
      if(input.claims!==undefined || input.commitments!==undefined)throw Error("Unsupported claims or new binding commitments require review.");
      if(input.currency!==undefined && input.currency!=="AUD" && input.currency!=="USD")throw Error("Unsupported currency.");
      const currency=input.currency??"AUD";
      const {c}=capacity(db,row.serviceId,input.messageId,currency);
      p=build(db,input.messageId,row.leadId,row.experimentId,row.serviceId,Math.min(row.expiresAt,c.validUntil),input.priceCents,input.turnaroundHours,currency,undefined,undefined,input.milestones,input.deliveryBy);
    }catch(error){
      const reason=error instanceof Error?error.message:"Review requested terms.";
      db.prepare("INSERT INTO proposal_exceptions(leadId,messageId,reason,recommendation,at) VALUES(?,?,?,?,?)")
        .run(row.leadId,input.messageId,reason,"Keep the approved scope and price at or above the current floor. Obtain fresh approval for any new commitment.",Date.now());
      if(Number.isSafeInteger(input.priceCents) && Number.isSafeInteger(input.turnaroundHours) &&
          (input.currency===undefined || input.currency==="AUD" || input.currency==="USD")){
        const text=(v:unknown)=>typeof v==="string"?v.slice(0,1000):v===undefined?undefined:"Unsupported request";
        saveDealException(db,input.messageId,{priceCents:input.priceCents,turnaroundHours:input.turnaroundHours,
          currency:input.currency??"AUD",claims:text(input.claims),commitments:text(input.commitments)},reason);
      }
      return {blocked:true as const,reason};
    }
    save(db,p);
    if(has(db,"deal_exceptions"))db.prepare("UPDATE deal_exceptions SET state='revised',decidedAt=? WHERE messageId=? AND state='pending'")
      .run(Date.now(),p.messageId);
    db.prepare("UPDATE sales_messages SET body=?,quoteExpiresAt=? WHERE id=?").run(p.body,p.expiresAt,p.messageId);
    db.prepare("UPDATE service_quotes SET priceCents=?,expiresAt=? WHERE messageId=?").run(p.priceCents,p.expiresAt,p.messageId);
    return {blocked:false as const,proposal:p};
  }).immediate());
}

export function checkProposal(db:DB,messageId:string,body:string,experimentId:number,serviceId:string){
  assertServiceAvailable(db,serviceId);
  if(has(db,"deal_exceptions") && db.prepare("SELECT 1 FROM deal_exceptions WHERE messageId=? AND state='pending'").get(messageId))
    throw Error("Resolve the pending deal exception before sending.");
  const p=latestProposal(db,messageId);
  if(p?.milestones && JSON.stringify(agreedMilestones(p.serviceId,p.priceCents,p.milestones))!==JSON.stringify(p.milestones))throw Error("Milestone terms changed.");
  if(!p)throw Error("Review the proposal and record current delivery cost and capacity before sending.");
  const {identity,floorCents,availableSlots,c,revision}=capacity(db,serviceId,messageId,p.currency);
  const service=allServices.find(s=>s.id===serviceId);
  const edition=quotedEdition(db,messageId);
  if(edition?.checksum!==requestedEdition(db,p.leadId,serviceId)?.checksum)throw Error("Review the latest edition enquiry.");
  const newer=db.prepare(`SELECT 1 FROM sales_messages WHERE leadId=? AND id<>? AND kind='quote'
    AND state IN ('sending','unconfirmed','sent') AND rowid>(SELECT rowid FROM sales_messages WHERE id=?) LIMIT 1`)
    .get(p.leadId,messageId,messageId);
  const lead=db.prepare<[string],{email:string}>("SELECT email FROM sales_leads WHERE id=?").get(p.leadId);
  if(newer || !service || !approvedServiceIds().includes(serviceId) || p.scope!==service.scope ||
    p.inputs!==(edition?"Fixed edition. No source material required.":service.inputGuide) ||
    p.experimentId!==experimentId || p.serviceId!==serviceId || p.body!==body || p.expiresAt<=Date.now() ||
    (p.priceCents>(p.currency==="USD"?c.maxPriceCents!:service.priceCents) &&
      (p.exceptionId===undefined || !approvedException(db,p.exceptionId,messageId,p.revision,p.priceCents))) ||
    p.capacityRevision!==revision || (p.deliveryBy!==undefined && Date.parse(p.deliveryBy+"T23:59:59.999Z")<=Date.now()) ||
    JSON.stringify(identity)!==JSON.stringify(p.seller) || lead?.email!==p.recipient ||
    p.brand!==brandForTrial(db,experimentId,!quotedEdition(db,messageId)) || p.priceCents<floorCents || !availableSlots ||
    p.turnaroundHours<c.turnaroundHours)
    throw Error("The proposal terms, seller, costs or capacity changed. Review before continuing.");
  return p;
}

export function acceptedProposal(db:DB,messageId:string,replyId:string,reference:string,p:Proposal,acceptedAt:number){
  proposalSchema(db);
  db.prepare("INSERT INTO accepted_proposals VALUES(?,?,?,?,?,?)")
    .run(reference,messageId,p.revision,replyId,JSON.stringify(p),acceptedAt);
}
export function acceptedProposalFor(reference:string){
  return readSales(db=>{
    if(!has(db,"accepted_proposals"))return null;
    const row=db.prepare<[string],{replyId:string;acceptedAt:number;terms:string}>(
      "SELECT replyId,acceptedAt,terms FROM accepted_proposals WHERE reference=?").get(reference);
    return row?{reference,replyId:row.replyId,acceptedAt:row.acceptedAt,proposal:JSON.parse(row.terms) as Proposal}:null;
  })??null;
}
export function acceptedProposals(){
  return readSales(db=>has(db,"accepted_proposals")
    ?new Map(db.prepare<[],{reference:string;terms:string}>("SELECT reference,terms FROM accepted_proposals")
      .all().map(r=>[r.reference,JSON.parse(r.terms) as Proposal])):new Map<string,Proposal>())??new Map<string,Proposal>();
}
export function proposalReview(){
  return withSales(db=>{
    proposalSchema(db);
    return {capacity:db.prepare<[],{terms:string;revision:number}>(
      "SELECT revision,terms FROM proposal_capacity ORDER BY revision DESC").all().map(r=>({...JSON.parse(r.terms),revision:r.revision})),
      exceptions:db.prepare("SELECT * FROM proposal_exceptions ORDER BY id DESC LIMIT 50").all(),
      drafts:db.prepare<[],{messageId:string;leadId:string;serviceId:string}>(`
        SELECT q.messageId,m.leadId,q.serviceId FROM service_quotes q JOIN sales_messages m ON m.id=q.messageId
        WHERE m.state='draft' ORDER BY m.createdAt DESC LIMIT 100`).all().map(r=>({...r,proposal:latestProposal(db,r.messageId)??null}))};
  });
}

// Apply an Owner decision to the saved draft. Sending remains subject to the
// normal exact-message approval and current dispatch checks.
export function applyDealDecision(input:{id:number;revision:string;decision:"approve"|"decline"|"revise";
  confirmed:boolean;terms?:RequestedTerms}){
  return withSales(db=>db.transaction(()=>{
    const r=exceptionRecord(db,input.id);
    if(!r || r.state!=="pending" || r.revision!==input.revision || input.confirmed!==true ||
      !["approve","decline","revise"].includes(input.decision))throw Error("Refresh the exception before deciding.");
    const {row,cap,scopeBinding}=checkExceptionRevision(db,r);
    if(input.decision==="decline"){
      db.prepare("UPDATE deal_exceptions SET state='declined',decidedAt=? WHERE id=?").run(Date.now(),r.id);
      return {state:"declined" as const};
    }
    const terms=input.decision==="revise"?input.terms:r.request;
    if(!terms || terms.claims!==undefined || terms.commitments!==undefined ||
      (terms.currency!=="AUD" && terms.currency!=="USD") || !cap)
      throw Error("Revise unsupported claims or commitments to the supported service scope.");
    const c=JSON.parse(cap.terms) as Capacity;
    if(terms.priceCents<1 || terms.turnaroundHours<c.turnaroundHours)throw Error("The requested terms exceed delivery capacity.");
    const p=build(db,row.messageId,row.leadId,row.experimentId,row.serviceId,
      Math.min(row.expiresAt,c.validUntil),terms.priceCents,terms.turnaroundHours,terms.currency,
      input.decision==="approve"?r.id:undefined);
    save(db,p);
    db.prepare("UPDATE sales_messages SET body=?,quoteExpiresAt=? WHERE id=?").run(p.body,p.expiresAt,p.messageId);
    db.prepare("UPDATE service_quotes SET priceCents=?,expiresAt=? WHERE messageId=?").run(p.priceCents,p.expiresAt,p.messageId);
    const state=input.decision==="approve"?"approved" as const:"revised" as const;
    db.prepare("UPDATE deal_exceptions SET state=?,proposalRevision=?,decidedAt=?,approvalScope=? WHERE id=?")
      .run(state,p.revision,Date.now(),scopeBinding,r.id);
    return {state,proposal:p};
  }).immediate());
}
