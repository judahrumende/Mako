import {existsSync} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {fleetDirectory} from "../fleet-paths.js";
import {commercialLaunchClock,commercialTargets} from "./commercial-launch-clock.js";
import {commercialEnabled, operationStore} from "./commercial-mandate.js";
import {readCommercialProofProjection} from "./commercial-proof-projection.js";
import {readCommercialFunnel,readScopedCommercialBuyerExposureEvidence,type FunnelCohort} from "./commercial-funnel.js";
import {assessCorrectiveExperiment,correctiveReviewRemainsCurrent,selectCorrectiveExperiment,shareCorrectiveExperiment,
  correctiveControlCopyTemplateHash,correctiveControlCopyVersion,type CorrectiveExperiment,type CorrectiveObservation}
  from "./commercial-corrective-experiment.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {readSales} from "../sales-store.js";
import {serviceOrders} from "./service-orders.js";
import {readDiscoveryAccess} from "./discovery-access.js";
import {finderAssignment} from "./customer-finder.js";

const HOUR=3600000, DAY=24*HOUR;
type Cohort=Pick<FunnelCohort,"businessId"|"trialId"|"source"|"stages"|"bottleneck"|"costs">&{
  buyerIds?:string[];market?:string;channel?:string;offerVersion?:string;costCapMills?:number|null;costCapCents?:number|null;
  timeLimitMinutes?:number;usdRateCents?:number|null;fxEvidence?:string|null;baselineStartedAt?:number;baselineEndsAt?:number;
  baselineWindowVerified?:boolean;baselineBuyerIds?:string[];baselineResponse?:number};
type Input={
  launch:number;now:number;netCents:number|null;refundCents:number|null;reversedCents:number|null;
  bank:{balanceCents:number|null;at:number|null;requiresReview:boolean}|null;
  unknowns:string[];backlog:number|null;credibleBuys:number;capacityCents:number|null;
  days:number[];cohorts:Cohort[];pipelineCents?:number|null;
  access?:ReturnType<typeof readDiscoveryAccess>[];
  feasibility?:ReturnType<typeof readCommercialProofProjection>["feasibility"];
  milestones?:{deadline:number|null;targetCents:number;originalCents:number|null;correctedCents:number|null}[];
};

// The same policy drives admission, the focus shown to the Chief, and the
// intended time recorded for each review. Actual observation time remains `at`.
const reviewCheckpoints=[
  {key:"access-6",hours:6,focus:"access at 6 hours"},
  {key:"access-12",hours:12,focus:"access at 12 hours"},
  {key:"exposure-24",hours:24,focus:"exposure"},
  {key:"results-48",hours:48,focus:"results and costs"},
  {key:"allocation-72",hours:72,focus:"allocation"},
] as const;
const initialFocus="initial access";

export function decisionSchedule(launch:number,now:number){
  if(!Number.isSafeInteger(launch)||!Number.isSafeInteger(now)||launch<=0||now<launch)return [];
  const keys:string[]=reviewCheckpoints.filter(c=>now>=launch+c.hours*HOUR).map(c=>c.key);
  keys.push("daily-"+Math.floor((now-launch)/DAY));
  return keys;
}

export function reviewFocus(launch:number,now:number){
  if(!Number.isSafeInteger(launch)||!Number.isSafeInteger(now)||launch<=0||now<launch)return null;
  return [...reviewCheckpoints].reverse().find(c=>now>=launch+c.hours*HOUR)?.focus??initialFocus;
}

function scheduledCheckpoint(launch:number,key:string){
  const timed=reviewCheckpoints.find(c=>c.key===key);
  if(timed)return {checkpoint:key,scheduledAt:launch+timed.hours*HOUR,focus:timed.focus};
  const day=Number(key.slice("daily-".length));
  if(!key.startsWith("daily-") || !Number.isSafeInteger(day) || day<0)throw Error("Unknown review checkpoint.");
  const scheduledAt=launch+day*DAY;
  return {checkpoint:key,scheduledAt,focus:reviewFocus(launch,scheduledAt)};
}

export function evaluateDecision(input:Input){
  const {launch,now,netCents,capacityCents,days,cohorts}=input;
  const milestone=commercialLaunchClockForReview(launch,now);
  const missed=input.milestones
    ? input.milestones.filter(m=>m.deadline!==null && now>m.deadline && m.originalCents!==null && m.originalCents<m.targetCents)
      .map(m=>({deadline:m.deadline!,targetCents:m.targetCents,gapCents:m.correctedCents===null?null:Math.max(0,m.targetCents-m.correctedCents)}))
    : commercialTargets.filter(([days,target])=>now>launch+days*DAY && netCents!==null && netCents<target)
      .map(([days,target])=>({deadline:launch+days*DAY,targetCents:target,gapCents:target-netCents!}));
  const scopedMilestone=input.milestones?.find(m=>m.deadline===milestone.deadline);
  const settled=scopedMilestone?scopedMilestone.correctedCents:netCents;
  const gapCents=settled===null?null:Math.max(0,milestone.targetCents-settled);
  const remainingMs=Math.max(0,milestone.deadline-now);
  const warnings:string[]=[];
  if(now>=launch+6*HOUR && (!input.access?.length || input.access.some(a=>a.state!=="available")))
    warnings.push("Acquisition access is unavailable, revoked or unverified. Check source permission and the last completed read.");
  if(gapCents!==null && gapCents>0 && capacityCents!==null && capacityCents<gapCents)
    warnings.push("Known settlement capacity cannot close the gap.");
  if(gapCents!==null && gapCents>0 && input.pipelineCents!=null && input.pipelineCents<gapCents)
    warnings.push("Accepted USD pipeline alone cannot close the gap.");
  if(now>=launch+72*HOUR && (netCents===null || netCents<=0) && input.credibleBuys===0)
    warnings.push("Serious risk. No payment or credible near-term buying evidence by day three.");
  const scenarios=input.feasibility?.cohorts??[];
  if(scenarios.some(c=>c.scenario.shortfallCents!==null && c.scenario.shortfallCents>0))
    warnings.push("A scoped conditional scenario falls short of the target. Review its limiting factor and next test.");
  const valid=days.filter(n=>Number.isSafeInteger(n)&&n>=0);
  const observedDailyCents=valid.length>=2?Math.min(...valid):null;
  // A historical minimum is conditional on the same exposure, conversion and
  // settlement conditions continuing. No future sale is guaranteed.
  const floor={unconditionalCents:0,observedDailyCents,observedDays:valid.length,
    conditionalCents:observedDailyCents===null?null:Math.floor(observedDailyCents*remainingMs/DAY),
    ceilingCents:capacityCents,uncertainty:"Future demand, delivery and settlement may be zero.",
    counterexample:"Check one accepted quote against actual settlement and delivery before extrapolating."};
  const cohortKey=(c:Pick<Cohort,"businessId"|"trialId"|"source">)=>JSON.stringify([c.businessId,c.trialId,c.source]);
  const scenariosByCohort=new Map(scenarios.map(s=>[cohortKey(s),s]));
  const pivots=cohorts.map(c=>{
    const match=scenariosByCohort.get(cohortKey(c));
    return {businessId:c.businessId,trialId:c.trialId,source:c.source,stage:c.bottleneck.stage,
      action:interventionFor(c,match?.scenario),reason:c.bottleneck.reason,
      feasibility:match?.scenario??null};
  });
  return {at:now,focus:reviewFocus(launch,now),deadline:milestone.deadline,nextDeadline:milestone.deadline,targetCents:milestone.targetCents,netCents,missed,
    refundCents:input.refundCents,reversedCents:input.reversedCents,bank:input.bank,
    access:input.access??[],feasibility:input.feasibility??null,unknowns:input.unknowns,gapCents,remainingMs,
    requiredDailyCents:gapCents===null||remainingMs===0?null:Math.ceil(gapCents*DAY/remainingMs),
    backlog:input.backlog,credibleBuys:input.credibleBuys,pipelineCents:input.pipelineCents??null,warnings,floor,pivots,
    strongestPivot:pivots.find(p=>p.stage==="delivery" || ["pause offer","payment","refund investigation"].includes(p.action.variable))??pivots[0]??null,
    ownerDecision:warnings.length?"Review the shortfall and approve any change beyond existing authority.":null};
}

