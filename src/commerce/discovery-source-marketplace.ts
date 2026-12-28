import {captureRequestRestriction,buyingRequestRestrictionInStore} from "./buying-request-restrictions.js";
// Local, owner-authorised platform exports only. No platform login or response API.
import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {operationStore} from "./commercial-mandate.js";
import {finderAssignment} from "./customer-finder.js";
import {approvedServiceIds} from "./service-mandate.js";
import {assessDemand,demandExcerpt,platformSeller} from "./buying-request-demand.js";
import {publicSource} from "../sales-store.js";
import type {DiscoverySource} from "./discovery-scheduler.js";

const day=86400000;
type Row={seq:number;businessId:string;recordKey:string;source:string;identity:string;windowId:string;
  serviceId:string;observedAt:number;deadline:number;text:string;permission:string;response:string;
  listingType:string;status:string;disposition:string};
const hash=(s:string)=>createHash("sha256").update(s).digest("hex").slice(0,24);
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS marketplace_observations(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,businessId TEXT NOT NULL,recordKey TEXT NOT NULL,
    source TEXT NOT NULL,identity TEXT NOT NULL,windowId TEXT NOT NULL,serviceId TEXT NOT NULL,
    observedAt INTEGER NOT NULL,deadline INTEGER NOT NULL,text TEXT NOT NULL,permission TEXT NOT NULL,
    response TEXT NOT NULL,listingType TEXT NOT NULL,status TEXT NOT NULL,disposition TEXT NOT NULL,
    UNIQUE(businessId,recordKey,observedAt));
    CREATE INDEX IF NOT EXISTS marketplace_rejected_history ON marketplace_observations(businessId,observedAt DESC,seq) WHERE disposition='rejected';
    CREATE INDEX IF NOT EXISTS marketplace_latest ON marketplace_observations(businessId,recordKey,seq);`);
}
const exists=(db:Database.Database)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='marketplace_observations'").get();
function clean(v:unknown,max:number,label:string){
  if(typeof v!=="string" || !v.trim() || v.length>max || /[\x00-\x1f\x7f]/.test(v))throw Error("Invalid "+label+".");
  return v.trim();
}
function deadline(v:unknown){
  if(typeof v!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v))
    throw Error("Use an ISO UTC deadline.");
  const n=Date.parse(v);
  if(!Number.isFinite(n) || new Date(n).toISOString().slice(0,19)!==v.slice(0,19))throw Error("Invalid deadline.");
  return n;
}
// An owner must attest to an authorised read-only export and its retention
// permission. A platform account or public URL alone does not establish this.
export function importMarketplaceSnapshot(input:Record<string,unknown>,now=Date.now()){
  if(input.confirmed!==true || typeof input.businessId!=="string" || !finderAssignment(input.businessId))
    throw Error("Confirm the Business and authorised platform export.");
  if(input.platform!=="upwork" || input.response!=="platform-only")
    throw Error("Only authorised Upwork exports with platform-only responses are supported.");
  if(input.listingType!=="buyer-request" && input.listingType!=="seller-ad")throw Error("Choose a listing type.");
  if(input.status!=="open" && input.status!=="withdrawn")throw Error("Choose a listing status.");
  const businessId=input.businessId,serviceId=clean(input.serviceId,80,"service");
  if(!approvedServiceIds().includes(serviceId))throw Error("Choose an approved service.");
  const url=publicSource(input.url);
  const parsed=new URL(url);
  // Accept canonical job URLs only. Query strings may contain tracking or secrets.
  if(parsed.hostname!=="www.upwork.com" || !/^\/jobs\/~[a-zA-Z0-9]{8,80}$/.test(parsed.pathname) || parsed.search)
    throw Error("Use a canonical Upwork job URL.");
  const buyer=clean(input.buyerId,100,"platform buyer identifier");
  const windowId=clean(input.window,80,"buying window");
  const permission=clean(input.permission,300,"export authorisation and permitted use");
  const excerpt=clean(input.text,1000,"request excerpt");
  const text=demandExcerpt(excerpt);
  const observedAt=input.observedAt;
  if(!Number.isSafeInteger(observedAt) || Number(observedAt)<=0 || Number(observedAt)>now)
    throw Error("Provide a past observation time.");
  const due=deadline(input.deadline);
  const recordKey=hash(JSON.stringify(["upwork",url,windowId]));
  const source=url+"#marketplace="+recordKey,identity="upwork:"+hash(buyer);
  const listingType=input.listingType,status=input.status,response=input.response;
  const demand=assessDemand(text,serviceId,listingType);
  const disposition=status==="withdrawn"?"withdrawn":due<=now || Number(observedAt)<now-30*day?"expired":
    demand.decision==="verified"?"eligible":"rejected";
  const row={businessId,recordKey,source,identity,windowId,serviceId,observedAt:Number(observedAt),
    deadline:due,text,permission,response,listingType,status,disposition};
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const prior=db.prepare<[string,string],Row>(`SELECT * FROM marketplace_observations
        WHERE businessId=? AND recordKey=? ORDER BY seq DESC LIMIT 1`).get(businessId,recordKey);
      if(prior && (prior.identity!==identity || prior.serviceId!==serviceId))
        throw Error("A platform buying window cannot change buyer or service.");
      if(prior && prior.observedAt>=row.observedAt){
        if(prior.observedAt===row.observedAt && Object.entries(row).every(([k,v])=>k==="disposition" || prior[k as keyof Row]===v))
          return {disposition:"duplicate"};
        throw Error("A newer or conflicting observation already exists.");
      }
      if(listingType==="buyer-request" && !platformSeller.test(excerpt))captureRequestRestriction(db,{...row,text:excerpt});
      db.prepare(`INSERT INTO marketplace_observations
        (businessId,recordKey,source,identity,windowId,serviceId,observedAt,deadline,text,permission,response,listingType,status,disposition)
        VALUES(@businessId,@recordKey,@source,@identity,@windowId,@serviceId,@observedAt,@deadline,@text,@permission,@response,@listingType,@status,@disposition)`).run(row);
      return {disposition};
    }).immediate();
  });
}
export function marketplaceRows(businessId:string,after=0,limit=100,descending=false){
  return operationStore(false,db=>!exists(db)?[]:db.prepare<[string,number,number],Row>(
    `SELECT o.* FROM marketplace_observations o WHERE o.businessId=? AND o.seq>?
      AND NOT EXISTS(SELECT 1 FROM marketplace_observations n WHERE n.businessId=o.businessId
        AND n.recordKey=o.recordKey AND n.seq>o.seq) ORDER BY o.seq ${descending?"DESC":"ASC"} LIMIT ?`
  ).all(businessId,after,limit).map(r=>({...r,text:demandExcerpt(r.text),demand:assessDemand(r.text,r.serviceId,r.listingType)})));
}
export function marketplaceDisposition(businessId:string,source:string,now=Date.now()){
  if(!/#marketplace=[a-f0-9]{24}$/.test(source))return;
  return operationStore(false,db=>{
    if(!exists(db))return;
    const r=db.prepare<[string,string],Row>(`SELECT * FROM marketplace_observations
      WHERE businessId=? AND source=? ORDER BY seq DESC LIMIT 1`).get(businessId,source);
    if(!r)return;
    return {disposition:r.disposition==="eligible" && (r.deadline<=now || r.observedAt<now-30*day)?"expired":
      r.disposition==="eligible" && !approvedServiceIds().includes(r.serviceId)?"service no longer approved":r.disposition,
      permission:r.permission+" · "+r.response,deadline:r.deadline};
  });
}
export const marketplaceSource:DiscoverySource={
  localBulk:true,id:"authorised-marketplace-requests",kind:"marketplace",
  candidates:()=>operationStore(false,db=>!exists(db)?[]:db.prepare<[],{businessId:string}>(
    "SELECT DISTINCT businessId FROM marketplace_observations").all().map(r=>r.businessId)),
  inventoryBatch(businessIds){
    return operationStore(false,db=>{
      const result=new Map<string,NonNullable<ReturnType<DiscoverySource["inventory"]>>>();
      if(!businessIds.length || !exists(db) ||
        !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_finders'").get())return result;
      const rows=db.prepare<[string],{businessId:string;revision:number}>(`SELECT o.businessId,max(o.seq) revision
        FROM marketplace_observations o JOIN customer_finders f ON f.businessId=o.businessId
        WHERE o.businessId IN (SELECT value FROM json_each(?)) GROUP BY o.businessId`).all(JSON.stringify(businessIds));
      for(const r of rows)result.set(r.businessId,{
        key:JSON.stringify(["upwork-authorised-export",r.businessId,r.revision]),
        permission:"Owner-authorised Upwork read-only export, platform-only response",
        dailyPages:100,dailyCostCents:0,pageCostCents:0,intervalMs:1000});
      return result;
    });
  },
  inventory(businessId){
    const revision=operationStore(false,db=>!exists(db)?0:db.prepare<[string],{n:number}>(
      "SELECT coalesce(max(seq),0) n FROM marketplace_observations WHERE businessId=?").get(businessId)!.n);
    if(!revision || !finderAssignment(businessId))return;
    return {key:JSON.stringify(["upwork-authorised-export",businessId,revision]),permission:"Owner-authorised Upwork read-only export, platform-only response",
      dailyPages:100,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
  },
  remaining(businessId,cursor,now){
    const approved=new Set(approvedServiceIds());
    return operationStore(false,db=>!exists(db)?0:db.prepare<[string,number,number,number],{serviceId:string}>(`
      SELECT o.serviceId FROM marketplace_observations o WHERE o.businessId=? AND o.seq>?
        AND o.deadline>? AND o.observedAt>=? AND o.disposition='eligible'
        AND NOT EXISTS(SELECT 1 FROM marketplace_observations n WHERE n.businessId=o.businessId
          AND n.recordKey=o.recordKey AND n.seq>o.seq)`).all(businessId,Number(cursor??0),now,now-30*day)
          .filter(r=>approved.has(r.serviceId)).length);
  },
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    if(marketplaceSource.inventory(businessId,Date.now())?.key!==scope.key || (cursor!==null && !/^\d+$/.test(cursor)))
      throw Error("Marketplace permission changed.");
    const rows=marketplaceRows(businessId,Number(cursor??0),101),page=rows.slice(0,100);
    const approved=new Set(approvedServiceIds());
    return {nextCursor:rows.length>100?String(page[page.length-1].seq):null,costCents:0,
      prospects:operationStore(false,db=>page.filter(r=>r.disposition==="eligible" && r.demand.decision==="verified" && r.deadline>Date.now() && r.observedAt>=Date.now()-30*day && approved.has(r.serviceId))
        .map(r=>({identity:r.identity,intentKey:r.source,source:r.source,observedAt:r.observedAt,deadline:r.deadline,
          fit:"Explicit platform buyer request for "+r.serviceId,need:r.text,demand:r.demand,sourceKind:"request" as const,
          offerId:r.serviceId,fitEvidence:"supported" as const,contact:buyingRequestRestrictionInStore(db,r)?.contact??"unknown" as const,permission:r.permission+" · "+r.response})))};
  }
};
