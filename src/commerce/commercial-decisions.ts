import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {commercialLaunchClock,commercialTargets} from "./commercial-launch-clock.js";
import {commercialEnabled, operationStore} from "./commercial-mandate.js";
import {readPortfolioScoreboard} from "./portfolio-scoreboard.js";
import {readCommercialFunnel, type FunnelCohort} from "./commercial-funnel.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {readSales} from "../sales-store.js";
import {serviceOrders} from "./service-orders.js";
import {readDiscoveryAccess} from "./discovery-scheduler.js";
import {finderAssignment} from "./customer-finder.js";

const HOUR=3600000, DAY=24*HOUR;
type Cohort=Pick<FunnelCohort,"businessId"|"source"|"stages"|"bottleneck"|"costs">;
type Input={
  launch:number;now:number;netCents:number|null;refundCents:number|null;reversedCents:number|null;
  bank:{balanceCents:number|null;at:number|null;requiresReview:boolean}|null;
  unknowns:string[];backlog:number|null;credibleBuys:number;capacityCents:number|null;
  days:number[];cohorts:Cohort[];pipelineCents?:number|null;
  access?:ReturnType<typeof readDiscoveryAccess>[];
  milestones?:{deadline:number|null;targetCents:number;originalCents:number|null;correctedCents:number|null}[];
};

export function decisionSchedule(launch:number,now:number){
  if(!Number.isSafeInteger(launch)||!Number.isSafeInteger(now)||launch<=0||now<launch)return [];
  const due:[[string,number],[string,number],[string,number],[string,number],[string,number]]=[
    ["access-6",6],["access-12",12],["exposure-24",24],["results-48",48],["allocation-72",72]];
  const keys=due.filter(([,h])=>now>=launch+h*HOUR).map(([key])=>key);
  keys.push("daily-"+Math.floor((now-launch)/DAY));
  return keys;
}

// The schedule uses the immutable launch. A late scheduler records the
// observation at its actual time, while retaining the intended checkpoint.
export function reviewFocus(launch:number,now:number){
  if(!Number.isSafeInteger(launch) || !Number.isSafeInteger(now) || launch<=0 || now<launch)
    return null;
  const hours=(now-launch)/HOUR;
  return hours>=72?"allocation":hours>=48?"results and costs":hours>=24?"exposure":
    hours>=12?"access at 12 hours":hours>=6?"access at 6 hours":"initial access";
}

export function evaluateDecision(input:Input){
  const {launch,now,netCents,capacityCents,days,cohorts}=input;
  const milestone=commercialLaunchClockForReview(launch,now);
  const missed=input.milestones
    ? input.milestones.filter(m=>m.deadline!==null && now>m.deadline && m.originalCents!==null && m.originalCents<m.targetCents)
      .map(m=>({deadline:m.deadline!,targetCents:m.targetCents,gapCents:m.correctedCents===null?null:Math.max(0,m.targetCents-m.correctedCents)}))
    : commercialTargets.filter(([days,target])=>now>launch+days*DAY && netCents!==null && netCents<target)
      .map(([days,target])=>({deadline:launch+days*DAY,targetCents:target,gapCents:target-netCents!}));
  const gapCents=netCents===null?null:Math.max(0,milestone.targetCents-netCents);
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
  const valid=days.filter(n=>Number.isSafeInteger(n)&&n>=0);
  const observedDailyCents=valid.length>=2?Math.min(...valid):null;
  // A historical minimum is conditional on the same exposure, conversion and
  // settlement conditions continuing. No future sale is guaranteed.
  const floor={unconditionalCents:0,observedDailyCents,observedDays:valid.length,
    conditionalCents:observedDailyCents===null?null:Math.floor(observedDailyCents*remainingMs/DAY),
    ceilingCents:capacityCents,uncertainty:"Future demand, delivery and settlement may be zero.",
    counterexample:"Check one accepted quote against actual settlement and delivery before extrapolating."};
  const pivots=cohorts.map(c=>({businessId:c.businessId,source:c.source,stage:c.bottleneck.stage,
    action:interventionFor(c),reason:c.bottleneck.reason}));
  return {at:now,focus:reviewFocus(launch,now),deadline:milestone.deadline,nextDeadline:milestone.deadline,targetCents:milestone.targetCents,netCents,missed,
    refundCents:input.refundCents,reversedCents:input.reversedCents,bank:input.bank,
    access:input.access??[],unknowns:input.unknowns,gapCents,remainingMs,
    requiredDailyCents:gapCents===null||remainingMs===0?null:Math.ceil(gapCents*DAY/remainingMs),
    backlog:input.backlog,credibleBuys:input.credibleBuys,pipelineCents:input.pipelineCents??null,warnings,floor,pivots,
    strongestPivot:pivots.find(p=>["pause offer","payment","refund investigation"].includes(p.action.variable))??pivots[0]??null,
    ownerDecision:warnings.length?"Review the shortfall and approve any change beyond existing authority.":null};
}

