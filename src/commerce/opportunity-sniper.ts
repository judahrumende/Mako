import type Database from "better-sqlite3";
import { operationStore } from "./commercial-mandate.js";
import { currentPublicRequestEvidenceIn } from "./public-request-records.js";
import { managerQualificationById } from "./customer-finder.js";
import { inspectScopedIntroduction,type ScopedIntroductionInspection } from "./scoped-introductions.js";
import { commercialScopes } from "./commercial-attribution.js";
import { readScopedCommercialFunnel } from "./commercial-funnel.js";
import { readOpportunityCapacity,type OpportunityCapacityEvidence } from "./service-proposals.js";
import { serviceMandate } from "./service-mandate.js";

const day=86_400_000;
const staleAfter=30*60_000;
export const commercialCycleIntervalMs=30_000;
type CheckState="complete"|"partial"|"failed";
type SourceRef={ref:string;href?:string;status:string};
type StoredDecision={id:number;businessId:string;requestKey:string;requestRevision:number;decisionAt:number;
  disposition:"held"|"skipped";freshness:"current"|"stale";reason:string;evidence:string;
  capacityReservation:string|null;externalEffect:string|null};
type CheckRow={businessId:string;status:CheckState;lastAttemptAt:number;lastCompletedAt:number|null;
  requestCount:number;reason:string|null};
type PublicRow=ReturnType<typeof currentPublicRequestEvidenceIn>[number];
type Canonical={requestId:string;buyerId:string;occasionKey:string;firstDiscoveredAt:number;
  publishedAt:number|null;role:"origin"|"support";sourceRevision:number};
type Candidate={row:PublicRow;canonical:Canonical|null;freshness:"current"|"stale";
  disposition:"held"|"skipped";shadowStatus:"eligible"|"held"|"skipped";reason:string;
  evidence:Record<string,unknown>;serviceId:string;deadline:number;expectedNetContributionCents:number|null;
  confidence:number;rank:number|null;slots:number|null};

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
function safeRef(value:string){return value.length<=300?value:"[opaque reference omitted]";}

function canonicalRequestIn(db:Database.Database,row:PublicRow):Canonical|null{
  if(!exists(db,"buying_request_observations")||!exists(db,"buying_requests"))return null;
  const rows=db.prepare<[string,string,number],Canonical>(`
    SELECT r.requestId,r.buyerId,r.occasionKey,r.firstDiscoveredAt,r.publishedAt,
      o.role,o.sourceRevision
    FROM buying_request_observations o JOIN buying_requests r ON r.requestId=o.requestId AND r.buyerId=o.buyerId
    WHERE o.businessId=? AND o.sourceRecordRef=? AND o.sourceRevision=? AND o.requestId IS NOT NULL
      AND o.role IN ('origin','support')
    ORDER BY CASE o.role WHEN 'origin' THEN 0 ELSE 1 END,o.requestId`).all(row.businessId,row.source,row.observedAt);
  const ids=[...new Set(rows.map(item=>item.requestId))];
  if(ids.length!==1)return null;
  return rows.find(item=>item.requestId===ids[0])??null;
}

function currentBuyer(row:PublicRow,canonical:Canonical,now:number){
  try{
    const finder=operationStore(false,db=>db.prepare<[string],{managerId:string}>(
      "SELECT managerId FROM customer_finders WHERE businessId=?").get(row.businessId));
    if(!finder)return {status:"unavailable" as const,ref:`buyer:${canonical.buyerId}`,fit:null as null|number};
    const buyer=managerQualificationById(row.businessId,finder.managerId,canonical.buyerId,row.serviceId,now);
    if(!buyer || buyer.evidence.source!==row.source || buyer.evidence.observedAt!==row.observedAt ||
      buyer.evidence.offerId!==row.serviceId || buyer.qualification.state!=="qualified" ||
      buyer.evidence.fitEvidence!=="supported")
      return {status:"stale" as const,ref:`buyer:${canonical.buyerId}`,fit:null as null|number};
    return {status:"current" as const,ref:`buyer:${canonical.buyerId}`,fit:buyer.qualification.score};
  }catch{return {status:"unavailable" as const,ref:`buyer:${canonical.buyerId}`,fit:null as null|number};}
}

function currentScope(businessId:string,serviceId:string){
  return operationStore(false,db=>commercialScopes(db,businessId)
    .find(scope=>scope.serviceId===serviceId && scope.trialId!==null)??null);
}

