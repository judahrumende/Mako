import {existsSync} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {fleetDirectory} from "../fleet-paths.js";
import {commercialLaunchClock,commercialTargets} from "./commercial-launch-clock.js";
import {commercialEnabled, operationStore} from "./commercial-mandate.js";
import {readCommercialProofProjection} from "./commercial-proof-projection.js";
import {readCommercialFunnel,readScopedCommercialBuyerExposureEvidence,type FunnelCohort} from "./commercial-funnel.js";
import {assessCorrectiveExperiment,selectCorrectiveExperiment,shareCorrectiveExperiment,
  type CorrectiveExperiment,type CorrectiveObservation} from "./commercial-corrective-experiment.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {readSales} from "../sales-store.js";
import {serviceOrders} from "./service-orders.js";
import {readDiscoveryAccess} from "./discovery-access.js";
import {finderAssignment} from "./customer-finder.js";

const HOUR=3600000, DAY=24*HOUR;
type Cohort=Pick<FunnelCohort,"businessId"|"trialId"|"source"|"stages"|"bottleneck"|"costs">&{
  buyerIds?:string[];market?:string;channel?:string;offerVersion?:string;costCapMills?:number;costCapCents?:number|null;timeLimitMinutes?:number};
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
    CREATE TRIGGER IF NOT EXISTS decision_immutable_update BEFORE UPDATE ON commercial_decisions
      BEGIN SELECT RAISE(ABORT,'Decision history is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS decision_immutable_delete BEFORE DELETE ON commercial_decisions
      BEGIN SELECT RAISE(ABORT,'Decision history is immutable'); END;`);
}
function metrics(c:Cohort){return Object.fromEntries(c.stages.map(s=>[s.name,s.count]));}
const emailHash=(email:string,legacy=false)=>{
  const key="email:"+email.trim().toLowerCase();
  return createHash("sha256").update(legacy?"email:"+key:key).digest("hex");
};
export function correctiveReplyOutcome(sales:import("better-sqlite3").Database,input:{leadId:string;messageId:string;
  email:string;account:string|null;threadId:string|null;sentAt:number;endsAt:number;feedbackWindowMs:number;variable:string}){
  if(!input.account || !input.threadId || !has(sales,"sales_inbound") || !has(sales,"sales_replies"))
    return {response:false,acceptedQuote:false};
  const cutoff=Math.min(input.endsAt,input.sentAt+input.feedbackWindowMs);
  const reply=!!sales.prepare<[string,string,string,string,number,number],unknown>(`
    SELECT 1 FROM sales_replies r JOIN sales_inbound i ON i.id=r.id AND i.leadId=r.leadId
    WHERE r.leadId=? AND lower(trim(r."from"))=lower(trim(?)) AND i.account=? AND i.threadId=?
      AND r.receivedAt>=? AND r.receivedAt<=? LIMIT 1`).get(input.leadId,input.email,input.account,input.threadId,input.sentAt,cutoff);
  const acceptedQuote=input.variable==="next step" && has(sales,"accepted_proposals") && !!sales.prepare<
    [string,string,string,string,string,number,number,number],unknown>(`
      SELECT 1 FROM accepted_proposals a JOIN sales_replies r ON r.id=a.replyId AND r.leadId=?
      JOIN sales_inbound i ON i.id=r.id AND i.leadId=r.leadId
      WHERE a.messageId=? AND lower(trim(r."from"))=lower(trim(?)) AND i.account=? AND i.threadId=?
        AND r.receivedAt>=? AND r.receivedAt<=? AND a.acceptedAt<=? LIMIT 1`).get(input.leadId,input.messageId,
          input.email,input.account,input.threadId,input.sentAt,cutoff,cutoff);
  return {response:reply,acceptedQuote};
}

function correctiveObservations(db:import("better-sqlite3").Database,experiment:CorrectiveExperiment):CorrectiveObservation[]{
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
        feedbackWindowMs:experiment.feedbackWindowMs,variable:experiment.variable??""});
      const value=experiment.changedValue && typeof p.body==="string" && p.body.includes(experiment.changedValue)
        ?experiment.changedValue:"";
      return [{buyerId:buyer[0].id,at:row.sentAt,variable:p.experimentVariant??"",value,sent:true,...outcome}];
    });
  })??[];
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
      if(!["market","channel","offerVersion","businessCeilingMills","timeLimitMinutes","usdRateCents"].every(name=>columns.has(name)))return;
      return db.prepare<[number],{market:string;channel:string;offerVersion:string;businessCeilingMills:number;timeLimitMinutes:number;usdRateCents:number|null}>(
        "SELECT market,channel,offerVersion,businessCeilingMills,timeLimitMinutes,usdRateCents FROM demand_experiments WHERE id=?").get(c.trialId!);
    });
    const costCapCents=trial?.usdRateCents===null||trial?.usdRateCents===undefined?null:
      Number(BigInt(trial.businessCeilingMills)*BigInt(trial.usdRateCents)/1000n);
    return {...c,buyerIds:buyerEvidence?.complete?buyerEvidence.buyerIds:[],...trial,costCapCents};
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
        const latestCorrection=previous?.corrective
          ?assessCorrectiveExperiment(previous.corrective,now,correctiveObservations(db,previous.corrective)):undefined;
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
        if(previous?.corrective?.status==="selected" && now<previous.corrective.endsAt){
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
          variable:pivot.action.variable,baselineExposure:c.buyerIds?.length??0,
          baselineResponse:c.buyerIds?.length? (pivot.action.variable==="next step"?baseline["accepted quote"]:baseline.engagement)??0:0,
          baselineBuyerIds:c.buyerIds??[],baselineStartedAt:now-48*HOUR,baselineEndsAt:now,
          baselineWindowVerified:false,actualEffortMinutes:null,at:now,feedbackWindowMs:48*HOUR});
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
      ((report.experiments as Experiment[]|undefined)??[]).map(e=>({...e,corrective:e.corrective?shareCorrectiveExperiment(e.corrective):undefined}))}:null;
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
      pivots,experiments:experiments.map(e=>({...e,corrective:e.corrective?shareCorrectiveExperiment(e.corrective as CorrectiveExperiment):undefined})),
      authorizesSpending:false});
  });}catch{return "";}
}

export {assertBusinessOfferReview,commercialDraftVariant} from "./commercial-offer-policy.js";

export {preferredDiscoverySources,preferredDiscoverySource} from "./discovery-selection.js";
