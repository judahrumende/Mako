// Owner-supplied public request snapshots. No network or contact action occurs here.
import { restrictedChannels, recommendationRequest, captureRequestRestriction, buyingRequestRestrictionInStore } from "./buying-request-restrictions.js";
import { createHash } from "node:crypto";
import { operationStore } from "./commercial-mandate.js";
import { publicSource } from "../sales-store.js";
import { assessDemand, demandExcerpt } from "./buying-request-demand.js";
import { approvedServiceIds } from "./service-mandate.js";
import { finderAssignment } from "./customer-finder.js";
import type Database from "better-sqlite3";

const day=86400000;
type RecordRow={seq:number;businessId:string;requestKey:string;source:string;identity:string;windowId:string;
  serviceId:string;observedAt:number;deadline:number;text:string;permission:string;disposition:string};
export type CurrentPublicRequestEvidence=Pick<RecordRow,"seq"|"businessId"|"requestKey"|"source"|"identity"|
  "serviceId"|"observedAt"|"deadline"|"disposition">;
const tableExists=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS public_request_observations(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,businessId TEXT NOT NULL,requestKey TEXT NOT NULL,
    source TEXT NOT NULL,identity TEXT NOT NULL,windowId TEXT NOT NULL,serviceId TEXT NOT NULL,observedAt INTEGER NOT NULL,
    deadline INTEGER NOT NULL,text TEXT NOT NULL,permission TEXT NOT NULL,disposition TEXT NOT NULL,
    UNIQUE(businessId,requestKey,observedAt));
    CREATE INDEX IF NOT EXISTS public_rejected_history ON public_request_observations(businessId,observedAt DESC,seq) WHERE disposition='rejected';
    CREATE INDEX IF NOT EXISTS public_request_url ON public_request_observations(substr(source,1,instr(source,'#')-1));
    CREATE INDEX IF NOT EXISTS public_request_source ON public_request_observations(businessId,source,seq);
    CREATE INDEX IF NOT EXISTS public_request_latest ON public_request_observations(businessId,requestKey,seq);`);
}
const hash=(s:string)=>createHash("sha256").update(s).digest("hex").slice(0,24);
function clean(value:unknown,max:number,label:string){
  if(typeof value!=="string" || !value.trim() || value.length>max || /[\x00-\x1f\x7f]/.test(value))
    throw Error("Provide a valid "+label+".");
  return value.trim();
}
function date(value:unknown){
  if(typeof value!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
    throw Error("Use an ISO UTC deadline.");
  const n=Date.parse(value);
  if(!Number.isFinite(n) || new Date(n).toISOString().slice(0,19)!==value.slice(0,19))throw Error("Invalid deadline.");
  return n;
}
function publicUrl(value:unknown){
  const url=publicSource(value);
  if(url.length>390)throw Error("Public URL is too long.");
  return url;
}
function classify(text:string,serviceId:string,observedAt:number,deadline:number,status:string,now:number){
  if(status==="withdrawn")return "withdrawn";
  if(deadline<=now || observedAt<now-30*day)return "expired";
  return assessDemand(text,serviceId).decision==="verified"?"eligible":"rejected";
}
export function importPublicRequest(input:Record<string,unknown>,now=Date.now()){
  if(input.confirmed!==true || typeof input.businessId!=="string" || !finderAssignment(input.businessId))
    throw Error("Confirm the Business and permitted public source.");
  const businessId=input.businessId;
  const serviceId=clean(input.serviceId,80,"service");
  if(!approvedServiceIds().includes(serviceId))throw Error("Choose an approved service.");
  const url=publicUrl(input.url);
  const org=new URL(publicUrl(input.organizationUrl)).hostname.toLowerCase().replace(/^www\./,"");
  const host=new URL(url).hostname.toLowerCase().replace(/^www\./,"");
  // The evaluated fallback uses the buyer's public site or the official
  // Australian procurement site. Third-party platform access needs its own adapter.
  if(host!==org && host!=="tenders.gov.au")throw Error("Use the buyer's public site or the official AusTender site.");
  const window=clean(input.window,80,"buying window identifier");
  const requestKey=hash(JSON.stringify([url,window]));
  const source=url+"#window="+requestKey;
  const identity="org:"+org;
  const permission=clean(input.permission,300,"permitted-use evidence");
  const excerpt=clean(input.text,1000,"public request excerpt");
  const text=demandExcerpt(excerpt);
  const deadline=date(input.deadline);
  const observedAt=input.observedAt;
  if(!Number.isSafeInteger(observedAt) || Number(observedAt)<=0 || Number(observedAt)>now)
    throw Error("Provide a past observation time.");
  if(input.status!=="open" && input.status!=="withdrawn")throw Error("Choose open or withdrawn.");
  const disposition=classify(text,serviceId,Number(observedAt),deadline,input.status,now);
  return operationStore(true,db=>{
    schema(db);
    const result=db.transaction(()=>{
      const prior=db.prepare<[string,string],RecordRow>(`SELECT * FROM public_request_observations
        WHERE businessId=? AND requestKey=? ORDER BY seq DESC LIMIT 1`).get(businessId,requestKey);
      if(prior && (prior.identity!==identity || prior.serviceId!==serviceId))
        throw Error("A buying window cannot change its buyer or service.");
      const observation={businessId,identity,source,windowId:window,serviceId,observedAt:Number(observedAt),text:excerpt};
      if(prior && prior.observedAt>=Number(observedAt)){
        if(prior.observedAt===observedAt && prior.text===text && prior.permission===permission &&
          prior.deadline===deadline && prior.disposition===disposition)return {disposition:"duplicate"};
        // Commit only the protective hold. The stale body must not replace
        // the current observation, even when the caller receives a conflict.
        captureRequestRestriction(db,observation,true);
        return null;
      }
      captureRequestRestriction(db,observation);
      db.prepare(`INSERT INTO public_request_observations
        (businessId,requestKey,source,identity,windowId,serviceId,observedAt,deadline,text,permission,disposition)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(businessId,requestKey,source,identity,window,serviceId,observedAt,deadline,text,permission,disposition);
      // Wake an idle free source after new evidence. Never replace an active lease.
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_jobs'").get())
        db.prepare("UPDATE discovery_jobs SET nextRun=? WHERE businessId=? AND sourceId='public-buying-requests' AND state='ready' AND requestId IS NULL")
          .run(now,businessId);
      return {disposition};
    }).immediate();
    if(!result)throw Error("A newer or conflicting observation already exists.");
    return result;
  });
}
export function publicRequestRows(businessId:string,after=0,limit=100){
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='public_request_observations'").get())return [];
    return db.prepare<[string,number,number],RecordRow>(`SELECT o.* FROM public_request_observations o
      WHERE o.businessId=? AND o.seq>? AND NOT EXISTS(SELECT 1 FROM public_request_observations n
        WHERE n.businessId=o.businessId AND n.requestKey=o.requestKey AND n.seq>o.seq)
      ORDER BY o.seq LIMIT ?`).all(businessId,after,limit);
  });
}

