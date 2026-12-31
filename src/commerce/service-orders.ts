import {hasBusinessPartition} from "./business-partition-reservations.js";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import { privateRead } from "../inference/chatgpt-session.js";
import { growthAccounting } from "../growth-accounting.js";
import { readFinanceDatabase, readFinancePayments, withFinanceDatabase } from "../manual-finance.js";
import { bankPayment } from "../order-operations.js";
import { readSales, requireLead, withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { commercialEnabled, commercialMandate } from "./commercial-mandate.js";
import { allServices as services, fulfilService, validateServiceInput, verifyService,
  MAX_SERVICE_INPUT_BYTES,MAX_SERVICE_OUTPUT_BYTES } from "./service-catalog.js";
import { approvedServiceIds, catalogueRevision, serviceMandate, serviceCosts, serviceCostComponents, serviceLabor } from "./service-mandate.js";
import { brandForTrial } from "./business-copies.js";
import { acceptanceLine, checkEditionOutput, quotedEdition, serviceQuoteSchema } from "./service-quotes.js";
import { acceptedProposal, acceptedProposals, checkOrderCapacity, checkProposal, latestProposal, type Proposal } from "./service-proposals.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {createMilestones,milestoneBinding,milestoneRows,checkedMilestone,type Milestone} from "./service-milestones.js";
import {bindCustomerBank,customerCheckout} from "./customer-checkout.js";
import {orderSettlement} from "./order-settlement.js";
import {assertServiceAvailable,quarantineService} from "./service-quarantine.js";
import {claimServiceGeneration,ensureServiceGenerationSchema,finishServiceGeneration,serviceGenerationForOrder,
  verifiedServiceGenerationArtifact,type ServiceGenerationAttemptState,type ServiceGenerationClaim,
  type ServiceGenerationContext,type ServiceGenerationEvidence} from "./service-generation.js";

const chief = "chief-of-staff";
const keyFile = "service-delivery.key";
const digest = (text:string) => createHash("sha256").update(text).digest("hex");
const price = (cents:number) => "AUD $" + (cents / 100).toFixed(2);
type Order = {
  reference:string; leadId:string; replyId:string; experimentId:number; serviceId:string;
  priceCents:number; issuedAt:number; gstCents:number; downloadedAt:number|null;
};
export type ServiceStatus = Order & { downloadAttempts:number; transmittedAt:number|null; paid:boolean; accepted:boolean; reversed:boolean; ready:boolean; review:boolean;
  buyerAcceptance:{version:number;at:number}|null; recordedAcceptance:boolean;
  generation?:ServiceGenerationEvidence; milestones?:MilestoneStatus[]; currency:"AUD"|"USD"; paymentState:string; productionState:string; deliveryState:string; deliveryAcceptanceState:string; saleState:string };
type MilestoneStatus={reference:string;ordinal:number;label:string;amountCents:number;filename:string;
  paid:boolean;reversed:boolean;released:boolean;eligible:boolean;correctionPending:boolean;netCents:number;outstandingCents:number};
export type RecordRow = Order & {
  input:string; fingerprint:string; invoice:string; output:string|null; checksum:string|null;
  scope:string; messageId:string; review:number; transmittedAt?:number|null; contractHash:string|null; generationJobId?:string|null;
};
export type ServiceRequest = {
  leadId:string; replyId:string; experimentId:number; serviceId:string;
  input:string; approved:boolean; inputApproved:boolean;
};

function schema(db:Database.Database){
  demandStore(db);
  serviceQuoteSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS service_orders(
    reference TEXT PRIMARY KEY, leadId TEXT NOT NULL REFERENCES sales_leads(id),
    replyId TEXT UNIQUE NOT NULL REFERENCES sales_replies(id), experimentId INTEGER NOT NULL REFERENCES demand_experiments(id),
    messageId TEXT UNIQUE NOT NULL REFERENCES sales_messages(id), serviceId TEXT NOT NULL,
    priceCents INTEGER NOT NULL, issuedAt INTEGER NOT NULL, gstCents INTEGER NOT NULL,
    scope TEXT NOT NULL, input TEXT NOT NULL, fingerprint TEXT NOT NULL,
    invoice TEXT NOT NULL, output TEXT, checksum TEXT, contractHash TEXT, downloadedAt INTEGER, downloadAttempts INTEGER NOT NULL DEFAULT 0, transmittedAt INTEGER, review INTEGER NOT NULL DEFAULT 0
  )`);
  const columns=db.prepare<[],{name:string}>("PRAGMA table_info(service_orders)").all();
  if(!columns.some(column=>column.name==="contractHash"))db.exec("ALTER TABLE service_orders ADD COLUMN contractHash TEXT");
  ensureServiceGenerationSchema(db);
}

export function beginServiceGeneration(db:Database.Database,row:RecordRow,
  options:{input?:string;version?:number;correctionId?:string;retryVerified?:boolean}={}):ServiceGenerationClaim{
  ensureServiceGenerationSchema(db);
  const version=options.version??1;
  const input=options.input??row.input;
  const acceptedInputHash=version===1?row.fingerprint:digest(input);
  const intentHash=digest(JSON.stringify({
    reference:row.reference,leadId:row.leadId,replyId:row.replyId,experimentId:row.experimentId,messageId:row.messageId,
    serviceId:row.serviceId,priceCents:row.priceCents,scope:row.scope,contractHash:row.contractHash,
    acceptedInputHash:row.fingerprint,invoiceHash:digest(row.invoice),
  }));
  const proposal=acceptedTerms(db,row);
  const service=services.find(item=>item.id===row.serviceId);
  if(!service)throw Error("Accepted service is unavailable.");
  const decision=serviceMandate();
  const contractEvidence={serviceId:row.serviceId,scope:row.scope,
    output:{schema:"service-delivery-v1" as const,requiredFields:["filename","mime","content"] as ["filename","mime","content"],
      verifiedBy:"verifyService" as const},
    deadline:proposal?{...(proposal.deliveryBy?{deliveryBy:proposal.deliveryBy}:{}),turnaroundHours:proposal.turnaroundHours,
      startsAfter:"confirmed_payment_and_approved_input" as const}:null,
    limits:{currency:proposal?.currency??"AUD",acceptedPriceCents:row.priceCents,maxDeliverables:1 as const,
      maxInputBytes:MAX_SERVICE_INPUT_BYTES,maxOutputBytes:MAX_SERVICE_OUTPUT_BYTES,
      proposalCapacityRevision:proposal?.capacityRevision??null,proposalMinutes:proposal?.minutes??null,
      providerSpendReservedCents:0 as const},
    executor:{kind:"local-service-catalog" as const,serviceId:row.serviceId,catalogueRevision}};
  const approvalEvidence={serviceApproved:decision.ids.includes(row.serviceId),serviceDecisionVersion:decision.version,
    commercialEnabled:commercialEnabled(),commercialRevision:commercialMandate()?.revision??null,
    providerDispatch:"none" as const,providerSpendReservedCents:0 as const};
  const context:ServiceGenerationContext={reference:row.reference,version,correctionId:options.correctionId??null,
    contractHash:row.contractHash,intentHash,acceptedInputHash,sourceInputHash:row.fingerprint,
    observedInputHash:digest(input),serviceDecisionVersion:decision.version,
    commercialRevision:approvalEvidence.commercialRevision,contractEvidence,approvalEvidence};
  return claimServiceGeneration(db,context,options.retryVerified===true);
}

export function finishServiceGenerationClaim(db:Database.Database,claim:ServiceGenerationClaim,
  state:"verified"|"held"|"needs_review",artifactChecksum:string|null,failureCode:string|null,
  attemptState?:Exclude<ServiceGenerationAttemptState,"running">,failureReason:string|null=null){
  if(claim.status!=="claimed" || !claim.claim)throw Error("Service generation claim is unavailable.");
  finishServiceGeneration(db,claim.jobId,claim.claim,state,artifactChecksum,failureCode,failureReason,Date.now(),attemptState);
}

const safeGenerationReasons=new Set([
  "Provide non-empty UTF-8 text up to 64 KiB without control characters.",
  "Input does not match the service specification.",
  "Provide a complete CSV with header and data row.",
  "Use unique headers and consistent column counts.",
  "Expected headers rating,feedback.",
  "Expected headers title,start,end,location.",
  "Each response needs an integer rating from 1 to 5 and feedback.",
  "Unexpected CSV quote.",
  "Unexpected text after a quoted field.",
  "Expected ordered plain-text SRT captions and positive durations.",
  "Expected a valid UTC date and time.",
  "Expected HTTPS page URLs.",
  "Expected one HTTPS host without credentials.",
  "Expected Markdown headings and closed code fences.",
  "Unsupported service.",
  "Output exceeds 256 KiB. Use a smaller input.",
  "Invalid artifact.",
  "The service could not verify this input.",
  "Accepted service contract changed or is unavailable.",
  "Service permission or input requires review.",
  "Changed scope.",
  "Delivery capacity requires review.",
  "Edition mismatch.",
  "Edition changed. Review before proceeding.",
  "Resolve the original service quarantine first.",
  "Existing output requires separate review.",
]);
export function safeGenerationFailureReason(error:unknown){
  const message=error instanceof Error?error.message:"";
  return safeGenerationReasons.has(message)?message:"Generation held for current authorization or validation review.";
}

function generationFailureCode(error:unknown){
  const message=error instanceof Error?error.message:"";
  if(message.includes("Accepted service contract"))return "contract_mismatch";
  if(message.includes("input"))return "input_mismatch";
  if(message.includes("Service permission") || message.includes("capacity"))return "authorization_or_capacity_changed";
  if(message.includes("Edition"))return "edition_mismatch";
  if(message.includes("Verification failed"))return "output_verification_failed";
  return "generation_failed";
}

export function holdServiceGenerationClaim(claim:ServiceGenerationClaim,failureCode:string,failureReason:string|null=null){
  if(claim.status!=="claimed" || !claim.claim)return;
  withSales(db=>db.transaction(()=>{
    const active=db.prepare<[string,string],{jobId:string}>(
      "SELECT jobId FROM service_generation_jobs WHERE jobId=? AND claim=? AND state='running'").get(claim.jobId,claim.claim!);
    if(active)finishServiceGeneration(db,claim.jobId,claim.claim!,"held",null,failureCode,failureReason);
  }).immediate());
}

const NO_ACCEPTED_PROPOSAL_HASH=digest("mako:service-order:accepted-proposal:none:v1");
function acceptedProposalHash(terms:string|undefined){return terms===undefined?NO_ACCEPTED_PROPOSAL_HASH:digest(terms);}

function secret(create:boolean){
  let key = privateRead(keyFile);
  if(key===undefined && create){
    try { writeFileSync(join(fleetDirectory(),keyFile),randomBytes(32).toString("hex"),{mode:0o600,flag:"wx",flush:true}); }
    catch(error){ if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error; }
    key=privateRead(keyFile);
  }
  if(!key || !/^[a-f0-9]{64}$/.test(key))throw Error("Service delivery key unavailable.");
  return key;
}
function ticket(row:RecordRow,create:boolean){
  const signature=createHmac("sha256",secret(create))
    .update(JSON.stringify([row.reference,row.fingerprint,row.replyId,row.serviceId,row.priceCents])).digest("base64url");
  return {reference:row.reference,priceCents:row.priceCents,invoice:row.invoice,token:row.reference+"."+signature};
}
function lookup(db:Database.Database,reference:string){
  const row=db.prepare<[string],RecordRow>("SELECT * FROM service_orders WHERE reference=?").get(reference);
  if(!row)throw Error("Unknown service order.");
  return row;
}

export function serviceInvoice(reference:string){
  const stage=readSales(db=>milestoneBinding(db,reference));
  if(stage){
    const parent=readSales(db=>lookup(db,stage.row.orderRef))!;
    const bankLines=parent.invoice.split("\n").filter(s=>/^(Bank:|Account name:|BSB:|Account:)/.test(s));
    const invoice=["Milestone invoice "+reference,stage.p.seller.name,"ABN "+stage.p.seller.abn,
      "To "+stage.p.recipient,"Order "+parent.reference,"Stage "+(stage.row.ordinal+1)+" · "+stage.s.label,
      stage.s.filename,"Total "+stage.p.currency+" $"+(stage.s.amountCents/100).toFixed(2),
      ...(stage.p.currency==="AUD"?bankLines:[]),"Reference: "+reference].join("\n");
    return {reference,priceCents:stage.s.amountCents,invoice,token:ticket(parent,true).token};
  }
  const row=readSales(db=>lookup(db,reference));
  if(!row)throw Error("Unknown service order.");
  return ticket(row,true);
}

export function issueServiceOrder(req:ServiceRequest){
  if(!commercialEnabled() || req.approved!==true || req.inputApproved!==true ||
      !Number.isSafeInteger(req.experimentId) || typeof req.input!=="string" || Buffer.byteLength(req.input)>65536)
    throw Error("Confirm the exact accepted terms and authorised input.");

  return withFinanceDatabase((financeDb,f)=>financeDb.transaction(()=>withSales(db=>db.transaction(()=>{
    schema(db);
    const saved=db.prepare<[string],RecordRow>("SELECT * FROM service_orders WHERE replyId=?").get(req.replyId);
    if(saved){
      const edition=quotedEdition(db,saved.messageId);
      const fingerprint=digest(edition&&req.input===""?edition.input:req.input);
      if(saved.leadId!==req.leadId || saved.serviceId!==req.serviceId ||
         saved.experimentId!==req.experimentId || saved.fingerprint!==fingerprint)throw Error("Accepted terms or files changed.");
      acceptedTerms(db,saved);
      return ticket(saved,true);
    }
    const lead=requireLead(db,req.leadId);
    assertServiceAvailable(db,req.serviceId);
    const service=services.find(s=>s.id===req.serviceId);
    const identity=f.businessIdentity(), bank=f.bank();
    if(!identity || !bank || !service || !approvedServiceIds().includes(service.id))throw Error("Check seller, bank and service.");
    const issuedAt=Date.now();
    const match=db.prepare<[string,string,number,string,number],{
      messageId:string; body:string; text:string; from:string; receivedAt:number; sentAt:number; expiresAt:number; priceCents:number;
    }>(`SELECT q.messageId,m.body,r.text,r."from",r.receivedAt,m.sentAt,q.expiresAt,q.priceCents
      FROM sales_replies r JOIN sales_messages m ON m.leadId=r.leadId
      JOIN service_quotes q ON q.messageId=m.id
      JOIN demand_parallel_leads a ON a.leadId=r.leadId AND a.experimentId=q.experimentId
      JOIN demand_experiments t ON t.id=a.experimentId AND t.serviceId=q.serviceId
      WHERE r.id=? AND r.leadId=? AND q.experimentId=? AND q.serviceId=? AND q.priceCents>=?
        AND m.state='sent' AND m.kind='quote' AND r.receivedAt>=m.sentAt AND r.receivedAt<=q.expiresAt
        AND NOT EXISTS(SELECT 1 FROM sales_orders o WHERE o.replyId=r.id)
        AND NOT EXISTS(SELECT 1 FROM sales_replies newer WHERE newer.leadId=r.leadId AND newer.receivedAt>r.receivedAt)
      ORDER BY m.sentAt DESC LIMIT 1`).get(req.replyId,lead.id,req.experimentId,service.id,1);
    const edition=match && quotedEdition(db,match.messageId);
    const proposal=match && latestProposal(db,match.messageId);
    if(proposal && match)checkProposal(db,match.messageId,match.body,req.experimentId,req.serviceId);
    const line=proposal?.acceptance??acceptanceLine(req.serviceId,service.priceCents,edition);
    const newer=match && db.prepare(`SELECT 1 FROM sales_messages WHERE leadId=? AND id<>?
      AND kind='quote' AND state IN ('sending','unconfirmed','sent') AND createdAt >
        (SELECT createdAt FROM sales_messages WHERE id=?) LIMIT 1`).get(lead.id,match.messageId,match.messageId);
    if(lead.stage!=="qualified" || !lead.email || !lead.consentAt || !match || match.receivedAt>issuedAt ||
       newer || (proposal ? proposal.priceCents!==match.priceCents : match.priceCents!==service.priceCents) ||
       !match.body.includes(service.scope) || !match.body.split(/\r?\n/).includes(line) ||
       match.from.toLowerCase()!==lead.email.toLowerCase() || demandStore(db).organizationSuppressed(lead.id) ||
       match.text.split(/\r?\n/,1)[0].trim()!==line)
      throw Error("A matching buyer reply accepting the exact sent quote is required.");
    if(edition){
      if(req.input!=="" && req.input!==edition.input)throw Error("The buyer accepted a fixed edition.");
      checkEditionOutput(service.id,edition);
    }
    const input=edition?.input??req.input;
    const fingerprint=digest(input);
    validateServiceInput(service.id,input);
    const reference="SV"+randomBytes(7).toString("hex").toUpperCase();
    const taxable=identity.gst==="registered-taxable";
    const amount=proposal?.priceCents??service.priceCents;
    const currency=proposal?.currency??"AUD";
    const gstCents=currency==="USD"?(proposal?.approvedTaxCents??0):taxable?Math.round(amount/11):0;
    const candidate=brandForTrial(db,req.experimentId,true);
    const brand=candidate && match.body.startsWith(candidate+" · ") ? candidate : "";
    const invoice=[
      (taxable?"Tax invoice ":"Invoice ")+reference,...(brand?[brand]:[]),identity.name,"ABN "+identity.abn,identity.contact,
      "Issued "+new Date(issuedAt).toISOString().slice(0,10),"To "+lead.email,"",service.name,service.scope,
      ...(edition?[edition.title,edition.summary,line]:[]),
      ...(proposal?["Proposal "+proposal.revision,proposal.exclusions,
        proposal.deliveryBy?"Delivery by "+proposal.deliveryBy+" (UTC).":"Delivery within "+proposal.turnaroundHours+" hours after confirmed payment and approved input.",line]:[]),
      "Total "+currency+" $"+(amount/100).toFixed(2),
      ...(currency==="USD"?["Tax included USD $"+(gstCents/100).toFixed(2),"Payment by approved hosted checkout."]:
        [taxable?"GST included "+price(gstCents):"No GST charged.","","Bank: Westpac","Account name: "+bank.name,
          "BSB: "+bank.bsb,"Account: "+bank.accountNumber]),"Reference: "+reference,
    ].join("\n");
    db.prepare(`INSERT INTO service_orders(reference,leadId,replyId,experimentId,messageId,serviceId,
      priceCents,issuedAt,gstCents,scope,input,fingerprint,invoice,contractHash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(reference,lead.id,req.replyId,req.experimentId,match.messageId,service.id,amount,
        issuedAt,gstCents,service.scope,input,fingerprint,invoice,
        acceptedProposalHash(proposal?JSON.stringify(proposal):undefined));
    if(proposal){
      if(proposal.milestones && (edition || input!==proposal.milestones[0].input))throw Error("The accepted milestone input changed.");
      acceptedProposal(db,match.messageId,req.replyId,reference,proposal,issuedAt);
      createMilestones(db,reference,proposal);
    }
    return ticket(lookup(db,reference),true);
  }).immediate())).immediate());
}

