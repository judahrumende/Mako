import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {readSales,withSales} from "../sales-store.js";
import {readFinanceDatabase,readFinanceProjection} from "../manual-finance.js";
import {etsyApi} from "./etsy-api.js";
import {etsySession} from "./etsy-session.js";
import {marketplaceCampaigns} from "./etsy-publisher.js";
import {inspectEtsyPurchase,type EtsyPurchase} from "./marketplace-reconciliation.js";
import {recordVerifiedCustomerPayment,readCustomerPaymentLedger,type CustomerPaymentTerms,
  type VerifiedCustomerObservation} from "./customer-payment-ledger.js";
import {withFleetLock} from "../dispatch-lock.js";
import {fleetDirectory} from "../fleet-paths.js";
import {allServices} from "./service-catalog.js";
import {printableIds} from "./etsy-editions.js";

type DB=Database.Database;
type Binding={purchase:string;business:string;cohort:string;brand:string;serviceId:string;edition:number;
  source:string;pdf:string;shopId:number;userId:number;listingId:number;priceCents:number;sellerAbn:string;identity:string};
type Approval={reference:string;binding:string;receiptId:number;buyerId:number;paymentId:string;
  evidence:string;at:number;fingerprint:string};
type Snapshot={reference:string;revision:number;fingerprint:string;payload:string};
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const exists=(db:DB,t:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(t);
function schema(db:DB){
  db.exec(`CREATE TABLE IF NOT EXISTS marketplace_bindings(
    purchase TEXT PRIMARY KEY,shopId INTEGER NOT NULL,listingId INTEGER NOT NULL,binding TEXT NOT NULL,
    UNIQUE(shopId,listingId));
    CREATE TABLE IF NOT EXISTS marketplace_approvals(
      reference TEXT PRIMARY KEY,binding TEXT NOT NULL,receiptId INTEGER NOT NULL,buyerId INTEGER NOT NULL,
      paymentId TEXT NOT NULL,evidence TEXT NOT NULL,at INTEGER NOT NULL,fingerprint TEXT NOT NULL,
      UNIQUE(binding,receiptId));
    CREATE TABLE IF NOT EXISTS marketplace_snapshots(
      reference TEXT NOT NULL,revision INTEGER NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,
      providerVersion INTEGER NOT NULL,
      PRIMARY KEY(reference,revision));
    CREATE TABLE IF NOT EXISTS marketplace_checks(reference TEXT PRIMARY KEY,at INTEGER NOT NULL,state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS marketplace_payouts(
      payout TEXT PRIMARY KEY,statement TEXT UNIQUE NOT NULL,payload TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS marketplace_payout_holds(
      payout TEXT PRIMARY KEY,payload TEXT NOT NULL,at INTEGER NOT NULL);`);
}
function seller(){
  const s=readFinanceProjection((_db,f)=>f.businessIdentity());
  if(!s)throw Error("Confirm the seller identity.");
  return s;
}
export function marketplaceBindingPreview(purchase:string,business:string){
  const c=marketplaceCampaigns().find(c=>c.purchase===purchase);
  const s=seller();
  const b=readSales(db=>exists(db,"business_copies")?db.prepare<[string],{
    id:string;brand:string;template:string;experimentId:number|null}>(
      "SELECT id,brand,template,experimentId FROM business_copies WHERE id=?").get(business):undefined);
  if(!c || !b || b.experimentId===null || b.template!==c.serviceId ||
    !printableIds.includes(c.serviceId) || c.identity!==hash(s) ||
    ![c.listing.title,c.listing.description].some(text=>text.includes(b.brand)) ||
    allServices.find(x=>x.id===c.serviceId)?.priceCents!==c.listing.priceCents)
    throw Error("Select a published, reviewed edition belonging to this Business and seller.");
  const binding:Binding={purchase,business:b.id,cohort:String(b.experimentId),brand:b.brand,
    serviceId:c.serviceId,edition:c.edition,source:c.source,pdf:c.pdf,shopId:c.shopId,userId:c.userId,
    listingId:c.listingId,priceCents:c.listing.priceCents,sellerAbn:s.abn,identity:c.identity};
  return {binding,fingerprint:hash(binding)};
}
export function bindMarketplace(purchase:string,business:string,fingerprint:string,approved:boolean){
  if(approved!==true)throw Error("Owner review required.");
  const preview=marketplaceBindingPreview(purchase,business);
  if(preview.fingerprint!==fingerprint)throw Error("Marketplace review changed.");
  return withSales(db=>db.transaction(()=>{
    schema(db);
    const prior=db.prepare<[string],{binding:string}>("SELECT binding FROM marketplace_bindings WHERE purchase=?").get(purchase);
    if(prior){
      if(prior.binding!==JSON.stringify(preview.binding))throw Error("Listing already belongs to another Business.");
      return fingerprint;
    }
    db.prepare("INSERT INTO marketplace_bindings VALUES(?,?,?,?)")
      .run(purchase,preview.binding.shopId,preview.binding.listingId,JSON.stringify(preview.binding));
    return fingerprint;
  }).immediate());
}
function bindings():Binding[]{
  return readSales(db=>exists(db,"marketplace_bindings")?
    db.prepare<[],{binding:string}>("SELECT binding FROM marketplace_bindings ORDER BY purchase").all()
      .map(r=>JSON.parse(r.binding) as Binding):[])??[];
}
function approvedRows():Approval[]{
  return readSales(db=>exists(db,"marketplace_approvals")?
    db.prepare<[],Approval>("SELECT * FROM marketplace_approvals ORDER BY reference").all():[])??[];
}
function validBinding(b:Binding){
  try{return marketplaceBindingPreview(b.purchase,b.business).fingerprint===hash(b);}
  catch{return false;}
}
async function credentials(b:Binding,transport:typeof fetch){
  const c=etsySession();
  if(!c || c.shopId!==b.shopId || c.userId!==b.userId || c.expiresAt<=Date.now()+120000)
    throw Error("Reconnect the original Etsy seller.");
  await etsyApi(c,async(url,init)=>{
    if(init?.method && init.method!=="GET")throw Error("Read-only reconciliation.");
    return transport(url,init);
  }).verify();
  const listing=await transport("https://api.etsy.com/v3/application/listings/"+b.listingId,{
    method:"GET",redirect:"error",signal:AbortSignal.timeout(20000),
    headers:{"x-api-key":c.keystring+":"+c.sharedSecret,Authorization:"Bearer "+c.accessToken}});
  if(!listing.ok)throw Error("Listing unavailable.");
  const l=await listing.json() as Record<string,any>;
  const campaign=marketplaceCampaigns().find(x=>x.purchase===b.purchase);
  if(!campaign || l.listing_id!==b.listingId || l.shop_id!==b.shopId || l.user_id!==b.userId ||
    l.listing_type!=="download" || l.title!==campaign.listing.title || l.description!==campaign.listing.description ||
    l.price?.amount!==b.priceCents || l.price?.divisor!==100 || l.price?.currency_code!=="AUD")
    throw Error("Listing differs from the reviewed edition.");
  return c;
}
const reference=(b:Binding,receipt:number)=>"ET"+hash([b.shopId,receipt]).slice(0,24).toUpperCase();
export async function marketplacePurchasePreview(purchase:string,receiptId:number,transport:typeof fetch=fetch){
  const b=bindings().find(b=>b.purchase===purchase);
  if(!b || !validBinding(b) || !Number.isSafeInteger(receiptId) || receiptId<=0)
    throw Error("Review the original listing and Business.");
  const c=await credentials(b,transport);
  const result=await inspectEtsyPurchase(c,{listingId:b.listingId,priceCents:b.priceCents,receiptId},transport);
  return {binding:b,reference:reference(b,receiptId),receiptId,result};
}
// Owner confirms the actual independent buyer against the authenticated
// receipt. A different Etsy user ID alone is insufficient evidence.
export async function approveMarketplacePurchase(input:{purchase:string;receiptId:number;buyerId:number;
  evidence:string;approved:boolean},transport:typeof fetch=fetch){
  if(input.approved!==true || typeof input.evidence!=="string" || !input.evidence.trim() || input.evidence.length>200)
    throw Error("Confirm independent buyer evidence.");
  const p=await marketplacePurchasePreview(input.purchase,input.receiptId,transport);
  if(p.result.state!=="settled" || p.result.buyerId!==input.buyerId)
    throw Error("Confirm the exact settled receipt and independent buyer.");
  const approval:Approval={reference:p.reference,binding:hash(p.binding),receiptId:p.receiptId,buyerId:input.buyerId,
    paymentId:p.result.paymentId,evidence:input.evidence.trim(),at:Date.now(),
    fingerprint:hash([p.binding,p.receiptId,input.buyerId,p.result.paymentId,input.evidence.trim()])};
  withSales(db=>db.transaction(()=>{
    schema(db);
    const prior=db.prepare<[string],Approval>("SELECT * FROM marketplace_approvals WHERE reference=?").get(p.reference);
    if(prior){
      if(prior.fingerprint!==approval.fingerprint)throw Error("Conflicting receipt approval.");
      return;
    }
    db.prepare("INSERT INTO marketplace_approvals VALUES(@reference,@binding,@receiptId,@buyerId,@paymentId,@evidence,@at,@fingerprint)").run(approval);
  }).immediate());
  return syncMarketplace(transport,true,()=>true,p.reference);
}

function terms(b:Binding,a:Approval):CustomerPaymentTerms{
  return {reference:a.reference,business:b.business,cohort:b.cohort,sellerAbn:b.sellerAbn,
    currency:"AUD",amountCents:b.priceCents};
}
function snapshot(b:Binding,a:Approval,result:EtsyPurchase|null){
  return withSales(db=>db.transaction(()=>{
    schema(db);
    const previous=db.prepare<[string],Snapshot & {providerVersion:number}>(
      "SELECT * FROM marketplace_snapshots WHERE reference=? ORDER BY revision DESC LIMIT 1").get(a.reference);
    const history=db.prepare<[string],{version:number;refund:number}>(
      "SELECT COALESCE(MAX(providerVersion),0) version, COALESCE(MAX(json_extract(payload,'$.refundedCents')),0) refund FROM marketplace_snapshots WHERE reference=?").get(a.reference)!;
    const old=previous?JSON.parse(previous.payload) as VerifiedCustomerObservation:null;
    const confirmed=result && (result.state==="settled" || result.state==="refunded") ? result:null;
    const safe=confirmed && confirmed.paymentId===a.paymentId && confirmed.buyerId===a.buyerId &&
      confirmed.revision>=history.version && confirmed.refundedCents>=history.refund &&
      (!old || confirmed.paidAt===old.paidAt) ? confirmed:null;
    if(!safe && !old)return null;
    const t=terms(b,a);
    const detail={terms:t,source:{reference:t.reference,sellerAbn:t.sellerAbn,currency:t.currency,amountCents:t.amountCents},
      paymentId:a.paymentId,paidAt:safe?.paidAt??old!.paidAt,mode:"live" as const,independent:true,
      state:safe?.state??"unverified" as const,capturedCents:t.amountCents,
      refundedCents:safe?.refundedCents??old!.refundedCents,reversedCents:0,
      feeCents:safe?.feeCents??old?.feeCents??null};
    const fingerprint=hash([detail,safe?.revision??0]);
    if(previous?.fingerprint===fingerprint)return old;
    const revision=(previous?.revision??0)+1;
    const observation:VerifiedCustomerObservation={...detail,revision,eventId:hash([a.reference,revision])};
    db.prepare("INSERT INTO marketplace_snapshots VALUES(?,?,?,?,?)")
      .run(a.reference,revision,fingerprint,JSON.stringify(observation),safe?.revision??0);
    return observation;
  }).immediate());
}
// Poll only reviewed bindings, one receipt per scheduler pass. No token
// refresh, listing changes, messages, charges or deposits are performed here.
export async function syncMarketplace(transport:typeof fetch=fetch,force=false,active=()=>true,reference?:string){
  if(!active())return;
  const approved=approvedRows();
  if(!approved.length)return;
  return withFleetLock(fleetDirectory(),"etsy",async()=>{
    const checks=readSales(db=>exists(db,"marketplace_checks")?
      new Map(db.prepare<[],{reference:string;at:number}>("SELECT reference,at FROM marketplace_checks").all().map(r=>[r.reference,r.at])):new Map<string,number>())??new Map<string,number>();
    const a=approved.sort((a,b)=>(checks.get(a.reference)??0)-(checks.get(b.reference)??0))
      .find(a=>(!reference || a.reference===reference) && (force || Date.now()-(checks.get(a.reference)??0)>=15*60000));
    if(!a || !active())return;
    const b=bindings().find(b=>hash(b)===a.binding);
    if(!b)return;
    let result:EtsyPurchase|null=null;
    try{
      if(!validBinding(b))throw Error("Binding changed.");
      const c=await credentials(b,transport);
      if(!active())return;
      result=await inspectEtsyPurchase(c,{listingId:b.listingId,priceCents:b.priceCents,receiptId:a.receiptId},transport);
    }catch{/* Missing provider evidence suspends eligibility. */}
    if(!active())return;
    const observation=snapshot(b,a,result);
    if(observation)await recordVerifiedCustomerPayment({provider:"etsy",verify:async()=>observation},a.reference);
    withSales(db=>{
      schema(db);
      db.prepare("INSERT INTO marketplace_checks VALUES(?,?,?) ON CONFLICT(reference) DO UPDATE SET at=excluded.at,state=excluded.state")
        .run(a.reference,Date.now(),observation?.state??"unverified");
    });
    return {reference:a.reference,state:observation?.state??"unverified"};
  });
}
// A fresh matching settled observation is required for any local release.
// Etsy controls its own digital delivery; this grants no platform permission.
export function marketplaceDeliveryAllowed(reference:string,expected:{business:string;edition:number}){
  const a=approvedRows().find(a=>a.reference===reference);
  const b=a&&bindings().find(b=>hash(b)===a.binding);
  if(!a || !b || !validBinding(b) || b.business!==expected.business || b.edition!==expected.edition)return false;
  const check=readSales(db=>exists(db,"marketplace_checks")?
    db.prepare<[string],{at:number;state:string}>("SELECT at,state FROM marketplace_checks WHERE reference=?").get(reference):undefined);
  const payment=readCustomerPaymentLedger(Date.now(),reference).payments.find(p=>p.provider==="etsy" && p.business===b.business);
  return !!check && check.state==="settled" && Date.now()-check.at<=20*60000 &&
    payment?.state==="settled" && payment.netCents===b.priceCents;
}

type PayoutInput={payout:string;statement:string;bankAt:number;bankCents:number;otherFeesCents:number;
  references:string[];providerDocumentSha256:string;bankDocumentSha256:string;approved:boolean};
const identifier=(v:unknown):v is string=>typeof v==="string" && /^[A-Za-z0-9._-]{1,128}$/.test(v);
const amount=(v:unknown):v is number=>typeof v==="number" && Number.isSafeInteger(v) && v>=0;
function bankUsed(statement:string){
  return readFinanceDatabase(db=>{
    for(const table of ["bank_receipts","bank_card_adjustments"])
      if(exists(db,table) && db.prepare("SELECT 1 FROM "+table+" WHERE upper(statementId)=?").get(statement))return true;
    return false;
  })??false;
}
export function recordMarketplacePayoutHold(input:{payout:string;references:string[];
  providerDocumentSha256:string;approved:boolean}){
  if(!input || input.approved!==true || !identifier(input.payout) ||
    !/^[a-f0-9]{64}$/.test(input.providerDocumentSha256) ||
    !Array.isArray(input.references) || !input.references.length || input.references.length>100 ||
    !input.references.every(identifier) || new Set(input.references).size!==input.references.length)
    throw Error("Confirm the original held payout statement.");
  const references=[...input.references].sort();
  const known=new Set(approvedRows().map(a=>a.reference));
  if(references.some(r=>!known.has(r)))throw Error("Unknown marketplace receipt.");
  const payload=JSON.stringify({references,providerDocumentSha256:input.providerDocumentSha256});
  return withSales(db=>db.transaction(()=>{
    schema(db);
    if(db.prepare("SELECT 1 FROM marketplace_payouts WHERE payout=?").get(input.payout))
      throw Error("Payout already matched.");
    const prior=db.prepare<[string],{payload:string}>("SELECT payload FROM marketplace_payout_holds WHERE payout=?").get(input.payout);
    if(prior && prior.payload!==payload)throw Error("Conflicting held payout.");
    if(!prior)db.prepare("INSERT INTO marketplace_payout_holds VALUES(?,?,?)").run(input.payout,payload,Date.now());
    return {payout:input.payout,state:"held" as const};
  }).immediate());
}
// A payout can aggregate several receipts. The Owner reviews the original
// Etsy payout statement and the bank statement. This records a match only;
// it never creates a bank receipt or credits customer revenue a second time.
export function recordMarketplacePayout(input:PayoutInput){
  if(!input || input.approved!==true || !identifier(input.payout) || !identifier(input.statement) ||
    !amount(input.bankAt) || input.bankAt<=0 || input.bankAt>Date.now() ||
    !amount(input.bankCents) || input.bankCents===0 || !amount(input.otherFeesCents) ||
    !/^[a-f0-9]{64}$/.test(input.providerDocumentSha256) || !/^[a-f0-9]{64}$/.test(input.bankDocumentSha256) ||
    !Array.isArray(input.references) || !input.references.length || input.references.length>100 ||
    new Set(input.references).size!==input.references.length || !input.references.every(identifier))
    throw Error("Confirm the original payout and bank statement evidence.");
  const statement=input.statement.toUpperCase();
  if(bankUsed(statement))throw Error("Bank transaction already belongs to another receipt.");
  const references=[...input.references].sort();
  const ledger=readCustomerPaymentLedger().payments;
  const members=references.map(reference=>{
    const p=ledger.find(p=>p.reference===reference && p.provider==="etsy");
    const a=approvedRows().find(a=>a.reference===reference);
    const b=a&&bindings().find(b=>hash(b)===a.binding);
    if(!p || !b || !marketplaceDeliveryAllowed(reference,{business:b.business,edition:b.edition}) ||
      p.currency!=="AUD" || p.feeCents===null || p.paidAt>input.bankAt)
      throw Error("Every payout member requires fresh matching settled evidence and known fees.");
    return {reference,business:p.business,paymentId:p.paymentId,grossCents:p.amountCents,feeCents:p.feeCents,
      netCents:p.netCents-p.feeCents};
  });
  const total=members.reduce((n,m)=>n+m.netCents,0)-input.otherFeesCents;
  if(!Number.isSafeInteger(total) || total!==input.bankCents)throw Error("Payout and bank amounts do not reconcile.");
  const payload=JSON.stringify({payout:input.payout,statement,bankAt:input.bankAt,bankCents:input.bankCents,
    otherFeesCents:input.otherFeesCents,providerDocumentSha256:input.providerDocumentSha256,
    bankDocumentSha256:input.bankDocumentSha256,members});
  return withSales(db=>db.transaction(()=>{
    schema(db);
    const prior=db.prepare<[string],{payload:string}>("SELECT payload FROM marketplace_payouts WHERE payout=?").get(input.payout);
    if(prior){
      if(prior.payload!==payload)throw Error("Conflicting payout evidence.");
      return {payout:input.payout,state:"matched" as const};
    }
    const held=db.prepare<[string],{payload:string}>("SELECT payload FROM marketplace_payout_holds WHERE payout=?").get(input.payout);
    if(held && JSON.stringify(JSON.parse(held.payload).references)!==JSON.stringify(references))
      throw Error("Released payout members differ from the held statement.");
    if(db.prepare("SELECT 1 FROM marketplace_payouts WHERE statement=?").get(statement))
      throw Error("Bank transaction already matched.");
    for(const m of members)if(db.prepare(
      "SELECT 1 FROM marketplace_payouts, json_each(payload,'$.members') WHERE json_extract(json_each.value,'$.reference')=?").get(m.reference))
      throw Error("Receipt already belongs to another payout.");
    db.prepare("INSERT INTO marketplace_payouts VALUES(?,?,?,?)").run(input.payout,statement,payload,Date.now());
    return {payout:input.payout,state:"matched" as const};
  }).immediate());
}
export function marketplaceStatus(){
  const bs=bindings(), approvals=approvedRows();
  const checks=readSales(db=>exists(db,"marketplace_checks")?
    db.prepare<[],{reference:string;at:number;state:string}>("SELECT * FROM marketplace_checks").all():[])??[];
  const payouts=readSales(db=>exists(db,"marketplace_payouts")?
    db.prepare<[],{payout:string;payload:string}>("SELECT payout,payload FROM marketplace_payouts").all():[])??[];
  const holds=readSales(db=>exists(db,"marketplace_payout_holds")?
    db.prepare<[],{payout:string}>("SELECT payout FROM marketplace_payout_holds").all():[])??[];
  return {channel:"Etsy digital downloads",publicationEnabledByThisControl:false,
    eligibility:allServices.filter(s=>printableIds.includes(s.id)).map(s=>({serviceId:s.id,
      state:"seller review required",requirements:["original static artwork","seller and shop eligibility","approved listing and fees","manual Etsy review"]})),
    unavailable:allServices.filter(s=>!printableIds.includes(s.id)).map(s=>s.id),
    bindings:bs.map(b=>({purchase:b.purchase,business:b.business,edition:b.edition,listingId:b.listingId,
      state:validBinding(b)?"reviewed":"review required"})),
    purchases:approvals.map(a=>({reference:a.reference,receiptId:a.receiptId,
      state:checks.find(c=>c.reference===a.reference)?.state??"unverified",checkedAt:checks.find(c=>c.reference===a.reference)?.at??null})),
    payouts:[...holds.filter(h=>!payouts.some(p=>p.payout===h.payout)).map(h=>({payout:h.payout,state:"held"})),...payouts.map(p=>{
      const saved=JSON.parse(p.payload) as {statement:string;members:{reference:string;netCents:number}[]};
      let review=bankUsed(saved.statement);
      const payments=readCustomerPaymentLedger().payments;
      for(const m of saved.members){
        const current=payments.find(x=>x.reference===m.reference && x.provider==="etsy");
        if(!current || current.state!=="settled" || current.feeCents===null ||
          current.netCents-current.feeCents!==m.netCents)review=true;
      }
      return {payout:p.payout,state:review?"review required":"owner-attested bank match"};
    })]};
}
