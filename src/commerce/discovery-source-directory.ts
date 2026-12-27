import {directoryDemand} from "./buying-request-demand.js";
// Owner-authorised local directory extracts. No public bulk endpoint or contact access.
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { operationStore } from "./commercial-mandate.js";
import { finderAssignment } from "./customer-finder.js";
import { publicSource } from "../sales-store.js";
import type { DiscoverySource } from "./discovery-scheduler.js";

const day=86400000;
type Row={seq:number;businessId:string;recordKey:string;source:string;identity:string;organization:string;
  observedAt:number;permission:string;attribution:string;verificationUrl:string;disposition:string};
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS directory_observations(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,businessId TEXT NOT NULL,recordKey TEXT NOT NULL,
    source TEXT NOT NULL,identity TEXT NOT NULL,organization TEXT NOT NULL,observedAt INTEGER NOT NULL,
    permission TEXT NOT NULL,attribution TEXT NOT NULL,verificationUrl TEXT NOT NULL,disposition TEXT NOT NULL,
    UNIQUE(businessId,recordKey,observedAt));
    CREATE INDEX IF NOT EXISTS directory_latest ON directory_observations(businessId,recordKey,seq);`);
}
function clean(v:unknown,max:number){
  if(typeof v!=="string" || !v.trim() || v.length>max || /[\x00-\x1f\x7f]/.test(v))throw Error("Invalid directory field.");
  return v.trim();
}
const hash=(v:string)=>createHash("sha256").update(v).digest("hex").slice(0,24);
function domain(v:unknown){
  const d=clean(v,253).toLowerCase().replace(/^www\./,"").replace(/\.$/,"");
  if(!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(d))throw Error("Invalid organisation domain.");
  return d;
}
const host=(url:string)=>new URL(url).hostname.toLowerCase().replace(/^www\./,"");
const name=(s:string)=>s.toLowerCase().replace(/\s+/g," ");
const exists=(db:Database.Database)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='directory_observations'").get();
export function importDirectorySnapshot(input:Record<string,unknown>,now=Date.now()){
  if(input.confirmed!==true || typeof input.businessId!=="string" || !finderAssignment(input.businessId))
    throw Error("Confirm the Business and licensed extract.");
  const businessId=input.businessId;
  const url=publicSource(input.sourceUrl);
  if(url.length>390)throw Error("Source URL too long.");
  const permission=clean(input.permission,300),attribution=clean(input.attribution,200);
  if(!Array.isArray(input.records) || !input.records.length || input.records.length>100)throw Error("Import 1–100 records.");
  const records=input.records.map((raw:unknown)=>{
    if(!raw || typeof raw!=="object")throw Error("Invalid directory record.");
    const r=raw as Record<string,unknown>;
    const recordId=clean(r.recordId,100),organization=clean(r.organization,150);
    const verifiedOrganization=clean(r.verifiedOrganization,150);
    const d=domain(r.domain),verificationUrl=publicSource(r.verificationUrl);
    const observedAt=r.observedAt;
    if(!Number.isSafeInteger(observedAt) || Number(observedAt)<=0 || Number(observedAt)>now)
      throw Error("Provide a past observation time.");
    if(r.status!=="current" && r.status!=="withdrawn")throw Error("Invalid listing status.");
    const recordKey=hash(JSON.stringify([url,recordId]));
    const disposition=r.status==="withdrawn"?"withdrawn":Number(observedAt)<now-30*day?"expired":
      host(verificationUrl)!==d || name(organization)!==name(verifiedOrganization)?"rejected":"eligible";
    return {recordKey,source:url+"#directory="+recordKey,identity:"domain:"+d,organization,
      observedAt:Number(observedAt),permission,attribution,verificationUrl,disposition};
  });
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const counts={accepted:0,rejected:0,expired:0,withdrawn:0,duplicates:0};
      for(const r of records){
        const prior=db.prepare<[string,string],Row>("SELECT * FROM directory_observations WHERE businessId=? AND recordKey=? ORDER BY seq DESC LIMIT 1").get(businessId,r.recordKey);
        if(prior && prior.observedAt>=r.observedAt){
          if(prior.observedAt===r.observedAt && prior.identity===r.identity && prior.organization===r.organization &&
            prior.permission===r.permission && prior.attribution===r.attribution && prior.verificationUrl===r.verificationUrl && prior.disposition===r.disposition){
            counts.duplicates++;continue;
          }
          throw Error("A newer or conflicting listing already exists.");
        }
        if(prior && prior.identity!==r.identity)throw Error("A listing cannot change its organisation domain.");
        db.prepare(`INSERT INTO directory_observations
          (businessId,recordKey,source,identity,organization,observedAt,permission,attribution,verificationUrl,disposition)
          VALUES(@businessId,@recordKey,@source,@identity,@organization,@observedAt,@permission,@attribution,@verificationUrl,@disposition)`)
          .run({...r,businessId});
        if(r.disposition==="eligible")counts.accepted++;
        else counts[r.disposition as "rejected"|"expired"|"withdrawn"]++;
      }
      return counts;
    }).immediate();
  });
}
export function directoryRows(businessId:string,after=0,limit=100):Row[]{
  return operationStore(false,db=>!exists(db)?[]:db.prepare<[string,number,number],Row>(
    `SELECT o.* FROM directory_observations o WHERE o.businessId=? AND o.seq>?
      AND NOT EXISTS(SELECT 1 FROM directory_observations n WHERE n.businessId=o.businessId
        AND n.recordKey=o.recordKey AND n.seq>o.seq) ORDER BY o.seq LIMIT ?`).all(businessId,after,limit));
}
export function recentDirectoryRows(businessId:string){
  return operationStore(false,db=>!exists(db)?[]:db.prepare<[string],Row>(
    `SELECT o.* FROM directory_observations o WHERE o.businessId=?
      AND NOT EXISTS(SELECT 1 FROM directory_observations n WHERE n.businessId=o.businessId
        AND n.recordKey=o.recordKey AND n.seq>o.seq) ORDER BY o.seq DESC LIMIT 20`).all(businessId));
}
export function directoryDisposition(businessId:string,source:string,now=Date.now()){
  if(!/#directory=[a-f0-9]{24}$/.test(source))return;
  return operationStore(false,db=>{
    if(!exists(db))return;
    const r=db.prepare<[string,string],Row>("SELECT * FROM directory_observations WHERE businessId=? AND source=? ORDER BY seq DESC LIMIT 1").get(businessId,source);
    if(!r)return;
    return {disposition:r.disposition==="eligible" && r.observedAt<now-30*day?"expired":r.disposition,
      permission:r.permission+" · "+r.attribution};
  });
}
/** Resolve the same permission revision for a set of Businesses in one read. */
export function directoryInventoryBatch(businessIds:readonly string[]){
  return operationStore(false,db=>{
    const result=new Map<string,NonNullable<ReturnType<DiscoverySource["inventory"]>>>();
    if(!businessIds.length || !exists(db))return result;
    const rows=db.prepare<[string],{businessId:string;revision:number}>(`
      SELECT businessId,max(seq) revision FROM directory_observations
      WHERE businessId IN (SELECT value FROM json_each(?)) GROUP BY businessId`).all(JSON.stringify(businessIds));
    for(const r of rows)result.set(r.businessId,{
      key:JSON.stringify(["licensed-directory",r.businessId,r.revision]),
      permission:"Owner-authorised local directory identity research",
      dailyPages:100,dailyCostCents:0,pageCostCents:0,intervalMs:1000});
    return result;
  });
}
export const directorySource:DiscoverySource={
  localBulk:true,id:"licensed-directory",kind:"directory",
  candidates:()=>operationStore(false,db=>!exists(db)?[]:db.prepare<[],{businessId:string}>(
    "SELECT DISTINCT businessId FROM directory_observations").all().map(r=>r.businessId)),
  inventory(businessId){return directoryInventoryBatch([businessId]).get(businessId);},
  inventoryBatch:directoryInventoryBatch,
  remaining(businessId,cursor,now){
    return operationStore(false,db=>!exists(db)?0:db.prepare<[string,number,number],{n:number}>(`
      SELECT count(*) n FROM directory_observations o WHERE o.businessId=? AND o.seq>?
      AND o.observedAt>=? AND o.disposition='eligible'
      AND NOT EXISTS(SELECT 1 FROM directory_observations n WHERE n.businessId=o.businessId
        AND n.recordKey=o.recordKey AND n.seq>o.seq)`).get(businessId,Number(cursor??0),now-30*day)!.n);
  },
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    if(directorySource.inventory(businessId,Date.now())?.key!==scope.key || (cursor!==null && !/^\d+$/.test(cursor)))
      throw Error("Directory permission changed.");
    const rows=directoryRows(businessId,Number(cursor??0),101),page=rows.slice(0,100);
    return {nextCursor:rows.length>100?String(page[page.length-1].seq):null,costCents:0,
      prospects:page.filter(r=>r.disposition==="eligible" && r.observedAt>=Date.now()-30*day).map(r=>({
        identity:r.identity,source:r.source,observedAt:r.observedAt,sourceKind:"directory" as const,
        demand:directoryDemand(),fitEvidence:"unverified" as const,fit:("Organisation and domain matched: "+r.organization+" · "+r.verificationUrl).slice(0,1000),need:"Identity only. No buying need recorded.",
        permission:r.permission+" · "+r.attribution,contact:"unknown" as const
      }))};
  }
};