function wilsonLower95(successes:number,total:number){
  if(!Number.isSafeInteger(successes)||!Number.isSafeInteger(total)||successes<0||total<=0||successes>total)return 0;
  const z=1.645,p=successes/total,z2=z*z;
  return Math.max(0,(p+z2/(2*total)-z*Math.sqrt((p*(1-p)+z2/(4*total))/total))/(1+z2/total));
}
export function conservativeContribution(input:{currency:string|null;exposed:number|null;paid:number|null;
  contributionCents:number|null;confidence:"observed"|"inconclusive"|"unknown"}):{
  status:"eligible"|"held"|"ineligible";expectedNetCents:number|null;probabilityLowerBound:number|null;
  reason:string;confidence:number;
}{
  const {currency,exposed,paid,contributionCents}=input;
  if(currency!=="AUD"||input.confidence!=="observed"||exposed===null||paid===null||contributionCents===null||
    !Number.isSafeInteger(exposed)||!Number.isSafeInteger(paid)||exposed<10||paid<0||paid>exposed||
    !Number.isSafeInteger(contributionCents))
    return {status:"held",expectedNetCents:null,probabilityLowerBound:null,
      reason:currency!=="AUD"?"Contribution currency is unsupported.":"Verified delivery, settlement, refund and cost evidence is incomplete.",confidence:0};
  if(paid===0||contributionCents<=0)
    return {status:"ineligible",expectedNetCents:Math.min(0,contributionCents),probabilityLowerBound:0,
      reason:"Conservative expected net contribution is not positive.",confidence:exposed};
  const probabilityLowerBound=wilsonLower95(paid,exposed);
  const perPaid=Math.floor(contributionCents/paid);
  const expectedNetCents=Math.floor(perPaid*probabilityLowerBound);
  if(expectedNetCents<=0)return {status:"ineligible",expectedNetCents,probabilityLowerBound,
    reason:"Conservative expected net contribution is not positive.",confidence:exposed};
  return {status:"eligible",expectedNetCents,probabilityLowerBound,
    reason:"Positive conservative AUD contribution is supported by observed accepted and settled deliveries.",confidence:exposed};
}

export type OpportunityTiming={now:number;deadline:number;queueCount:number;routeP95Ms:number;
  routeSource:"measured-p95"|"approved-turnaround-bound";recoveryP95Ms:number|null;schedulerIntervalMs?:number};
export function evaluateOpportunityTiming(input:OpportunityTiming){
  const interval=input.schedulerIntervalMs??commercialCycleIntervalMs;
  if(!Number.isSafeInteger(input.now)||input.now<=0||!Number.isSafeInteger(input.deadline)||input.deadline<=0||
    !Number.isSafeInteger(input.queueCount)||input.queueCount<0||!Number.isSafeInteger(input.routeP95Ms)||input.routeP95Ms<=0||
    !Number.isSafeInteger(interval)||interval<=0||input.recoveryP95Ms!==null&&
    (!Number.isSafeInteger(input.recoveryP95Ms)||input.recoveryP95Ms<0))throw Error("Invalid opportunity timing evidence.");
  const recoveryMarginMs=Math.max(2*interval,input.recoveryP95Ms??0);
  const queuedWorkMs=input.queueCount*input.routeP95Ms;
  const normalCompletionAt=input.now+queuedWorkMs+input.routeP95Ms;
  const safeCompletionAt=normalCompletionAt+recoveryMarginMs;
  const meetsDeadline=safeCompletionAt<input.deadline;
  return {status:meetsDeadline?"meets-deadline" as const:"misses-deadline" as const,
    routeP95Ms:input.routeP95Ms,routeSource:input.routeSource,queueCount:input.queueCount,queuedWorkMs,
    normalCompletionAt,recoveryP95Ms:input.recoveryP95Ms,recoveryMarginMs,safeCompletionAt,deadline:input.deadline,
    expeditedPath:{status:"unavailable" as const,completionAt:null},interruptionRecommended:false};
}