function commercialLaunchClockForReview(launch:number,now:number){
  const targets=commercialTargets;
  const [days,targetCents]=targets.find(([days])=>now<=launch+days*DAY)??targets[targets.length-1];
  return {deadline:launch+days*DAY,targetCents};
}
function interventionFor(c:Cohort,scenario?:NonNullable<Input["feasibility"]>["cohorts"][number]["scenario"]){
  const count=(name:string)=>c.stages.find(s=>s.name===name)?.count??null;
  const stage=c.bottleneck.stage;
  const exposure=count("eligible exposure");
  const variable=(count("refunds")??0)>0?"refund investigation":stage==="delivery"?"pause offer":stage==="refunds"?"refund investigation":
    stage==="payment"?"payment":stage==="accepted quote"||stage==="quotes"?"offer":
    stage==="engagement" && (exposure===null || exposure<10)?"observe":
    stage==="engagement"?"message":stage==="negotiation"||stage==="calls"?"next step":
    stage==="eligible exposure"||stage==="discovery"||stage==="qualification"?"channel":"next step";
  const tests:Record<string,string>={
    observe:"Low exposure is inconclusive. Keep the current message and observe replies from the permitted cohort before changing it.",
    channel:"Compare one permitted alternative source against the current source on distinct qualified buyers per page and cost.",
    message:"Use one factual introduction in new proposals. Compare eligible replies per distinct exposure with the prior cohort.",
    "next step":"Use the clearer acceptance instruction in new proposals. Compare accepted quotes per sent quote.",
    offer:"Review the exact unaccepted scope and price against approved alternatives. Change binding terms only with existing approval.",
    payment:"Check each accepted unpaid order against its checkout and settlement evidence. Resolve only the recorded payment blocker.",
    "pause offer":"Pause new offers for the affected Business while reviewing the failed delivery. Preserve existing obligations.",
    "refund investigation":"Trace each refund to its order, delivery and reason. Pause defective offers until the issue is resolved."
  };
  const useScenario=!(["payment","delivery","refunds"].includes(stage) || (count("refunds")??0)>0) &&
    scenario?.shortfallCents!=null && scenario.shortfallCents>0 && scenario.limitingFactor!=="unknown";
  return {variable:useScenario?scenario.limitingFactor:variable,exposure,conclusive:exposure!==null && exposure>=10,
    test:useScenario?scenario.nextTest:tests[variable]??c.bottleneck.nextTest,stop:"Stop at the next daily review or immediately on a refund, failed delivery or revoked authority.",
    measure:"Compare distinct eligible exposure, replies, accepted quotes, settled payments and attributable cost."};
}

type Experiment={businessId:string;day:string;at:number;variable:string;source:string|null;
  baseline:Record<string,number|null>;costCents:number|null;costCurrency?:"AUD";test:string;stop:string;outcome:unknown;
  corrective?:CorrectiveExperiment};
const has=(db:import("better-sqlite3").Database,name:string)=>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);
function schema(db:import("better-sqlite3").Database){
  db.exec(`CREATE TABLE IF NOT EXISTS commercial_decisions(
    key TEXT PRIMARY KEY,at INTEGER NOT NULL,report TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS commercial_experiments(
      businessId TEXT NOT NULL,day TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(businessId,day));
    CREATE TABLE IF NOT EXISTS commercial_experiment_stops(
      businessId TEXT NOT NULL,day TEXT NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(businessId,day));
    CREATE TABLE IF NOT EXISTS commercial_channel_trials(
      businessId TEXT NOT NULL,day TEXT NOT NULL,sourceId TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(businessId,day));
    CREATE TABLE IF NOT EXISTS commercial_offer_holds(
      businessId TEXT NOT NULL,reference TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(businessId,reference));
    CREATE TABLE IF NOT EXISTS commercial_corrective_evidence(
      sourceId TEXT PRIMARY KEY,businessId TEXT NOT NULL,trialId INTEGER NOT NULL,correctionId TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('cost','effort')),occurredAt INTEGER NOT NULL,
      amountMinor INTEGER,currency TEXT,minutes INTEGER,evidence TEXT NOT NULL,complete INTEGER NOT NULL CHECK(complete IN (0,1)),
      recordedAt INTEGER NOT NULL,
      CHECK((kind='cost' AND amountMinor IS NOT NULL AND currency IS NOT NULL AND minutes IS NULL) OR
        (kind='effort' AND amountMinor IS NULL AND currency IS NULL AND minutes IS NOT NULL)));
    CREATE TABLE IF NOT EXISTS commercial_corrective_attestations(
      businessId TEXT NOT NULL,trialId INTEGER NOT NULL,correctionId TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('cost','effort')),complete INTEGER NOT NULL CHECK(complete IN (0,1)),
      recordedAt INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS decision_immutable_update BEFORE UPDATE ON commercial_decisions
      BEGIN SELECT RAISE(ABORT,'Decision history is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS decision_immutable_delete BEFORE DELETE ON commercial_decisions
      BEGIN SELECT RAISE(ABORT,'Decision history is immutable'); END;`);
}

type CorrectiveEvidenceSummary={costCents:number|null;effortMinutes:number|null;costComplete:boolean;effortComplete:boolean;
  costRecords:number;effortRecords:number};
type CorrectiveEvidenceScope={businessId:string;trialId:number;correctionId:string};
const emptyCorrectiveEvidence=():CorrectiveEvidenceSummary=>({costCents:null,effortMinutes:null,costComplete:false,
  effortComplete:false,costRecords:0,effortRecords:0});
