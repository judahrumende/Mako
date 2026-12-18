import fs from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import { activeMandate, requireChiefDispatch } from "../operating-mandate.js";
import { withFinanceDatabase, readFinanceDatabase } from "../manual-finance.js";
import { paymentDueDate } from "../sales-agreement.js";
import { growthAccounting } from "../growth-accounting.js";
import { bankPayment } from "../order-operations.js";
import { products, productServices } from "./products/index.js";
import { currentServiceGeneratorVersion, supportsServiceGenerator, fulfilService, verifyService } from "./service-catalog.js";
import { renderBusinessPlan, type PlanSettings } from "./business-templates.js";

const hash = (s:string) => createHash("sha256").update(s).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const chief = "chief-of-staff";
const money = (c:number) => "AUD $" + (c/100).toFixed(2);
function insist(ok:unknown, message:string):asserts ok { if (!ok) throw Error(message); }
function plain(value:unknown, label:string, max=500) {
  insist(typeof value==="string" && value.trim().length>0 && value.length<=max &&
    !/[\p{Cc}\p{Cs}]/u.test(value), "Enter " + label + ".");
  return value.trim();
}
function dbUse<T>(fn:(db:Database.Database)=>T):T {
  const dir=fleetDirectory();
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const file=join(dir,"product-workflows.db");
  const fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);
  try { insist(fs.fstatSync(fd).isFile(),"Invalid product store."); fs.fchmodSync(fd,0o600); }
  finally { fs.closeSync(fd); }
  const db=new Database(file);
  try {
    db.pragma("foreign_keys=ON");
    db.exec(`CREATE TABLE IF NOT EXISTS copies(
      id TEXT PRIMARY KEY, template TEXT NOT NULL, brand TEXT UNIQUE NOT NULL,
      plan TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS enquiries(
      id TEXT PRIMARY KEY, copyId TEXT NOT NULL REFERENCES copies(id), tokenHash TEXT UNIQUE NOT NULL,
      buyer TEXT NOT NULL, email TEXT NOT NULL, input TEXT NOT NULL, created INTEGER NOT NULL,
      quote TEXT, quoteHash TEXT, quoteApproved INTEGER NOT NULL DEFAULT 0,
      accepted INTEGER, reference TEXT UNIQUE, invoice TEXT, output TEXT, outputHash TEXT,
      issued INTEGER, downloaded INTEGER, acceptance TEXT, cost INTEGER, costEvidence TEXT, reversed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, enquiry TEXT, action TEXT NOT NULL, at INTEGER NOT NULL); `);
    const columns=new Set(db.prepare<[],{name:string}>("PRAGMA table_info(enquiries)").all().map(r=>r.name));
    if(["outcomeAt","reversalReason","gstCents"].some(name=>!columns.has(name))) {
      db.transaction(()=>{
        const current=new Set(db.prepare<[],{name:string}>("PRAGMA table_info(enquiries)").all().map(r=>r.name));
        if(!current.has("outcomeAt")) db.exec("ALTER TABLE enquiries ADD COLUMN outcomeAt INTEGER");
        if(!current.has("reversalReason")) db.exec("ALTER TABLE enquiries ADD COLUMN reversalReason TEXT");
        if(current.has("gstCents"))return;
        db.exec("ALTER TABLE enquiries ADD COLUMN gstCents INTEGER");
        const update=db.prepare("UPDATE enquiries SET gstCents=? WHERE id=?");
        for(const r of db.prepare<[],{id:string;invoice:string}>("SELECT id,invoice FROM enquiries WHERE invoice IS NOT NULL").iterate()) {
          // Older invoices pin tax in their issued text. Preserve unknown treatment for review.
          const match=/^GST included: AUD \$([\d.]+)$/m.exec(r.invoice);
          const amount=match?Math.round(Number(match[1])*100):/^No GST charged\.$/m.test(r.invoice)?0:null;
          if(amount!==null && Number.isSafeInteger(amount) && amount>=0)update.run(amount,r.id);
        }
      }).immediate();
    }
    return fn(db);
  } finally { db.close(); }
}
type Copy={id:string;template:string;brand:string;plan:string;approved:number};
type Enquiry={id:string;copyId:string;tokenHash:string;buyer:string;email:string;input:string;created:number;
  quote:string|null;quoteHash:string|null;quoteApproved:number;accepted:number|null;reference:string|null;
  invoice:string|null;output:string|null;outputHash:string|null;issued:number|null;downloaded:number|null;
  acceptance:string|null;cost:number|null;costEvidence:string|null;reversed:number;
  outcomeAt:number|null;reversalReason:string|null;gstCents:number|null};