export type RankInput={requestId:string;deadline:number;expectedNetContributionCents:number;confidence:number};
export function rankOpportunityCandidates<T extends RankInput>(candidates:readonly T[]):(T&{rank:number})[]{
  return [...candidates].sort((a,b)=>a.deadline-b.deadline||
    b.expectedNetContributionCents-a.expectedNetContributionCents||b.confidence-a.confidence||
    (a.requestId<b.requestId?-1:a.requestId>b.requestId?1:0)).map((candidate,index)=>({...candidate,rank:index+1}));
}
export function allocateOpportunityCapacity<T extends RankInput>(candidates:readonly T[],availableSlots:number){
  if(!Number.isSafeInteger(availableSlots)||availableSlots<0)throw Error("Invalid uncommitted opportunity capacity.");
  return rankOpportunityCandidates(candidates).map(candidate=>({...candidate,
    admission:candidate.rank<=availableSlots?"eligible" as const:"held" as const}));
}

function scopedContribution(row:PublicRow,now:number):{
  status:"eligible"|"held"|"ineligible";expectedNetCents:number|null;confidence:number;
  ref:string|null;source:string|null;trialId:number|null;exposed:number|null;paid:number|null;currency:string|null;reason:string;
  evidence:Record<string,unknown>;
}{
  const scope=currentScope(row.businessId,row.serviceId);
  if(!scope||scope.trialId===null)return {status:"held",expectedNetCents:null,confidence:0,ref:null,
    source:null,trialId:null,exposed:null,paid:null,currency:null,reason:"No current approved service trial is linked to this Business.",evidence:{}};
  const result=readScopedCommercialFunnel({businessId:row.businessId,trialId:scope.trialId,source:"public-buying-requests"},now);
  const cohort=result.cohorts.find(item=>item.businessId===row.businessId && item.trialId===scope.trialId &&
    item.source==="public-buying-requests");
  if(result.availability!=="available"||!cohort)return {status:"held",expectedNetCents:null,confidence:0,
    ref:`commercial-funnel:${row.businessId}:${scope.trialId}:public-buying-requests`,source:"public-buying-requests",
    trialId:scope.trialId,exposed:null,paid:null,currency:null,reason:"Current scoped commercial outcome evidence is unavailable.",evidence:{}};
  const converted=cohort.conversion?.paid??null,exposed=cohort.conversion?.exposed??null;
  const assessment=conservativeContribution({currency:cohort.financial.currency,exposed,paid:converted,
    contributionCents:cohort.financial.contributionBeforeSharedCents,confidence:cohort.evidenceStrength});
  return {...assessment,ref:`commercial-funnel:${row.businessId}:${scope.trialId}:public-buying-requests`,
    source:cohort.source,trialId:scope.trialId,exposed,paid:converted,currency:cohort.financial.currency,
    evidence:{cohortSince:cohort.since,cohortCheckedAt:cohort.until,evidenceStrength:cohort.evidenceStrength,
      conversionObservedAt:cohort.conversionObservedAt,settlement:{...cohort.financial.settlement},
      costs:{...cohort.costs},receipts:{...cohort.receipts},contributionBeforeSharedCents:cohort.financial.contributionBeforeSharedCents}};
}

function baseEvidence(row:PublicRow,canonical:Canonical|null):Record<string,unknown>{
  const sourceObservation={ref:`public-request-observation:${row.seq}`,href:row.source,status:"recorded"} satisfies SourceRef;
  return {sourceObservation,
    canonicalRequest:canonical?{ref:`buying-request:${safeRef(canonical.requestId)}`,status:"current",revision:canonical.sourceRevision}:
      {ref:null,status:"unavailable",revision:null},
    purchasingOccasion:canonical?{ref:`buying-occasion:${safeRef(canonical.occasionKey)}`,status:"current"}:
      {ref:null,status:"unavailable"},
    buyerResolution:canonical?{ref:`buyer:${safeRef(canonical.buyerId)}`,status:"unavailable"}:
      {ref:null,status:"unavailable; no exact canonical Buyer is linked to this current source revision"},
    restrictions:{ref:null,status:"unavailable"},
    offer:(()=>{const mandate=serviceMandate();return {ref:`service-mandate:${mandate.version}`,
      revision:mandate.version,serviceId:row.serviceId,status:mandate.ids.includes(row.serviceId)?"current approved offer":"unavailable"};})(),
    route:{status:"unavailable",ref:null},capacity:{status:"unavailable",ref:null},
    contribution:{status:"unavailable",ref:null},timing:{status:"unavailable"},
    radarFinding:{ref:null,status:"unavailable",reason:"No Radar-specific evidence is required by this route decision."},missingEvidence:[] as string[],
    candidate:{status:"held" as "eligible"|"held"|"skipped",rank:null as number|null,
      rankInputs:{deadline:row.deadline,expectedNetContributionCents:null as number|null,confidence:0,requestId:canonical?.requestId??row.requestKey},
      reason:""}};
}