function recordValue(value:unknown):Record<string,unknown>|null{
  return typeof value==="object" && value!==null && !Array.isArray(value)?value as Record<string,unknown>:null;
}
function persistedCorrection(value:unknown):{businessId:string;corrective:CorrectiveExperiment}|null{
  const experiment=recordValue(value),candidate=recordValue(experiment?.corrective);
  if(!experiment || typeof experiment.businessId!=="string" || !candidate ||
    typeof candidate.id!=="string" || typeof candidate.businessId!=="string" ||
    !Number.isSafeInteger(candidate.trialId) ||
    !(candidate.status==="selected" || candidate.status==="held" || candidate.status==="failed" || candidate.status==="inconclusive") ||
    !(candidate.variable===null || candidate.variable==="message" || candidate.variable==="next step") ||
    typeof candidate.source!=="string" || !Number.isSafeInteger(candidate.costCapCents) ||
    !Number.isSafeInteger(candidate.timeLimitMinutes) || !Number.isSafeInteger(candidate.targetExposures) ||
    !Number.isSafeInteger(candidate.baselineExposure) || !Number.isSafeInteger(candidate.baselineResponse) ||
    !Array.isArray(candidate.baselineBuyerIds) || !candidate.baselineBuyerIds.every(id=>typeof id==="string") ||
    typeof candidate.baselineWindowVerified!=="boolean" ||
    !(candidate.actualCostCents===undefined || candidate.actualCostCents===null ||
      Number.isSafeInteger(candidate.actualCostCents) && Number(candidate.actualCostCents)>=0) ||
    !(candidate.actualEffortMinutes===undefined || candidate.actualEffortMinutes===null ||
      Number.isSafeInteger(candidate.actualEffortMinutes) && Number(candidate.actualEffortMinutes)>=0) ||
    !Number.isSafeInteger(candidate.startedAt) || !Number.isSafeInteger(candidate.endsAt) ||
    !Number.isSafeInteger(candidate.feedbackWindowMs) || Number(candidate.feedbackWindowMs)<1 ||
    !(candidate.feedbackEndsAt===undefined || Number.isSafeInteger(candidate.feedbackEndsAt)) ||
    !(candidate.evidenceRecoveryEndsAt===undefined || Number.isSafeInteger(candidate.evidenceRecoveryEndsAt)) ||
    !(candidate.usdRateCents===undefined || candidate.usdRateCents===null ||
      Number.isSafeInteger(candidate.usdRateCents) && Number(candidate.usdRateCents)>0) ||
    !(candidate.fxEvidence===undefined || candidate.fxEvidence===null || typeof candidate.fxEvidence==="string") ||
    !(candidate.costEvidenceComplete===undefined || typeof candidate.costEvidenceComplete==="boolean") ||
    !(candidate.effortEvidenceComplete===undefined || typeof candidate.effortEvidenceComplete==="boolean"))return null;
  const feedbackEndsAt=Number.isSafeInteger(candidate.feedbackEndsAt)
    ?Number(candidate.feedbackEndsAt):Number(candidate.endsAt)+Number(candidate.feedbackWindowMs);
  const evidenceRecoveryEndsAt=Number.isSafeInteger(candidate.evidenceRecoveryEndsAt)
    ?Number(candidate.evidenceRecoveryEndsAt):feedbackEndsAt+7*24*60*60_000;
  if(feedbackEndsAt<Number(candidate.endsAt) || evidenceRecoveryEndsAt<feedbackEndsAt ||
    candidate.usdRateCents!==undefined && candidate.usdRateCents!==null && !candidate.fxEvidence?.trim())return null;
  const corrective={...candidate,feedbackEndsAt,evidenceRecoveryEndsAt,
    usdRateCents:candidate.usdRateCents??null,fxEvidence:candidate.fxEvidence??null,
    actualCostCents:candidate.actualCostCents??null,actualEffortMinutes:candidate.actualEffortMinutes??null,
    costEvidenceComplete:candidate.costEvidenceComplete===true,effortEvidenceComplete:candidate.effortEvidenceComplete===true};
  return {businessId:experiment.businessId,corrective:corrective as unknown as CorrectiveExperiment};
}
function correctionForEvidence(db:import("better-sqlite3").Database,scope:CorrectiveEvidenceScope):CorrectiveExperiment|null{
  if(!has(db,"commercial_experiments"))return null;
  const rows=db.prepare<[string],{body:string}>("SELECT body FROM commercial_experiments WHERE businessId=? ORDER BY day DESC")
    .all(scope.businessId);
  for(const row of rows){
    let value:unknown;
    try{value=JSON.parse(row.body) as unknown;}catch{continue;}
    const persisted=persistedCorrection(value);
    if(persisted?.corrective.id!==scope.correctionId)continue;
    const corrective=persisted.corrective;
    if(persisted.businessId!==scope.businessId || corrective.businessId!==scope.businessId || corrective.trialId!==scope.trialId)
      throw Error("Evidence must match the exact selected correction, Business and trial.");
    if(corrective.status==="held" || corrective.variable===null)return null;
    return corrective;
  }
  return null;
}
function convertedCorrectiveCost(amountMinor:number,currency:string,correction:CorrectiveExperiment):number|null{
  if(currency==="AUD")return amountMinor;
  if(currency!=="USD" || correction.usdRateCents===null || !correction.fxEvidence)return null;
  const cents=(BigInt(amountMinor)*BigInt(correction.usdRateCents)+99n)/100n;
  return cents<=BigInt(Number.MAX_SAFE_INTEGER)?Number(cents):null;
}
function correctiveEvidenceInDatabase(db:import("better-sqlite3").Database,scope:CorrectiveEvidenceScope):CorrectiveEvidenceSummary{
  if(!has(db,"commercial_corrective_evidence"))return emptyCorrectiveEvidence();
  const correction=correctionForEvidence(db,scope);
  if(!correction)return emptyCorrectiveEvidence();
  const rows=db.prepare<[string,number,string],{seq:number;kind:string;amountMinor:number|null;currency:string|null;minutes:number|null;
    recordedAt:number;complete:number}>(`SELECT rowid seq,kind,amountMinor,currency,minutes,recordedAt,complete
    FROM commercial_corrective_evidence WHERE businessId=? AND trialId=? AND correctionId=? ORDER BY recordedAt,rowid`)
    .all(scope.businessId,scope.trialId,scope.correctionId);
  const attestations=has(db,"commercial_corrective_attestations")?db.prepare<[string,number,string],{kind:string;complete:number}>(
    `SELECT kind,complete FROM commercial_corrective_attestations
      WHERE businessId=? AND trialId=? AND correctionId=? ORDER BY rowid`).all(scope.businessId,scope.trialId,scope.correctionId):[];
  const summarize=(kind:"cost"|"effort")=>{
    const relevant=rows.filter(row=>row.kind===kind);
    const attestation=attestations.filter(row=>row.kind===kind).at(-1);
    const legacyLatest=relevant.filter(row=>row.complete===1).at(-1);
    const legacyComplete=!!legacyLatest && !relevant.some(row=>row.recordedAt>legacyLatest.recordedAt ||
      row.recordedAt===legacyLatest.recordedAt && row.seq>legacyLatest.seq);
    const complete=attestation?attestation.complete===1:legacyComplete;
    if(!complete || !attestation && !legacyLatest)return {complete:false,value:null as number|null,count:relevant.length};
    const included=attestation?relevant:relevant.filter(row=>row.recordedAt<legacyLatest!.recordedAt ||
      row.recordedAt===legacyLatest!.recordedAt && row.seq<=legacyLatest!.seq);
    if(kind==="effort"){
      if(included.some(row=>row.minutes===null))return {complete:true,value:null,count:relevant.length};
      const total=included.reduce((sum,row)=>sum+(row.minutes??0),0);
      return {complete:true,value:Number.isSafeInteger(total)?total:null,count:relevant.length};
    }
    const converted=included.map(row=>row.amountMinor===null || row.currency===null?null:
      convertedCorrectiveCost(row.amountMinor,row.currency,correction));
    if(converted.some(value=>value===null))return {complete:true,value:null,count:relevant.length};
    const total=converted.reduce<number>((sum,value)=>sum+(value??0),0);
    return {complete:true,value:Number.isSafeInteger(total)?total:null,count:relevant.length};
  };
  const cost=summarize("cost"),effort=summarize("effort");
  return {costCents:cost.value,effortMinutes:effort.value,costComplete:cost.complete,effortComplete:effort.complete,
    costRecords:cost.count,effortRecords:effort.count};
}
function validEvidenceText(value:unknown,label:string,max:number):string{
  if(typeof value!=="string" || !value.trim() || value.length>max || value.includes("\0"))throw Error(`Enter ${label} using up to ${max} characters.`);
  return value.trim();
}
export function readCorrectiveEvidence(scope:CorrectiveEvidenceScope):CorrectiveEvidenceSummary{
  if(!Number.isSafeInteger(scope.trialId)||scope.trialId<1)return emptyCorrectiveEvidence();
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return emptyCorrectiveEvidence();
  return operationStore(false,db=>correctiveEvidenceInDatabase(db,scope));
}
export function recordCorrectiveEvidence(input:Record<string,unknown>,recordedAt=Date.now()):CorrectiveEvidenceSummary{
  const businessId=validEvidenceText(input.businessId,"Business ID",160);
  const trialId=input.trialId;
  const correctionId=validEvidenceText(input.correctionId,"correction ID",80);
  const sourceId=validEvidenceText(input.sourceId,"source reference",160);
  const evidence=validEvidenceText(input.evidence,"dated cost or time evidence",1200);
  if(!Number.isSafeInteger(trialId)||Number(trialId)<1||!Number.isSafeInteger(recordedAt)||recordedAt<1)
    throw Error("Choose a valid trial and record time.");
  if(input.kind!=="cost" && input.kind!=="effort")throw Error("Choose cost or effort evidence.");
  if(!Number.isSafeInteger(input.occurredAt)||Number(input.occurredAt)<1||Number(input.occurredAt)>recordedAt)
    throw Error("Choose when this cost or effort actually occurred.");
  const kind=input.kind;
  let amountMinor:number|null=null,currency:string|null=null,minutes:number|null=null;
  if(kind==="cost"){
    if(!Number.isSafeInteger(input.amountMinor)||Number(input.amountMinor)<0||Number(input.amountMinor)>1_000_000_000_000)
      throw Error("Enter the actual cost in the source currency's minor units.");
    if(typeof input.currency!=="string"||!/^[A-Z]{3}$/.test(input.currency))throw Error("Enter the source currency code.");
    amountMinor=Number(input.amountMinor);currency=input.currency;
  }else{
    if(!Number.isSafeInteger(input.minutes)||Number(input.minutes)<0||Number(input.minutes)>1440)
      throw Error("Enter actual Owner minutes.");
    minutes=Number(input.minutes);
  }
  const scope={businessId,trialId:Number(trialId),correctionId};
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const existing=db.prepare<[string],{businessId:string;trialId:number;correctionId:string;kind:string;occurredAt:number;
        amountMinor:number|null;currency:string|null;minutes:number|null;evidence:string;complete:number}>(
        "SELECT businessId,trialId,correctionId,kind,occurredAt,amountMinor,currency,minutes,evidence,complete FROM commercial_corrective_evidence WHERE sourceId=?")
        .get(sourceId);
      if(existing){
        const same=existing.businessId===businessId && existing.trialId===trialId && existing.correctionId===correctionId &&
          existing.kind===kind && existing.occurredAt===input.occurredAt && existing.amountMinor===amountMinor &&
          existing.currency===currency && existing.minutes===minutes && existing.evidence===evidence;
        if(!same)throw Error("This source reference already has different evidence or correction scope.");
        return correctiveEvidenceInDatabase(db,scope);
      }
      const correction=correctionForEvidence(db,scope);
      if(!correction)throw Error("Choose the exact selected correction recorded for this Business and trial.");
      const feedbackEndsAt=Number.isSafeInteger(correction.feedbackEndsAt)
        ?correction.feedbackEndsAt:correction.endsAt+correction.feedbackWindowMs;
      if(Number(input.occurredAt)<correction.startedAt || Number(input.occurredAt)>feedbackEndsAt)
        throw Error("Evidence must fall inside the frozen correction window.");
      db.prepare(`INSERT INTO commercial_corrective_evidence
        (sourceId,businessId,trialId,correctionId,kind,occurredAt,amountMinor,currency,minutes,evidence,complete,recordedAt)
        VALUES(?,?,?,?,?,?,?,?,?,?,0,?)`).run(sourceId,businessId,trialId,correctionId,kind,input.occurredAt,amountMinor,currency,
          minutes,evidence,recordedAt);
      db.prepare(`INSERT INTO commercial_corrective_attestations
        (businessId,trialId,correctionId,kind,complete,recordedAt) VALUES(?,?,?,?,0,?)`)
        .run(businessId,trialId,correctionId,kind,recordedAt);
      return correctiveEvidenceInDatabase(db,scope);
    }).immediate();
  });
}
export function attestCorrectiveEvidence(input:Record<string,unknown>,recordedAt=Date.now()):CorrectiveEvidenceSummary{
  const businessId=validEvidenceText(input.businessId,"Business ID",160);
  const trialId=input.trialId;
  const correctionId=validEvidenceText(input.correctionId,"correction ID",80);
  if(!Number.isSafeInteger(trialId)||Number(trialId)<1||!Number.isSafeInteger(recordedAt)||recordedAt<1)
    throw Error("Choose a valid trial and record time.");
  if(input.kind!=="cost" && input.kind!=="effort")throw Error("Choose cost or effort evidence.");
  if(typeof input.complete!=="boolean")throw Error("Confirm whether the complete source set has been recorded.");
  const scope={businessId,trialId:Number(trialId),correctionId};
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const correction=correctionForEvidence(db,scope);
      if(!correction)throw Error("Choose the exact selected correction recorded for this Business and trial.");
      db.prepare(`INSERT INTO commercial_corrective_attestations
        (businessId,trialId,correctionId,kind,complete,recordedAt) VALUES(?,?,?,?,?,?)`)
        .run(businessId,trialId,correctionId,input.kind,Number(input.complete),recordedAt);
      return correctiveEvidenceInDatabase(db,scope);
    }).immediate();
  });
}
function metrics(c:Cohort){return Object.fromEntries(c.stages.map(s=>[s.name,s.count]));}
const emailHash=(email:string,legacy=false)=>{
  const key="email:"+email.trim().toLowerCase();
  return createHash("sha256").update(legacy?"email:"+key:key).digest("hex");
};
export function correctiveReplyOutcome(sales:import("better-sqlite3").Database,input:{leadId:string;messageId:string;
  email:string;account:string|null;threadId:string|null;sentAt:number;endsAt:number;feedbackWindowMs:number;variable:string;now?:number}){
  if(!input.account || !input.threadId || !has(sales,"sales_reply_lineage") || !has(sales,"sales_replies"))
    return {response:false,acceptedQuote:false};
  const cutoff=Math.min(input.now??Number.MAX_SAFE_INTEGER,input.sentAt+input.feedbackWindowMs);
  const reply=!!sales.prepare<[string,string,string,string,number,number],unknown>(`
    SELECT 1 FROM sales_replies r JOIN sales_reply_lineage i ON i.replyId=r.id
    WHERE r.leadId=? AND lower(trim(r."from"))=lower(trim(?)) AND i.account=? AND i.threadId=?
      AND r.receivedAt>=? AND r.receivedAt<=? LIMIT 1`).get(input.leadId,input.email,input.account,input.threadId,input.sentAt,cutoff);
  const acceptedQuote=input.variable==="next step" && has(sales,"accepted_proposals") && !!sales.prepare<
    [string,string,string,string,string,number,number,number],unknown>(`
      SELECT 1 FROM accepted_proposals a JOIN sales_replies r ON r.id=a.replyId AND r.leadId=?
      JOIN sales_reply_lineage i ON i.replyId=r.id
      WHERE a.messageId=? AND lower(trim(r."from"))=lower(trim(?)) AND i.account=? AND i.threadId=?
        AND r.receivedAt>=? AND r.receivedAt<=? AND a.acceptedAt<=? LIMIT 1`).get(input.leadId,input.messageId,
          input.email,input.account,input.threadId,input.sentAt,cutoff,cutoff);
  return {response:reply,acceptedQuote};
}

