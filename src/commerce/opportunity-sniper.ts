import type Database from "better-sqlite3";
import { operationStore } from "./commercial-mandate.js";
import { currentPublicRequestEvidenceIn } from "./public-request-records.js";

const day=86_400_000;
const staleAfter=30*60_000;
type CheckState="complete"|"partial"|"failed";
type SourceRef={ref:string;href?:string;status:string};
type StoredDecision={id:number;businessId:string;requestKey:string;requestRevision:number;decisionAt:number;
  disposition:"held"|"skipped";freshness:"current"|"stale";reason:string;evidence:string;
  capacityReservation:string|null;externalEffect:string|null};
type CheckRow={businessId:string;status:CheckState;lastAttemptAt:number;lastCompletedAt:number|null;
  requestCount:number;reason:string|null};

function exists(db:Database.Database,table:string){
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(table);
}

function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS opportunity_sniper_decisions(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      businessId TEXT NOT NULL,
      requestKey TEXT NOT NULL,
      requestRevision INTEGER NOT NULL,
      decisionAt INTEGER NOT NULL,
      disposition TEXT NOT NULL CHECK(disposition IN ('held','skipped')),
      freshness TEXT NOT NULL CHECK(freshness IN ('current','stale')),
      reason TEXT NOT NULL,
      evidence TEXT NOT NULL,
      capacityReservation TEXT,
      externalEffect TEXT,
      UNIQUE(businessId,requestKey,requestRevision));
    CREATE INDEX IF NOT EXISTS opportunity_sniper_live_order
      ON opportunity_sniper_decisions(businessId,id DESC);
    CREATE TABLE IF NOT EXISTS opportunity_sniper_check_status(
      businessId TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK(status IN ('complete','partial','failed')),
      lastAttemptAt INTEGER NOT NULL,
      lastCompletedAt INTEGER,
      requestCount INTEGER NOT NULL,
      reason TEXT);
    CREATE TRIGGER IF NOT EXISTS opportunity_sniper_decision_immutable_update
      BEFORE UPDATE ON opportunity_sniper_decisions
      BEGIN SELECT RAISE(ABORT,'Opportunity decision receipts are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS opportunity_sniper_decision_immutable_delete
      BEFORE DELETE ON opportunity_sniper_decisions
      BEGIN SELECT RAISE(ABORT,'Opportunity decision receipts are immutable'); END;`);
}

function assessment(row:ReturnType<typeof currentPublicRequestEvidenceIn>[number],now:number){
  const freshness:StoredDecision["freshness"] = row.deadline<=now || row.observedAt<now-30*day ? "stale" : "current";
  if(row.disposition==="withdrawn")return {freshness,disposition:"skipped" as const,
    reason:"Skipped · the current Buying request observation records a withdrawal."};
  if(freshness==="stale")return {freshness,disposition:"skipped" as const,
    reason:"Skipped · the recorded source observation or deadline is stale."};
  if(row.disposition!=="eligible")return {freshness,disposition:"skipped" as const,
    reason:"Skipped · the current Buying request observation did not pass its existing source checks."};
  return {freshness,disposition:"held" as const,
    reason:"Held · current Buyer restrictions and an Opportunity Radar finding are unavailable to this shadow check."};
}

function references(row:ReturnType<typeof currentPublicRequestEvidenceIn>[number]){
  const ref=`public-request-observation:${row.seq}`;
  return {
    sourceObservation:{ref,href:row.source,status:"recorded"} satisfies SourceRef,
    buyerResolution:{ref:null,status:"unavailable; this request snapshot has only an owner-attested organisation identity"},
    restrictions:{ref:null,status:`unavailable; the source disposition is ${row.disposition}, but no separate current restriction record exists`},
    radarFinding:{ref:null,status:"unavailable"},
  };
}

function businessIds(db:Database.Database,rows:ReturnType<typeof currentPublicRequestEvidenceIn>){
  const ids=new Set(rows.map(row=>row.businessId));
  if(exists(db,"customer_finders"))for(const row of db.prepare<[],{businessId:string}>(
    "SELECT businessId FROM customer_finders ORDER BY businessId").all())ids.add(row.businessId);
  return [...ids];
}

export function recordOpportunityShadowDecisions(now=Date.now()){
  if(!Number.isSafeInteger(now)||now<=0)throw Error("Choose a valid shadow check time.");
  return operationStore(true,db=>db.transaction(()=>{
    schema(db);
    const rows=currentPublicRequestEvidenceIn(db);
    const receipts:{id:number;businessId:string;requestKey:string;requestRevision:number;
      decisionAt:number;disposition:"held"|"skipped"}[]=[];
    const byBusiness=new Map<string,typeof rows>();
    for(const row of rows)byBusiness.set(row.businessId,[...(byBusiness.get(row.businessId)??[]),row]);
    for(const row of rows){
      const result=assessment(row,now);
      const evidence=references(row);
      db.prepare(`INSERT OR IGNORE INTO opportunity_sniper_decisions
        (businessId,requestKey,requestRevision,decisionAt,disposition,freshness,reason,evidence,capacityReservation,externalEffect)
        VALUES(?,?,?,?,?,?,?,?,NULL,NULL)`).run(row.businessId,row.requestKey,row.seq,now,result.disposition,
          result.freshness,result.reason,JSON.stringify(evidence));
      receipts.push(db.prepare<[string,string,number],typeof receipts[number]>(`SELECT id,businessId,requestKey,
        requestRevision,decisionAt,disposition FROM opportunity_sniper_decisions
        WHERE businessId=? AND requestKey=? AND requestRevision=?`).get(row.businessId,row.requestKey,row.seq)!);
    }
    for(const businessId of businessIds(db,rows)){
      const requests=byBusiness.get(businessId)??[];
      const partial=requests.some(row=>row.disposition==="eligible" && assessment(row,now).disposition==="held");
      const status:CheckState=partial?"partial":"complete";
      const reason=partial?"Some evidence needed for eligibility is unavailable; this check did not reserve capacity or dispatch work.":null;
      db.prepare(`INSERT INTO opportunity_sniper_check_status(businessId,status,lastAttemptAt,lastCompletedAt,requestCount,reason)
        VALUES(?,?,?,?,?,?) ON CONFLICT(businessId) DO UPDATE SET status=excluded.status,
        lastAttemptAt=excluded.lastAttemptAt,lastCompletedAt=excluded.lastCompletedAt,
        requestCount=excluded.requestCount,reason=excluded.reason`).run(businessId,status,now,now,requests.length,reason);
    }
    return {businesses:businessIds(db,rows).length,requests:rows.length,receipts};
  }).immediate());
}

export function recordOpportunityShadowFailure(now=Date.now()){
  if(!Number.isSafeInteger(now)||now<=0)return;
  try{
    operationStore(true,db=>{
      schema(db);
      for(const businessId of businessIds(db,currentPublicRequestEvidenceIn(db))){
        db.prepare(`INSERT INTO opportunity_sniper_check_status(businessId,status,lastAttemptAt,lastCompletedAt,requestCount,reason)
          VALUES(?,'failed',?,NULL,0,'The shadow decision source could not be read.')
          ON CONFLICT(businessId) DO UPDATE SET status='failed',lastAttemptAt=excluded.lastAttemptAt,
          reason=excluded.reason`).run(businessId,now);
      }
    });
  }catch{
    // The last confirmed snapshot remains available when the store itself is unavailable.
  }
}

export function opportunityDecisionFeed(input:{businessId:string;before?:number;limit?:number;now?:number}){
  const {businessId}=input;
  const before=input.before;
  const limit=input.limit??10;
  const now=input.now??Date.now();
  if(typeof businessId!=="string"||!businessId.trim()||businessId.length>200||/[\x00-\x1f\x7f]/.test(businessId) ||
    (before!==undefined&&(!Number.isSafeInteger(before)||before<=0))||!Number.isSafeInteger(limit)||limit<1||limit>20||
    !Number.isSafeInteger(now)||now<=0)throw Error("Invalid opportunity decision scope or page.");
  return operationStore(false,db=>{
    const hasReceipts=exists(db,"opportunity_sniper_decisions");
    const hasChecks=exists(db,"opportunity_sniper_check_status");
    const check=hasChecks?db.prepare<[string],CheckRow>("SELECT * FROM opportunity_sniper_check_status WHERE businessId=?").get(businessId):undefined;
    const current=exists(db,"public_request_observations")
      ?new Map(currentPublicRequestEvidenceIn(db,businessId).map(row=>[row.requestKey,row.seq])):undefined;
    const total=hasReceipts?db.prepare<[string],{total:number}>(
      "SELECT count(*) total FROM opportunity_sniper_decisions WHERE businessId=?").get(businessId)!.total:0;
    const raw=hasReceipts?db.prepare<[string,number|null,number|null,number],StoredDecision>(`SELECT * FROM opportunity_sniper_decisions
      WHERE businessId=? AND (? IS NULL OR id<?) ORDER BY id DESC LIMIT ?`).all(businessId,before??null,before??null,limit+1):[];
    const items=raw.slice(0,limit).map(row=>{
      const currentRevision=current?.get(row.requestKey)??null;
      return {...row,id:String(row.id),evidence:JSON.parse(row.evidence) as ReturnType<typeof references>,
        mode:"shadow" as const,currentRevision,isCurrentRevision:currentRevision===row.requestRevision};
    });
    let status:"never_checked"|CheckState|"stale"="never_checked";
    if(check){
      status=check.status;
      if(check.status!=="failed"&&check.lastCompletedAt!==null&&now-check.lastCompletedAt>staleAfter)status="stale";
      if(current===undefined&&total>0&&status!=="failed")status="partial";
    }
    const hasMore=raw.length>limit;
    return {businessId,status,checkedAt:check?.lastCompletedAt??null,lastAttemptAt:check?.lastAttemptAt??null,
      lastConfirmedAt:check?.lastCompletedAt??null,total,requestCount:check?.requestCount??0,
      emptyReason:status==="complete"&&total===0?"No current Buying requests have a completed shadow decision.":null,
      reason:check?.reason??null,items,hasMore,nextCursor:hasMore?String(items.at(-1)?.id??""):null};
  });
}