// This read stays inside the caller's operation-store snapshot so a shadow
// decision can bind to the exact current Buying request revision it observed.
export function currentPublicRequestEvidenceIn(db:Database.Database,businessId?:string):CurrentPublicRequestEvidence[]{
  if(!tableExists(db,"public_request_observations"))return [];
  const select=`SELECT o.seq,o.businessId,o.requestKey,o.source,
      o.identity,o.serviceId,o.observedAt,o.deadline,o.disposition
    FROM public_request_observations o WHERE 1=1
      AND NOT EXISTS(SELECT 1 FROM public_request_observations n
        WHERE n.businessId=o.businessId AND n.requestKey=o.requestKey AND n.seq>o.seq)
    ORDER BY o.seq`;
  if(businessId===undefined)return db.prepare<[],CurrentPublicRequestEvidence>(select).all();
  return db.prepare<[string],CurrentPublicRequestEvidence>(select.replace("WHERE 1=1", "WHERE o.businessId=?")).all(businessId);
}
export function recentPublicRequests(businessId:string){
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='public_request_observations'").get())return [];
    return db.prepare<[string],RecordRow>(`SELECT o.* FROM public_request_observations o
      WHERE o.businessId=? AND NOT EXISTS(SELECT 1 FROM public_request_observations n
        WHERE n.businessId=o.businessId AND n.requestKey=o.requestKey AND n.seq>o.seq)
      ORDER BY o.seq DESC LIMIT 20`).all(businessId).map(r=>({...r,
        text:demandExcerpt(r.text),demand:assessDemand(r.text,r.serviceId),
        recommendation:recommendationRequest(r.text),channelRestrictions:restrictedChannels(db,r),restriction:buyingRequestRestrictionInStore(db,r)}));
  });
}
export function publicRequestCurrent(row:RecordRow,now=Date.now()){
  return row.disposition==="eligible" && row.deadline>now && row.observedAt>=now-30*day;
}
export function requestDisposition(businessId:string,source:string,now=Date.now()){
  if(!/#window=[a-f0-9]{24}$/.test(source))return;
  const row=operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='public_request_observations'").get())return;
    return db.prepare<[string,string],RecordRow>(`SELECT * FROM public_request_observations
      WHERE businessId=? AND source=? ORDER BY seq DESC LIMIT 1`).get(businessId,source);
  });
  if(!row)return;
  const disposition=row.disposition==="eligible" && (row.deadline<=now || row.observedAt<now-30*day)
    ?"expired":row.disposition;
  const restriction=operationStore(false,db=>buyingRequestRestrictionInStore(db,row));
  return {...(restriction?{contact:restriction.contact}:{}),disposition:disposition==="eligible" && !approvedServiceIds().includes(row.serviceId)?"service no longer approved":disposition,deadline:row.deadline,permission:row.permission};
}