export function serviceOrders():ServiceStatus[]{
  const rows=readSales(db=>{
    const columns=db.prepare<[],{name:string}>("PRAGMA table_info(service_orders)").all();
    if(!columns.length)return [];
    // Older fleets have no attempt history. Upgrade only on a buyer write.
    const attempts=columns.some(c=>c.name==="downloadAttempts")?"downloadAttempts":"0";
    const transmission=columns.some(c=>c.name==="transmittedAt")?"transmittedAt":"NULL";
    const generationJob=columns.some(c=>c.name==="generationJobId")?"generationJobId":"NULL";
    const orders=db.prepare<[],Order & {downloadAttempts:number;transmittedAt:number|null;ready:number;review:number;generationJobId:string|null}>(`SELECT reference,leadId,replyId,experimentId,serviceId,
      priceCents,issuedAt,gstCents,downloadedAt,${attempts} AS downloadAttempts,${transmission} AS transmittedAt,
      ${generationJob} AS generationJobId,review,output IS NOT NULL AS ready
      FROM service_orders ORDER BY issuedAt,reference`).all();
    return orders.map(order=>({...order,generation:serviceGenerationForOrder(db,order.reference)}));
  })??[];
  if(!rows.length)return [];
  const accepted=readFinanceDatabase(db=>new Set(db.prepare<[],{reference:string}>(
    "SELECT reference FROM growth_acceptances WHERE reference LIKE 'SV%'").all().map(row=>row.reference)));
  const proposals=acceptedProposals();
  const deliveryAcceptances=readSales(db=>db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_delivery_acceptances'").get()
    ?new Set(db.prepare<[],{reference:string}>("SELECT reference FROM service_delivery_acceptances").all().map(r=>r.reference)):new Set<string>());
  // A buyer's authenticated acceptance applies to the latest released
  // version. A correction supersedes acceptance of the original file.
  const buyerVersions=readSales(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='buyer_delivery_acceptance'").get())
      return {corrected:new Set<string>(),accepted:new Map<string,{version:number;at:number}>()};
    const corrected=new Set(db.prepare<[],{reference:string}>(
      "SELECT DISTINCT reference FROM buyer_corrections WHERE state='released'").all().map(r=>r.reference));
    const accepted=new Map(db.prepare<[],{reference:string;version:number;at:number}>(`
      SELECT a.reference,a.version,a.at FROM buyer_delivery_acceptance a
      LEFT JOIN buyer_corrections c ON c.reference=a.reference AND c.state='released'
        AND c.version=(SELECT MAX(version) FROM buyer_corrections WHERE reference=a.reference AND state='released')
      WHERE a.version=COALESCE(c.version,1) AND (a.version=1 OR c.transmittedAt IS NOT NULL)
    `).all().map(({reference,version,at})=>[reference,{version,at}] as const));
    return {corrected,accepted};
  });
  return rows.map(row=>{
    const proposal=proposals.get(row.reference);
    const currency=proposal?.currency??"AUD";
    if(proposal?.milestones){
      const stages=serviceMilestoneStatus(row.reference,currency);
      const paid=stages.length===proposal.milestones.length && stages.every(s=>s.paid);
      const reversed=stages.some(s=>s.reversed);
      const transmitted=stages.length===proposal.milestones.length && stages.every(s=>s.released);
      const recordedAcceptance=!!readSales(db=>db.prepare(
        "SELECT 1 FROM sqlite_master WHERE name='service_milestone_acceptances'").get() &&
        db.prepare("SELECT 1 FROM service_milestone_acceptances WHERE orderRef=?").get(row.reference));
      const accepted=transmitted && paid && recordedAcceptance;
      const transmittedAt=transmitted?Math.max(...(readSales(db=>milestoneRows(db,row.reference).map(s=>s.transmittedAt??0))??[])):null;
      return {...row,transmittedAt,milestones:stages,paid,reversed,accepted,buyerAcceptance:null,recordedAcceptance,ready:paid,review:!!row.review,currency,
        paymentState:paid?"settled":reversed?"reversed":"outstanding",productionState:"verified",
        deliveryState:transmitted?"transmitted":"pending",deliveryAcceptanceState:accepted?"accepted":"pending",
        saleState:accepted?"accepted":"pending"};
    }
    const checkout=customerCheckout(row.reference);
    const settlement=readFinancePayments(f=>orderSettlement({
      reference:row.reference,amountCents:row.priceCents,currency
    },f))??orderSettlement({reference:row.reference,amountCents:row.priceCents,currency},null);
    const paid=settlement.active, reversed=settlement.reversed;
    const transmitted=row.transmittedAt!==null && row.transmittedAt>=row.issuedAt && row.transmittedAt<=Date.now();
    const buyerAcceptance=transmitted?buyerVersions?.accepted.get(row.reference)??null:null;
    const recordedAcceptance=!!accepted?.has(row.reference) || !!deliveryAcceptances?.has(row.reference);
    const deliveredAccepted=transmitted && (!!buyerAcceptance ||
      (!buyerVersions?.corrected.has(row.reference) && recordedAcceptance));
    const sale=paid && deliveredAccepted;
    return {...row,paid,accepted:sale,buyerAcceptance,recordedAcceptance,reversed,ready:paid && !!row.ready,review:!!row.review,currency,
      paymentState:paid?"settled":reversed?"reversed":checkout?.state??"unpaid",
      productionState:row.review?"review":row.ready?"verified":"pending",
      deliveryState:reversed?"suspended":transmitted?"transmitted":paid && row.ready?"available":"pending",
      deliveryAcceptanceState:deliveredAccepted?"accepted":"pending",saleState:sale?"accepted":"pending"};
  });
}