function event(db:Database.Database,id:string,action:string) {
  db.prepare("INSERT INTO events(enquiry,action,at) VALUES(?,?,?)").run(id,action,Date.now());
}
function copy(db:Database.Database,id:string) {
  const row=db.prepare<[string],Copy>("SELECT * FROM copies WHERE id=?").get(id);
  insist(row,"Unknown business copy."); return row;
}
function enquiry(db:Database.Database,id:string) {
  const row=db.prepare<[string],Enquiry>("SELECT * FROM enquiries WHERE id=?").get(id);
  insist(row,"Unknown enquiry."); return row;
}
// Existing orders use the immutable copy terms. Current catalogue terms are
// checked separately when publishing or admitting new work.
function pinnedOffer(row:Copy) {
  const s=productServices.find(p=>p.id===row.template);
  insist(s,"Unknown downloadable product.");
  const pinned=JSON.parse(row.plan).productTerms;
  insist(pinned && pinned.id===s.id && typeof pinned.scope==="string" && pinned.scope.length>0 &&
    typeof pinned.inputGuide==="string" && pinned.inputGuide.length>0 &&
    Number.isSafeInteger(pinned.priceCents) && pinned.priceCents>0 && supportsServiceGenerator(generatorVersion(row)),
    "Product terms or generator changed. Prepare a new copy for review.");
  return {...s,scope:pinned.scope as string,inputGuide:pinned.inputGuide as string,priceCents:pinned.priceCents as number};
}
function offer(row:Copy) {
  const pinned=pinnedOffer(row), s=productServices.find(p=>p.id===row.template)!;
  insist(pinned.scope===s.scope && pinned.inputGuide===s.inputGuide && pinned.priceCents===s.priceCents,
    "Product terms or generator changed. Prepare a new copy for review.");
  return s;
}
function generatorVersion(row:Copy):number {
  // Copies written before versioning used the original version 1 generator.
  const version=JSON.parse(row.plan).productTerms?.generatorVersion;
  return version===undefined ? 1 : version;
}
function authority() {
  insist(activeMandate(),"Confirm the operating mandate first.");
  requireChiefDispatch("customerReplies");
}
function available(row:Copy) {
  authority();
  insist(row.approved===1,"Approve this business and its price first.");
}
export function saveProductCopy(settings:PlanSettings) {
  authority();
  const base=renderBusinessPlan(settings);
  const service=productServices.find(s=>s.id===settings.template);
  const plan={...base,...(service?{productTerms:{id:service.id,scope:service.scope,inputGuide:service.inputGuide,priceCents:service.priceCents,generatorVersion:currentServiceGeneratorVersion}}:{})};
  const brand=plan.brand.normalize("NFKC").toLowerCase().replace(/\s+/g," ");
  return dbUse(db=>db.transaction(()=>{
    const prior=db.prepare<[string],Copy>("SELECT * FROM copies WHERE brand=?").get(brand);
    if(prior) {
      const saved=JSON.parse(prior.plan), comparable=JSON.parse(prior.plan);
      if(comparable.productTerms && comparable.productTerms.generatorVersion===undefined)
        comparable.productTerms.generatorVersion=1;
      insist(JSON.stringify(comparable)===JSON.stringify(plan),"Choose a unique brand. Saved plans are immutable.");
      return {...prior,plan:saved};
    }
    const id=randomUUID();
    db.prepare("INSERT INTO copies(id,template,brand,plan) VALUES(?,?,?,?)")
      .run(id,settings.template,brand,JSON.stringify(plan));
    event(db,id,"copy-saved");
    return {id,plan};
  }).immediate());
}
export function productWorkspace() {
  reconcileProductFinance();
  return dbUse(db=>({
    catalogue:productServices,
    copies:db.prepare<[],Copy>("SELECT * FROM copies ORDER BY rowid").all().map(r=>({...r,plan:JSON.parse(r.plan)})),
    enquiries:db.prepare<[],Enquiry>("SELECT * FROM enquiries ORDER BY created DESC").all()
      .map(({tokenHash,output,invoice,...r})=>({...r,hasOutput:!!output,hasInvoice:!!invoice}))
  }));
}
export function approveProductCopy(id:string,approved:boolean) {
  insist(typeof approved==="boolean","Confirm the business and price.");
  return dbUse(db=>db.transaction(()=>{
    const row=copy(db,id);
    if(approved) offer(row);
    db.prepare("UPDATE copies SET approved=? WHERE id=?").run(Number(approved),id);
    event(db,id,approved?"publication-approved":"publication-withdrawn");
    return {id,approved};
  }).immediate());
}
export function publicProducts(id?:string) {
  return dbUse(db=>{
    const rows=db.prepare<[],Copy>("SELECT * FROM copies WHERE approved=1 ORDER BY rowid").all();
    return rows.filter(r=>!id||r.id===id).flatMap(r=>{
      try {
        const s=offer(r), plan=JSON.parse(r.plan);
        return [{id:r.id,brand:plan.brand,name:s.name,scope:s.scope,inputGuide:s.inputGuide,priceCents:s.priceCents}];
      } catch { return []; } // A stale copy cannot publish or hide other listings.
    });
  });
}
// A buyer keeps the one-time token. Only its hash is stored. The public
// listener exposes scoped operations and never exposes the owner API.
export function submitProductEnquiry(input:Record<string,unknown>) {
  const buyer=plain(input.buyer,"buyer name",100), email=plain(input.email,"buyer email",254).toLowerCase();
  insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && input.permission===true,"Confirm the email and permission to use the supplied material.");
  insist(typeof input.input==="string","Provide the requested input.");
  return dbUse(db=>db.transaction(()=>{
    const row=copy(db,String(input.copyId)); available(row);
    const s=offer(row), version=generatorVersion(row), output=fulfilService(s.id,input.input as string,version);
    insist(verifyService(s.id,input.input as string,output,version),"The input could not be verified.");
    const id=randomUUID(), token=secret();
    db.prepare("INSERT INTO enquiries(id,copyId,tokenHash,buyer,email,input,created) VALUES(?,?,?,?,?,?,?)")
      .run(id,row.id,hash(token),buyer,email,input.input,Date.now());
    event(db,id,"buyer-enquiry");
    return {token};
  }).immediate());
}
export function chiefProductReview(before?:number) {
  authority();
  insist(before===undefined || (Number.isSafeInteger(before) && before>0),"Choose a valid enquiry cursor.");
  return dbUse(db=>db.prepare<[number,number],Enquiry & {cursor:number}>(
    "SELECT rowid AS cursor,* FROM enquiries WHERE rowid < ? ORDER BY rowid DESC LIMIT ?"
  ).all(before??Number.MAX_SAFE_INTEGER,50)
    .map(r=>({id:r.id,copyId:r.copyId,created:r.created,quoted:!!r.quoteApproved,accepted:!!r.accepted,
      invoiced:!!r.reference,delivered:!!r.downloaded,reversed:!!r.reversed,cursor:r.cursor})));
}
export function inspectProductEnquiry(id:string) {
  authority();
  return dbUse(db=>{
    const r=enquiry(db,id), c=copy(db,r.copyId), s=offer(c);
    const reviewHash=hash(JSON.stringify([r.id,r.copyId,r.input,s.scope,s.priceCents]));
    return {id:r.id,copyId:c.id,brand:JSON.parse(c.plan).brand,scope:s.scope,priceCents:s.priceCents,
      reviewHash,untrustedBuyerData:{name:r.buyer,email:r.email,input:r.input},
      approvedCopy:!!c.approved,accepted:!!r.accepted,reversed:!!r.reversed};
  });
}
export function draftProductQuote(id:string,dueDate:unknown) {
  authority();
  const due=paymentDueDate(dueDate);
  insist(due && due>=new Date().toISOString().slice(0,10),"Choose the payment due date for the buyer to accept.");
  return dbUse(db=>db.transaction(()=>{
    const row=enquiry(db,id), c=copy(db,row.copyId); available(c);
    insist(!row.accepted && !row.reversed,"This quote is already resolved.");
    const s=offer(c), plan=JSON.parse(c.plan);
    const quote=JSON.stringify({brand:plan.brand,product:s.name,scope:s.scope,priceCents:s.priceCents,
      inputHash:hash(row.input),dueDate:due,accept:"I accept " + s.id + " " + money(s.priceCents)});
    db.prepare("UPDATE enquiries SET quote=?,quoteHash=?,quoteApproved=0 WHERE id=?").run(quote,hash(quote),id);
    event(db,id,"quote-drafted");
    return JSON.parse(quote);
  }).immediate());
}
export function approveProductQuote(id:string,quoteHash:string,approved:boolean) {
  insist(approved===true,"Confirm the exact quote.");
  return dbUse(db=>db.transaction(()=>{
    const row=enquiry(db,id); available(copy(db,row.copyId));
    insist(row.quote && row.quoteHash===quoteHash && !row.accepted && !row.reversed,"Review the current quote.");
    db.prepare("UPDATE enquiries SET quoteApproved=1 WHERE id=?").run(id);
    event(db,id,"quote-approved"); return {approved:true};
  }).immediate());
}
export function quoteDigest(id:string) {
  return dbUse(db=>{const row=enquiry(db,id);return {quote:row.quote?JSON.parse(row.quote):null,hash:row.quoteHash};});
}
function buyerRow(db:Database.Database,token:unknown) {
  insist(typeof token==="string" && /^[A-Za-z0-9_-]{43}$/.test(token),"Record unavailable.");
  const row=db.prepare<[string],Enquiry>("SELECT * FROM enquiries WHERE tokenHash=?").get(hash(token));
  insist(row && !row.reversed,"Record unavailable.");
  return row;
}
export function buyerProductView(token:unknown) {
  insist(typeof token==="string" && /^[A-Za-z0-9_-]{43}$/.test(token),"Record unavailable.");
  const reference=dbUse(db=>{
    const row=db.prepare<[string],Enquiry>("SELECT * FROM enquiries WHERE tokenHash=?").get(hash(token));
    insist(row,"Record unavailable.");
    return row.reference;
  });
  if(reference) reconcileProductFinance(reference);
  return dbUse(db=>{
    insist(typeof token==="string" && /^[A-Za-z0-9_-]{43}$/.test(token),"Record unavailable.");
    const r=db.prepare<[string],Enquiry>("SELECT * FROM enquiries WHERE tokenHash=?").get(hash(token));
    insist(r,"Record unavailable.");
    if(r.reversed)return {reversed:true,ready:false,accepted:!!r.accepted,quote:null,hash:null,invoice:null,downloaded:!!r.downloaded};
    return {reversed:false,quote:r.quoteApproved&&r.quote?JSON.parse(r.quote):null,hash:r.quoteApproved?r.quoteHash:null,accepted:!!r.accepted,
      invoice:r.invoice,ready:!!r.output,downloaded:!!r.downloaded};
  });
}
export function acceptProductQuote(token:unknown,quoteHash:unknown,confirmed:unknown) {
  insist(confirmed===true,"Confirm the exact quote.");
  return dbUse(db=>db.transaction(()=>{
    const r=buyerRow(db,token); available(copy(db,r.copyId));
    insist(r.quoteApproved && r.quoteHash===quoteHash && r.quote,"Review the current quote.");
    if(!r.accepted) {
      db.prepare("UPDATE enquiries SET accepted=? WHERE id=?").run(Date.now(),r.id); event(db,r.id,"buyer-accepted");
    }
    return {accepted:true};
  }).immediate());
}
export function issueProductInvoice(id:string,approved:boolean) {
  insist(approved===true,"Confirm the accepted quote and invoice.");
  return withFinanceDatabase((fd,f)=>fd.transaction(()=>dbUse(db=>db.transaction(()=>{
    const r=enquiry(db,id), c=copy(db,r.copyId); available(c);
    insist(r.accepted && r.quoteApproved && r.quote && !r.reversed,"A buyer must accept the approved quote.");
    if(r.reference) return {reference:r.reference,invoice:r.invoice};
    const s=pinnedOffer(c), bank=f.bank(), identity=f.businessIdentity();
    insist(bank && identity,"Confirm seller identity and bank details in Finance.");
    const q=JSON.parse(r.quote);
    insist(q.dueDate && paymentDueDate(q.dueDate) && q.dueDate>=new Date().toISOString().slice(0,10),"The agreed payment due date has passed.");
    insist(q.inputHash===hash(r.input) && q.priceCents===s.priceCents && q.scope===s.scope,"The quoted terms changed.");
    const reference="PV"+randomBytes(7).toString("hex").toUpperCase();
    const gstCents=identity.gst==="registered-taxable"?Math.round(s.priceCents/11):0;
    const invoice=[identity.gst==="registered-taxable"?"Tax invoice":"Invoice",reference,identity.name,
      "ABN "+identity.abn,identity.contact,"Buyer "+r.email,q.brand,q.product,q.scope,
      "Issued "+new Date().toISOString().slice(0,10),"Payment due date: "+q.dueDate+" (UTC).","Total "+money(s.priceCents),identity.gst==="registered-taxable"?"GST included: "+money(gstCents):"No GST charged.",
      "Bank account "+bank.name,"BSB "+bank.bsb,"Account "+bank.accountNumber,"Reference "+reference].join("\n");
    db.prepare("UPDATE enquiries SET reference=?,invoice=?,issued=?,gstCents=? WHERE id=?").run(reference,invoice,Date.now(),gstCents,id);
    event(db,id,"invoice-issued");return {reference,invoice};
  }).immediate())).immediate());
}
function byRef(db:Database.Database,reference:string) {
  const r=db.prepare<[string],Enquiry>("SELECT * FROM enquiries WHERE reference=?").get(reference);
  insist(r,"Unknown invoice.");return r;
}
export function confirmProductPayment(reference:string,statementId:string,amountAud:string,date:string,approved:boolean) {
  insist(approved===true,"Confirm the exact bank statement.");
  const payment=bankPayment(statementId,amountAud,date);
  return withFinanceDatabase((fd,f)=>fd.transaction(()=>dbUse(db=>{
    const r=byRef(db,reference), s=pinnedOffer(copy(db,r.copyId));
    insist(!r.reversed && payment.amountCents===s.priceCents && payment.receivedAt<=Date.now(),"Match the exact invoice amount.");
    // A date is a local calendar day, so compare against the invoice's local day.
    const local=(n:number)=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(n);
    insist(r.issued && local(payment.receivedAt)>=local(r.issued),"The deposit predates the invoice.");
    f.confirm({...payment,reference,agent:chief}); event(db,r.id,"bank-confirmed"); return {paid:true};
  })).immediate());
}
export function reverseProductPayment(reference:string,reason:string,approved:boolean) {
  insist(approved===true,"Confirm the reversal.");
  reconcileProductFinance();
  return withFinanceDatabase((fd,f)=>fd.transaction(()=>dbUse(db=>db.transaction(()=>{
    const r=byRef(db,reference);
    if(r.reversed) return {reversed:true};
    f.reverse(reference,chief,reason);
    db.prepare("UPDATE enquiries SET reversed=1,reversalReason=? WHERE id=?").run(String(reason).trim(),r.id);
    event(db,r.id,"payment-reversed");return {reversed:true};
  }).immediate())).immediate());
}
function paid<T>(reference:string,fn:(db:Database.Database,r:Enquiry,c:Copy)=>T) {
  return withFinanceDatabase((fd,f)=>fd.transaction(()=>dbUse(db=>db.transaction(()=>{
    const r=byRef(db,reference), c=copy(db,r.copyId), s=pinnedOffer(c);
    insist(!r.reversed && f.exactPayment({reference,agent:chief,amountCents:s.priceCents,rail:"bank"}),
      "Active exact bank payment required.");
    return fn(db,r,c);
  }).immediate())).immediate());
}
export function fulfilProduct(reference:string) {
  authority();
  return paid(reference,(db,r,c)=>{
    const s=pinnedOffer(c);
    insist(r.accepted && r.quote && JSON.parse(r.quote).inputHash===hash(r.input) &&
      JSON.parse(r.quote).scope===s.scope,"The approved input or scope changed.");
    if(r.output) { insist(hash(r.output)===r.outputHash,"Output changed."); return {ready:true}; }
    const version=generatorVersion(c), output=fulfilService(s.id,r.input,version);
    insist(verifyService(s.id,r.input,output,version),"Output failed verification.");
    const json=JSON.stringify(output);
    db.prepare("UPDATE enquiries SET output=?,outputHash=? WHERE id=?").run(json,hash(json),r.id);
    event(db,r.id,"output-verified");return {ready:true};
  });
}
export function downloadProduct(token:unknown) {
  authority();
  const reference=dbUse(db=>buyerRow(db,token).reference);
  insist(reference,"Record unavailable.");
  return paid(reference,(db,r)=>{
    insist(!r.reversed && r.output && hash(r.output)===r.outputHash,"Record unavailable.");
    db.prepare("UPDATE enquiries SET downloaded=COALESCE(downloaded,?) WHERE id=?").run(Date.now(),r.id);
    event(db,r.id,"buyer-downloaded");
    const artifact=JSON.parse(r.output) as ReturnType<typeof fulfilService>;
    const c=copy(db,r.copyId), s=pinnedOffer(c);
    insist(verifyService(s.id,r.input,artifact,generatorVersion(c)),"Record unavailable.");
    return artifact;
  });
}
export function recordProductOutcome(reference:string,cost:number,costEvidence:string,acceptance:string,approved:boolean) {
  insist(approved===true && Number.isSafeInteger(cost) && cost>=0,"Confirm actual costs and buyer acceptance.");
  const ce=plain(costEvidence,"cost evidence",500), ae=plain(acceptance,"separate buyer acceptance evidence",1000);
  reconcileProductFinance();
  return withFinanceDatabase((fd,f)=>fd.transaction(()=>dbUse(db=>db.transaction(()=>{
    const r=byRef(db,reference), c=copy(db,r.copyId), s=pinnedOffer(c);
    insist(!r.reversed && r.downloaded && r.output && hash(r.output)===r.outputHash &&
      f.exactPayment({reference,agent:chief,amountCents:s.priceCents,rail:"bank"}),"Verify paid delivery first.");
    insist(ae!==r.quote && ae!==JSON.parse(r.quote!).accept,"Record separate buyer acceptance.");
    if(r.acceptance) { insist(r.acceptance===ae && r.cost===cost && r.costEvidence===ce,"Accepted evidence is immutable."); return {accepted:true}; }
    const outcomeAt=Date.now();
    growthAccounting(fd).accept(productAcceptance({reference,email:r.email,acceptance:ae,
      outcomeAt,cost,gstCents:r.gstCents}));
    db.prepare("UPDATE enquiries SET cost=?,costEvidence=?,acceptance=?,outcomeAt=? WHERE id=?").run(cost,ce,ae,outcomeAt,r.id);
    event(db,r.id,"buyer-acceptance-recorded");return {accepted:true,contributionBeforeTaxAndFees:s.priceCents-cost};
  }).immediate())).immediate());
}

