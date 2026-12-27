import {buyingRequestRestrictionInStore} from "./buying-request-restrictions.js";
import {rejectedDemandInStore,backfillBuyingRequestsInStore,buyingRequestSchema,buyingRequestWriter,legacyHandoffWriter,buyingRequestsInStore,buyingRequestHistoryInStore} from "./buying-request-records.js";
import {currentFinderGrant,recordFinderContribution,revokeFinderGrants} from "./finder-grants.js";
import {channelResearchSummary} from "./channel-evidence.js";
import {channelDisposition} from "./channel-discovery.js";
import {globalDisposition} from "./global-source.js";
import { referralDisposition } from "./discovery-source-referrals.js";
import { publicSignalState, signalDisposition } from "./discovery-source-signals.js";
import { tenderDisposition } from "./discovery-source-tenders.js";
import { acquisitionSchema, recordAcquisition, type AcquisitionOrigin } from "./acquisition-ledger.js";
import { recordBuyerObservationsInStore } from "./portfolio-buyers.js";
// A Finder is a deterministic, non-credentialed role. Its only output is a
// scoped evidence handoff. Paid source access remains with the source adapter.
import { createHash } from "node:crypto";
import { marketplaceDisposition } from "./discovery-source-marketplace.js";
import { inboundDisposition } from "./discovery-inbound.js";
import { directoryDisposition } from "./discovery-source-directory.js";
import { requestDisposition } from "./public-request-records.js";
import type Database from "better-sqlite3";
import type { Role } from "../skills/role-skills.js";
import { agentDirectory, loadAgent } from "../local-config.js";
import { approvedModelSpending } from "../inference/approved-model-spending.js";
import { fleetPaused } from "../state/fleet-state.js";
import { qualifyProspect, type ProspectEvidence, type Qualification } from "./prospect-qualification.js";
import { approvedServiceIds } from "./service-mandate.js";
import { remainingMonthlyAllowance } from "../state/provider-usage.js";
import { commercialEnabled, operationStore } from "./commercial-mandate.js";
import { teamRoster, withCommercialJobs } from "./team-dispatch.js";
import { growthWorkerActive } from "./growth-service.js";
import { leadResearchBrief, leadResearchRank } from "./lead-finder.js";
import {conversionPriority} from "./conversion-priority.js";
import { leadPaidFeedback } from "./lead-finder-feedback.js";

type Store = Database.Database;
type Assignment = {
  businessId:string; id:string; managerId:string; generation:number; paused:number;
};
export type FinderStatus = "active" | "paused" | "unavailable" | "unfunded" | "unprovisioned";
export type FinderAssignment = Omit<Assignment,"paused"> & { status:FinderStatus; locallyPaused:boolean; manifest:Role };
export type ProspectHandoff = ProspectEvidence;