function correctiveObservations(db:import("better-sqlite3").Database,experiment:CorrectiveExperiment,now:number):CorrectiveObservation[]{
  return readSales(sales=>{
    if(!sales || !has(sales,"service_proposals") || !has(sales,"sales_messages") || !has(sales,"sales_leads") ||
      !has(db,"portfolio_buyer_keys") || !has(db,"portfolio_buyers"))return [];
    const rows=sales.prepare<[number,number,number],{terms:string;state:string;sentAt:number|null;email:string;leadId:string;messageId:string;
      account:string|null;threadId:string|null}>(`
      SELECT p.terms,m.state,m.sentAt,l.email,m.leadId,m.id messageId,m.account,m.threadId FROM service_proposals p
      JOIN sales_messages m ON m.id=p.messageId JOIN sales_leads l ON l.id=m.leadId
      WHERE p.experimentId=? AND m.sentAt BETWEEN ? AND ? AND m.state='sent'`).all(experiment.trialId,
        experiment.startedAt,experiment.endsAt);
    return rows.flatMap(row=>{
      if(row.sentAt===null || !row.email)return [];
      let p:{commercialExperimentId?:string;experimentVariant?:string;body?:string};
      try{p=JSON.parse(row.terms);}catch{return [];}
      if(p.commercialExperimentId!==experiment.id)return [];
      const buyer=db.prepare<[string,string,string],{id:string}>(`SELECT DISTINCT b.id FROM portfolio_buyer_keys k
        JOIN portfolio_buyers b ON b.id=k.buyer WHERE k.key IN (?,?) AND b.owner=? AND b.review=0 AND b.suppressed=0`)
        .all(emailHash(row.email),emailHash(row.email,true),experiment.businessId);
      if(buyer.length!==1)return [];
      const outcome=correctiveReplyOutcome(sales,{leadId:row.leadId,messageId:row.messageId,email:row.email,
        account:row.account,threadId:row.threadId,sentAt:row.sentAt,endsAt:experiment.endsAt,
        feedbackWindowMs:experiment.feedbackWindowMs,variable:experiment.variable??"",now});
      const value=experiment.changedValue && typeof p.body==="string" && p.body.includes(experiment.changedValue)
        ?experiment.changedValue:"";
      return [{buyerId:buyer[0].id,at:row.sentAt,variable:p.experimentVariant??"",value,sent:true,...outcome}];
    });
  })??[];
}
export function verifyCorrectiveBaseline(input:{operations:import("better-sqlite3").Database;sales:import("better-sqlite3").Database;
  businessId:string;trialId:number;source:string;startedAt:number;endsAt:number;now:number;
  feedbackWindowMs:number;variable:"message"|"next step";market:string;channel:string;offerVersion:string;
  controlCopyTemplateHash:string}):
  {verified:boolean;buyerIds:string[];response:number}{
  const {operations,sales}=input;
  if(input.endsAt-input.startedAt!==input.feedbackWindowMs || input.endsAt+input.feedbackWindowMs>input.now ||
    !has(sales,"service_proposals") || !has(sales,"sales_messages") || !has(sales,"sales_leads") ||
    !has(sales,"sales_replies") || !has(sales,"sales_reply_lineage") || !has(sales,"communication_effects") ||
    !input.businessId || !input.source || !has(operations,"portfolio_buyer_keys") || !has(operations,"portfolio_buyers") ||
    !has(operations,"acquisition_observations"))
    return {verified:false,buyerIds:[],response:0};
  const sourceBuyers=new Set(operations.prepare<[string,string,number,string],{buyer:string}>(`
    SELECT DISTINCT o.buyer FROM acquisition_observations o JOIN portfolio_buyers b ON b.id=o.buyer
    WHERE o.business=? AND o.sourceId=? AND o.at<=? AND o.relevant=1 AND b.owner=?`)
    .all(input.businessId,input.source,input.endsAt,input.businessId).map(row=>row.buyer));
  const rows=sales.prepare<[string,number,number,number],{terms:string;sentAt:number|null;email:string;leadId:string;
    messageId:string;account:string|null;threadId:string|null;effectAt:number|null;effectReceipt:string|null;
    effectSpec:string|null;effectEvidence:string|null;effectSeller:string|null;effectRecipient:string|null;
    messageSubject:string|null;messageBody:string|null}>(`
    SELECT p.terms,m.sentAt,l.email,m.leadId,m.id messageId,m.account,m.threadId,m.subject messageSubject,m.body messageBody,
      e.claimedAt effectAt,e.receipt effectReceipt,
      e.spec effectSpec,e.evidence effectEvidence,e.seller effectSeller,e.recipient effectRecipient
    FROM service_proposals p JOIN sales_messages m ON m.id=p.messageId JOIN sales_leads l ON l.id=m.leadId
    LEFT JOIN communication_effects e ON e.slot='proposal:'||m.id AND e.state='sent' AND e.businessId=?
      AND lower(e.recipient)=lower(l.email)
    WHERE p.experimentId=? AND p.revision=(SELECT max(x.revision) FROM service_proposals x WHERE x.messageId=p.messageId)
      AND m.state='sent' AND m.sentAt>=? AND m.sentAt<?`).all(input.businessId,input.trialId,input.startedAt,input.endsAt);
  const exposures=new Map<string,typeof rows[number]>(), seenEmails=new Set<string>();
  for(const row of rows){
    if(row.sentAt===null || !row.email || !row.account || !row.threadId || row.effectAt===null ||
      Math.abs(row.effectAt-row.sentAt)>5*60_000)return {verified:false,buyerIds:[],response:0};
    let receipt:unknown,spec:unknown,proof:unknown;
    try{receipt=JSON.parse(row.effectReceipt??"") as unknown;spec=JSON.parse(row.effectSpec??"") as unknown;
      proof=JSON.parse(row.effectEvidence??"") as unknown;}catch{return {verified:false,buyerIds:[],response:0};}
    if(recordValue(receipt)?.threadId!==row.threadId)return {verified:false,buyerIds:[],response:0};
    const effect=recordValue(spec),introduction=recordValue(recordValue(proof)?.introduction);
    if(effect?.businessId!==input.businessId || effect.seller!==row.account || effect.recipient!==row.email ||
      row.effectSeller!==row.account || row.effectRecipient?.toLowerCase()!==row.email.toLowerCase() ||
      !introduction || typeof introduction.buyerId!=="string" ||
      !Number.isSafeInteger(introduction.permissionRevision) || Number(introduction.permissionRevision)<1 ||
      !Number.isSafeInteger(introduction.permissionExpiresAt) || Number(introduction.permissionExpiresAt)<Math.max(row.effectAt,row.sentAt) ||
      !Number.isSafeInteger(introduction.sellerBindingRevision) || Number(introduction.sellerBindingRevision)<1)
      return {verified:false,buyerIds:[],response:0};
    let terms:unknown;try{terms=JSON.parse(row.terms) as unknown;}catch{return {verified:false,buyerIds:[],response:0};}
    const proposal=recordValue(terms),identity=recordValue(recordValue(terms)?.commercialIdentity);
    if(!proposal || proposal.experimentVariant!==undefined || proposal.commercialExperimentId!==undefined ||
      typeof proposal.body!=="string" || !identity || identity.market!==input.market || identity.channel!==input.channel ||
      identity.offerVersion!==input.offerVersion || identity.controlCopyVersion!==correctiveControlCopyVersion ||
      identity.controlCopyTemplateHash!==input.controlCopyTemplateHash || input.controlCopyTemplateHash!==correctiveControlCopyTemplateHash ||
      typeof identity.controlCopyHash!=="string" || identity.controlCopyHash!==createHash("sha256").update(proposal.body).digest("hex"))
      return {verified:false,buyerIds:[],response:0};
    if(!row.messageSubject || row.messageBody!==proposal.body || effect.subject!==row.messageSubject || effect.body!==proposal.body)
      return {verified:false,buyerIds:[],response:0};
    const email=row.email.trim().toLowerCase();
    if(seenEmails.has(email))return {verified:false,buyerIds:[],response:0};
    seenEmails.add(email);
    const matches=operations.prepare<[string,string,string],{id:string}>(`SELECT DISTINCT b.id FROM portfolio_buyer_keys k
      JOIN portfolio_buyers b ON b.id=k.buyer WHERE k.key IN (?,?) AND b.owner=?`)
      .all(emailHash(row.email),emailHash(row.email,true),input.businessId).filter(b=>sourceBuyers.has(b.id));
    if(matches.length!==1 || introduction.buyerId!==matches[0]?.id)return {verified:false,buyerIds:[],response:0};
    if(!operations.prepare<[string,string,string,number],unknown>(`SELECT 1 FROM acquisition_observations
      WHERE business=? AND buyer=? AND sourceId=? AND at<=? AND relevant=1 LIMIT 1`)
      .get(input.businessId,matches[0].id,input.source,row.sentAt))
      return {verified:false,buyerIds:[],response:0};
    if(exposures.has(matches[0].id))return {verified:false,buyerIds:[],response:0};
    exposures.set(matches[0].id,row);
  }
  if(exposures.size<10)return {verified:false,buyerIds:[],response:0};
  let response=0;
  for(const [buyerId,row] of exposures){
    const outcome=correctiveReplyOutcome(sales,{leadId:row.leadId,messageId:row.messageId,email:row.email,
      account:row.account,threadId:row.threadId,sentAt:row.sentAt!,endsAt:input.endsAt,
      feedbackWindowMs:input.feedbackWindowMs,variable:input.variable,now:input.now});
    if(input.variable==="next step"?outcome.acceptedQuote:outcome.response)response++;
    if(!buyerId)return {verified:false,buyerIds:[],response:0};
  }
  return {verified:true,buyerIds:[...exposures.keys()].sort(),response};
}
// Resolve outstanding obligations before optimizing the furthest funnel stage.
function obligationPriority(c:Cohort){
  if((c.stages.find(s=>s.name==="refunds")?.count??0)>0 || c.bottleneck.stage==="refunds")return 3;
  if(c.bottleneck.stage==="delivery")return 2;
  if(c.bottleneck.stage==="payment")return 1;
  return 0;
}
export function chooseCohorts(cohorts:Cohort[]){
  const result=new Map<string,Cohort>();
  const rank=(c:Cohort)=>obligationPriority(c)*100+(c.stages.findIndex(s=>s.name===c.bottleneck.stage)+1);
  for(const c of cohorts){
    const prior=result.get(c.businessId);
    if(!prior || rank(c)>rank(prior))result.set(c.businessId,c);
  }
  return [...result.values()];
}
// Access is checked for every source before selecting one corrective
// experiment per Business. A healthy source cannot hide another source.
export function commercialAccessForCohorts(
  cohorts:Pick<FunnelCohort,"businessId"|"source">[],
  read:(businessId:string,sourceId:string)=>ReturnType<typeof readDiscoveryAccess>
){
  const seen=new Set<string>();
  return cohorts.flatMap(c=>{
    if(!c.source)return [];
    const key=JSON.stringify([c.businessId,c.source]);
    if(seen.has(key))return [];
    seen.add(key);
    return [read(c.businessId,c.source)];
  });
}
function readInputs(launch:number,now:number):Input{
  const {score,funnel,feasibility,access}=readCommercialProofProjection(now);
  const orders=serviceOrders();
  const ledger=readCustomerPaymentLedger(now);
  // Only full elapsed 24-hour cohorts with an exact payment time support a
  // repeatability calculation. Date-only bank entries cannot establish one.
  const n=Math.min(365,Math.floor(Math.max(0,now-launch)/DAY));
  const days=Array<number>(n).fill(0);
  for(const p of ledger.payments){
    if(p.currency!=="USD" || p.independentAt===null || p.independentAt>now ||
      p.timePrecision!=="instant" || !["settled","refunded"].includes(p.state))continue;
    const day=Math.floor((p.paidAt-launch)/DAY);
    if(day>=0 && day<n)days[day]+=p.netCents;
  }
  const unknowns:string[]=[];
  if(!score.evidenceAvailable)unknowns.push("Customer payment ledger unavailable.");
  if(score.reviewCount)unknowns.push(score.reviewCount+" payment records require review.");
  if(score.bank.balanceCents===null || score.bank.requiresReview)unknowns.push("Current bank balance or attribution is unconfirmed.");
  if(funnel.availability!=="available")unknowns.push("Business funnel unavailable.");
  if(ledger.payments.some(p=>p.currency==="USD" && p.timePrecision==="date"))unknowns.push("Date-only payments excluded from daily repeatability.");
  unknowns.push("No verified upper bound for future settlement capacity.");
  const cohorts=chooseCohorts(funnel.cohorts).map(c=>{
    const buyerEvidence=c.trialId!==null && c.source
      ?readScopedCommercialBuyerExposureEvidence({businessId:c.businessId,trialId:c.trialId,source:c.source},now):null;
    const trial=c.trialId===null?undefined:readSales(db=>{
      if(!has(db,"demand_experiments"))return;
      const columns=new Set(db.prepare<[],{name:string}>("PRAGMA table_info(demand_experiments)").all().map(r=>r.name));
      if(!["market","channel","offerVersion","businessCeilingMills","timeLimitMinutes","usdRateCents","fxEvidence"].every(name=>columns.has(name)))return;
      return db.prepare<[number],{market:string;channel:string;offerVersion:string;businessCeilingMills:number;
        timeLimitMinutes:number;usdRateCents:number|null;fxEvidence:string|null}>(
        "SELECT market,channel,offerVersion,businessCeilingMills,timeLimitMinutes,usdRateCents,fxEvidence FROM demand_experiments WHERE id=?")
        .get(c.trialId!);
    });
    const costCapCents=trial?.usdRateCents===null||trial?.usdRateCents===undefined?null:
      Number(BigInt(trial.businessCeilingMills)*BigInt(trial.usdRateCents)/1000n);
    const feedbackWindowMs=48*HOUR,baselineEndsAt=now-feedbackWindowMs,baselineStartedAt=baselineEndsAt-feedbackWindowMs;
    const baselineVariable=interventionFor(c).variable==="next step"?"next step":"message";
    const baseline=c.trialId!==null && c.source?readSales(sales=>sales?operationStore(false,db=>
      verifyCorrectiveBaseline({operations:db,sales,businessId:c.businessId,trialId:c.trialId!,source:c.source!,
        startedAt:baselineStartedAt,endsAt:baselineEndsAt,now,feedbackWindowMs,variable:baselineVariable,
        market:c.market??"",channel:c.channel??"",offerVersion:c.offerVersion??"",
        controlCopyTemplateHash:correctiveControlCopyTemplateHash}))
      :{verified:false,buyerIds:[],response:0})??{verified:false,buyerIds:[],response:0}
      :{verified:false,buyerIds:[],response:0};
    return {...c,buyerIds:buyerEvidence?.complete?buyerEvidence.buyerIds:[],...trial,
      costCapMills:trial?.businessCeilingMills??null,costCapCents,baselineStartedAt,baselineEndsAt,
      baselineWindowVerified:baseline.verified,baselineBuyerIds:baseline.buyerIds,baselineResponse:baseline.response};
  });
  // A quote is a credible near-term commitment only when its accepted
  // revision matches an actual open order. Keep AUD commitments separate.
  const orderByReference=new Map(orders.map(o=>[o.reference,o]));
  const acceptedUsd=readSales(db=>has(db,"accepted_proposals") && has(db,"service_orders")
    ?db.prepare<[],{reference:string;terms:string}>(`SELECT p.reference,p.terms FROM accepted_proposals p
      JOIN service_orders o ON o.reference=p.reference AND o.messageId=p.messageId AND o.replyId=p.replyId`)
      .all().filter(r=>{
        const p=JSON.parse(r.terms) as {currency:string;priceCents:number};
        const o=orderByReference.get(r.reference);
        return p.currency==="USD" && !!o && !o.paid && !o.reversed && !o.review && o.priceCents===p.priceCents;
      }):[])??[];
  const credibleBuys=acceptedUsd.length;
  const pipelineCents=acceptedUsd.reduce((n,r)=>n+(JSON.parse(r.terms) as {priceCents:number}).priceCents,0);
  return {launch,now,netCents:score.customer.netCents,refundCents:score.customer.refundedCents,
    reversedCents:score.customer.reversedCents,bank:score.bank,unknowns,access,
    backlog:orders.filter(o=>o.paid && !o.accepted).length,credibleBuys,pipelineCents,capacityCents:null,
    milestones:score.milestones,days:score.evidenceAvailable?days:[],cohorts,feasibility};
}