function productAcceptance(r:{reference:string|null;email:string;acceptance:string|null;outcomeAt:number|null;
  cost:number|null;gstCents:number|null}) {
  insist(r.reference && r.acceptance && r.outcomeAt && r.cost!==null &&
    Number.isSafeInteger(r.gstCents) && r.gstCents!==null && r.gstCents>=0,
    "Incomplete product acceptance or invoice tax evidence.");
  return {reference:r.reference,customerId:hash(r.email),kind:"product" as const,period:null,
    evidence:r.acceptance,acceptedAt:r.outcomeAt,deliveryCostCents:r.cost,gstCents:r.gstCents};
}

// Product commits can precede the enclosing finance commit. Rebuild the finance
// evidence from the immutable product record before further effects or dispatch.
export function reconcileProductFinance(referenceScope?:string) {
  if(!fs.existsSync(join(fleetDirectory(),"product-workflows.db"))) return;
  // A bank statement may reverse a receipt independently of the product workflow.
  // Mirror the ledger before exposing status or replaying product-owned effects.
  let reversalCursor=0;
  for(;;){
    const refs=dbUse(db=>db.prepare<unknown[],{cursor:number;reference:string}>(
      "SELECT rowid AS cursor,reference FROM enquiries WHERE rowid>? AND reference IS NOT NULL"+
      (referenceScope===undefined?"":" AND reference=?")+" ORDER BY rowid LIMIT 200"
    ).all(...(referenceScope===undefined?[reversalCursor]:[reversalCursor,referenceScope])));
    if(!refs.length)break;
    const reversals=readFinanceDatabase(fd=>fd.prepare<string[],{reference:string;reason:string}>(
      `SELECT reference,reason FROM bank_reversals WHERE reference IN (${refs.map(()=>"?").join(",")})`
    ).all(...refs.map(r=>r.reference)))??[];
    if(reversals.length)dbUse(db=>db.transaction(()=>{
      const update=db.prepare("UPDATE enquiries SET reversed=1,reversalReason=? WHERE reference=? AND (reversed=0 OR reversalReason IS NOT ?)");
      for(const r of reversals)update.run(r.reason,r.reference,r.reason);
    }).immediate());
    reversalCursor=refs[refs.length-1].cursor;
  }
  type Evidence=Pick<Enquiry,"reference"|"email"|"acceptance"|"outcomeAt"|"downloaded"|"issued"|"cost"|"costEvidence"|"gstCents"|"reversed"|"reversalReason"> & {cursor:number};
  let cursor=0;
  for(;;){
  const rows=dbUse(db=>db.prepare<unknown[],Evidence>(
    `SELECT rowid AS cursor,reference,email,acceptance,outcomeAt,downloaded,issued,cost,costEvidence,gstCents,reversed,reversalReason
     FROM enquiries WHERE rowid>? AND reference IS NOT NULL AND (acceptance IS NOT NULL OR reversed=1)`+
     (referenceScope===undefined?"":" AND reference=?")+" ORDER BY rowid LIMIT 200"
  ).all(...(referenceScope===undefined?[cursor]:[cursor,referenceScope])));
  if(!rows.length)return;
  withFinanceDatabase((fd,f)=>fd.transaction(()=>{
    for(const r of rows){
      const reference=r.reference!;
      const reversed=fd.prepare("SELECT 1 FROM bank_reversals WHERE reference=?").get(reference);
      if(r.acceptance && !reversed){
        insist(r.costEvidence,"Incomplete product acceptance evidence.");
        growthAccounting(fd).accept(productAcceptance({...r,outcomeAt:r.outcomeAt??r.downloaded??r.issued}));
      } else if(r.acceptance && reversed){
        insist(r.costEvidence,"Incomplete product acceptance evidence.");
        growthAccounting(fd).accept(productAcceptance({...r,outcomeAt:r.outcomeAt??r.downloaded??r.issued}),Date.now(),true);
      }
      if(r.reversed && !reversed){
        insist(r.reversalReason,"Product reversal requires its original reason.");
        f.reverse(reference,chief,r.reversalReason);
      }
    }
  }).immediate());
  cursor=rows[rows.length-1].cursor;
  }
}