function schema(db:Store) {
  db.exec(`CREATE TABLE IF NOT EXISTS customer_finders(
    businessId TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, managerId TEXT NOT NULL,
    generation INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS customer_finder_history(
      id TEXT PRIMARY KEY, businessId TEXT NOT NULL, managerId TEXT NOT NULL,
      generation INTEGER NOT NULL, createdAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS finder_handoffs(
      businessId TEXT NOT NULL, identity TEXT NOT NULL, finderId TEXT NOT NULL,
      evidence TEXT NOT NULL, PRIMARY KEY(businessId,identity));
    CREATE TABLE IF NOT EXISTS finder_handoff_events(
      businessId TEXT NOT NULL, identity TEXT NOT NULL, source TEXT NOT NULL, observedAt INTEGER NOT NULL,
      finderId TEXT NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY(businessId,identity,source,observedAt));
    CREATE TABLE IF NOT EXISTS finder_qualification_sources(
      businessId TEXT NOT NULL,buyer TEXT NOT NULL,source TEXT NOT NULL,
      observedAt INTEGER NOT NULL,evidence TEXT NOT NULL,
      PRIMARY KEY(businessId,buyer,source));
    CREATE TABLE IF NOT EXISTS finder_migrations(version INTEGER PRIMARY KEY);`);
  if(!db.prepare("SELECT 1 FROM finder_migrations WHERE version=1").get()) db.transaction(()=>{ db.exec(`INSERT OR IGNORE INTO finder_qualification_sources
    SELECT businessId,identity,json_extract(evidence,'$.source'),
      json_extract(evidence,'$.observedAt'),evidence FROM finder_handoffs
    WHERE json_extract(evidence,'$.source') IS NOT NULL
      AND json_extract(evidence,'$.observedAt') IS NOT NULL;`);
    db.prepare("INSERT OR IGNORE INTO finder_migrations VALUES(1)").run();
  }).immediate();
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='portfolio_buyer_migrations'").get() ||
     !db.prepare("SELECT 1 FROM portfolio_buyer_migrations WHERE version=1").get())
    recordBuyerObservationsInStore(db,"migration",[]);
  acquisitionSchema(db);
  buyingRequestSchema(db);
}
function identity(businessId:string,generation:number) {
  return "finder-"+createHash("sha256").update(JSON.stringify([businessId,generation])).digest("hex").slice(0,24);
}
function record(db:Store, row:Assignment) {
  db.prepare("INSERT INTO customer_finder_history VALUES(?,?,?,?,?)")
    .run(row.id,row.businessId,row.managerId,row.generation,Date.now());
}
// Only a confirmed funded Team has a real Manager. Speculative ventures
// and proposed workers do not create Finder identities.
function operatingTeams(db:Store) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='ventures'").get()) return [];
  // Match the confirmed roster to live Ventures in one query. The roster key
  // identifies the Venture's key, while Finder assignments use its stored id.
  const roster=teamRoster().map(({businessId,managerId})=>({businessId,managerId}));
  return db.prepare<[string],{businessId:string;managerId:string}>(`
    SELECT v.id businessId,v.managerId FROM json_each(?) r JOIN ventures v
      ON v.key=json_extract(r.value,'$.businessId')
      AND v.managerId=json_extract(r.value,'$.managerId') AND v.state!='retired'
    ORDER BY CAST(r.key AS INTEGER)`).all(JSON.stringify(roster));
}
function teamIndex(teams:ReturnType<typeof operatingTeams>) {
  return new Map(teams.map(t=>[t.businessId,t.managerId]));
}
function describe(row:Assignment, teams:ReturnType<typeof teamIndex>,enabled?:boolean):FinderAssignment {
  let status:FinderStatus="active";
  if (row.paused || !(enabled??(!fleetPaused() && commercialEnabled()))) status="paused";
  else if (teams.get(row.businessId)!==row.managerId) status="unavailable";
  else {
    try {
      if (!growthWorkerActive(row.managerId)) status="unfunded";
      else {
        const model=approvedModelSpending(loadAgent(agentDirectory(row.managerId))).monetary;
        if (model?.provider!=="openai" || !model.automatic) status="unfunded";
        else if (!withCommercialJobs(row.managerId,(_,db)=>
          remainingMonthlyAllowance(db,model.budget)>=model.budget.maxRequestNanos,true)) status="unfunded";

      }
    } catch { status="unavailable"; }
  }
  const {paused:_,...fields}=row;
  return {...fields,status,locallyPaused:!!row.paused,manifest:{business:row.businessId,role:"customer-finder",agent:row.id,skills:[]}};
}

export function reconcileCustomerFinders(includeStatus=true):FinderAssignment[] {
  return operationStore(true,db=>{
    schema(db);
    const teams=operatingTeams(db);
    return db.transaction(()=>{
      for (const team of teams) {
        backfillBuyingRequestsInStore(db,team.businessId);
        const existing=db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(team.businessId);
        if (!existing) {
          const row={...team,id:identity(team.businessId,1),generation:1,paused:0};
          db.prepare("INSERT INTO customer_finders VALUES(@businessId,@id,@managerId,@generation,@paused)").run(row);
          record(db,row);
        } else if (existing.managerId!==team.managerId) {
          revokeFinderGrants(db,team.businessId);
          const row={...existing,...team,generation:existing.generation+1};
          row.id=identity(row.businessId,row.generation);
          db.prepare("UPDATE customer_finders SET id=@id,managerId=@managerId,generation=@generation WHERE businessId=@businessId").run(row);
          record(db,row);
        }
      }
      if (!includeStatus) return [];
      const index=teamIndex(teams);
      return teams.map(t=>describe(db.prepare<[string],Assignment>(
        "SELECT * FROM customer_finders WHERE businessId=?").get(t.businessId)!,index));
    }).immediate();
  });
}