function paymentAction(reference:string,approved:boolean,action:(order:RecordRow)=>void){
  if(approved!==true)throw Error("Confirm the exact bank statement.");
  const order=readSales(db=>lookup(db,reference));
  if(!order)throw Error("Unknown service order.");
  action(order);
  return serviceOrders().find(o=>o.reference===reference)!;
}
export function confirmServicePayment(req:{reference:string;statementId:string;amountAud:string;date:string;approved:boolean}){
  return paymentAction(req.reference,req.approved,row=>{
    if(["stripe","paypal","onlinepay"].includes(customerCheckout(row.reference)?.provider??""))throw Error("Match the hosted payment to existing bank evidence.");
    const payment=bankPayment(req.statementId,req.amountAud,req.date);
    const proposal=acceptedProposals().get(row.reference);
    if(proposal && proposal.currency!=="AUD")throw Error("USD orders require approved hosted settlement.");
    const localDate=new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(row.issuedAt);
    if(payment.amountCents!==row.priceCents || req.date<localDate)throw Error("Match the exact service invoice amount and date.");
    bindCustomerBank(req.reference);
    withFinanceDatabase((_,f)=>f.confirm({...payment,agent:chief,reference:req.reference}));
  });
}
export function reverseServicePayment(req:{reference:string;reason:string;approved:boolean}){
  return paymentAction(req.reference,req.approved,()=>withFinanceDatabase((_,f)=>f.reverse(req.reference,chief,req.reason)));
}