function assess(row:PublicRow,canonical:Canonical|null,now:number):Candidate{
  const evidence=baseEvidence(row,canonical);
  const freshness:Candidate["freshness"]=row.deadline<=now||row.observedAt<now-30*day?"stale":"current";
  const result=(shadowStatus:Candidate["shadowStatus"],reason:string,missing:string[]=[]):Candidate=>{
    evidence.missingEvidence=missing;
    evidence.candidate={...(evidence.candidate as Record<string,unknown>),status:shadowStatus,reason,
      rankInputs:{deadline:row.deadline,expectedNetContributionCents:null,confidence:0,requestId:canonical?.requestId??row.requestKey}};
    return {row,canonical,freshness,disposition:shadowStatus==="skipped"?"skipped":"held",shadowStatus,reason,evidence,
      serviceId:row.serviceId,deadline:row.deadline,expectedNetContributionCents:null,confidence:0,rank:null,slots:null};
  };
  if(row.disposition==="withdrawn")return result("skipped","Skipped · the current Buying request observation records a withdrawal.");
  if(freshness==="stale")return result("skipped","Skipped · the current source observation or deadline is stale.");
  if(row.disposition!=="eligible")return result("skipped","Skipped · the current Buying request observation did not pass its existing source checks.");
  if(!(evidence.offer as {status:string}).status.startsWith("current"))
    return result("skipped","Skipped · the offer is not in the current Owner-approved catalogue.");
  if(!canonical)return result("held","Held · the current source revision has no exact canonical Buying request and Buyer.",[
    "Exact canonical Buying request and Buyer revision"]);

  const buyer=currentBuyer(row,canonical,now);
  evidence.buyerResolution={ref:buyer.ref,revision:row.observedAt,fitScore:buyer.fit,status:buyer.status};
  if(buyer.status!=="current")return result("held","Held · current Buyer route fit does not match this source revision.",[
    "Current Buyer and route fit"]);
  const route=inspectScopedIntroduction(row.businessId,canonical.buyerId,row.source,row.serviceId,now);
  evidence.restrictions={ref:route.restrictions.ref,status:route.restrictions.status};
  evidence.route={status:route.status,ref:`communication-route:${row.serviceId}`,permission:route.permission,
    authority:route.authority,sellerBinding:route.sellerBinding,reasons:route.reasons};
  if(route.status==="denied")return result("skipped","Skipped · current Buyer restrictions prohibit this route.");
  if(route.status!=="eligible")return result("held","Held · exact current recipient permission or route authority is missing.",[
    ...(route.permission.status!=="current"?["Exact Owner-attested recipient permission"]:[]),
    ...(route.authority.status!=="current"?["Current communication mandate for this recipient and purpose"]:[]),
    ...(route.sellerBinding.status!=="current"?["Current seller and offer binding"]:[]),
    ...(route.restrictions.status==="unavailable"?["Current restriction evidence"]:[])]);

  let capacity:OpportunityCapacityEvidence;
  try{capacity=readOpportunityCapacity(row.serviceId,now);}
  catch{return result("held","Held · current route cost, capacity or timing evidence is unavailable.",[
    "Current measured delivery cost and available capacity","Measured route p95 or validated turnaround bound"]);}
  evidence.capacity={status:"current",ref:`proposal-capacity:${capacity.revision}`,revision:capacity.revision,
    availableMinutes:capacity.availableMinutes,usedMinutes:capacity.usedMinutes,minutesPerOrder:capacity.minutesPerOrder,
    availableSlots:capacity.availableSlots,floorCents:capacity.floorCents};
  evidence.route={...(evidence.route as object),status:"current",ref:`service-route:${row.serviceId}:${capacity.revision}`,
    p95Ms:capacity.routeP95Ms,p95Source:capacity.routeSource,routeSampleCount:capacity.routeSampleCount,
    queueCount:capacity.queueCount,queueMs:capacity.queueCount*capacity.routeP95Ms};
  const contribution=scopedContribution(row,now);
  evidence.contribution={status:contribution.status,ref:contribution.ref,source:contribution.source,trialId:contribution.trialId,
    currency:contribution.currency,exposed:contribution.exposed,paid:contribution.paid,
    expectedNetCents:contribution.expectedNetCents,reason:contribution.reason,
    probabilityLowerBound:contribution.expectedNetCents===null?null:
      contribution.paid!==null&&contribution.exposed!==null?wilsonLower95(contribution.paid,contribution.exposed):null,
    ...contribution.evidence};
  if(contribution.status==="ineligible")return result("skipped","Skipped · conservative expected contribution is not positive.");
  if(contribution.status!=="eligible")return result("held","Held · supported positive net contribution evidence is incomplete.",[
    "Conservative expected net contribution after delivery, acceptance, settlement and failure costs"]);
  if(capacity.availableSlots<=0)return result("held","Held · saved capacity is committed to existing promises.",[
    "Uncommitted saved route capacity"]);
  const timing=evaluateOpportunityTiming({now,deadline:row.deadline,queueCount:capacity.queueCount,
    routeP95Ms:capacity.routeP95Ms,routeSource:capacity.routeSource,recoveryP95Ms:null});
  evidence.timing={...timing};
  if(timing.status!=="meets-deadline")return result("skipped","Skipped · the committed queue, route p95 and recovery margin miss the deadline; no safe expedited route is recorded.");
  const confidence=contribution.confidence+(capacity.routeSource==="measured-p95"?100:0)+(buyer.fit??0);
  evidence.candidate={status:"eligible",rank:null,rankInputs:{deadline:row.deadline,
    expectedNetContributionCents:contribution.expectedNetCents,confidence,requestId:canonical.requestId},
    reason:"Eligible for deterministic shadow ranking. No capacity was reserved and no work was dispatched."};
  return {row,canonical,freshness,disposition:"held",shadowStatus:"eligible",
    reason:"Eligible · ranked in shadow analysis only; no capacity was reserved and no work was dispatched.",
    evidence,serviceId:row.serviceId,deadline:row.deadline,
    expectedNetContributionCents:contribution.expectedNetCents,confidence,rank:null,slots:capacity.availableSlots};
}