// Reading never creates a role. A missing assignment remains visible until
// the scheduler has reconciled the operating Team.
export function finderAssignment(businessId:string):FinderAssignment|undefined {
  try {
    return operationStore(false,db=>{
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get()) return;
      const row=db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(businessId);
      return row && describe(row,teamIndex(operatingTeams(db)));
    });
  } catch { return undefined; }
}

// Resolve the operating roster and shared authority once for a portfolio read.
export function finderAssignmentsBatch(businessIds:readonly string[]):Map<string,FinderAssignment>{
  if(!businessIds.length)return new Map();
  try{
    return operationStore(false,db=>{
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get())return new Map();
      const rows=db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId IN (SELECT value FROM json_each(?))")
        .all(JSON.stringify([...new Set(businessIds)]));
      if(!rows.length)return new Map();
      const teams=teamIndex(operatingTeams(db)),enabled=!fleetPaused() && commercialEnabled();
      return new Map(rows.map(row=>[row.businessId,describe(row,teams,enabled)]));
    });
  }catch{return new Map();}
}

export function finderStatus(offset=0) {
  if (!Number.isSafeInteger(offset) || offset<0) throw Error("Invalid page.");
  return operationStore(false,db=>{
    const teams=operatingTeams(db),index=teamIndex(teams);
    const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get();
    return {total:teams.length,items:teams.slice(offset,offset+20).map(t=> {
      const row=!!exists && db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(t.businessId);
      return row ? describe(row,index) : {...t,status:"unprovisioned" as const};
    })};
  });
}

export function pauseCustomerFinder(businessId:string,paused:boolean) {
  if (typeof paused!=="boolean") throw Error("Choose a pause state.");
  return operationStore(true,db=>{
    schema(db);
    db.transaction(()=>{
      if (paused) revokeFinderGrants(db,businessId);
      if (!db.prepare("UPDATE customer_finders SET paused=? WHERE businessId=?").run(+paused,businessId).changes)
        throw Error("Unknown Finder.");
      if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='baseline_assignments'").get())
        db.prepare("UPDATE baseline_assignments SET paused=? WHERE businessId=? AND role='customer-finder'").run(+paused,businessId);
    }).immediate();
    return finderAssignment(businessId);
  });
}

// Rotation invalidates old leases while retaining evidence and source keys.
export function replaceCustomerFinder(businessId:string) {
  return operationStore(true,db=>{
    schema(db);
    const teams=operatingTeams(db);
    if (!teams.some(t=>t.businessId===businessId)) throw Error("No operating Team.");
    return db.transaction(()=>{
      const old=db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(businessId);
      if (!old) throw Error("Unknown Finder.");
      revokeFinderGrants(db,businessId);
      const row={...old,generation:old.generation+1};
      row.id=identity(businessId,row.generation);
      db.prepare("UPDATE customer_finders SET id=@id,generation=@generation WHERE businessId=@businessId").run(row);
      record(db,row);
      return describe(row,teamIndex(teams));
    }).immediate();
  });
}

function validText(value:unknown,max:number):value is string {
  return typeof value==="string" && value.length>0 && value.length<=max && !/[\x00-\x1f]/.test(value);
}