// Recheck exact bank evidence under the finance write lock at generation and
// every release. Completed files remain immutable across catalogue revisions.
export function paidResult<T>(reference:string,action:(db:Database.Database,row:RecordRow,financeDb:Database.Database)=>T){
  return withFinanceDatabase((fd,f)=>fd.transaction(()=>withSales(db=>db.transaction(()=>{
    const row=lookup(db,reference);
    const proposal=acceptedTerms(db,row);
    if(proposal?.milestones)throw Error("Select an agreed milestone.");
    const settlement=orderSettlement({reference,amountCents:row.priceCents,currency:proposal?.currency??"AUD"},f);
    if(!settlement.active)throw Error("Active service payment required.");
    return action(db,row,fd);
  }).immediate())).immediate());
}
// Use the exact accepted revision. Later catalogue or proposal edits cannot
// change the agreed input, price, scope or acceptance line.
function acceptedTerms(db:Database.Database,row:RecordRow):Proposal|undefined{
  const proposalTable=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='accepted_proposals'").get();
  const saved=proposalTable?db.prepare<[string],{messageId:string;revision:number;replyId:string;terms:string}>(
    "SELECT messageId,revision,replyId,terms FROM accepted_proposals WHERE reference=?").get(row.reference):undefined;
  if(typeof row.contractHash!=="string" || row.contractHash!==acceptedProposalHash(saved?.terms))
    throw Error("Accepted service contract changed or is unavailable.");
  if(!saved)return;
  const p=JSON.parse(saved.terms) as Proposal;
  if(saved.messageId!==row.messageId || saved.replyId!==row.replyId || p.messageId!==row.messageId ||
    p.revision!==saved.revision || p.leadId!==row.leadId || p.experimentId!==row.experimentId ||
    p.serviceId!==row.serviceId || p.priceCents!==row.priceCents || p.scope!==row.scope ||
    !row.invoice.split("\n").includes(p.acceptance))throw Error("Accepted service terms changed.");
  return p;
}
export function preflight(db:Database.Database,row:RecordRow,reviewRepair=false){
  if(!reviewRepair)assertServiceAvailable(db,row.serviceId);
  const p=acceptedTerms(db,row);
  if(!commercialEnabled() || !approvedServiceIds().includes(row.serviceId) ||
    digest(row.input)!==row.fingerprint)throw Error("Service permission or input requires review.");
  const service=services.find(s=>s.id===row.serviceId);
  if(!service || (!p && service.scope!==row.scope))throw Error("Changed scope.");
  validateServiceInput(row.serviceId,row.input);
  if(p)checkOrderCapacity(db,p,typeof row.transmittedAt==="number");
  const edition=quotedEdition(db,row.messageId);
  if(edition){
    const line=p?.acceptance??acceptanceLine(row.serviceId,row.priceCents,edition);
    if(edition.input!==row.input || !row.invoice.split("\n").includes(line))throw Error("Edition mismatch.");
    checkEditionOutput(row.serviceId,edition);
  }
  return edition;
}
// An owner can resume a reviewed obligation only after the original input,
// edition and current generator pass again. No replacement order is created.
export function resumeServiceOrder(reference:string,approved:boolean,evidence:string){
  if(approved!==true || typeof evidence!=="string" || !evidence.trim() || evidence.length>1000)
    throw Error("Confirm the service repair evidence.");
  const claim=paidResult(reference,db=>{
    const row=lookup(db,reference);
    if(!row.review)throw Error("This order does not require review.");
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_quarantines'").get() &&
      db.prepare("SELECT 1 FROM service_quarantines WHERE serviceId=? AND reference<>?").get(row.serviceId,reference))
      throw Error("Resolve the original service quarantine first.");
    return beginServiceGeneration(db,row,{retryVerified:true});
  });
  if(claim.status!=="claimed")throw Error("Service generation is already claimed.");
  try{
    const outcome=paidResult(reference,(db,row)=>{
      try{
        if(!row.review)throw Error("This order does not require review.");
        if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_quarantines'").get() &&
          db.prepare("SELECT 1 FROM service_quarantines WHERE serviceId=? AND reference<>?").get(row.serviceId,reference))
          throw Error("Resolve the original service quarantine first.");
        const edition=preflight(db,row,true);
        const output=fulfilService(row.serviceId,row.input);
        if(!verifyService(row.serviceId,row.input,output))throw Error("Verification failed.");
        if(edition)checkEditionOutput(row.serviceId,edition,output);
        const json=JSON.stringify(output),checksum=digest(json);
        if(row.output && (digest(row.output)!==row.checksum || row.output!==json))
          throw Error("Existing output requires separate review.");
        db.exec(`CREATE TABLE IF NOT EXISTS service_repairs(
          id INTEGER PRIMARY KEY,reference TEXT NOT NULL,evidence TEXT NOT NULL,at INTEGER NOT NULL,
          generationJobId TEXT,generationAttemptId TEXT)`);
        const repairColumns=db.prepare<[],{name:string}>("PRAGMA table_info(service_repairs)").all();
        if(!repairColumns.some(column=>column.name==="generationJobId"))db.exec("ALTER TABLE service_repairs ADD COLUMN generationJobId TEXT");
        if(!repairColumns.some(column=>column.name==="generationAttemptId"))db.exec("ALTER TABLE service_repairs ADD COLUMN generationAttemptId TEXT");
        db.prepare(`INSERT INTO service_repairs(reference,evidence,at,generationJobId,generationAttemptId)
          VALUES(?,?,?,?,?)`).run(reference,evidence.trim(),Date.now(),claim.jobId,claim.attemptId);
        if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_quarantines'").get())
          db.prepare("DELETE FROM service_quarantines WHERE serviceId=? AND reference=?").run(row.serviceId,reference);
        finishServiceGenerationClaim(db,claim,row.output?"verified":"held",row.output?row.checksum:null,null);
        db.prepare("UPDATE service_orders SET review=0 WHERE reference=?").run(reference);
        return {ok:true as const};
      }catch(error){
        const code=generationFailureCode(error);
        if(error instanceof Error && (error.message==="Edition changed. Review before proceeding." || error.message==="Verification failed."))
          quarantineService(db,row.serviceId,row.reference,error.message);
        finishServiceGenerationClaim(db,claim,"needs_review",null,code,undefined,safeGenerationFailureReason(error));
        db.prepare("UPDATE service_orders SET review=1 WHERE reference=?").run(reference);
        return {ok:false as const,message:error instanceof Error?error.message:"Service repair failed."};
      }
    });
    if(!outcome.ok)throw Error(outcome.message);
  }catch(error){
    holdServiceGenerationClaim(claim,"authorization_or_settlement_unavailable");
    throw error;
  }
}
export function verifiedOutput(db:Database.Database,row:RecordRow){
  const edition=preflight(db,row);
  if(!row.output || digest(row.output)!==row.checksum || row.review)throw Error("Verified service output unavailable.");
  if(row.generationJobId && !verifiedServiceGenerationArtifact(db,{reference:row.reference,jobId:row.generationJobId,
    version:1,correctionId:null,contractHash:row.contractHash,acceptedInputHash:row.fingerprint,artifactChecksum:row.checksum!}))
    throw Error("Service generation evidence changed.");
  const file=JSON.parse(row.output) as ReturnType<typeof fulfilService>;
  if(!verifyService(row.serviceId,row.input,file))throw Error("Output verification failed.");
  if(edition)checkEditionOutput(row.serviceId,edition,file);
  return file;
}
// The owner attests to separate post-delivery evidence. Neither the original
// quote reply nor a successful download alone constitutes customer acceptance.
export function acceptServiceDelivery(req:{reference:string;evidence:string;approved:boolean}){
  if(req.approved!==true || typeof req.evidence!=="string" || !req.evidence.trim() || req.evidence.length>1000)
    throw Error("Confirm the customer's acceptance of the delivered file.");
  paidResult(req.reference,(db,row,financeDb)=>{
    const now=Date.now();
    if(!("transmittedAt" in row) || typeof row.transmittedAt!=="number" || row.transmittedAt<row.issuedAt || row.transmittedAt>now ||
       row.review || !row.output || digest(row.output)!==row.checksum)
      throw Error("A verified buyer download is required.");
    verifiedOutput(db,row);
    const evidence=req.evidence.trim();
    const quote=db.prepare<[string],{text:string}>("SELECT text FROM sales_replies WHERE id=?").get(row.replyId);
    if(evidence===row.replyId || evidence===quote?.text.trim() || evidence==="I accept "+row.serviceId+" "+price(row.priceCents))
      throw Error("Record separate evidence for delivery acceptance.");
    const cashCost=serviceCosts().get(row.reference);
    const components=serviceCostComponents().get(row.reference);
    const ownerLabor=serviceLabor().get(row.reference);
    if(cashCost===undefined || !Number.isSafeInteger(cashCost) || cashCost<0 || !components ||
       !components.acquisitionRecorded || !components.feeRecorded || !ownerLabor)
      throw Error("Record delivery costs, acquisition and fees, and actual Owner time or explicit zero attestations before acceptance.");
    if(["stripe","paypal","onlinepay"].includes(customerCheckout(row.reference)?.provider??"")){
      // Stripe settlement is not a bank receipt. Keep delivery acceptance
      // separately until the attribution layer reconciles the payment.
      db.exec(`CREATE TABLE IF NOT EXISTS service_delivery_acceptances(
        reference TEXT PRIMARY KEY,evidence TEXT NOT NULL,acceptedAt INTEGER NOT NULL)`);
      const prior=db.prepare<[string],{evidence:string}>("SELECT evidence FROM service_delivery_acceptances WHERE reference=?").get(row.reference);
      if(prior && prior.evidence!==evidence)throw Error("Different delivery acceptance already recorded.");
      db.prepare("INSERT OR IGNORE INTO service_delivery_acceptances VALUES(?,?,?)").run(row.reference,evidence,now);
    }else {
      growthAccounting(financeDb).accept({
      reference:row.reference,customerId:demandStore(db).organization(row.leadId),
      kind:"product",period:null,evidence,deliveryCostCents:cashCost+components.acquisitionCents+components.feeCents+ownerLabor.costCents,acceptedAt:now,gstCents:row.gstCents
      },now);
    }
  });
}
export function fulfilServiceOrders(limit=20){
  if(!commercialEnabled() || !Number.isSafeInteger(limit) || limit<=0)return 0;
  const due=serviceOrders().filter(o=>!o.milestones&&o.paid&&!o.ready&&!o.review).slice(0,Math.min(limit,20));
  let count=0;
  for(const order of due){
    if(!commercialEnabled())break;
    if(hasBusinessPartition(order.reference))continue;
    let claim:ServiceGenerationClaim;
    try{
      claim=paidResult(order.reference,(db,row)=>{
        if(row.output!==null || row.review || hasBusinessPartition(row.reference))throw Error("Service order is no longer due for generation.");
        return beginServiceGeneration(db,row);
      });
    }catch{continue;}
    if(claim.status!=="claimed")continue;
    try{
      count+=paidResult(order.reference,(db,row)=>{
        if(row.output!==null || row.review || hasBusinessPartition(row.reference)){
          finishServiceGenerationClaim(db,claim,"held",null,"order_state_changed_before_generation");
          return 0;
        }
        try{
          const edition=preflight(db,row);
          const output=fulfilService(row.serviceId,row.input);
          if(!verifyService(row.serviceId,row.input,output))throw Error("Verification failed.");
          if(edition)checkEditionOutput(row.serviceId,edition,output);
          const json=JSON.stringify(output),checksum=digest(json);
          db.prepare("UPDATE service_orders SET output=?,checksum=? WHERE reference=? AND output IS NULL").run(json,checksum,row.reference);
          finishServiceGenerationClaim(db,claim,"verified",checksum,null);
          return 1;
        }catch(error){
          if(error instanceof Error && (error.message==="Edition changed. Review before proceeding." || error.message==="Verification failed."))
            quarantineService(db,row.serviceId,row.reference,error.message);
          db.prepare("UPDATE service_orders SET review=1 WHERE reference=?").run(row.reference);
        finishServiceGenerationClaim(db,claim,"needs_review",null,generationFailureCode(error),undefined,safeGenerationFailureReason(error));
          return 0;
        }
      });
    }catch{
      holdServiceGenerationClaim(claim,"authorization_or_settlement_unavailable");
    }
  }
  return count;
}
function release(token:string,buyer:boolean){
  if(typeof token!=="string" || !/^SV[0-9A-F]{14}\.[a-zA-Z0-9_-]{43}$/.test(token))throw Error("Invalid delivery token.");
  const reference=token.slice(0,16);
  const candidate=readSales(db=>lookup(db,reference));
  if(!candidate || (buyer && Date.now()>=candidate.issuedAt+90*86400000) || !timingSafeEqual(Buffer.from(ticket(candidate,false).token),Buffer.from(token)))
    throw Error("Invalid delivery token.");
  return paidResult(reference,(db,row)=>{
    if((buyer && Date.now()>=row.issuedAt+90*86400000) || ticket(row,false).token!==token)
      throw Error("Verified service output unavailable.");
    const file=verifiedOutput(db,row);
    if(buyer){
      if(!("downloadAttempts" in row))
        db.exec("ALTER TABLE service_orders ADD COLUMN downloadAttempts INTEGER NOT NULL DEFAULT 0");
      if(!("transmittedAt" in row))
        db.exec("ALTER TABLE service_orders ADD COLUMN transmittedAt INTEGER");
      db.prepare("UPDATE service_orders SET downloadAttempts=downloadAttempts+1 WHERE reference=?").run(reference);
    }
    return {file,checksum:row.checksum,reference};
  });
}