// Called by the commercial scheduler. Reports retain their actual observation
// time when a stopped server resumes after a checkpoint.
export function runCommercialDecisions(now=Date.now()){
  if(!commercialEnabled())return null;
  const launch=commercialLaunchClock(now).launch;
  if(launch===null || now<launch)return null;
  const input=readInputs(launch,now);
  const report=evaluateDecision(input);
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const due=decisionSchedule(launch,now);
      const pending=due.filter(key=>!db.prepare("SELECT 1 FROM commercial_decisions WHERE key=?").get(key));

      const day=new Date(now).toISOString().slice(0,10);
      const prior=db.prepare<[],{body:string}>("SELECT body FROM commercial_experiments ORDER BY day DESC").all()
        .map(r=>JSON.parse(r.body) as Experiment);
      const priorByBusiness=new Map<string,Experiment>();
      for(const e of prior)if(!priorByBusiness.has(e.businessId))priorByBusiness.set(e.businessId,e);
      // A channel trial can select a source other than the original cohort.
      // Check both scopes even if the funnel no longer returns that cohort.
      // Unknown or failed reads do not establish a withdrawal of authority.
      const selected=new Map(db.prepare<[string],{businessId:string;sourceId:string}>(
        "SELECT businessId,sourceId FROM commercial_channel_trials WHERE day=?").all(day)
        .map(r=>[r.businessId,r.sourceId]));
      const revocations=new Map<string,Set<string>>();
      for(const a of input.access??[]){
        // A changed inventory key can reflect ordinary source updates.
        // Only confirmed withdrawal without a current permission establishes
        // the authority stop.
        if(a.state!=="revoked" || a.observedAt!==null)continue;
        const sources=revocations.get(a.businessId)??new Set<string>();
        sources.add(a.sourceId);revocations.set(a.businessId,sources);
      }
      const stop=db.prepare("INSERT OR IGNORE INTO commercial_experiment_stops VALUES(?,?,?,?)");
      for(const previous of priorByBusiness.values()){
        if(previous.day!==day)continue;
        const alternative=selected.get(previous.businessId);
        const sources=revocations.get(previous.businessId);
        const revoked=[previous.source,alternative].some(sourceId=>!!sourceId && !!sources?.has(sourceId));
        if(revoked)stop.run(previous.businessId,day,"Source permission was withdrawn or revised.",now);
      }
      const pivotByBusiness=new Map(report.pivots.map(p=>[p.businessId,p]));
      const experiments:Experiment[]=[];
      for(const c of input.cohorts){
        const pivot=pivotByBusiness.get(c.businessId)!;
        const previous=priorByBusiness.get(c.businessId);
        const latestCorrection=previous?.corrective?(()=>{
          const corrective=previous.corrective!;
          const evidence=correctiveEvidenceInDatabase(db,{businessId:corrective.businessId,trialId:corrective.trialId,
            correctionId:corrective.id});
          const baseline=c.trialId===corrective.trialId && c.source===corrective.source &&
            c.market===corrective.market && c.channel===corrective.channel && c.offerVersion===corrective.offerVersion
            ?readSales(sales=>sales?
            verifyCorrectiveBaseline({operations:db,sales,businessId:corrective.businessId,trialId:corrective.trialId,
              source:corrective.source,startedAt:corrective.baselineStartedAt,
              endsAt:corrective.baselineEndsAt,now,feedbackWindowMs:corrective.feedbackWindowMs,
              variable:corrective.variable==="next step"?"next step":"message",market:corrective.market,
              channel:corrective.channel,offerVersion:corrective.offerVersion,
              controlCopyTemplateHash:corrective.controlCopyTemplateHash})
            :{verified:false,buyerIds:[],response:0})??{verified:false,buyerIds:[],response:0}
            :{verified:false,buyerIds:[],response:0};
          return assessCorrectiveExperiment({...corrective,baselineWindowVerified:baseline.verified,
            baselineBuyerIds:baseline.verified?baseline.buyerIds:[],baselineExposure:baseline.buyerIds.length,
            baselineResponse:baseline.response,actualCostCents:evidence.costCents,
            actualEffortMinutes:evidence.effortMinutes,costEvidenceComplete:evidence.costComplete,
            effortEvidenceComplete:evidence.effortComplete},now,correctiveObservations(db,corrective,now));
        })():undefined;
        if(previous?.day===day){
          const counts=metrics(c);
          const obligationFailure=(counts.refunds??0)>(previous.baseline.refunds??0) ||
            c.bottleneck.stage==="delivery" || pivot.action.variable==="pause offer";
          const sourceRevoked=!!previous.source&&!!revocations.get(c.businessId)?.has(previous.source);
          if(obligationFailure || sourceRevoked){
            stop.run(c.businessId,day,sourceRevoked?"Source permission was withdrawn or revised.":
              "Refund or delivery issue requires investigation.",now);
          }
          const corrected=latestCorrection?.status==="selected" && (obligationFailure||sourceRevoked)
            ?{...latestCorrection,status:"failed" as const,actualVariableChanged:false,
              result:sourceRevoked?"The source permission was revoked during the frozen feedback window.":
                "A refund or delivery obligation stopped the corrective experiment before completion."}:latestCorrection;
          const current={...previous,...(corrected?{corrective:corrected}:{})};
          if(corrected)db.prepare("UPDATE commercial_experiments SET body=? WHERE businessId=? AND day=?")
            .run(JSON.stringify(current),current.businessId,current.day);
          experiments.push(current);continue;
        }
        if(previous?.corrective && latestCorrection && correctiveReviewRemainsCurrent(previous.corrective,now,latestCorrection)){
          const current={...previous,corrective:latestCorrection??previous.corrective};
          db.prepare("UPDATE commercial_experiments SET body=? WHERE businessId=? AND day=?")
            .run(JSON.stringify(current),current.businessId,current.day);
          experiments.push(current);continue;
        }
        const baseline=metrics(c);
        const outcome=previous?{from:previous.day,previousVariable:previous.variable,
          before:previous.baseline,after:baseline,priorCostCents:previous.costCents,currentCostCents:c.costs.attributableCents,costCurrency:"AUD",
          result:(baseline["eligible exposure"]??0)<10?"Inconclusive. Low eligible exposure.":
            "Observed changes only. Attribution requires comparable effort and source."}:null;
        const supported=pivot.action.variable==="message"||pivot.action.variable==="next step";
        const corrective=selectCorrectiveExperiment({businessId:c.businessId,trialId:c.trialId,source:c.source,
          market:c.market??null,channel:c.channel??null,offerVersion:c.offerVersion??null,
          costCapMills:c.costCapMills??null,timeLimitMinutes:c.timeLimitMinutes??null,
          attributableCostCents:c.costs.attributableCents,
          actualCostCents:null,
          costCapCents:c.costCapCents??null,
          variable:pivot.action.variable,baselineExposure:c.baselineBuyerIds?.length??0,
          baselineResponse:c.baselineResponse??0,
          baselineBuyerIds:c.baselineBuyerIds??[],baselineStartedAt:c.baselineStartedAt??now-96*HOUR,
          baselineEndsAt:c.baselineEndsAt??now-48*HOUR,
          baselineWindowVerified:c.baselineWindowVerified===true,actualEffortMinutes:null,at:now,feedbackWindowMs:48*HOUR,
          usdRateCents:c.usdRateCents??null,fxEvidence:c.fxEvidence??null});
        if(!report.missed.length){
          corrective.status="held";
          corrective.result="No immutable milestone has been missed; no corrective copy change is selected.";
        }
        const experiment:Experiment={businessId:c.businessId,day,at:now,variable:pivot.action.variable,
          source:c.source,baseline,costCents:c.costs.attributableCents,costCurrency:"AUD",test:pivot.action.test,
          stop:pivot.action.stop,outcome,corrective:supported?corrective:{...corrective,status:"held",
            result:"The recommended variable is outside the verified one-variable proposal-copy path."}};
        if(c.source && revocations.get(c.businessId)?.has(c.source))
          stop.run(c.businessId,day,"Source permission was withdrawn or revised.",now);
        db.prepare("INSERT OR IGNORE INTO commercial_experiments VALUES(?,?,?)")
          .run(c.businessId,day,JSON.stringify(experiment));
        experiments.push(experiment);
      }
      const orders=serviceOrders();
      if(has(db,"discovery_trial_bindings")){
        const bindings=db.prepare<[],{businessId:string;trialId:number}>(
          "SELECT businessId,trialId FROM discovery_trial_bindings WHERE enabled=1").all();
        const bindingByTrial=new Map(bindings.map(b=>[b.trialId,b]));
        for(const o of orders){
          const binding=bindingByTrial.get(o.experimentId);
          if(binding){
            if(o.paid && o.review)db.prepare("INSERT OR IGNORE INTO commercial_offer_holds VALUES(?,?,?)")
              .run(binding.businessId,o.reference,now);
          }
        }
        // A hold ends only after the recorded order has been reviewed and
        // transmitted, or the payment is reversed. Existing obligations remain.
        const orderByReference=new Map(orders.map(o=>[o.reference,o]));
        const holds=db.prepare<[],{businessId:string;reference:string}>(
          "SELECT businessId,reference FROM commercial_offer_holds").all();
        for(const hold of holds){
          const o=orderByReference.get(hold.reference);
          if(o && (o.reversed || !o.review && o.deliveryState==="transmitted"))
            db.prepare("DELETE FROM commercial_offer_holds WHERE businessId=? AND reference=?")
              .run(hold.businessId,hold.reference);
        }
      }
      const previous=db.prepare<[],{report:string}>(
        "SELECT key,report FROM commercial_decisions ORDER BY rowid DESC LIMIT 1").get();
      const priorReport=previous?JSON.parse(previous.report):null;
      const experimentChanged=JSON.stringify(priorReport?.experiments??[])!==JSON.stringify(experiments);
      if(!pending.length && !experimentChanged && JSON.stringify(priorReport?.warnings??[])===JSON.stringify(report.warnings))
        return {...report,experiments};
      const saved={...report,experiments,priorOutcome:experiments.map(e=>({businessId:e.businessId,outcome:e.outcome})),
        previousAt:priorReport?.at??null};
      const insert=db.prepare("INSERT OR IGNORE INTO commercial_decisions VALUES(?,?,?)");
      for(const key of pending){
        const checkpoint=scheduledCheckpoint(launch,key);
        insert.run(launch+":"+key,now,JSON.stringify({...saved,...checkpoint,lateByMs:Math.max(0,now-checkpoint.scheduledAt)}));
      }
      // Warnings are recorded immediately when the warning state changes.
      if(JSON.stringify(priorReport?.warnings??[])!==JSON.stringify(report.warnings))
        insert.run(launch+":warning:"+now,now,JSON.stringify(saved));
      else if(experimentChanged)
        insert.run(launch+":evidence:"+now,now,JSON.stringify(saved));
      return saved;
    }).immediate();
  });
}