// Only an explicitly approved, accepted invoice with an active exact bank
// receipt can produce a file. An interrupted attempt is safe to replay.
export function fulfilDueProducts() {
  if(!fs.existsSync(join(fleetDirectory(),"product-workflows.db")))return 0;
  reconcileProductFinance();
  try{authority();}catch{return 0;}
  let count=0,cursor=0;
  for(;;){
    const refs=dbUse(db=>db.prepare<[number],{reference:string;cursor:number}>(
      "SELECT rowid AS cursor,reference FROM enquiries WHERE rowid>? AND reference IS NOT NULL AND output IS NULL AND reversed=0 ORDER BY rowid LIMIT 200"
    ).all(cursor));
    if(!refs.length)break;
    const paid=readFinanceDatabase(fd=>new Set(fd.prepare<unknown[],{reference:string}>(
      `SELECT reference FROM bank_receipts WHERE reference IN (${refs.map(()=>"?").join(",")})`
    ).all(...refs.map(r=>r.reference)).map(r=>r.reference)));
    for(const {reference} of refs){
      if(!paid?.has(reference))continue;
      try{fulfilProduct(reference);count++;}catch{/* Unsettled or unavailable orders remain pending. */}
    }
    cursor=refs[refs.length-1].cursor;
  }
  return count;
}

export function readProductCopy(id:string) {
  return dbUse(db=>{
    const row=copy(db,id);
    const counts=db.prepare<[string],{enquiries:number;accepted:number;delivered:number;reversed:number}>(
      "SELECT count(*) enquiries, count(accepted) accepted, count(downloaded) delivered, coalesce(sum(reversed),0) reversed FROM enquiries WHERE copyId=?"
    ).get(id);
    return {id:row.id,approved:!!row.approved,plan:JSON.parse(row.plan),counts};
  });
}
