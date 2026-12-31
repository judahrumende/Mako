// The shared index contains only opaque buyer and occasion keys. Evidence stays
// with the Business that admitted the source revision through its Finder.
import {acquisitionEventId} from "./acquisition-ledger.js";
import {assessDemand,demandExcerpt} from "./buying-request-demand.js";
import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import type {ProspectEvidence} from "./prospect-qualification.js";
import {operationStore} from "./commercial-store.js";
import {hasSqliteTable} from "./sqlite-table.js";
import { sourceUrlForDisplay } from "./source-url-display.js";

type Store=Database.Database;
const digest=(...parts:unknown[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function buyingRequestSchema(db:Store){
  if(hasSqliteTable(db,"buying_request_migrations") &&
     db.prepare("SELECT 1 FROM buying_request_migrations WHERE version=1").get())return;
  db.transaction(()=>db.exec(`
    CREATE TABLE IF NOT EXISTS buying_requests(
      requestId TEXT PRIMARY KEY,buyerId TEXT NOT NULL,occasionKey TEXT NOT NULL,
      firstDiscoveredAt INTEGER NOT NULL,publishedAt INTEGER,UNIQUE(buyerId,occasionKey));
    CREATE TABLE IF NOT EXISTS buying_request_observations(
      businessId TEXT NOT NULL,observationId TEXT NOT NULL,requestId TEXT,buyerId TEXT NOT NULL,
      sourceId TEXT NOT NULL,sourceRecordRef TEXT NOT NULL,sourceRevision INTEGER NOT NULL,
      observedAt INTEGER NOT NULL,role TEXT NOT NULL,reasonCode TEXT NOT NULL,
      PRIMARY KEY(businessId,observationId),
      UNIQUE(businessId,buyerId,sourceRecordRef,sourceRevision));
    CREATE UNIQUE INDEX IF NOT EXISTS buying_request_origin ON buying_request_observations(requestId)
      WHERE role='origin';
    CREATE INDEX IF NOT EXISTS buying_request_history ON buying_request_observations(
      businessId,observedAt DESC,observationId);
    CREATE INDEX IF NOT EXISTS buying_request_scope ON buying_request_observations(
      businessId,requestId,observedAt DESC,observationId);
    CREATE INDEX IF NOT EXISTS finder_business_events ON finder_handoff_events(businessId);
    CREATE INDEX IF NOT EXISTS finder_business_current ON finder_handoffs(businessId);
    CREATE TABLE IF NOT EXISTS buying_request_backfill(
      businessId TEXT PRIMARY KEY,eventCursor INTEGER NOT NULL,currentCursor INTEGER NOT NULL,complete INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS buying_request_migrations(
      version INTEGER PRIMARY KEY,eventEnd INTEGER NOT NULL,currentEnd INTEGER NOT NULL);
    INSERT OR IGNORE INTO buying_request_migrations SELECT 1,
      coalesce((SELECT max(rowid) FROM finder_handoff_events),0),
      coalesce((SELECT max(rowid) FROM finder_handoffs),0);`)).immediate();
}

// Prepare once per Finder transaction. An intentKey or an arbitrary URL alone
// cannot verify an occasion. Match the exact authorised snapshot revision.
export function buyingRequestWriter(db:Store,businessId:string){
  type Snapshot={source:string;identity:string;serviceId:string;text:string;deadline:number;disposition:string};
  const snapshot=hasSqliteTable(db,"public_request_observations") ? db.prepare<[string,string,number],Snapshot>(`
    SELECT source,identity,serviceId,text,deadline,disposition FROM public_request_observations
    WHERE businessId=? AND requestKey=? AND observedAt=?`) : undefined;
  const request=db.prepare(`INSERT INTO buying_requests
    (requestId,buyerId,occasionKey,firstDiscoveredAt) VALUES(?,?,?,?)
    ON CONFLICT(requestId) DO UPDATE SET firstDiscoveredAt=excluded.firstDiscoveredAt
      WHERE ? AND excluded.firstDiscoveredAt<buying_requests.firstDiscoveredAt`);
  const demote=db.prepare(`UPDATE buying_request_observations SET role='support'
    WHERE requestId=? AND role='origin'`);
  const observation=db.prepare(`INSERT INTO buying_request_observations
    (businessId,observationId,requestId,buyerId,sourceId,sourceRecordRef,sourceRevision,observedAt,role,reasonCode)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(businessId,observationId) DO UPDATE SET role='origin'
      WHERE excluded.role='origin' AND excluded.requestId=buying_request_observations.requestId`);
  return (buyerId:string,p:ProspectEvidence,options:{sourceId?:string;historical?:boolean;knownBuyer?:boolean;replay?:boolean}={})=>{
    const {sourceId,historical,knownBuyer=true,replay}=options;
    if(historical && (!p.source || !Number.isSafeInteger(p.observedAt) || p.observedAt<=0 || !p.need))return false;
    const window=/#window=([a-f0-9]{24})$/.exec(p.source)?.[1];
    const row=window ? snapshot?.get(businessId,window,p.observedAt) : undefined;
    // Never copy an older handoff over a cleared source revision.
    if(historical && row && !row.text)return false;
    const matches=row && row.source===p.source && row.identity===p.identity && row.serviceId===p.offerId &&
      row.text===p.need && row.deadline===p.deadline;
    if(row && !matches && !historical)throw Error("Conflicting buying request revision.");
    if(replay)return false;
    const verified=knownBuyer && matches && p.sourceKind==="request" && row.disposition==="eligible";
    const directory=p.sourceKind==="directory";
    let requestId:string|null=null;
    let role:BuyingRequestObservation["role"]=directory?"rejected":"possible";
    let reason=directory?"directory_only":historical?"historical_unverified":"unverified";
    if(verified){
      const occasionKey=digest("public-window",window);
      requestId=digest(buyerId,occasionKey);
      // Backfill may encounter the original after a concurrent live revision.
      // Only an earlier historical discovery can displace the provisional origin.
      const origin=request.run(requestId,buyerId,occasionKey,p.observedAt,historical?1:0).changes;
      if(historical && origin)demote.run(requestId);
      role=origin?"origin":"support";
      reason="verified_window";
    }
    const observationId=digest(businessId,buyerId,p.source,p.observedAt);
    observation.run(businessId,observationId,requestId,buyerId,sourceId??(verified?"public-buying-requests":p.sourceKind??"legacy"),
      p.source,p.observedAt,p.observedAt,role,reason);
    return true;
  };
}

// The live source disposition is owned by the shared Finder read. Attach the
// explanation for a filtered revision only when that read reports rejection.
// Do not overwrite the original event, its evidence or its observation time.
export function rejectedDemandInStore(db:Store,businessId:string,p:ProspectEvidence){
  if(p.disposition!=="rejected")return;
  const match=/#(window|marketplace)=([a-f0-9]{24})$/.exec(p.source);
  if(!match)return;
  const market=match[1]==="marketplace";
  const table=market?"marketplace_observations":"public_request_observations";
  if(!hasSqliteTable(db,table))return;
  type Snapshot={source:string;text:string;serviceId:string;listingType?:string;disposition:string};
  const row=db.prepare<[string,string],Snapshot>(`
    SELECT source,text,serviceId,disposition${market?",listingType":""}
    FROM ${table} WHERE businessId=? AND ${market?"recordKey":"requestKey"}=? ORDER BY seq DESC LIMIT 1`)
    .get(businessId,match[2]);
  if(row?.source===p.source && row.disposition==="rejected")
    return assessDemand(row.text,row.serviceId,row.listingType);
}

export type BuyingRequest={
  requestId:string;buyerId:string;firstDiscoveredAt:number;publishedAt:number|null;observationCount:number;
};
export type BuyingRequestObservation={
  observationId:string;requestId:string|null;buyerId:string|null;sourceId:string;
  sourceRevision:number;observedAt:number;role:"origin"|"support"|"possible"|"rejected";
  reasonCode:string;source:string;need:string;demand?:ProspectEvidence["demand"];
};

// Derive the Manager's discovery time and count only from their own evidence.
export function buyingRequestsInStore(db:Store,businessId:string,offset:number,requestId?:string):BuyingRequest[]{
  if(!hasSqliteTable(db,"buying_request_observations"))return [];
  return db.prepare<[Record<string,string|number>],BuyingRequest>(`
    SELECT r.requestId,r.buyerId,min(o.observedAt) firstDiscoveredAt,r.publishedAt,count(*) observationCount
    FROM buying_request_observations o JOIN buying_requests r ON r.requestId=o.requestId
    WHERE o.businessId=@businessId AND o.requestId IS NOT NULL ${requestId===undefined?"":"AND o.requestId=@requestId"}
    GROUP BY o.requestId ORDER BY firstDiscoveredAt DESC,o.requestId LIMIT 100 OFFSET @offset`)
    .all({businessId,offset,...(requestId===undefined?{}:{requestId})});
}

export function buyingRequestHistoryInStore(db:Store,businessId:string,offset:number,requestId?:string):BuyingRequestObservation[]{
  if(!hasSqliteTable(db,"buying_request_observations"))return [];
  // A withheld snapshot has no Finder event or canonical buyer. Merge only
  // authorised local evidence, using stable revision keys for equal times.
  // An explicit request ID never includes unrelated or unlinked snapshots.
  const withheld=(table:string,sourceId:string,listingType:string)=>
    requestId===undefined && hasSqliteTable(db,table) ? `
      UNION ALL SELECT NULL,NULL,NULL,'${sourceId}',source,observedAt,observedAt,NULL,NULL,
        source,text,NULL,serviceId,${listingType},seq
      FROM ${table} WHERE businessId=@businessId AND disposition='rejected'` : "";
  type HistoryRow=BuyingRequestObservation & {sourceRecordRef:string;assessment:string|null;serviceId:string|null;listingType:string|null;sortKey:string|number};
  const rows=db.prepare<[Record<string,string|number>],HistoryRow>(`
    SELECT o.observationId,o.requestId,o.buyerId,o.sourceId,o.sourceRecordRef,o.sourceRevision,
      o.observedAt AS observedAt,o.role,o.reasonCode,o.sourceRecordRef source,
      json_extract(coalesce(e.evidence,h.evidence),'$.need') need,
      json_extract(coalesce(e.evidence,h.evidence),'$.demand') assessment,
      NULL serviceId,NULL listingType,o.observationId sortKey
    FROM buying_request_observations o LEFT JOIN finder_handoff_events e ON e.businessId=o.businessId
      AND e.identity=o.buyerId AND e.source=o.sourceRecordRef AND e.observedAt=o.observedAt
    LEFT JOIN finder_handoffs h ON e.identity IS NULL AND h.businessId=o.businessId AND h.identity=o.buyerId
      AND json_extract(h.evidence,'$.source')=o.sourceRecordRef AND json_extract(h.evidence,'$.observedAt')=o.observedAt
    WHERE o.businessId=@businessId AND coalesce(e.evidence,h.evidence) IS NOT NULL ${requestId===undefined?"":"AND o.requestId=@requestId"}
    ${withheld("public_request_observations","public-buying-requests","NULL")}
    ${withheld("marketplace_observations","authorised-marketplace-requests","listingType")}
    ORDER BY observedAt DESC,sortKey,sourceId LIMIT 100 OFFSET @offset`)
    .all({businessId,offset,...(requestId===undefined?{}:{requestId})});
  return rows.map(({assessment,serviceId,listingType,sortKey,sourceRecordRef,...row})=>{
    const need=demandExcerpt(row.need);
    const source=sourceUrlForDisplay(sourceRecordRef);
    if(serviceId===null)return {...row,source,need,...(assessment?{demand:JSON.parse(assessment)}:{})};
    const demand=assessDemand(need,serviceId,listingType??undefined);
    return {...row,source,need,demand,observationId:digest(businessId,row.sourceId,sourceRecordRef,row.observedAt),
      role:demand.decision==="watch"?"possible":"rejected",reasonCode:demand.reasonCode};
  });
}

// A current-only handoff is mutable. Preserve it before replacement as well
// as during migration, since the new event lies beyond the frozen event scan.
// Never replace an existing event (including a redacted one) or replay credit.
export function legacyHandoffWriter(db:Store,businessId:string,write:ReturnType<typeof buyingRequestWriter>){
  const {currentEnd}=db.prepare<[],{currentEnd:number}>(
    "SELECT currentEnd FROM buying_request_migrations WHERE version=1").get()!;
  if(!currentEnd)return ()=>{};
  const current=db.prepare<[string,string,number],{finderId:string;evidence:string}>(`
    SELECT h.finderId,h.evidence FROM finder_handoffs h
    WHERE h.businessId=? AND h.identity=? AND h.rowid<=?
      AND NOT EXISTS(SELECT 1 FROM finder_handoff_events e WHERE e.businessId=h.businessId
        AND e.identity=h.identity AND e.source=json_extract(h.evidence,'$.source')
        AND e.observedAt=json_extract(h.evidence,'$.observedAt'))`);
  const origin=hasSqliteTable(db,"acquisition_observations") ? db.prepare<[string,string,string],{sourceId:string}>(
    "SELECT sourceId FROM acquisition_observations WHERE business=? AND buyer=? AND event=?") : undefined;
  const archive=db.prepare(`INSERT INTO finder_handoff_events
    (businessId,identity,source,observedAt,finderId,evidence) VALUES(?,?,?,?,?,?)`);
  return (buyerId:string,knownBuyer=true)=>{
    const row=current.get(businessId,buyerId,currentEnd);
    if(!row)return;
    const p=JSON.parse(row.evidence) as ProspectEvidence;
    const sourceId=origin?.get(businessId,buyerId,acquisitionEventId(businessId,buyerId,p))?.sourceId;
    if(write(buyerId,p,{historical:true,knownBuyer,sourceId}))
      archive.run(businessId,buyerId,p.source,p.observedAt,row.finderId,row.evidence);
  };
}

// Freeze both legacy high-water marks when installing v1. Later arrivals use
// the handoff transaction, so a busy source cannot starve the legacy scan.
type Progress={eventCursor:number;currentCursor:number;complete:number};
type Legacy={seq:number;identity:string;evidence:string;known:number};
export function backfillBuyingRequestsInStore(db:Store,businessId:string,limit=100){
  const progress=db.prepare<[string],Progress>("SELECT * FROM buying_request_backfill WHERE businessId=?")
    .get(businessId)??{eventCursor:0,currentCursor:0,complete:0};
  if(progress.complete)return {processed:0,complete:true};
  const end=db.prepare<[],{eventEnd:number;currentEnd:number}>(
    "SELECT * FROM buying_request_migrations WHERE version=1").get()!;
  const write=buyingRequestWriter(db,businessId);
  const preserveCurrent=legacyHandoffWriter(db,businessId,write);
  let processed=0;
  for(const [table,cursor,until] of [
    ["finder_handoff_events","eventCursor",end.eventEnd],
    ["finder_handoffs","currentCursor",end.currentEnd]
  ] as const){
    if(progress[cursor]>=until || processed===limit)continue;
    const remaining=limit-processed;
    const rows=db.prepare<[string,number,number,number],Legacy>(`
      SELECT h.rowid seq,h.identity,h.evidence,b.review=0 known FROM ${table} h
      LEFT JOIN portfolio_buyer_seen s ON s.business=h.businessId AND s.buyer=h.identity
      LEFT JOIN portfolio_buyers b ON b.id=s.buyer
      WHERE h.businessId=? AND h.rowid>? AND h.rowid<=? ORDER BY h.rowid LIMIT ?`)
      .all(businessId,progress[cursor],until,remaining+1);
    for(const row of rows.slice(0,remaining)){
      progress[cursor]=row.seq;
      processed++;
      if(table==="finder_handoffs"){
        preserveCurrent(row.identity,!!row.known);
        continue;
      }
      const p=JSON.parse(row.evidence) as ProspectEvidence;
      write(row.identity,p,{historical:true,knownBuyer:!!row.known});
    }
    if(rows.length<=remaining)progress[cursor]=until;
  }
  const complete=progress.eventCursor===end.eventEnd && progress.currentCursor===end.currentEnd;
  db.prepare(`INSERT INTO buying_request_backfill VALUES(?,?,?,?)
    ON CONFLICT(businessId) DO UPDATE SET eventCursor=excluded.eventCursor,
      currentCursor=excluded.currentCursor,complete=excluded.complete`)
    .run(businessId,progress.eventCursor,progress.currentCursor,+complete);
  return {processed,complete};
}

export function backfillBuyingRequests(businessId:string,limit=100){
  if(!Number.isSafeInteger(limit) || limit<1 || limit>500)throw Error("Invalid backfill size.");
  return operationStore(true,db=>{
    buyingRequestSchema(db);
    return db.transaction(()=>backfillBuyingRequestsInStore(db,businessId,limit)).immediate();
  });
}