function commercialLaunchClockForReview(launch:number,now:number){
  const targets=commercialTargets;
  const [days,targetCents]=targets.find(([days])=>now<=launch+days*DAY)??targets[targets.length-1];
  return {deadline:launch+days*DAY,targetCents};
}
function interventionFor(c:Cohort){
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
  return {variable,exposure,conclusive:exposure!==null && exposure>=10,
    test:tests[variable]??c.bottleneck.nextTest,stop:"Stop at the next daily review or immediately on a refund, failed delivery or revoked authority.",
    measure:"Compare distinct eligible exposure, replies, accepted quotes, settled payments and attributable cost."};
}

type Experiment={businessId:string;day:string;at:number;variable:string;source:string|null;
  baseline:Record<string,number|null>;costCents:number|null;costCurrency?:"AUD";test:string;stop:string;outcome:unknown};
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
function chooseCohorts(cohorts:Cohort[]){
  const result=new Map<string,Cohort>();
  const rank=(c:Cohort)=> (c.stages.find(s=>s.name==="refunds")?.count??0)>0?100:
    (c.stages.findIndex(s=>s.name===c.bottleneck.stage)+1);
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
  const score=readPortfolioScoreboard(now);
  const funnel=readCommercialFunnel(now);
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
  const cohorts=chooseCohorts(funnel.cohorts);
  const access=commercialAccessForCohorts(funnel.cohorts,(businessId,sourceId)=>{
    try{
      if(finderAssignment(businessId)?.status!=="active")
        return {businessId,sourceId,state:"unavailable" as const,observedAt:null};
      return readDiscoveryAccess(businessId,sourceId,now);
    }catch{return {businessId,sourceId,state:"unknown" as const,observedAt:null};}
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
    milestones:score.milestones,days:score.evidenceAvailable?days:[],cohorts};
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
      const pivotByBusiness=new Map(report.pivots.map(p=>[p.businessId,p]));
      const experiments:Experiment[]=[];
      for(const c of input.cohorts){
        const pivot=pivotByBusiness.get(c.businessId)!;
        const previous=priorByBusiness.get(c.businessId);
        if(previous?.day===day){
          const counts=metrics(c);
          if((counts.refunds??0)>(previous.baseline.refunds??0) || pivot.action.variable==="pause offer"){
            db.prepare("INSERT OR IGNORE INTO commercial_experiment_stops VALUES(?,?,?,?)")
              .run(c.businessId,day,"Refund or delivery issue requires investigation.",now);
          }
          experiments.push(previous);continue;
        }
        const baseline=metrics(c);
        const outcome=previous?{from:previous.day,previousVariable:previous.variable,
          before:previous.baseline,after:baseline,priorCostCents:previous.costCents,currentCostCents:c.costs.attributableCents,costCurrency:"AUD",
          result:(baseline["eligible exposure"]??0)<10?"Inconclusive. Low eligible exposure.":
            "Observed changes only. Attribution requires comparable effort and source."}:null;
        const experiment:Experiment={businessId:c.businessId,day,at:now,variable:pivot.action.variable,
          source:c.source,baseline,costCents:c.costs.attributableCents,costCurrency:"AUD",test:pivot.action.test,
          stop:pivot.action.stop,outcome};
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
        "SELECT report FROM commercial_decisions ORDER BY rowid DESC LIMIT 1").get();
      const priorReport=previous?JSON.parse(previous.report):null;
      if(!pending.length && JSON.stringify(priorReport?.warnings??[])===JSON.stringify(report.warnings))
        return {...report,experiments};
      const saved={...report,experiments,priorOutcome:experiments.map(e=>({businessId:e.businessId,outcome:e.outcome})),
        previousAt:priorReport?.at??null};
      const insert=db.prepare("INSERT OR IGNORE INTO commercial_decisions VALUES(?,?,?)");
      for(const key of pending){
        const hours:Record<string,number>={"access-6":6,"access-12":12,"exposure-24":24,"results-48":48,"allocation-72":72};
        const scheduledAt=key.startsWith("daily-")?launch+Number(key.slice(6))*DAY:launch+hours[key]*HOUR;
        insert.run(launch+":"+key,now,JSON.stringify({...saved,scheduledAt,lateByMs:Math.max(0,now-scheduledAt)}));
      }
      // Warnings are recorded immediately when the warning state changes.
      if(JSON.stringify(priorReport?.warnings??[])!==JSON.stringify(report.warnings))
        insert.run(launch+":warning:"+now,now,JSON.stringify(saved));
      return saved;
    }).immediate();
  });
}