export function previewServiceOrder(token:string,ordinal?:number){
  if(ordinal!==undefined)return releaseMilestone(token,ordinal,false).file;
  return release(token,false).file;
}

export function downloadServiceOrder(token:string,ordinal?:number){
  if(ordinal!==undefined)return releaseMilestone(token,ordinal,true);
  const {file,checksum,reference}=release(token,true);
  // Only the transport can report a finished transmission. This does not
  // establish receipt by the buyer or acceptance of the work.
  function complete(){
    paidResult(reference,(db,row)=>{
      if(Date.now()>=row.issuedAt+90*86400000 || row.review || !row.output || digest(row.output)!==checksum || row.checksum!==checksum || ticket(row,false).token!==token)
        throw Error("Verified service output unavailable.");
      verifiedOutput(db,row);
      const now=Date.now();
      db.prepare("UPDATE service_orders SET downloadedAt=COALESCE(downloadedAt,?),transmittedAt=COALESCE(transmittedAt,?) WHERE reference=?").run(now,now,reference);
    });
  }
  return {file,complete};
}

// Verify the existing private invoice capability without releasing a file or
// creating a delivery key. Used by the local storefront checkout projection.
export function serviceOrderReferenceForToken(token:string):string|null {
  if (typeof token!=="string" || !/^SV[0-9A-F]{14}\.[a-zA-Z0-9_-]{43}$/.test(token)) return null;
  try {
    const reference=token.slice(0,16);
    const row=readSales(db=>lookup(db,reference));
    if (!row) return null;
    const expected=ticket(row,false).token;
    return timingSafeEqual(Buffer.from(token),Buffer.from(expected)) ? reference : null;
  } catch { return null; }
}

