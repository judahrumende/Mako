import {captureRequestRestriction,buyingRequestRestrictionInStore} from "./buying-request-restrictions.js";
// Owner-authorised tender notice snapshots. No provider credentials or response authority.
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { operationStore } from "./commercial-mandate.js";
import { finderAssignment } from "./customer-finder.js";
import { approvedServiceIds, serviceMandate } from "./service-mandate.js";
import { matchService } from "./service-discovery.js";
import { publicSource } from "../sales-store.js";
import type { DiscoverySource } from "./discovery-scheduler.js";

const day=86400000;
type Notice={seq:number;businessId:string;noticeKey:string;source:string;identity:string;issuer:string;
  issuerUrl:string;serviceId:string;observedAt:number;deadline:number;revision:number;status:string;
  eligibility:string;eligibilityEvidence:string;text:string;permission:string;attribution:string;disposition:string};
const hash=(s:string)=>createHash("sha256").update(s).digest("hex").slice(0,24);
const exists=(db:Database.Database)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='tender_observations'").get();
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS tender_observations(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,businessId TEXT NOT NULL,noticeKey TEXT NOT NULL,
    source TEXT NOT NULL,identity TEXT NOT NULL,issuer TEXT NOT NULL,issuerUrl TEXT NOT NULL,
    serviceId TEXT NOT NULL,observedAt INTEGER NOT NULL,deadline INTEGER NOT NULL,revision INTEGER NOT NULL,
    status TEXT NOT NULL,eligibility TEXT NOT NULL,eligibilityEvidence TEXT NOT NULL,text TEXT NOT NULL,
    permission TEXT NOT NULL,attribution TEXT NOT NULL,disposition TEXT NOT NULL,
    UNIQUE(businessId,noticeKey,revision));
    CREATE INDEX IF NOT EXISTS tender_latest ON tender_observations(businessId,noticeKey,revision);`);
}
function clean(v:unknown,max:number){
  if(typeof v!=="string" || !v.trim() || v.length>max || /[\x00-\x1f\x7f]/.test(v))throw Error("Invalid tender field.");
  return v.trim();
}
function url(v:unknown){
  const u=publicSource(v);
  if(u.length>390)throw Error("Tender URL too long.");
  return u;
}
const host=(u:string)=>new URL(u).hostname.toLowerCase().replace(/^www\./,"");
function disposition(r:Pick<Notice,"status"|"deadline"|"observedAt"|"eligibility"|"text"|"serviceId">,now:number){
  if(r.status==="withdrawn")return "withdrawn";
  if(r.status==="closed" || r.deadline<=now || r.observedAt<now-30*day)return "expired";
  if(r.eligibility!=="eligible" || !approvedServiceIds().includes(r.serviceId) ||
    matchService(r.text,[r.serviceId])!==r.serviceId)return "rejected";
  return "eligible";
}

// Revision zero establishes the notice. Later revisions inherit omitted fields
// from the last recorded revision, including when the closing time changes.
export function importTenderSnapshot(input:Record<string,unknown>,now=Date.now()){
  if(input.confirmed!==true || typeof input.businessId!=="string" || !finderAssignment(input.businessId))
    throw Error("Confirm the Business and permitted tender use.");
  const businessId=input.businessId,sourceUrl=url(input.sourceUrl);
  // AusTender contract releases are historical awards, not open notices.
  if(host(sourceUrl)==="tenders.gov.au" && !/^\/Atm\/Show\/[^/]+/i.test(new URL(sourceUrl).pathname))
    throw Error("Use the official Approach to Market notice URL, not a contract release or feed.");
  const permission=clean(input.permission,300),attribution=clean(input.attribution,200);
  if(!Array.isArray(input.records) || !input.records.length || input.records.length>100)throw Error("Import 1–100 notices.");
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const counts={accepted:0,rejected:0,expired:0,withdrawn:0,duplicates:0};
      for(const raw of input.records as unknown[]){
        if(!raw || typeof raw!=="object")throw Error("Invalid notice.");
        const x=raw as Record<string,unknown>,noticeId=clean(x.noticeId,100);
        const noticeKey=hash(JSON.stringify([sourceUrl,noticeId]));
        const prior=db.prepare<[string,string],Notice>("SELECT * FROM tender_observations WHERE businessId=? AND noticeKey=? ORDER BY revision DESC LIMIT 1").get(businessId,noticeKey);
        if(!Number.isSafeInteger(x.revision) || Number(x.revision)<0 ||
          !Number.isSafeInteger(x.observedAt) || Number(x.observedAt)<=0 || Number(x.observedAt)>now)
          throw Error("Provide a revision and past observation time.");
        const revision=Number(x.revision);
        // Replays are compared to the revision they refer to, even after newer amendments.
        const existing=db.prepare<[string,string,number],Notice>("SELECT * FROM tender_observations WHERE businessId=? AND noticeKey=? AND revision=?").get(businessId,noticeKey,revision);
        const base=existing??prior;
        if(!existing && (prior ? revision!==prior.revision+1 || Number(x.observedAt)<=prior.observedAt : revision!==0))
          throw Error("Import the original notice and amendments in revision order.");
        const issuer=clean(x.issuer??base?.issuer,150),issuerUrl=url(x.issuerUrl??base?.issuerUrl);
        if(host(sourceUrl)!==host(issuerUrl) && host(sourceUrl)!=="tenders.gov.au")
          throw Error("Use the issuer's public site or AusTender.");
        const serviceId=clean(x.serviceId??base?.serviceId,80);
        if(!base && !approvedServiceIds().includes(serviceId))throw Error("Choose an approved service.");
        if(base && (base.issuerUrl!==issuerUrl || base.serviceId!==serviceId))
          throw Error("A notice cannot change its issuer or service.");
        const deadline=x.deadline??base?.deadline,status=x.status??base?.status,eligibility=x.eligibility??base?.eligibility;
        if(!Number.isSafeInteger(deadline) || Number(deadline)<=0 || Number(deadline)>8640000000000000 ||
          !["open","closed","withdrawn"].includes(String(status)) ||
          !["eligible","ineligible","unknown"].includes(String(eligibility)))throw Error("Invalid closing time, status or eligibility.");
        const eligibilityEvidence=clean(x.eligibilityEvidence??base?.eligibilityEvidence,300);
        const text=clean(x.text??base?.text,1000);
        const r={businessId,noticeKey,source:sourceUrl+"#tender="+noticeKey,identity:"org:"+host(issuerUrl),
          issuer,issuerUrl,serviceId,observedAt:Number(x.observedAt),deadline:Number(deadline),revision,
          status:String(status),eligibility:String(eligibility),eligibilityEvidence,text,permission,attribution};
        const state=disposition(r,now);
        if(existing){
          if(Object.entries(r).every(([k,v])=>existing[k as keyof Notice]===v)){counts.duplicates++;continue;}
          throw Error("Conflicting tender revision.");
        }
        captureRequestRestriction(db,r);
        db.prepare(`INSERT INTO tender_observations(businessId,noticeKey,source,identity,issuer,issuerUrl,serviceId,
          observedAt,deadline,revision,status,eligibility,eligibilityEvidence,text,permission,attribution,disposition)
          VALUES(@businessId,@noticeKey,@source,@identity,@issuer,@issuerUrl,@serviceId,@observedAt,@deadline,
          @revision,@status,@eligibility,@eligibilityEvidence,@text,@permission,@attribution,@disposition)`)
          .run({...r,disposition:state});
        if(state==="eligible")counts.accepted++;
        else counts[state as "rejected"|"expired"|"withdrawn"]++;
      }
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_jobs'").get())
        db.prepare("UPDATE discovery_jobs SET nextRun=?,cursor=NULL WHERE businessId=? AND sourceId='owner-tender-notices' AND state='ready' AND requestId IS NULL").run(now,businessId);
      return counts;
    }).immediate();
  });
}
function rows(businessId:string,after:number,limit:number){
  return operationStore(false,db=>!exists(db)?[]:db.prepare<[string,number,number],Notice>(
    `SELECT o.* FROM tender_observations o WHERE o.businessId=? AND o.seq>?
      AND NOT EXISTS(SELECT 1 FROM tender_observations n WHERE n.businessId=o.businessId AND n.noticeKey=o.noticeKey
        AND n.revision>o.revision) ORDER BY o.seq LIMIT ?`).all(businessId,after,limit));
}
export function recentTenderRows(businessId:string){
  return operationStore(false,db=>!exists(db)?[]:db.prepare<[string],Notice>(
    `SELECT o.* FROM tender_observations o WHERE o.businessId=?
      AND NOT EXISTS(SELECT 1 FROM tender_observations n WHERE n.businessId=o.businessId
        AND n.noticeKey=o.noticeKey AND n.revision>o.revision) ORDER BY o.seq DESC LIMIT 20`)
    .all(businessId).map(r=>({...r,disposition:disposition(r,Date.now())})));
}
export function tenderDisposition(businessId:string,source:string,now=Date.now(),observedAt?:number){
  if(!/#tender=[a-f0-9]{24}$/.test(source))return;
  const r=operationStore(false,db=>!exists(db)?undefined:db.prepare<[string,string],Notice>(
    "SELECT * FROM tender_observations WHERE businessId=? AND source=? ORDER BY revision DESC LIMIT 1").get(businessId,source));
  if(r)return {disposition:observedAt!==undefined && r.observedAt>observedAt && disposition(r,now)==="eligible"?"superseded":disposition(r,now),deadline:r.deadline,permission:r.permission+" · "+r.attribution};
}
/** Resolve tender and mandate revisions for all requested Businesses together. */
export function tenderInventoryBatch(businessIds:readonly string[]){
  return operationStore(false,db=>{
    const result=new Map<string,NonNullable<ReturnType<DiscoverySource["inventory"]>>>();
    if(!businessIds.length || !exists(db))return result;
    const rows=db.prepare<[string],{businessId:string;revision:number}>(`
      SELECT businessId,max(seq) revision FROM tender_observations
      WHERE businessId IN (SELECT value FROM json_each(?)) GROUP BY businessId`).all(JSON.stringify(businessIds));
    const version=rows.length?serviceMandate().version:0;
    for(const r of rows)result.set(r.businessId,{
      key:hash(JSON.stringify([r.businessId,r.revision,version])),
      permission:"Owner-authorised public tender snapshots for internal research",
      dailyPages:100,dailyCostCents:0,pageCostCents:0,intervalMs:1000});
    return result;
  });
}
export const tendersSource:DiscoverySource={
  localBulk:true,id:"owner-tender-notices",kind:"tenders",
  candidates:()=>operationStore(false,db=>!exists(db)?[]:db.prepare<[],{businessId:string}>(
    "SELECT DISTINCT businessId FROM tender_observations").all().map(r=>r.businessId)),
  inventory(businessId){return tenderInventoryBatch([businessId]).get(businessId);},
  inventoryBatch:tenderInventoryBatch,
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    if(tendersSource.inventory(businessId,Date.now())?.key!==scope.key || (cursor!==null && !/^\d+$/.test(cursor)))
      throw Error("Tender permission changed.");
    const all=rows(businessId,Number(cursor??0),101),page=all.slice(0,100);
    return {nextCursor:all.length>100?String(page[page.length-1].seq):null,costCents:0,
      prospects:operationStore(false,db=>page.filter(r=>disposition(r,Date.now())==="eligible").map(r=>({
        identity:r.identity,source:r.source,intentKey:r.source,observedAt:r.observedAt,sourceKind:"request" as const,
        offerId:r.serviceId,fitEvidence:"supported" as const,deadline:r.deadline,contact:buyingRequestRestrictionInStore(db,r)?.contact??"unknown" as const,
        fit:("Issuer: "+r.issuer+" · Eligible: "+r.eligibilityEvidence+" · Amendment "+r.revision).slice(0,1000),
        need:r.text,permission:r.permission+" · "+r.attribution
      })))};
  }
};