// The source adapter supplies independently verified evidence and permission.
// Batches share one authority check. Identity stays stable across replacements.
export function handoffProspects(businessId:string,finderId:string,prospects:ProspectHandoff[],origin?:AcquisitionOrigin & {grantId?:string}) {
  if (!Array.isArray(prospects) || (!prospects.length && !origin?.grantId) || prospects.length>500) throw Error("Invalid batch.");
  for (const p of prospects) {
    if (!p || !validText(p.identity,160) || !validText(p.source,500) ||
      !validText(p.fit,1000) || !validText(p.need,1000) ||
      !Number.isSafeInteger(p.observedAt) || p.observedAt<=0 || p.observedAt>Date.now() ||
      (p.sourceKind!==undefined && !["request","inbound","directory","signal"].includes(p.sourceKind)) ||
      (p.fitEvidence!==undefined && !["supported","unsuitable","unverified"].includes(p.fitEvidence)) ||
      (p.offerId!==undefined && !validText(p.offerId,160)) ||
      (p.deadline!==undefined && (!Number.isSafeInteger(p.deadline) || p.deadline<=0 || p.deadline>8640000000000000)) ||
      (p.costCents!==undefined && (!Number.isSafeInteger(p.costCents) || p.costCents<0)) ||
      (p.intentKey!==undefined && !validText(p.intentKey,500)) ||
      !["unknown","allowed","denied"].includes(p.contact)) throw Error("Invalid prospect evidence.");
  }
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const row=db.prepare<[string],Assignment>("SELECT * FROM customer_finders WHERE businessId=?").get(businessId);
      if (!row || row.id!==finderId || describe(row,teamIndex(operatingTeams(db))).status!=="active")
        throw Error("Finder authority unavailable.");
      const grant=origin?.grantId?currentFinderGrant(db,origin.grantId,businessId,finderId):undefined;
      if(origin?.grantId && (!grant || grant.sourceId!==origin.sourceId))throw Error("Finder grant is no longer authorized.");
      const event=db.prepare("INSERT OR IGNORE INTO finder_handoff_events VALUES(?,?,?,?,?,?)");
      const current=db.prepare("INSERT OR IGNORE INTO finder_handoffs VALUES(?,?,?,?)");
      const refresh=db.prepare(`UPDATE finder_handoffs SET finderId=?, evidence=?
        WHERE businessId=? AND identity=? AND json_extract(evidence,'$.observedAt')<=?`);
      const qualification=db.prepare(`INSERT INTO finder_qualification_sources VALUES(?,?,?,?,?)
        ON CONFLICT(businessId,buyer,source) DO UPDATE SET observedAt=excluded.observedAt,evidence=excluded.evidence
        WHERE excluded.observedAt>finder_qualification_sources.observedAt OR
          (excluded.observedAt=finder_qualification_sources.observedAt AND
           json_extract(finder_qualification_sources.evidence,'$.sourceKind') IS NULL AND
           json_extract(excluded.evidence,'$.sourceKind') IS NOT NULL)`);
      const recordRequest=buyingRequestWriter(db,businessId);
      const preserveCurrent=legacyHandoffWriter(db,businessId,recordRequest);
      const matches=recordBuyerObservationsInStore(db,businessId,prospects);
      let inserted=0;
      for (const [i,p] of prospects.entries()) {
        const match=matches[i];
        recordAcquisition(db,businessId,match.buyer,p,match.disposition,Date.now(),origin);
        const evidence=JSON.stringify({...p,disposition:match.disposition});
        if(match.disposition==="review")continue;
        preserveCurrent(match.buyer);
        qualification.run(businessId,match.buyer,p.source,p.observedAt,evidence);
        const replay=!event.run(businessId,match.buyer,p.source,p.observedAt,finderId,evidence).changes;
        recordRequest(match.buyer,p,{sourceId:origin?.sourceId,replay});
        if(replay)continue;
        if (current.run(businessId,match.buyer,finderId,evidence).changes) inserted++;
        else refresh.run(finderId,evidence,businessId,match.buyer,p.observedAt);
      }
      if(grant)recordFinderContribution(db,grant,prospects.length,Date.now());
      return {inserted};
    }).immediate();
  });
}
export function handoffProspect(businessId:string,finderId:string,p:ProspectHandoff) {
  return handoffProspects(businessId,finderId,[p]);
}

// Qualification is independent of contact. Recheck the original source on
// the bounded page, after all adapter overrides, even before the next handoff.
function currentContact(db:Store,businessId:string,evidence:ProspectHandoff):ProspectHandoff {
  const {identity,source,offerId}=evidence;
  // Both Manager projections reach this point after choosing the current
  // disposition. Explain a withheld revision even for a suppressed buyer.
  const currentDemand=rejectedDemandInStore(db,businessId,evidence);
  if(currentDemand)evidence={...evidence,currentDemand};
  if(evidence.contact==="denied" || !buyingRequestRestrictionInStore(db,{businessId,identity,source,offerId}))
    return evidence;
  return {...evidence,contact:"denied"};
}