// Stage settlement is evaluated against the same provider and finance evidence
// used for a single invoice. A later payment cannot unlock an earlier stage.
export function serviceMilestoneStatus(orderRef:string,currency:"AUD"|"USD"):MilestoneStatus[]{
  const rows=readSales(db=>{
    const stages=milestoneRows(db,orderRef);
    for(const stage of stages)if(!milestoneBinding(db,stage.reference))throw Error("Invalid milestone binding.");
    return stages;
  })??[];
  const receipts=rows.length?readCustomerPaymentLedger().payments:[];
  let priorReleased=true;
  return rows.map(row=>{
    const s=JSON.parse(row.terms) as Milestone;
    const terms={reference:row.reference,amountCents:s.amountCents,currency};
    const settlement=readFinancePayments(f=>orderSettlement(terms,f))??orderSettlement(terms,null);
    const paid=settlement.active, reversed=settlement.reversed;
    const released=row.transmittedAt!==null;
    const eligible=paid && priorReleased;
    priorReleased=eligible && released && (!row.correction || !!row.correctedAt);
    const receipt=receipts.find(p=>p.reference===row.reference);
    const netCents=paid?s.amountCents:receipt?.state==="refunded" && receipt.currency===currency ? receipt.netCents:0;
    return {reference:row.reference,ordinal:row.ordinal,label:s.label,amountCents:s.amountCents,filename:s.filename,
      netCents,outstandingCents:s.amountCents-netCents,
      paid,reversed,released,eligible,correctionPending:!!row.correction && !row.correctedAt};
  });
}