function rankCandidates(candidates:Candidate[]){
  const groups=new Map<string,Candidate[]>();
  for(const candidate of candidates)if(candidate.shadowStatus==="eligible"){
    const group=groups.get(candidate.serviceId)??[];group.push(candidate);groups.set(candidate.serviceId,group);
  }
  for(const group of groups.values()){
    const slots=Math.max(0,Math.min(...group.map(candidate=>candidate.slots??0)));
    const ranked=allocateOpportunityCapacity(group.map(candidate=>({candidate,requestId:candidate.canonical!.requestId,
      deadline:candidate.deadline,expectedNetContributionCents:candidate.expectedNetContributionCents!,confidence:candidate.confidence})),slots);
    for(const entry of ranked){
      const candidate=entry.candidate;
      candidate.rank=entry.rank;
      const inputs={deadline:candidate.deadline,expectedNetContributionCents:candidate.expectedNetContributionCents,
        confidence:candidate.confidence,requestId:candidate.canonical!.requestId};
      if(entry.admission==="held"||entry.rank>slots){
        candidate.shadowStatus="held";
        candidate.reason="Held · current uncommitted capacity is assigned to higher-ranked eligible requests.";
        candidate.evidence.candidate={status:"held",rank:entry.rank,rankInputs:inputs,reason:candidate.reason};
        candidate.evidence.missingEvidence=["Uncommitted saved route capacity after higher-ranked requests"];
      }else{
        candidate.evidence.candidate={status:"eligible",rank:entry.rank,rankInputs:inputs,
          reason:"Eligible for deterministic shadow ranking. No capacity was reserved and no work was dispatched."};
      }
    }
  }
  return candidates;
}

function businessIds(db:Database.Database,rows:PublicRow[]){
  const ids=new Set(rows.map(row=>row.businessId));
  if(exists(db,"customer_finders"))for(const row of db.prepare<[],{businessId:string}>(
    "SELECT businessId FROM customer_finders ORDER BY businessId").all())ids.add(row.businessId);
  return [...ids];
}