// This is the Manager's scoped read. The Finder has no cross-Business read,
// sending, quoting, purchasing or publication interface.
function describeEvidence(businessId:string,evidence:string,globalState:ReturnType<typeof globalDisposition>,channelState:ReturnType<typeof channelDisposition>):ProspectHandoff {
  const p=JSON.parse(evidence) as ProspectHandoff;
  return {...p,...globalState(p),...channelState(p),...signalDisposition(businessId,p.source,Date.now(),p.observedAt),...inboundDisposition(businessId,p.source),...requestDisposition(businessId,p.source),...directoryDisposition(businessId,p.source),...tenderDisposition(businessId,p.source,Date.now(),p.observedAt),...marketplaceDisposition(businessId,p.source),...referralDisposition(businessId,p.source)};
}
export type ManagerQualification = {
  buyerId:string; firstSeenAt:number; evidence:ProspectHandoff;
  buyerDisposition:string; qualification:Qualification;
};

// All sources are ranked before paging. A buyer appears once, using their
// strongest current evidence. The source table retains the other windows.
function qualificationsInStore(db:Store,businessId:string,now:number,offerId?:string,offset=0,limit=100,buyerId?:string,researchOrder=false):ManagerQualification[] {
  const exists=(name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
  if(!exists("finder_handoffs"))return [];
  const sourceTable=exists("finder_qualification_sources")?"finder_qualification_sources":"finder_handoffs";
  const source=sourceTable==="finder_qualification_sources"
    ? "SELECT rowid sourceId,buyer,evidence,source,observedAt FROM finder_qualification_sources WHERE businessId=@business"
    : "SELECT rowid sourceId,identity buyer,evidence,json_extract(evidence,'$.source') source,json_extract(evidence,'$.observedAt') observedAt FROM finder_handoffs WHERE businessId=@business";
  const seen=exists("portfolio_buyer_seen") ? `
    SELECT s.buyer,s.firstAt,b.review,b.suppressed FROM portfolio_buyer_seen s
      JOIN portfolio_buyers b ON b.id=s.buyer WHERE s.business=@business` :
    "SELECT NULL buyer,NULL firstAt,0 review,0 suppressed WHERE 0";
  const requests=exists("public_request_observations") ? `
    SELECT o.source,o.disposition,o.deadline,o.observedAt,o.serviceId,o.permission
    FROM public_request_observations o JOIN
      (SELECT max(seq) seq FROM public_request_observations WHERE businessId=@business GROUP BY requestKey) latest
      ON latest.seq=o.seq` : "SELECT NULL source,NULL disposition,NULL deadline,NULL observedAt,NULL serviceId,NULL permission WHERE 0";
  const marketplace=exists("marketplace_observations") ? `
    SELECT o.source,o.disposition,o.deadline,o.observedAt,o.serviceId,o.permission || ' · ' || o.response permission
    FROM marketplace_observations o JOIN
      (SELECT max(seq) seq FROM marketplace_observations WHERE businessId=@business GROUP BY recordKey) latest
      ON latest.seq=o.seq` : "SELECT NULL source,NULL disposition,NULL deadline,NULL observedAt,NULL serviceId,NULL permission WHERE 0";
  const referrals=exists("referral_observations") ? `
    SELECT o.source,CASE WHEN g.enabled IS NULL OR g.enabled=0 OR g.revision!=o.revision THEN 'withdrawn'
      WHEN NOT finderReferralApproved(o.purpose) THEN 'service no longer approved'
      WHEN o.disposition='eligible' AND o.observedAt<@now-2592000000 THEN 'expired'
      ELSE o.disposition END status
    FROM referral_observations o LEFT JOIN referral_grants g ON
      g.businessId=o.businessId AND g.partnerId=o.partnerId AND g.purpose=o.purpose
    WHERE o.businessId=@business AND NOT EXISTS(SELECT 1 FROM referral_observations n
      WHERE n.businessId=o.businessId AND n.source=o.source AND n.seq>o.seq)`
    : "SELECT NULL source,NULL status WHERE 0";
  const globalState=globalDisposition(businessId,now);
  const channelState=channelDisposition(businessId,now);
  const ids=approvedServiceIds();
  const approved=new Set(ids);
  // Read the latest signal through the same connection and snapshot as the
  // ranking query. The source index supports a bounded lookup by source.
  type SignalRow={observedAt:number;status:string;text:string;problemEvidence:string;
    organization:string;serviceId:string;permission:string;attribution:string};
  const hasSignals=exists("public_signal_observations");
  const signalState=(raw:string|null,observedAt:number)=>{
    if(!raw)return;
    const r=JSON.parse(raw) as SignalRow;
    let disposition:string=publicSignalState(r,now,ids);
    if(disposition==="eligible" && r.observedAt>observedAt)disposition="superseded";
    return {disposition,permission:r.permission+" · "+r.attribution};
  };
  db.function("finderReferralApproved",(id:string)=>+approved.has(id));
  const state=(disposition:string|null,deadline:number|null,observed:number|null,service:string|null)=>{
    if(disposition===null)return undefined;
    if(disposition==="eligible" && (Number(deadline)<=now || Number(observed)<now-30*86400000))return "expired";
    if(disposition==="eligible" && service && !approved.has(service))return "service no longer approved";
    return disposition;
  };
  db.function("finderPublicState",state);
  // Resolve each source once. Carry only current overrides and scores through
  // the sort, then fetch the original handoffs for the winning page by rowid.
  db.function("finderAssessment",(raw:string,status:string|null,deadline:number|null,
    permission:string|null,suppressed:number|null,signal:string|null)=>{
    const p=JSON.parse(raw) as ProspectHandoff;
    const changes:Partial<ProspectHandoff>={
      ...globalState(p),...channelState(p),...signalState(signal,p.observedAt),
      ...inboundDisposition(businessId,p.source,now),...directoryDisposition(businessId,p.source,now),
      ...tenderDisposition(businessId,p.source,now,p.observedAt),
      ...(status!==null?{disposition:status}:{}),
      ...(deadline!==null?{deadline}:{}),
      ...(permission!==null?{permission}:{}),
      ...(suppressed?{contact:"denied"}:{})
    };
    const evidence={...p,...changes};
    return JSON.stringify({changes,score:qualifyProspect(evidence,now,offerId).score,
      research:researchOrder?leadResearchRank(evidence,now).score:undefined});
  });
  const priority=(researchOrder?"research DESC,":"")+"score DESC,observedAt DESC";
  const signalJoin=hasSignals ? `LEFT JOIN public_signal_observations sig ON sig.seq=(
    SELECT x.seq FROM public_signal_observations x WHERE x.businessId=@business AND x.source=s.source
    ORDER BY x.observedAt DESC LIMIT 1)` : "";
  const signalJson=hasSignals ? `CASE WHEN sig.seq IS NULL THEN NULL ELSE json_object(
    'observedAt',sig.observedAt,'status',sig.status,'text',sig.text,'problemEvidence',sig.problemEvidence,
    'organization',sig.organization,'serviceId',sig.serviceId,'permission',sig.permission,
    'attribution',sig.attribution) END` : "NULL";
  const rows=db.prepare(`WITH sources AS (${source}), seen AS (${seen}), requests AS (${requests} UNION ALL ${marketplace}), referrals AS (${referrals}),
    joined AS (SELECT s.*,v.firstAt,v.suppressed,r.deadline,r.permission,${signalJson} signal,
      coalesce(finderPublicState(r.disposition,r.deadline,r.observedAt,r.serviceId),t.status) status
      FROM sources s LEFT JOIN seen v ON v.buyer=s.buyer LEFT JOIN requests r ON r.source=s.source LEFT JOIN referrals t ON t.source=s.source ${signalJoin}
      WHERE coalesce(v.review,0)=0 ${buyerId===undefined?"":"AND s.buyer=@buyer"}),
    assessed AS MATERIALIZED (SELECT sourceId,buyer,source,observedAt,firstAt,
      finderAssessment(evidence,status,deadline,permission,suppressed,signal) assessment FROM joined),
    scored AS (SELECT *,json_extract(assessment,'$.score') score,
      ${researchOrder?"json_extract(assessment,'$.research')":"0"} research FROM assessed),
    ranked AS (SELECT *,row_number() OVER(PARTITION BY buyer ORDER BY ${priority},source ASC) rn FROM scored),
    page AS (SELECT * FROM ranked WHERE rn=1 ORDER BY ${priority},buyer ASC LIMIT @limit OFFSET @offset)
    SELECT buyer,firstAt,assessment,(SELECT evidence FROM ${sourceTable}
      WHERE rowid=page.sourceId AND businessId=@business) evidence
    FROM page ORDER BY ${priority},buyer ASC`)
    .all({business:businessId,limit,offset,...(buyerId===undefined?{}:{buyer:buyerId}),...(exists("referral_observations")?{now}:{})}) as
      {buyer:string;evidence:string;firstAt:number|null;assessment:string}[];
  return rows.map(row=>{
    const raw=JSON.parse(row.evidence) as ProspectHandoff;
    const {changes}=JSON.parse(row.assessment) as {changes:Partial<ProspectHandoff>};
    const evidence=currentContact(db,businessId,{...raw,...changes});
    return {buyerId:row.buyer,firstSeenAt:row.firstAt??raw.observedAt,evidence,
      buyerDisposition:raw.disposition??"repeat",qualification:qualifyProspect(evidence,now,offerId)};
  });
}

// Stable, scoped read interface for downstream commercial decisions. A
// qualification never authorises contact, spending, or a commitment.
function readManagerQualifications(businessId:string,managerId:string,now:number,offerId:string|undefined,
  page:{offset:number}|{buyerId:string}):ManagerQualification[] {
  const offset="offset" in page?page.offset:0;
  if(!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(now) || now<=0 ||
    ("buyerId" in page && !page.buyerId))throw Error("Invalid page.");
  return operationStore(false,db=>{
    if (!operatingTeams(db).some(t=>t.businessId===businessId && t.managerId===managerId))
      throw Error("Manager scope denied.");
    return "buyerId" in page
      ? qualificationsInStore(db,businessId,now,offerId,0,1,page.buyerId)
      : qualificationsInStore(db,businessId,now,offerId,offset,100);
  });
}
export function managerQualifications(businessId:string,managerId:string,offset=0,now=Date.now(),offerId?:string):ManagerQualification[] {
  return readManagerQualifications(businessId,managerId,now,offerId,{offset});
}
export function managerQualificationById(businessId:string,managerId:string,buyerId:string,offerId:string,now=Date.now()) {
  return readManagerQualifications(businessId,managerId,now,offerId,{buyerId})[0];
}
export function managerProspects(businessId:string,managerId:string,offset=0) {
  return managerQualifications(businessId,managerId,offset).map(row=>({...row.evidence,
    qualification:row.qualification,firstSeenAt:row.firstSeenAt,buyerDisposition:row.buyerDisposition}));
}

// Retain separate source windows even when the current buyer is deduplicated.
export function managerProspectHistory(businessId:string,managerId:string,offset=0):ProspectHandoff[]{
  if(!Number.isSafeInteger(offset) || offset<0)throw Error("Invalid page.");
  return operationStore(false,db=>{
    if(!operatingTeams(db).some(t=>t.businessId===businessId && t.managerId===managerId))
      throw Error("Manager scope denied.");
    const globalState=globalDisposition(businessId,Date.now());
    const channelState=channelDisposition(businessId,Date.now());
    return db.prepare<[string,number],{evidence:string}>(
      "SELECT evidence FROM finder_handoff_events WHERE businessId=? ORDER BY rowid DESC LIMIT 100 OFFSET ?")
      .all(businessId,offset).map(r=>currentContact(db,businessId,describeEvidence(businessId,r.evidence,globalState,channelState)));
  });
}

// Only the owning Manager's commercial review receives this bounded snapshot.
// The source text is untrusted evidence and confers no contact authority.
export function managerFinderContext(managerId:string):string {
  try {
    return operationStore(false,db=>{
      const team=operatingTeams(db).find(t=>t.managerId===managerId);
      if (!team) return "";
      const now=Date.now();
      const rows=qualificationsInStore(db,team.businessId,now,undefined,0,100,undefined,true);
      let research:ReturnType<typeof channelResearchSummary>=[];
      try{research=channelResearchSummary(team.businessId,managerId,now);}catch{}
      if(!rows.length && !research.length)return "";
      let conversion:ReturnType<typeof conversionPriority>|undefined;
      try{conversion=conversionPriority(db,team.businessId,now);}catch{/* Unavailable evidence grants no priority. */}
      const priorities=new Map([...conversion?.offers??[]].map(([id,value])=>[id,value.priority]));
      const brief=leadResearchBrief(rows,now,priorities);
      let paid:ReturnType<typeof leadPaidFeedback>|{available:false}={available:false};
      try{paid=leadPaidFeedback(db,team.businessId,now);}catch{/* Missing ledger evidence stays unavailable. */}
      // Compact, complete JSON. Bound source text before serializing.
      const aggregateResearch=research.map(r=>({channel:r.channel,count:r.research,
        example:r.examples[0] && {repeatedOnPages:r.examples[0].repeatedOnPages,title:r.examples[0].title.slice(0,100),url:r.examples[0].url.slice(0,100),
          evidence:r.examples[0].evidence.slice(0,120)}}));
      const conversionSummary=conversion?.available?[...conversion.offers].sort((a,b)=>b[1].priority-a[1].priority)
        .slice(0,3).map(([offerId,value])=>({offerId,...value})):undefined;
      const context={aggregateResearch,conversionSummary,profile:{...brief.profile,offers:brief.profile.offers.slice(0,3),paid},
        shortlist:[...brief.shortlist,...brief.watch.map(row=>({row,research:{score:0,fit:0,signal:0,reach:0}}))].slice(0,4).map(({row,research})=>({
          buyerId:row.buyerId,identity:row.evidence.identity.slice(0,80),offerId:row.evidence.offerId,source:row.evidence.source.slice(0,120),
          need:row.evidence.need.slice(0,100),fit:row.evidence.fit.slice(0,80),
          observedAt:row.evidence.observedAt,contact:row.evidence.contact,
          qualification:row.qualification.state,research
        }))};
      let json=JSON.stringify(context);
      while(json.length>1700 && context.shortlist.length>1){
        context.shortlist.pop();json=JSON.stringify(context);
      }
      if(json.length>1700){
        json=JSON.stringify({aggregateResearch,profile:{basis:brief.profile.basis,sample:brief.profile.sample,
          qualified:brief.profile.qualified},shortlist:context.shortlist});
      }
      while(json.length>1700 && aggregateResearch.length){
        aggregateResearch.pop();
        json=JSON.stringify({aggregateResearch,profile:{basis:brief.profile.basis,sample:brief.profile.sample,
          qualified:brief.profile.qualified},shortlist:context.shortlist});
      }
      return json;
    });
  } catch { return ""; }
}

function readBuyingRequests<T>(businessId:string,managerId:string,offset:number,read:(db:Store)=>T){
  if(!Number.isSafeInteger(offset) || offset<0)throw Error("Invalid page.");
  return operationStore(false,db=>{
    if(!operatingTeams(db).some(t=>t.businessId===businessId && t.managerId===managerId))
      throw Error("Manager scope denied.");
    return read(db);
  });
}

export function managerBuyingRequests(businessId:string,managerId:string,offset=0){
  return readBuyingRequests(businessId,managerId,offset,db=>buyingRequestsInStore(db,businessId,offset));
}
export function managerBuyingRequestById(businessId:string,managerId:string,requestId:string){
  return readBuyingRequests(businessId,managerId,0,db=>buyingRequestsInStore(db,businessId,0,requestId)[0]);
}
export function managerBuyingRequestHistory(businessId:string,managerId:string,requestId?:string,offset=0){
  return readBuyingRequests(businessId,managerId,offset,db=>buyingRequestHistoryInStore(db,businessId,offset,requestId));
}
