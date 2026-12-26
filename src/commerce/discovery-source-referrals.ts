import {captureRequestRestriction,buyingRequestRestrictionInStore} from "./buying-request-restrictions.js";
// Owner-authorised introductions. A partner grant permits evidence review only.
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { operationStore } from "./commercial-mandate.js";
import { finderAssignment } from "./customer-finder.js";
import { approvedServiceIds, serviceDecision } from "./service-mandate.js";
import { matchService } from "./service-discovery.js";
import { publicSource } from "../sales-store.js";
import type { DiscoverySource } from "./discovery-scheduler.js";

const day=86400000;
type Grant={businessId:string;partnerId:string;partnerName:string;sourceUrl:string;purpose:string;
  permission:string;enabled:number;revision:number};
type Observation={seq:number;businessId:string;recordKey:string;recordId:string;partnerId:string;purpose:string;
  revision:number;source:string;identity:string;observedAt:number;need:string;permission:string;disposition:string};
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS referral_grants(
    businessId TEXT NOT NULL,partnerId TEXT NOT NULL,purpose TEXT NOT NULL,partnerName TEXT NOT NULL,
    sourceUrl TEXT NOT NULL,permission TEXT NOT NULL,enabled INTEGER NOT NULL,revision INTEGER NOT NULL,
    PRIMARY KEY(businessId,partnerId,purpose));
    CREATE TABLE IF NOT EXISTS referral_observations(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,businessId TEXT NOT NULL,recordKey TEXT NOT NULL,recordId TEXT NOT NULL,
    partnerId TEXT NOT NULL,purpose TEXT NOT NULL,revision INTEGER NOT NULL,source TEXT NOT NULL,
    identity TEXT NOT NULL,observedAt INTEGER NOT NULL,need TEXT NOT NULL,permission TEXT NOT NULL,
    disposition TEXT NOT NULL,UNIQUE(businessId,recordKey,observedAt));
    CREATE INDEX IF NOT EXISTS referral_latest ON referral_observations(businessId,recordKey,seq);`);
}
const exists=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
function clean(v:unknown,max:number){
  if(typeof v!=="string" || !v.trim() || v.length>max || /[\x00-\x1f\x7f]/.test(v))
    throw Error("Provide a valid referral field.");
  return v.trim();
}
function id(v:unknown){
  const s=clean(v,80);
  if(!/^[a-zA-Z0-9_-]+$/.test(s))throw Error("Use a stable partner or record ID.");
  return s;
}
const hash=(s:string)=>createHash("sha256").update(s).digest("hex").slice(0,24);
function grant(db:Database.Database,b:string,p:string,s:string){
  if(!exists(db,"referral_grants"))return;
  return db.prepare<[string,string,string],Grant>(
    "SELECT * FROM referral_grants WHERE businessId=? AND partnerId=? AND purpose=?").get(b,p,s);
}
export function authorizePartnerReferral(input:Record<string,unknown>){
  if(input.confirmed!==true || typeof input.businessId!=="string" || !finderAssignment(input.businessId))
    throw Error("Confirm the Business and partner permission.");
  const businessId=input.businessId,partnerId=id(input.partnerId),partnerName=clean(input.partnerName,150);
  const purpose=clean(input.purpose,80),permission=clean(input.permission,300),sourceUrl=publicSource(input.sourceUrl);
  if(sourceUrl.length>390 || !approvedServiceIds().includes(purpose))throw Error("Choose an approved purpose and source.");
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const prior=grant(db,businessId,partnerId,purpose);
      if(prior?.enabled && prior.partnerName===partnerName && prior.sourceUrl===sourceUrl && prior.permission===permission)
        return {authorized:true,duplicate:true};
      db.prepare(`INSERT INTO referral_grants VALUES(@businessId,@partnerId,@purpose,@partnerName,@sourceUrl,@permission,1,1)
        ON CONFLICT(businessId,partnerId,purpose) DO UPDATE SET partnerName=excluded.partnerName,
        sourceUrl=excluded.sourceUrl,permission=excluded.permission,enabled=1,revision=referral_grants.revision+1`)
        .run({businessId,partnerId,purpose,partnerName,sourceUrl,permission});
      return {authorized:true};
    }).immediate();
  });
}
export function revokePartnerReferral(businessId:string,partnerId:string,purpose:string,confirmed:boolean){
  if(confirmed!==true)throw Error("Confirm removal of partner permission.");
  return operationStore(true,db=>{
    schema(db);
    if(!db.prepare(`UPDATE referral_grants SET enabled=0,revision=revision+1
      WHERE businessId=? AND partnerId=? AND purpose=? AND enabled=1`).run(businessId,partnerId,purpose).changes)
      throw Error("No active partner permission.");
    return {revoked:true};
  });
}
export function importPartnerReferrals(input:Record<string,unknown>,now=Date.now()){
  if(input.confirmed!==true || typeof input.businessId!=="string" || !finderAssignment(input.businessId))
    throw Error("Confirm the Business and permitted introductions.");
  const businessId=input.businessId,partnerId=id(input.partnerId),purpose=clean(input.purpose,80);
  if(!Array.isArray(input.records) || !input.records.length || input.records.length>100)throw Error("Import 1–100 introductions.");
  const records=input.records;
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const g=grant(db,businessId,partnerId,purpose);
      if(!g?.enabled || !approvedServiceIds().includes(purpose))throw Error("Partner permission unavailable.");
      const counts={accepted:0,rejected:0,withdrawn:0,expired:0,duplicates:0};
      for(const raw of records){
        if(!raw || typeof raw!=="object")throw Error("Invalid introduction.");
        const r=raw as Record<string,unknown>;
        // Discard unrelated lists without retaining their identities or contents.
        if(r.partnerId!==partnerId || r.purpose!==purpose){counts.rejected++;continue;}
        const recordId=id(r.recordId),recordKey=hash(JSON.stringify([partnerId,purpose,recordId]));
        const identity=clean(r.identity,160);
        if(!/^domain:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(identity))
          throw Error("Use an organisation domain identity.");
        const observedAt=r.observedAt,need=clean(r.need,1000);
        if(!Number.isSafeInteger(observedAt) || Number(observedAt)<=0 || Number(observedAt)>now)
          throw Error("Provide a past observation time.");
        if(r.status!=="introduced" && r.status!=="withdrawn")throw Error("Choose introduced or withdrawn.");
        const disposition=r.status==="withdrawn"?"withdrawn":Number(observedAt)<now-30*day?"expired":
          (!/\b(?:requested|requests?|seeking|looking for|needs?|asked for|quote|quotation)\b/i.test(need) ||
            matchService(need,[purpose])!==purpose)?"rejected":"eligible";
        const source=g.sourceUrl+"#referral="+recordKey,permission=g.permission+" · "+g.partnerName;
        const prior=db.prepare<[string,string],Observation>(`SELECT * FROM referral_observations
          WHERE businessId=? AND recordKey=? ORDER BY seq DESC LIMIT 1`).get(businessId,recordKey);
        if(prior && prior.identity!==identity.toLowerCase())throw Error("An introduction cannot change its buyer.");
        if(prior && prior.observedAt>=Number(observedAt)){
          if(prior.observedAt===observedAt && prior.need===need && prior.disposition===disposition &&
            prior.permission===permission && prior.revision===g.revision){counts.duplicates++;continue;}
          throw Error("A newer or conflicting introduction already exists.");
        }
        captureRequestRestriction(db,{businessId,identity:identity.toLowerCase(),source,serviceId:purpose,observedAt:Number(observedAt),text:need});
        db.prepare(`INSERT INTO referral_observations
          (businessId,recordKey,recordId,partnerId,purpose,revision,source,identity,observedAt,need,permission,disposition)
          VALUES(@businessId,@recordKey,@recordId,@partnerId,@purpose,@revision,@source,@identity,@observedAt,@need,@permission,@disposition)`)
          .run({businessId,recordKey,recordId,partnerId,purpose,revision:g.revision,source,identity:identity.toLowerCase(),
            observedAt,need,permission,disposition});
        counts[disposition==="eligible"?"accepted":disposition]++;
      }
      return counts;
    }).immediate();
  });
}
function currentDisposition(row:Observation,g:Grant|undefined,now:number){
  if(!g?.enabled || g.revision!==row.revision)return "withdrawn";
  if(!approvedServiceIds().includes(row.purpose))return "service no longer approved";
  return row.disposition==="eligible" && row.observedAt<now-30*day?"expired":row.disposition;
}
function rows(b:string,after:number,limit:number):Observation[]{
  return operationStore(false,db=>!exists(db,"referral_observations")?[]:
    db.prepare<[string,number,number],Observation>(`SELECT o.* FROM referral_observations o
      WHERE o.businessId=? AND o.seq>? AND NOT EXISTS(SELECT 1 FROM referral_observations n
      WHERE n.businessId=o.businessId AND n.recordKey=o.recordKey AND n.seq>o.seq)
      ORDER BY o.seq LIMIT ?`).all(b,after,limit));
}
export function referralDisposition(b:string,source:string,now=Date.now()){
  if(!/#referral=[a-f0-9]{24}$/.test(source))return;
  return operationStore(false,db=>{
    if(!exists(db,"referral_observations"))return;
    const row=db.prepare<[string,string],Observation>(`SELECT * FROM referral_observations
      WHERE businessId=? AND source=? ORDER BY seq DESC LIMIT 1`).get(b,source);
    if(!row)return;
    return {disposition:currentDisposition(row,grant(db,b,row.partnerId,row.purpose),now)};
  });
}
export function referralPanelData(b:string){
  return operationStore(false,db=>({
    services:approvedServiceIds(),
    grants:!exists(db,"referral_grants")?[]:db.prepare<[string],Grant>(
      "SELECT * FROM referral_grants WHERE businessId=? ORDER BY partnerId,purpose").all(b),
    records:!exists(db,"referral_observations")?[]:db.prepare<[string],Observation>(
      "SELECT * FROM referral_observations WHERE businessId=? ORDER BY seq DESC LIMIT 20").all(b)
      .map(r=>({...r,currentDisposition:currentDisposition(r,grant(db,b,r.partnerId,r.purpose),Date.now())}))
  }));
}
function scopeFor(b:string){
  return operationStore(false,db=>{
    if(!exists(db,"referral_grants"))return;
    const approved=approvedServiceIds();
    const grants=db.prepare<[string],Grant>("SELECT * FROM referral_grants WHERE businessId=? AND enabled=1 ORDER BY partnerId,purpose")
      .all(b).filter(g=>approved.includes(g.purpose));
    if(!grants.length)return;
    const revision=exists(db,"referral_observations")?db.prepare<[string],{n:number}>(
      "SELECT coalesce(max(seq),0) n FROM referral_observations WHERE businessId=?").get(b)!.n:0;
    return referralScope(b,grants,revision);
  });
}
function referralScope(b:string,grants:Grant[],revision:number){
  return {key:"partner-referrals:"+hash(JSON.stringify([b,grants,revision])),
    permission:"Owner-bound partner introductions for approved purposes",dailyPages:100,dailyCostCents:0,
    pageCostCents:0,intervalMs:1000};
}
function referralInventoryBatch(businessIds:readonly string[]){
  return operationStore(false,db=>{
    const result=new Map<string,ReturnType<typeof referralScope>>();
    if(!businessIds.length || !exists(db,"referral_grants"))return result;
    const approved=new Set(approvedServiceIds());
    const rows=db.prepare<[string],Grant>(`SELECT * FROM referral_grants WHERE enabled=1
      AND businessId IN (SELECT value FROM json_each(?)) ORDER BY businessId,partnerId,purpose`)
      .all(JSON.stringify(businessIds));
    const groups=new Map<string,Grant[]>();
    for(const row of rows)if(approved.has(row.purpose)){
      const grants=groups.get(row.businessId)??[];grants.push(row);groups.set(row.businessId,grants);
    }
    const revisions=exists(db,"referral_observations")?
      new Map(db.prepare<[string],{businessId:string;n:number}>(`SELECT businessId,max(seq) n FROM referral_observations
        WHERE businessId IN (SELECT value FROM json_each(?)) GROUP BY businessId`).all(JSON.stringify(businessIds)).map(r=>[r.businessId,r.n])):
      new Map<string,number>();
    for(const [id,grants] of groups)result.set(id,referralScope(id,grants,revisions.get(id)??0));
    return result;
  });
}
export const referralsSource:DiscoverySource={
  localBulk:true,id:"partner-referrals",kind:"referrals",
  candidates:()=>operationStore(false,db=>!exists(db,"referral_grants")?[]:
    db.prepare<[],{businessId:string}>("SELECT DISTINCT businessId FROM referral_grants WHERE enabled=1").all().map(r=>r.businessId)),
  configuredCandidates:()=>operationStore(false,db=>!exists(db,"referral_grants")?[]:
    db.prepare<[],{businessId:string}>("SELECT DISTINCT businessId FROM referral_grants").all().map(r=>r.businessId)),
  withdrawnCandidates(businessIds){
    return operationStore(false,db=>{
      const result=new Set<string>();
      if(!businessIds.length || !exists(db,"referral_grants"))return result;
      const mandate=serviceDecision();
      const confirmedDecision=mandate.recognized;
      const rows=db.prepare<[string],Grant>(`SELECT * FROM referral_grants
        WHERE businessId IN (SELECT value FROM json_each(?))`).all(JSON.stringify(businessIds));
      const authorized=new Set(rows.filter(g=>g.enabled && (!confirmedDecision || mandate.ids.includes(g.purpose))).map(g=>g.businessId));
      for(const g of rows)if(!authorized.has(g.businessId) &&
        (!g.enabled || (confirmedDecision && !mandate.ids.includes(g.purpose))))result.add(g.businessId);
      return result;
    });
  },
  inventory:scopeFor,
  inventoryBatch:referralInventoryBatch,
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    if(scopeFor(businessId)?.key!==scope.key || (cursor!==null && !/^\d+$/.test(cursor)))
      throw Error("Partner permission changed.");
    const list=rows(businessId,Number(cursor??0),101),page=list.slice(0,100);
    return {nextCursor:list.length>100?String(page[page.length-1].seq):null,costCents:0,
      prospects:operationStore(false,db=>page.filter(r=>referralDisposition(businessId,r.source)?.disposition==="eligible").map(r=>({
        identity:r.identity,source:r.source,observedAt:r.observedAt,fit:"Partner introduction for "+r.purpose,
        need:r.need,sourceKind:"inbound" as const,fitEvidence:"supported" as const,offerId:r.purpose,
        permission:r.permission,contact:buyingRequestRestrictionInStore(db,{businessId,identity:r.identity,source:r.source})?.contact??"unknown" as const
      })))};
  }
};