export function confirmMilestonePayment(req:{reference:string;statementId:string;amountAud:string;date:string;approved:boolean}){
  if(req.approved!==true)throw Error("Confirm the exact bank statement.");
  const stage=readSales(db=>milestoneBinding(db,req.reference));
  if(!stage || stage.p.currency!=="AUD")throw Error("Choose an accepted AUD milestone.");
  const checkout=customerCheckout(req.reference);
  if(checkout && checkout.provider!=="bank")throw Error("Match the hosted payment to existing bank evidence.");
  const payment=bankPayment(req.statementId,req.amountAud,req.date);
  const day=new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(stage.row.orderRef
    ?readSales(db=>db.prepare<[string],{issuedAt:number}>("SELECT issuedAt FROM service_orders WHERE reference=?").get(stage.row.orderRef)!.issuedAt)!
    :Date.now());
  if(payment.amountCents!==stage.s.amountCents || req.date<day)throw Error("Match the exact milestone amount and date.");
  bindCustomerBank(req.reference);
  withFinanceDatabase((_,f)=>f.confirm({...payment,agent:chief,reference:req.reference}));
}
export function reverseMilestonePayment(reference:string,reason:string,approved:boolean){
  if(approved!==true || !readSales(db=>milestoneBinding(db,reference)))throw Error("Confirm the milestone reversal.");
  withFinanceDatabase((_,f)=>f.reverse(reference,chief,reason));
}
function authenticatedOrder(token:string){
  if(typeof token!=="string" || !/^SV[0-9A-F]{14}\.[a-zA-Z0-9_-]{43}$/.test(token))throw Error("Invalid delivery token.");
  const reference=token.slice(0,16);
  const candidate=readSales(db=>lookup(db,reference));
  if(!candidate || !timingSafeEqual(Buffer.from(ticket(candidate,false).token),Buffer.from(token)))throw Error("Invalid delivery token.");
  return candidate;
}
// Buyer projection excludes input, signatures and seller banking details.
export function buyerMilestoneStatus(token:string){
  const row=authenticatedOrder(token);
  const p=readSales(db=>acceptedTerms(db,row));
  if(!p?.milestones)throw Error("No agreed milestones.");
  const stages=serviceMilestoneStatus(row.reference,p.currency);
  return {currency:p.currency,totalCents:p.priceCents,outstandingCents:stages.reduce((n,s)=>n+s.outstandingCents,0),
    stages:stages.map(({reference:_,...s})=>s)};
}
// Keep the Finance lock until the stage's current payment and all earlier
// releases have been checked. The transport completion takes the same lock.
function paidMilestone<T>(token:string,ordinal:number,buyer:boolean,
  action:(db:Database.Database,row:RecordRow,p:Proposal,stage:MilestoneStatus)=>T):T{
  const candidate=authenticatedOrder(token);
  if(!Number.isSafeInteger(ordinal) || ordinal<0)throw Error("Choose an agreed milestone.");
  return withFinanceDatabase(fd=>fd.transaction(()=>withSales(db=>db.transaction(()=>{
    const row=lookup(db,candidate.reference);
    if(ticket(row,false).token!==token || (buyer && Date.now()>=row.issuedAt+90*86400000))
      throw Error("Invalid delivery token.");
    const p=acceptedTerms(db,row);
    if(!p?.milestones || !p.milestones[ordinal])throw Error("Choose an agreed milestone.");
    const stage=serviceMilestoneStatus(row.reference,p.currency)[ordinal];
    if(!stage?.eligible)throw Error("Active milestone payment and earlier releases required.");
    if(row.review || !commercialEnabled() || !approvedServiceIds().includes(row.serviceId))
      throw Error("Milestone requires review.");
    return action(db,row,p,stage);
  }).immediate())).immediate());
}
function releaseMilestone(token:string,ordinal:number,buyer:boolean){
  const file=paidMilestone(token,ordinal,buyer,(_db,row,p)=>checkedMilestone(row.serviceId,p.milestones![ordinal]));
  return {file,complete:()=>{
    if(!buyer)return;
    paidMilestone(token,ordinal,true,(db,row,p,stage)=>{
      checkedMilestone(row.serviceId,p.milestones![ordinal]);
      db.prepare("UPDATE service_milestones SET transmittedAt=COALESCE(transmittedAt,?) WHERE reference=?")
        .run(Date.now(),stage.reference);
    });
  }};
}
export function requestMilestoneCorrection(token:string,ordinal:number,evidence:string){
  const row=authenticatedOrder(token);
  const p=readSales(db=>acceptedTerms(db,row));
  if(!p?.milestones || !Number.isSafeInteger(ordinal) || typeof evidence!=="string" ||
    !evidence.trim() || evidence.length>1000)throw Error("Describe the agreed stage correction.");
  const stage=serviceMilestoneStatus(row.reference,p.currency)[ordinal];
  if(!stage?.eligible || !stage.released)throw Error("A released paid stage is required.");
  withSales(db=>db.transaction(()=>{
    const old=milestoneBinding(db,stage.reference);
    if(!old)throw Error("Unknown milestone.");
    if(old.row.correction===evidence.trim())return;
    if(old.row.correction && !old.row.correctedAt){
      if(old.row.correction!==evidence.trim())throw Error("A correction is already under review.");
      return;
    }
    db.prepare("UPDATE service_milestones SET correction=?,correctedAt=NULL WHERE reference=?").run(evidence.trim(),stage.reference);
  }).immediate());
}
export function acceptMilestoneDelivery(reference:string,evidence:string,approved:boolean){
  if(approved!==true || typeof evidence!=="string" || !evidence.trim() || evidence.length>1000)
    throw Error("Confirm the customer's acceptance of the delivered stages.");
  withFinanceDatabase(fd=>fd.transaction(()=>withSales(db=>db.transaction(()=>{
    const order=lookup(db,reference),p=acceptedTerms(db,order);
    if(!p?.milestones || !serviceMilestoneStatus(reference,p.currency).every(s=>s.paid && s.released && !s.correctionPending) ||
      serviceMilestoneStatus(reference,p.currency).length!==p.milestones.length)
      throw Error("All agreed stages must be paid and released.");
    const quote=db.prepare<[string],{text:string}>("SELECT text FROM sales_replies WHERE id=?").get(order.replyId);
    if(evidence.trim()===order.replyId || evidence.trim()===quote?.text.trim() || evidence.trim()===p.acceptance)
      throw Error("Record separate evidence for delivery acceptance.");
    db.exec("CREATE TABLE IF NOT EXISTS service_milestone_acceptances(orderRef TEXT PRIMARY KEY,evidence TEXT NOT NULL,acceptedAt INTEGER NOT NULL)");
    const prior=db.prepare<[string],{evidence:string}>("SELECT evidence FROM service_milestone_acceptances WHERE orderRef=?").get(reference);
    if(prior && prior.evidence!==evidence.trim())throw Error("Different delivery acceptance already recorded.");
    db.prepare("INSERT OR IGNORE INTO service_milestone_acceptances VALUES(?,?,?)").run(reference,evidence.trim(),Date.now());
  }).immediate())).immediate());
}