export function readCommercialDecisions(){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return {latest:null,history:[]};
  return operationStore(false,db=>{
    if(!has(db,"commercial_decisions"))return {latest:null,history:[]};
    const latest=db.prepare<[],{report:string}>(
      "SELECT report FROM commercial_decisions ORDER BY rowid DESC LIMIT 1").get();
    const history=db.prepare<[],{key:string;at:number;warnings:string}>(
      "SELECT key,at,json_extract(report,'$.warnings') warnings FROM commercial_decisions ORDER BY rowid DESC LIMIT 60").all();
    return {latest:latest?JSON.parse(latest.report):null,
      channelTrials:has(db,"commercial_channel_trials")?db.prepare(
        "SELECT businessId,day,sourceId,at FROM commercial_channel_trials ORDER BY at DESC LIMIT 100").all():[],
      history:history.map(r=>({...r,warnings:JSON.parse(r.warnings)}))};
  });
}

// Enforce only the scoped safety hold. Accepted orders and fulfilment remain
// available through their existing authority and settlement checks.
export function assertBusinessOfferReview(trialId:number){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  operationStore(false,db=>{
    if(!has(db,"commercial_offer_holds") || !has(db,"discovery_trial_bindings"))return;
    const held=db.prepare(`SELECT 1 FROM commercial_offer_holds h JOIN discovery_trial_bindings b
      ON b.businessId=h.businessId WHERE b.trialId=? AND b.enabled=1`).get(trialId);
    if(held)throw Error("This Business has a delivery issue. Review the affected order before new offers.");
  });
}

// A channel experiment uses an alternative already permitted by the source
// registry. If that source is unavailable the normal schedule continues.
export function preferredDiscoverySources(now:number,available:Map<string,string[]>){
  const result=new Map<string,string>();
  if(!available.size || !existsSync(join(fleetDirectory(),"commercial-operation.db")))return result;
  return operationStore(true,db=>{
    if(!has(db,"commercial_experiments") || !has(db,"commercial_channel_trials"))return result;
    const day=new Date(now).toISOString().slice(0,10);
    return db.transaction(()=>{
      const stopped=db.prepare<[string,string]>(
        "SELECT 1 FROM commercial_experiment_stops WHERE businessId=? AND day=?");
      const rows=db.prepare<[string],{businessId:string;body:string}>(
        "SELECT businessId,body FROM commercial_experiments WHERE day=?").all(day);
      const get=db.prepare<[string,string],{sourceId:string}>(
        "SELECT sourceId FROM commercial_channel_trials WHERE businessId=? AND day=?");
      const insert=db.prepare("INSERT INTO commercial_channel_trials VALUES(?,?,?,?)");
      for(const row of rows){
        const sources=available.get(row.businessId);
        if(!sources || stopped.get(row.businessId,day))continue;
        const e=JSON.parse(row.body) as Experiment;
        if(e.variable!=="channel" || !e.source)continue;
        const existing=get.get(row.businessId,day);
        if(existing){
          if(sources.includes(existing.sourceId))result.set(row.businessId,existing.sourceId);
          continue;
        }
        const alternate=sources.find(s=>s!==e.source);
        if(!alternate)continue;
        insert.run(row.businessId,day,alternate,now);
        result.set(row.businessId,alternate);
      }
      return result;
    }).immediate();
  });
}
export function preferredDiscoverySource(businessId:string,now:number,available:string[]){
  return preferredDiscoverySources(now,new Map([[businessId,available]])).get(businessId)??null;
}

/** Read a day's single approved experiment when preparing a new draft.
 * Existing drafts and accepted terms are never rewritten. */
export function commercialDraftVariant(trialId:number,now=Date.now()){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return null;
  return operationStore(false,db=>{
    if(!has(db,"commercial_experiments") || !has(db,"discovery_trial_bindings"))return null;
    const day=new Date(now).toISOString().slice(0,10);
    const row=db.prepare<[number,string],{body:string}>(`SELECT e.body FROM commercial_experiments e
      JOIN discovery_trial_bindings b ON b.businessId=e.businessId
      WHERE b.trialId=? AND b.enabled=1 AND e.day=?
        AND NOT EXISTS(SELECT 1 FROM commercial_experiment_stops s WHERE s.businessId=e.businessId AND s.day=e.day)`)
      .get(trialId,day);
    if(!row)return null;
    const variable=(JSON.parse(row.body) as Experiment).variable;
    return variable==="message" || variable==="next step"?variable:null;
  });
}