// Older reports stored the focus at observation time. Project the intended
// focus from their immutable key without changing the historical record.
function projectRecordedCheckpoint(key:string){
  const separator=key.indexOf(":");
  if(separator<0)return null;
  const launch=Number(key.slice(0,separator)),checkpoint=key.slice(separator+1);
  if(!Number.isSafeInteger(launch) || launch<=0 ||
    !reviewCheckpoints.some(c=>c.key===checkpoint) && !/^daily-\d+$/.test(checkpoint))return null;
  return scheduledCheckpoint(launch,checkpoint);
}

export function readCommercialDecisions(){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return {latest:null,history:[]};
  return operationStore(false,db=>{
    if(!has(db,"commercial_decisions"))return {latest:null,history:[]};
    const latest=db.prepare<[],{key:string;report:string}>(
      "SELECT key,report FROM commercial_decisions ORDER BY rowid DESC LIMIT 1").get();
    const history=db.prepare<[],{key:string;at:number;warnings:string;checkpoint:string|null;focus:string|null;scheduledAt:number|null}>(
      `SELECT key,at,json_extract(report,'$.warnings') warnings,
        json_extract(report,'$.checkpoint') checkpoint,json_extract(report,'$.focus') focus,
        json_extract(report,'$.scheduledAt') scheduledAt
        FROM commercial_decisions ORDER BY rowid DESC LIMIT 60`).all();
    const latestReport=latest?JSON.parse(latest.report):null;
    const shared=(report:Record<string,unknown>|null)=>report?{...report,experiments:
      ((report.experiments as Experiment[]|undefined)??[]).map(e=>{
        if(!e.corrective)return e;
        const evidence=has(db,"commercial_corrective_evidence")?
          correctiveEvidenceInDatabase(db,{businessId:e.corrective.businessId,trialId:e.corrective.trialId,correctionId:e.corrective.id}):null;
        const corrective=evidence?{...e.corrective,actualCostCents:evidence.costCents,actualEffortMinutes:evidence.effortMinutes,
          costEvidenceComplete:evidence.costComplete,effortEvidenceComplete:evidence.effortComplete}:
          e.corrective;
        return {...e,corrective:shareCorrectiveExperiment(corrective)};
      })}:null;
    return {latest:latestReport && latest?{...shared(latestReport),...(projectRecordedCheckpoint(latest.key)??{})}:null,
      channelTrials:has(db,"commercial_channel_trials")?db.prepare(
        "SELECT businessId,day,sourceId,at FROM commercial_channel_trials ORDER BY at DESC LIMIT 100").all():[],
      history:history.map(r=>({...r,...(projectRecordedCheckpoint(r.key)??{}),warnings:JSON.parse(r.warnings)}))};
  });
}

