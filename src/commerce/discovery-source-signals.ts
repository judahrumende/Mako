import {problemDemand,demandExcerpt} from "./buying-request-demand.js";
// Owner-attested public problem evidence. These observations never authorise contact.
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { operationStore } from "./commercial-mandate.js";
import { finderAssignment } from "./customer-finder.js";
import { approvedServiceIds, serviceMandate } from "./service-mandate.js";
import { matchService } from "./service-discovery.js";
import { publicSource } from "../sales-store.js";
import type { DiscoverySource } from "./discovery-scheduler.js";

const day=86400000;
type Signal={seq:number;businessId:string;signalKey:string;source:string;identity:string;
  organization:string;serviceId:string;observedAt:number;status:string;text:string;
  problemEvidence:string;permission:string;attribution:string;disposition:string};
const hash=(s:string)=>createHash("sha256").update(s).digest("hex").slice(0,24);
const exists=(db:Database.Database)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='public_signal_observations'").get();
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS public_signal_observations(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,businessId TEXT NOT NULL,signalKey TEXT NOT NULL,
    source TEXT NOT NULL,identity TEXT NOT NULL,organization TEXT NOT NULL,serviceId TEXT NOT NULL,
    observedAt INTEGER NOT NULL,status TEXT NOT NULL,text TEXT NOT NULL,problemEvidence TEXT NOT NULL,
    permission TEXT NOT NULL,attribution TEXT NOT NULL,disposition TEXT NOT NULL,
    UNIQUE(businessId,signalKey,observedAt));
    CREATE INDEX IF NOT EXISTS public_signal_latest ON public_signal_observations(businessId,signalKey,seq);
    CREATE INDEX IF NOT EXISTS public_signal_page ON public_signal_observations(businessId,seq);
    CREATE INDEX IF NOT EXISTS public_signal_source ON public_signal_observations(businessId,source,observedAt);`);
}
function clean(v:unknown,max:number){
  if(typeof v!=="string" || !v.trim() || v.length>max || /[\x00-\x1f\x7f]/.test(v))throw Error("Invalid public signal field.");
  return v.trim();
}
function url(v:unknown){
  const u=publicSource(v);
  if(u.length>390)throw Error("Public signal URL too long.");
  return u;
}
const host=(u:string)=>new URL(u).hostname.toLowerCase().replace(/^www\./,"");
export function publicSignalState(r:Pick<Signal,"status"|"observedAt"|"text"|"problemEvidence"|"organization"|"serviceId">,now:number,approved=approvedServiceIds()){
  if(r.status==="withdrawn")return "withdrawn";
  if(r.observedAt<now-30*day)return "expired";
  if(!approved.includes(r.serviceId))return "service no longer approved";
  // An explicit request belongs in the request source. A mention alone is
  // insufficient to establish an observed problem for this buyer.
  if(/\b(request for (?:quote|proposal)|rfq|rfp|looking for|seeking|please quote)\b/i.test(r.text) ||
    !r.text.includes(r.problemEvidence) || !r.problemEvidence.toLowerCase().includes(r.organization.toLowerCase()) ||
    !/\b(problem|problems|issue|issues|duplicate|duplicates|difficulty|difficulties|struggle|struggling|errors|failed|failure|backlog|manual)\b/i.test(r.problemEvidence) ||
    matchService(r.problemEvidence,[r.serviceId])!==r.serviceId)return "rejected";
  return "eligible";
}

// Import only buyer-owned public pages whose research use the Owner has checked.
// A different publisher or authenticated platform needs a separate evaluated adapter.
export function importSignalSnapshot(input:Record<string,unknown>,now=Date.now()){
  if(input.confirmed!==true || typeof input.businessId!=="string" || !finderAssignment(input.businessId))
    throw Error("Confirm the Business and permitted public signal use.");
  const businessId=input.businessId,approved=approvedServiceIds();
  const commonUrl=input.sourceUrl===undefined?undefined:url(input.sourceUrl);
  const permission=clean(input.permission,300),attribution=clean(input.attribution,200);
  if(!Array.isArray(input.records) || !input.records.length || input.records.length>500)throw Error("Import 1–500 signals.");
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const counts={accepted:0,rejected:0,expired:0,withdrawn:0,duplicates:0};
      for(const raw of input.records as unknown[]){
        if(!raw || typeof raw!=="object")throw Error("Invalid public signal.");
        const x=raw as Record<string,unknown>,id=clean(x.signalId,100),organization=clean(x.organization,150);
        const buyerUrl=url(x.buyerUrl);
        const sourceUrl=commonUrl??url(x.sourceUrl);
        if(commonUrl && x.sourceUrl!==undefined && url(x.sourceUrl)!==commonUrl)throw Error("Conflicting public source.");
        if(host(buyerUrl)!==host(sourceUrl))throw Error("Use the buyer's own public site.");
        const serviceId=clean(x.serviceId,80);
        if(!approved.includes(serviceId))throw Error("Choose an approved service.");
        if(!Number.isSafeInteger(x.observedAt) || Number(x.observedAt)<=0 || Number(x.observedAt)>now ||
          !["current","withdrawn"].includes(String(x.status)))throw Error("Provide a past observation time and status.");
        const signalKey=hash(JSON.stringify([sourceUrl,id]));
        const r={businessId,signalKey,source:sourceUrl+"#signal="+signalKey,identity:"domain:"+host(buyerUrl),
          organization,serviceId,observedAt:Number(x.observedAt),status:String(x.status),text:clean(x.text,1000),
          problemEvidence:clean(x.problemEvidence,500),permission,attribution};
        const prior=db.prepare<[string,string],Signal>("SELECT * FROM public_signal_observations WHERE businessId=? AND signalKey=? ORDER BY observedAt DESC LIMIT 1").get(businessId,signalKey);
        const existing=db.prepare<[string,string,number],Signal>("SELECT * FROM public_signal_observations WHERE businessId=? AND signalKey=? AND observedAt=?").get(businessId,signalKey,r.observedAt);
        if(existing){
          if(Object.entries(r).every(([k,v])=>existing[k as keyof Signal]===v)){counts.duplicates++;continue;}
          throw Error("Conflicting public signal observation.");
        }
        if(prior && (prior.observedAt>=r.observedAt || prior.identity!==r.identity || prior.serviceId!==r.serviceId))
          throw Error("A newer observation exists or the signal changed its buyer or service.");
        const state=publicSignalState(r,now,approved);
        db.prepare(`INSERT INTO public_signal_observations(businessId,signalKey,source,identity,organization,serviceId,
          observedAt,status,text,problemEvidence,permission,attribution,disposition)
          VALUES(@businessId,@signalKey,@source,@identity,@organization,@serviceId,@observedAt,@status,@text,
          @problemEvidence,@permission,@attribution,@disposition)`).run({...r,disposition:state});
        if(state==="eligible")counts.accepted++;
        else if(state==="rejected" || state==="expired" || state==="withdrawn")counts[state]++;
      }
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_jobs'").get())
        db.prepare("UPDATE discovery_jobs SET nextRun=? WHERE businessId=? AND sourceId='owner-public-signals' AND state='ready' AND requestId IS NULL").run(now,businessId);
      return counts;
    }).immediate();
  });
}
function rows(businessId:string,after:number,limit:number){
  return operationStore(false,db=>!exists(db)?[]:db.prepare<[string,number,number],Signal>(
    `SELECT o.* FROM public_signal_observations o WHERE o.businessId=? AND o.seq>?
      AND NOT EXISTS(SELECT 1 FROM public_signal_observations n WHERE n.businessId=o.businessId
        AND n.signalKey=o.signalKey AND n.observedAt>o.observedAt) ORDER BY o.seq LIMIT ?`).all(businessId,after,limit));
}
export function recentSignalRows(businessId:string){
  return operationStore(false,db=>!exists(db)?[]:db.prepare<[string],Signal>(
    `SELECT o.* FROM public_signal_observations o WHERE o.businessId=?
      AND NOT EXISTS(SELECT 1 FROM public_signal_observations n WHERE n.businessId=o.businessId
        AND n.signalKey=o.signalKey AND n.observedAt>o.observedAt) ORDER BY o.seq DESC LIMIT 20`)
    .all(businessId).map(r=>({...r,disposition:publicSignalState(r,Date.now())})));
}
export function signalDisposition(businessId:string,source:string,now=Date.now(),observedAt?:number){
  if(!/#signal=[a-f0-9]{24}$/.test(source))return;
  const r=operationStore(false,db=>!exists(db)?undefined:db.prepare<[string,string],Signal>(
    "SELECT * FROM public_signal_observations WHERE businessId=? AND source=? ORDER BY observedAt DESC LIMIT 1").get(businessId,source));
  if(!r)return;
  const state=publicSignalState(r,now);
  return {disposition:state==="eligible" && observedAt!==undefined && r.observedAt>observedAt?"superseded":state,
    permission:r.permission+" · "+r.attribution};
}
export const signalsSource:DiscoverySource={
  localBulk:true,id:"owner-public-signals",kind:"signals",
  // A new append invalidates in-flight pages, but only a change to the
  // approved catalogue requires re-evaluating previously processed rows.
  retainCursor:(oldKey,newKey)=>oldKey.includes(":") && oldKey.split(":")[0]===newKey.split(":")[0],
  candidates:()=>operationStore(false,db=>!exists(db)?[]:db.prepare<[],{businessId:string}>(
    "SELECT DISTINCT businessId FROM public_signal_observations").all().map(r=>r.businessId)),
  inventoryBatch(businessIds){
    return operationStore(false,db=>{
      const result=new Map<string,NonNullable<ReturnType<DiscoverySource["inventory"]>>>();
      if(!businessIds.length || !exists(db) ||
        !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_finders'").get())return result;
      const rows=db.prepare<[string],{businessId:string;revision:number}>(`SELECT o.businessId,max(o.seq) revision
        FROM public_signal_observations o JOIN customer_finders f ON f.businessId=o.businessId
        WHERE o.businessId IN (SELECT value FROM json_each(?)) GROUP BY o.businessId`).all(JSON.stringify(businessIds));
      const version=rows.length?serviceMandate().version:0;
      for(const r of rows)result.set(r.businessId,{
        key:version+":"+hash(JSON.stringify([r.businessId,r.revision])),
        permission:"Owner-authorised public problem snapshots for internal research",
        dailyPages:400,dailyCostCents:0,pageCostCents:0,intervalMs:1000});
      return result;
    });
  },
  inventory(businessId){
    if(!finderAssignment(businessId))return;
    const rev=operationStore(false,db=>!exists(db)?0:db.prepare<[string],{n:number}>(
      "SELECT coalesce(max(seq),0) n FROM public_signal_observations WHERE businessId=?").get(businessId)!.n);
    if(!rev)return;
    return {key:serviceMandate().version+":"+hash(JSON.stringify([businessId,rev])),
      permission:"Owner-authorised public problem snapshots for internal research",
      dailyPages:400,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
  },
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    if(signalsSource.inventory(businessId,Date.now())?.key!==scope.key || (cursor!==null && !/^\d+$/.test(cursor)))
      throw Error("Public signal permission changed.");
    const all=rows(businessId,Number(cursor??0),501),page=all.slice(0,500);
    const approved=approvedServiceIds();
    return {nextCursor:page.length?String(page[page.length-1].seq):cursor,exhausted:all.length<=500,costCents:0,
      prospects:page.filter(r=>publicSignalState(r,Date.now(),approved)==="eligible").map(r=>({
        identity:r.identity,source:r.source,intentKey:r.source,observedAt:r.observedAt,sourceKind:"signal" as const,
        offerId:r.serviceId,fitEvidence:"supported" as const,contact:"unknown" as const,
        fit:("Public problem linked to "+r.organization+" · "+demandExcerpt(r.problemEvidence)).slice(0,1000),
        need:demandExcerpt(r.text),demand:problemDemand(),permission:r.permission+" · "+r.attribution
      }))};
  }
};
