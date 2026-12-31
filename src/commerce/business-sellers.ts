import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { readSales, salesEmail, withSales } from "../sales-store.js";
import { allServices } from "./service-catalog.js";
import { commercialMandate, operationStore } from "./commercial-mandate.js";

type Copy = { id:string; brand:string; template:string; experimentId:number|null; snapshot:string };
type DB = Database.Database;
const exists = (db:DB, table:string) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(table);
function schema(db:DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS business_inboxes(
    copyId TEXT PRIMARY KEY REFERENCES business_copies(id), account TEXT NOT NULL, boundAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS business_support(
      id TEXT PRIMARY KEY, copyId TEXT NOT NULL REFERENCES business_copies(id),
      reference TEXT NOT NULL, kind TEXT NOT NULL, evidence TEXT NOT NULL, at INTEGER NOT NULL,
      minutes INTEGER, costCents INTEGER, costEvidence TEXT, currency TEXT CHECK(currency IN ('AUD','USD')));`);
  const columns=db.prepare<[],{name:string}>("PRAGMA table_info(business_support)").all();
  if(!columns.some(column=>column.name==="minutes"))db.exec("ALTER TABLE business_support ADD COLUMN minutes INTEGER");
  if(!columns.some(column=>column.name==="costCents"))db.exec("ALTER TABLE business_support ADD COLUMN costCents INTEGER");
  if(!columns.some(column=>column.name==="costEvidence"))db.exec("ALTER TABLE business_support ADD COLUMN costEvidence TEXT");
  if(!columns.some(column=>column.name==="currency"))db.exec("ALTER TABLE business_support ADD COLUMN currency TEXT CHECK(currency IN ('AUD','USD'))");
}
function copy(db:DB,id:string) {
  if (!exists(db,"business_copies")) return;
  return db.prepare<[string],Copy>("SELECT id,brand,template,experimentId,snapshot FROM business_copies WHERE id=?").get(id);
}
function byTrial(db:DB,trial:number) {
  if (!exists(db,"business_copies")) return;
  return db.prepare<[number],Copy>("SELECT id,brand,template,experimentId,snapshot FROM business_copies WHERE experimentId=?").get(trial);
}
function inbox(db:DB,id:string) {
  if (!exists(db,"business_inboxes")) return null;
  return db.prepare<[string],{account:string}>("SELECT account FROM business_inboxes WHERE copyId=?").get(id)?.account??null;
}

// Called only after the Owner selects a connected mailbox, or approves an exact
// send from that mailbox. A subsequent send cannot silently change the binding.
export function bindBusinessInbox(db:DB,id:string,account:string) {
  const address=salesEmail(account);
  if (!copy(db,id)) throw Error("Unknown Business.");
  schema(db);
  const prior=inbox(db,id);
  if (prior && prior!==address) throw Error("Use the original Business inbox.");
  db.prepare("INSERT OR IGNORE INTO business_inboxes VALUES(?,?,?)").run(id,address,Date.now());
}
export function configureBusinessInbox(id:string,account:string,approved:boolean) {
  if (approved!==true) throw Error("Confirm the Business inbox.");
  return withSales(db=>db.transaction(()=>bindBusinessInbox(db,id,account)).immediate());
}
export function trialInbox(db:DB,trial:number) {
  const row=byTrial(db,trial);
  return row ? inbox(db,row.id) : null;
}
export function bindTrialSender(db:DB,trial:number,account:string) {
  const row=byTrial(db,trial);
  if (row) bindBusinessInbox(db,row.id,account);
}

// A branded enquiry must name an existing copy and arrive through its bound
// transport. A shared transport can carry several independently routed brands.
export function brandedInbound(db:DB,subject:string,account:string):string|null|undefined {
  const match=/^\s*\[([^\]]+)\]/.exec(subject);
  if (!match) return undefined;
  if (!exists(db,"business_copies")) return null;
  const key=match[1].normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ");
  const row=db.prepare<[string],{id:string}>("SELECT id FROM business_copies WHERE identity=?").get(key);
  return row && inbox(db,row.id)===account.toLowerCase() ? row.id : null;
}
export function attachBusinessInbound(db:DB,leadId:string,copyId:string) {
  db.prepare("INSERT INTO business_intake(leadId,copyId) VALUES(?,?)").run(leadId,copyId);
}

function project(db:DB,row:Copy) {
  const service=allServices.find(s=>s.id===row.template);
  const snapshot=JSON.parse(row.snapshot) as {scope?:string;price?:string};
  const seller={brand:row.brand,copyId:row.id,trial:row.experimentId,inbox:inbox(db,row.id),
    catalogue:service?[{id:service.id,name:service.name,scope:snapshot.scope??service.scope,price:snapshot.price??null,priceCents:service.priceCents}]:[],
    enquirySubject:service?"["+row.brand+"] "+service.name+" enquiry":null};
  const leads=exists(db,"demand_parallel_leads") && row.experimentId!==null
    ? "SELECT leadId FROM business_intake WHERE copyId=@copy UNION SELECT leadId FROM demand_parallel_leads WHERE experimentId=@trial"
    : "SELECT leadId FROM business_intake WHERE copyId=@copy";
  const support=exists(db,"sales_inbound") && exists(db,"business_intake")
    ?db.prepare<{copy:string;trial:number|null},{id:string;at:number;kind:string;subject:string|null;text:string;from:string}>(`
      WITH scoped AS (${leads})
      SELECT i.id,i.receivedAt at,'enquiry' kind,i.subject,i.text,i."from" FROM sales_inbound i JOIN scoped s ON s.leadId=i.leadId
      UNION ALL SELECT r.id,r.receivedAt,'reply',NULL,r.text,r."from" FROM sales_replies r JOIN scoped s ON s.leadId=r.leadId ORDER BY at,id`)
      .all({copy:row.id,trial:row.experimentId}):[];
  const orders= row.experimentId!==null && exists(db,"service_orders")
    ? db.prepare<[number],{reference:string;serviceId:string;priceCents:number;issuedAt:number}>(`
      SELECT reference,serviceId,priceCents,issuedAt FROM service_orders WHERE experimentId=? ORDER BY issuedAt,reference`)
      .all(row.experimentId):[];
  const contracts=exists(db,"accepted_proposals") && exists(db,"service_orders")
    ?new Map(db.prepare<[number|null],{reference:string;terms:string}>(`
      SELECT a.reference,a.terms FROM accepted_proposals a JOIN service_orders o ON o.reference=a.reference
      WHERE o.experimentId=?`).all(row.experimentId).map(p=>[p.reference,JSON.parse(p.terms)])):new Map<string,unknown>();
  const handoffs=orders.map(order=>{
    const terms=contracts.get(order.reference) as {currency?:string}|undefined;
    return {...order,currency:terms?.currency??"AUD",acceptedProposal:terms??null};
  });
  const notes=exists(db,"business_support")?db.prepare<[string],{id:string;reference:string;kind:string;evidence:string;at:number}>(
    "SELECT id,reference,kind,evidence,at FROM business_support WHERE copyId=? ORDER BY at,id").all(row.id):[];
  return {seller,support,orders:handoffs,notes};
}

// The Chief and local Owner have portfolio oversight. Other agents must be
// the actual Manager assigned to this exact Business. No caller-supplied
// Business ID can confer that role.
export function businessSellerView(copyId:string,actor:string) {
  const data=readSales(db=>{
    const row=copy(db,copyId);
    if (!row) throw Error("Unknown Business.");
    return {row,view:project(db,row)};
  });
  if (!data) throw Error("Unknown Business.");
  if (actor!=="owner" && actor!=="chief-of-staff") {
    const trial=data.row.experimentId;
    const allowed=trial!==null && operationStore(false,db=>exists(db,"ventures") &&
      !!db.prepare("SELECT 1 FROM ventures WHERE key=? AND managerId=?").get("demand:"+trial,actor));
    if (!allowed) throw Error("Business scope denied.");
  }
  return data.view;
}

// Record a support outcome only against an order from the same original
// Business. This records evidence and grants no send, refund or payment rights.
export function recordBusinessSupport(copyId:string,reference:string,kind:string,evidence:string,minutes:number,costCents:number,
  currency:string,costEvidence:string,requestId:string,approved:boolean) {
  if (approved!==true || !["feedback","correction","resolved"].includes(kind) ||
      typeof evidence!=="string" || !evidence.trim() || evidence.length>1200 ||
      !Number.isSafeInteger(minutes) || minutes<0 || minutes>24*60 ||
      !Number.isSafeInteger(costCents) || costCents<0 || costCents>100_000_000 ||
      (currency!=="AUD" && currency!=="USD") ||
      typeof costEvidence!=="string" || !costEvidence.trim() || costEvidence.length>500 ||
      typeof requestId!=="string" || !/^[a-zA-Z0-9._-]{1,100}$/.test(requestId)) throw Error("Confirm the support outcome.");
  return withSales(db=>db.transaction(()=>{
    const row=copy(db,copyId);
    const order=row && row.experimentId!==null && exists(db,"service_orders")
      ?db.prepare<[string,number],{reference:string}>("SELECT reference FROM service_orders WHERE reference=? AND experimentId=?").get(reference,row.experimentId)
      :undefined;
    let orderCurrency="AUD";
    if(order && exists(db,"accepted_proposals")){
      const terms=db.prepare<[string],{terms:string}>("SELECT terms FROM accepted_proposals WHERE reference=?").get(reference)?.terms;
      if(terms){try{orderCurrency=(JSON.parse(terms) as {currency?:string}).currency??"AUD";}catch{throw Error("Order currency evidence is unavailable.");}}
    }
    if (!row || !order || orderCurrency!==currency)
      throw Error("Order belongs to a different Business or is unavailable.");
    schema(db);
    const id=createHash("sha256").update(JSON.stringify([copyId,requestId])).digest("hex");
    db.prepare(`INSERT OR IGNORE INTO business_support(id,copyId,reference,kind,evidence,at,minutes,costCents,costEvidence,currency)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id,copyId,reference,kind,evidence.trim(),Date.now(),minutes,costCents,costEvidence.trim(),currency);
    const saved=db.prepare<[string],{reference:string;kind:string;evidence:string;minutes:number|null;costCents:number|null;costEvidence:string|null;currency:string|null}>("SELECT * FROM business_support WHERE id=?").get(id)!;
    if (saved.reference!==reference || saved.kind!==kind || saved.evidence!==evidence.trim() || saved.minutes!==minutes ||
        saved.costCents!==costCents || saved.costEvidence!==costEvidence.trim() || saved.currency!==currency) throw Error("Support record changed.");
    return id;
  }).immediate());
}

// The Owner dashboard receives only catalogue and record identifiers. Buyer
// messages and support evidence stay in the scoped Chief/Manager interface.
export function businessSellerSummary(businessId:string) {
  if (!commercialMandate()) return null;
  const key=operationStore(false,db=>exists(db,"ventures")
    ?db.prepare<[string],{key:string}>("SELECT key FROM ventures WHERE id=?").get(businessId)?.key:undefined);
  if (!key || !/^demand:[0-9]+$/.test(key)) return null;
  return readSales(db=>{
    const row=byTrial(db,Number(key.slice(7)));
    if (!row) return null;
    const view=project(db,row);
    return {seller:view.seller, support:view.support.map(({id,at,kind})=>({id,at,kind})), orders:view.orders,
      notes:view.notes.map(({id,reference,kind,at})=>({id,reference,kind,at}))};
  })??null;
}