// Managers consume the durable review record for their own Business. This
// deliberately does not rerun the policy against a newer live projection.
export function managerCommercialDecisionContext(businessId:string){
  if(!businessId.trim() || !existsSync(join(fleetDirectory(),"commercial-operation.db")))return "";
  try{return operationStore(false,db=>{
    if(!has(db,"commercial_decisions"))return "";
    const row=db.prepare<[],{report:string}>("SELECT report FROM commercial_decisions ORDER BY rowid DESC LIMIT 1").get();
    if(!row)return "";
    const report=JSON.parse(row.report) as {at?:number;deadline?:number;pivots?:Array<Record<string,unknown>&{businessId?:string}>;
      experiments?:Array<Record<string,unknown>&{businessId?:string}>};
    const pivots=(report.pivots??[]).filter(p=>p.businessId===businessId);
    const experiments=(report.experiments??[]).filter(e=>e.businessId===businessId);
    if(!pivots.length && !experiments.length)return "";
    return JSON.stringify({at:report.at??null,deadline:report.deadline??null,
      pivots,experiments:experiments.map(e=>{
        const corrective=recordValue(e.corrective);
        return {businessId:e.businessId,test:e.test,variable:e.variable,costCents:e.costCents,costCurrency:e.costCurrency,
          corrective:corrective?{id:corrective.id,status:corrective.status,result:corrective.result}:null};
      }),
      authorizesSpending:false});
  });}catch{return "";}
}

export {assertBusinessOfferReview,commercialDraftVariant} from "./commercial-offer-policy.js";

export {preferredDiscoverySources,preferredDiscoverySource} from "./discovery-selection.js";
