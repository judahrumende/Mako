import {captureRequestRestriction,buyingRequestRestrictionInStore} from "./buying-request-restrictions.js";
// An Owner binds an existing, approved service trial to one Business. The
// binding grants read access to that trial's public request evidence only.
import { finderAssignment } from "./customer-finder.js";
import { operationStore } from "./commercial-mandate.js";
import { approvedServiceIds, serviceDecision } from "./service-mandate.js";
import { matchService } from "./service-discovery.js";
import { readSales, publicSource } from "../sales-store.js";
import type { DiscoverySource } from "./discovery-scheduler.js";
import type Database from "better-sqlite3";
import type { ProspectEvidence } from "./prospect-qualification.js";
import { hasSqliteTable } from "./sqlite-table.js";

type Binding={businessId:string;trialId:number;serviceId:string;enabled:number;revision:number};
type Trial={id:number;serviceId:string};
const day=86400000;
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS discovery_trial_bindings(
    businessId TEXT NOT NULL,trialId INTEGER NOT NULL UNIQUE,serviceId TEXT NOT NULL,
    enabled INTEGER NOT NULL,approvedAt INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(businessId,trialId));
    CREATE UNIQUE INDEX IF NOT EXISTS discovery_one_trial ON discovery_trial_bindings(businessId) WHERE enabled=1;`);
}
function trials(now:number):Trial[]{
  const approved=approvedServiceIds();
  if(!approved.length)return [];
  return readSales(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='demand_experiments'").get())return [];
    const columns=new Set(db.prepare<[],{name:string}>("PRAGMA table_info(demand_experiments)").all().map(c=>c.name));
    if(!["serviceId","automaticStop"].every(c=>columns.has(c)))return [];
    return db.prepare<[number,number],Trial>(`
      SELECT id,serviceId FROM demand_experiments WHERE closedAt IS NULL AND automaticStop=0
      AND startedAt<=? AND startedAt>? AND serviceId IS NOT NULL ORDER BY id`)
      .all(now,now-14*day).filter(t=>approved.includes(t.serviceId));
  })??[];
}
function binding(businessId:string):Binding|undefined{
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_trial_bindings'").get())return;
    return db.prepare<[string],Binding>("SELECT * FROM discovery_trial_bindings WHERE businessId=? AND enabled=1").get(businessId);
  });
}
export function recordedRequestChoices(businessId:string,now=Date.now()){
  if(!finderAssignment(businessId))throw Error("Unknown Business.");
  const bound=binding(businessId);
  return {binding:bound??null,choices:trials(now).filter(t=>operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_trial_bindings'").get())return true;
    const prior=db.prepare<[number],{businessId:string}>(
      "SELECT businessId FROM discovery_trial_bindings WHERE trialId=?").get(t.id);
    return !prior || prior.businessId===businessId;
  }))};
}
export function bindRecordedRequests(businessId:string,trialId:number,confirmed:boolean){
  if(confirmed!==true || !finderAssignment(businessId) || !Number.isSafeInteger(trialId))throw Error("Confirm the Business and trial.");
  const trial=trials(Date.now()).find(t=>t.id===trialId);
  if(!trial)throw Error("Choose an active approved service trial.");
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const prior=db.prepare<[number],Binding>("SELECT * FROM discovery_trial_bindings WHERE trialId=?").get(trialId);
      const current=db.prepare<[string],Binding>("SELECT * FROM discovery_trial_bindings WHERE businessId=? AND enabled=1").get(businessId);
      if((prior && prior.businessId!==businessId) || (current && current.trialId!==trialId))
        throw Error("The trial or Business already has a binding.");
      db.prepare(`INSERT INTO discovery_trial_bindings (businessId,trialId,serviceId,enabled,approvedAt) VALUES(?,?,?,1,?)
        ON CONFLICT(businessId,trialId) DO UPDATE SET enabled=1,serviceId=excluded.serviceId,approvedAt=excluded.approvedAt,
          revision=discovery_trial_bindings.revision+1`)
        .run(businessId,trialId,trial.serviceId,Date.now());
      return {bound:true};
    }).immediate();
  });
}
export function unbindRecordedRequests(businessId:string,confirmed:boolean){
  if(confirmed!==true)throw Error("Confirm removal.");
  return operationStore(true,db=>{
    schema(db);
    if(!db.prepare("UPDATE discovery_trial_bindings SET enabled=0 WHERE businessId=? AND enabled=1").run(businessId).changes)
      throw Error("No active binding.");
  });
}
function scopeFor(businessId:string,now:number){
  const b=binding(businessId);
  if(!b || !trials(now).some(t=>t.id===b.trialId && t.serviceId===b.serviceId))return;
  return trialScope(b);
}
function trialScope(b:Binding){
  return {key:JSON.stringify([b.trialId,b.serviceId,b.revision]),permission:"Owner-bound public requests from approved service trial",
    dailyPages:100,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
}
function trialInventoryBatch(businessIds:readonly string[],now:number){
  return operationStore(false,db=>{
    const result=new Map<string,ReturnType<typeof trialScope>>();
    if(!businessIds.length || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_trial_bindings'").get())return result;
    const rows=db.prepare<[string],Binding>(`SELECT * FROM discovery_trial_bindings WHERE enabled=1
      AND businessId IN (SELECT value FROM json_each(?))`).all(JSON.stringify(businessIds));
    if(!rows.length)return result;
    const active=new Map(trials(now).map(t=>[t.id,t.serviceId]));
    for(const row of rows)if(active.get(row.trialId)===row.serviceId)result.set(row.businessId,trialScope(row));
    return result;
  });
}
const plain=(s:string,max:number)=>s.replace(/[\x00-\x1f\x7f]+/g," ").trim().slice(0,max);
// Recheck the original observation in the currently bound trial, including
// legacy handoffs which stored only the public URL and observation time.
// The (experimentId, recordedAt) index bounds the lookup to that instant.
export function recordedRequestCurrent(trialId:number,p:ProspectEvidence,now:number){
  const offerId=p.offerId;
  if(!offerId)return false;
  return readSales(db=>{
    if(!["demand_experiments","demand_observations","sales_leads","demand_organizations","sales_suppressed"]
      .every(table=>hasSqliteTable(db,table)))return false;
    const match=db.prepare<[number,string,number,number,number,string],{sourceUrl:string;evidence:string}>(`
      SELECT o.sourceUrl,o.evidence FROM demand_experiments t
      JOIN demand_observations o ON o.experimentId=t.id
      JOIN sales_leads l ON l.id=o.leadId LEFT JOIN demand_organizations org ON org.leadId=l.id
      WHERE t.id=? AND t.serviceId=? AND t.closedAt IS NULL AND t.automaticStop=0 AND t.startedAt<=? AND t.startedAt>?
        AND o.kind='buyer-request' AND o.recordedAt=? AND coalesce(org.organizationId,l.id)=?
        AND l.stage NOT IN ('declined','invoiced')
        AND NOT EXISTS(SELECT 1 FROM sales_suppressed x WHERE x.email=l.email)`);
    for(const row of match.iterate(trialId,offerId,now,now-14*day,p.observedAt,p.identity)){
      try{if(publicSource(row.sourceUrl)===p.source && plain(row.evidence,1000)===p.need)return true;}
      catch{/* An invalid legacy URL cannot prove authority. */}
    }
    return false;
  })??false;
}

export const recordedRequestsSource:DiscoverySource={
  id:"recorded-requests",kind:"requests",
  candidates:()=>operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_trial_bindings'").get())return [];
    return db.prepare<[],{businessId:string}>("SELECT businessId FROM discovery_trial_bindings WHERE enabled=1").all().map(r=>r.businessId);
  }),
  configuredCandidates:()=>operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_trial_bindings'").get())return [];
    return db.prepare<[],{businessId:string}>("SELECT DISTINCT businessId FROM discovery_trial_bindings").all().map(r=>r.businessId);
  }),
  withdrawnCandidates(businessIds){
    return operationStore(false,db=>{
      if(!businessIds.length || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_trial_bindings'").get())
        return new Set<string>();
      const mandate=serviceDecision();
      const confirmedDecision=mandate.recognized;
      const rows=db.prepare<[string],Binding>(`SELECT * FROM discovery_trial_bindings
        WHERE businessId IN (SELECT value FROM json_each(?))`).all(JSON.stringify(businessIds));
      const active=new Set(rows.filter(r=>r.enabled && (!confirmedDecision || mandate.ids.includes(r.serviceId))).map(r=>r.businessId));
      return new Set(rows.filter(r=>!active.has(r.businessId) &&
        (!r.enabled || (confirmedDecision && !mandate.ids.includes(r.serviceId)))).map(r=>r.businessId));
    });
  },
  inventory:scopeFor,
  inventoryBatch:trialInventoryBatch,
  remaining(businessId,cursor,now){
    const b=binding(businessId);
    if(!b)return 0;
    return readSales(db=>db.prepare<[number,number,number,number],{n:number}>(`
      SELECT count(*) n FROM demand_observations o JOIN sales_leads l ON l.id=o.leadId
      WHERE o.experimentId=? AND o.kind='buyer-request' AND o.rowid>? AND o.recordedAt BETWEEN ? AND ?
      AND l.stage NOT IN ('declined','invoiced')
      AND NOT EXISTS(SELECT 1 FROM sales_suppressed x WHERE x.email=l.email)`)
      .get(b.trialId,Number(cursor??0),now-30*day,now)!.n)??0;
  },
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    const current=scopeFor(businessId,Date.now());
    const b=binding(businessId);
    if(!current || !b || current.key!==scope.key || (cursor!==null && !/^\d+$/.test(cursor)))
      throw Error("Trial authority changed.");
    const rows=readSales(db=>db.prepare<[number,number,number,number],{
      seq:number; id:string;identity:string;sourceUrl:string;evidence:string;recordedAt:number;details:string|null;
    }>(`SELECT o.rowid seq,o.id,coalesce(org.organizationId,l.id) identity,o.sourceUrl,o.evidence,o.recordedAt,o.details
      FROM demand_observations o JOIN sales_leads l ON l.id=o.leadId
      LEFT JOIN demand_organizations org ON org.leadId=l.id
      WHERE o.experimentId=? AND o.kind='buyer-request' AND o.rowid>? AND o.recordedAt BETWEEN ? AND ?
      AND l.stage NOT IN ('declined','invoiced')
      AND NOT EXISTS(SELECT 1 FROM sales_suppressed x WHERE x.email=l.email)
      ORDER BY o.rowid LIMIT 100`).all(b.trialId,Number(cursor??0),Date.now()-30*day,Date.now()))??[];
    // The binding authorises these observations, including ones that cannot
    // become prospects. Only validated record metadata identifies the buyer.
    const observations=rows.flatMap(r=>{
      let source:string;
      try{source=publicSource(r.sourceUrl);}catch{return [];}
      if(source.length>400 || !r.identity || r.identity.length>160)return [];
      return [{...r,source,businessId,observedAt:r.recordedAt,serviceId:b.serviceId,text:r.evidence}];
    });
    const prospects=operationStore(true,db=>db.transaction(()=>{
      for(const row of observations)captureRequestRestriction(db,row);
      return observations.flatMap(r=>{
        let detail:{fit?:string;responseRoute?:string;deadline?:string}|null;
        try{detail=JSON.parse(r.details??"null");}catch{return [];}
        if(detail?.fit!=="supported" || typeof detail.responseRoute!=="string" || !detail.responseRoute.trim() ||
          (detail.deadline && !(Date.parse(detail.deadline)+day>Date.now())) ||
          matchService(r.evidence,[b.serviceId])!==b.serviceId) return [];
        const {source}=r;
        return [{identity:r.identity,source,observedAt:r.recordedAt,sourceKind:"request" as const,
          offerId:b.serviceId,fitEvidence:"supported" as const,intentKey:source,
          deadline:detail.deadline ? Date.parse(detail.deadline)+day : undefined,
          fit:"Recorded supported request for "+b.serviceId,need:plain(r.evidence,1000),
          contact:buyingRequestRestrictionInStore(db,r)?.contact??"unknown" as const}];
      });
    }).immediate());
    return {nextCursor:rows.length===100?String(rows[rows.length-1].seq):null,prospects,costCents:0};
  }
};