export function recordOpportunityShadowDecisions(now=Date.now()){
  if(!Number.isSafeInteger(now)||now<=0)throw Error("Choose a valid shadow check time.");
  const snapshot=operationStore(false,db=>{
    const rows=currentPublicRequestEvidenceIn(db);
    return {rows,canonical:new Map(rows.map(row=>[`${row.businessId}\u0000${row.seq}`,canonicalRequestIn(db,row)])),
      businessIds:businessIds(db,rows)};
  });
  const candidates=rankCandidates(snapshot.rows.map(row=>assess(row,snapshot.canonical.get(`${row.businessId}\u0000${row.seq}`)??null,now)));
  return operationStore(true,db=>db.transaction(()=>{
    schema(db);
    const receipts:{id:number;businessId:string;requestKey:string;requestRevision:number;
      decisionAt:number;disposition:"held"|"skipped"}[]=[];
    const byBusiness=new Map<string,Candidate[]>();
    for(const candidate of candidates){
      const {row,canonical}=candidate;
      const requestKey=canonical?.requestId??row.requestKey;
      db.prepare(`INSERT OR IGNORE INTO opportunity_sniper_decisions
        (businessId,requestKey,requestRevision,decisionAt,disposition,freshness,reason,evidence,capacityReservation,externalEffect)
        VALUES(?,?,?,?,?,?,?,?,NULL,NULL)`).run(row.businessId,requestKey,row.seq,now,candidate.disposition,
          candidate.freshness,candidate.reason,JSON.stringify(candidate.evidence));
      receipts.push(db.prepare<[string,string,number],typeof receipts[number]>(`SELECT id,businessId,requestKey,
        requestRevision,decisionAt,disposition FROM opportunity_sniper_decisions
        WHERE businessId=? AND requestKey=? AND requestRevision=?`).get(row.businessId,requestKey,row.seq)!);
      byBusiness.set(row.businessId,[...(byBusiness.get(row.businessId)??[]),candidate]);
    }
    const ids=[...new Set([...snapshot.businessIds,...byBusiness.keys()])];
    for(const businessId of ids){
      const requests=byBusiness.get(businessId)??[];
      const partial=requests.some(candidate=>candidate.shadowStatus==="held");
      const status:CheckState=partial?"partial":"complete";
      const reason=partial?"Some evidence or uncommitted route capacity is unavailable; this check did not reserve capacity or dispatch work.":null;
      db.prepare(`INSERT INTO opportunity_sniper_check_status(businessId,status,lastAttemptAt,lastCompletedAt,requestCount,reason)
        VALUES(?,?,?,?,?,?) ON CONFLICT(businessId) DO UPDATE SET status=excluded.status,
        lastAttemptAt=excluded.lastAttemptAt,lastCompletedAt=excluded.lastCompletedAt,
        requestCount=excluded.requestCount,reason=excluded.reason`).run(businessId,status,now,now,requests.length,reason);
    }
    return {businesses:ids.length,requests:candidates.length,receipts};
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
    const currentRows=exists(db,"public_request_observations")?currentPublicRequestEvidenceIn(db,businessId):[];
    const current=new Map<string,number>();
    for(const row of currentRows){
      current.set(row.requestKey,row.seq);
      const canonical=canonicalRequestIn(db,row);
      if(canonical)current.set(canonical.requestId,row.seq);
    }
    const total=hasReceipts?db.prepare<[string],{total:number}>(
      "SELECT count(*) total FROM opportunity_sniper_decisions WHERE businessId=?").get(businessId)!.total:0;
    const raw=hasReceipts?db.prepare<[string,number|null,number|null,number],StoredDecision>(`SELECT * FROM opportunity_sniper_decisions
      WHERE businessId=? AND (? IS NULL OR id<?) ORDER BY id DESC LIMIT ?`).all(businessId,before??null,before??null,limit+1):[];
    const items=raw.slice(0,limit).map(row=>{
      const currentRevision=current.get(row.requestKey)??null;
      return {...row,id:String(row.id),evidence:JSON.parse(row.evidence) as Record<string,unknown>,
        mode:"shadow" as const,currentRevision,isCurrentRevision:currentRevision===row.requestRevision};
    });
    let status:"never_checked"|CheckState|"stale"="never_checked";
    if(check){
      status=check.status;
      if(check.status!=="failed"&&check.lastCompletedAt!==null&&now-check.lastCompletedAt>staleAfter)status="stale";
      if(!currentRows.length&&total>0&&status!=="failed")status="partial";
    }
    const hasMore=raw.length>limit;
    return {businessId,status,checkedAt:check?.lastCompletedAt??null,lastAttemptAt:check?.lastAttemptAt??null,
      lastConfirmedAt:check?.lastCompletedAt??null,total,requestCount:check?.requestCount??0,
      emptyReason:status==="complete"&&total===0?"No current Buying requests have a completed shadow decision.":null,
      reason:check?.reason??null,items,hasMore,nextCursor:hasMore?String(items.at(-1)?.id??""):null};
  });
}