export function resolveMilestoneCorrection(reference:string,evidence:string,approved:boolean){
  if(approved!==true || typeof evidence!=="string" || !evidence.trim() || evidence.length>1000)
    throw Error("Confirm the correction evidence.");
  const stage=readSales(db=>milestoneBinding(db,reference));
  if(!stage || !stage.row.correction || stage.row.correctedAt)throw Error("No open correction.");
  const status=serviceMilestoneStatus(stage.row.orderRef,stage.p.currency)[stage.row.ordinal];
  if(!status?.eligible || !status.released)throw Error("Active stage settlement required.");
  checkedMilestone(stage.p.serviceId,stage.s);
  withSales(db=>db.transaction(()=>{
    const current=milestoneBinding(db,reference);
    if(!current || current.row.correction!==stage.row.correction || current.row.correctedAt)
      throw Error("Correction changed.");
    db.exec(`CREATE TABLE IF NOT EXISTS service_milestone_corrections(
      id INTEGER PRIMARY KEY,reference TEXT NOT NULL,request TEXT NOT NULL,evidence TEXT NOT NULL,at INTEGER NOT NULL)`);
    db.prepare("INSERT INTO service_milestone_corrections(reference,request,evidence,at) VALUES(?,?,?,?)")
      .run(reference,current.row.correction,evidence.trim(),Date.now());
    db.prepare("UPDATE service_milestones SET correctedAt=? WHERE reference=?").run(Date.now(),reference);
  }).immediate());
}
