import {reconcileSpecialistHires} from "./specialist-hiring.js";
import {withFleetLock} from "../dispatch-lock.js";
import {fleetDirectory} from "../fleet-paths.js";
import {refreshSubscriptions} from "./subscriptions.js";
import {reconcileCustomerRepeats} from "./customer-retention.js";
import {reconcileManagedCapacity} from "./managed-retirement.js";
import {reconcileBaselineTeams} from "./baseline-roster.js";
import {reconcileBusinessStaffing,latestStaffingLifecycles} from "./team-staffing-assessment.js";
import {reconcileCustomerFinders} from "./customer-finder.js";
import {runCommercialDecisions} from "./commercial-decisions.js";
import {recordOpportunityShadowDecisions,recordOpportunityShadowFailure} from "./opportunity-sniper.js";
export {commercialCycleIntervalMs} from "./opportunity-sniper.js";
import {runDiscoverySchedules} from "./discovery-scheduler.js";
import {discoverySources} from "./discovery-sources.js";
import {nextEditionBrief,publishEditions} from "./edition-publication.js";
import {advanceBusinessPartitions} from "./business-partitions.js";
import {fulfilServiceOrders} from "./service-orders.js";
import {refreshDueCustomerCheckouts} from "./customer-checkout.js";
import {approvedServiceIds} from "./service-mandate.js";
import {rankServices,serviceSignals} from "./service-discovery.js";
import {allServices as services} from "./service-catalog.js";
import {judgePortfolio} from "./commercial-judge.js";
import {readCommercialGrowthPlan} from "./commercial-growth-evidence.js";
import {growthSnapshot} from "./growth-service.js";
import {commercialEnabled,commercialMandate,saveOperationReport} from "./commercial-mandate.js";
import {ownerProgress} from "./owner-progress.js";
import {startCommercialClockIfReady} from "./commercial-launch-clock.js";
import {cloneDecisions} from "./clone-decisions.js";
import {reconcileCloneProvisioning} from "./clone-provisioning.js";
import {dispatchTeams} from "./team-dispatch.js";
import {dispatchAvailableBusinessWork} from "./work-claims.js";
import {runChiefCycle} from "./chief-cycle.js";
import {prepareParallelDrafts} from "../sales.js";
import {linkVentureTrial,markVentureAdmitted,proposeSuccessor,nextVenture,reconcileVentures} from "./ventures.js";
import {ventureEvidence} from "./venture-evidence.js";
import {dispatchVenture,ventureJobId,ventureJobPending} from "./venture-work.js";
import {refreshOfferDecisions} from "./offer-validation.js";
import {expandTrials} from "./parallel-trials.js";
import {parallelReviews} from "./parallel-reviews.js";
import {refreshCommercialDeliveryLessons} from "./commercial-delivery-learning.js";
import {channels} from "./commercial-channels.js";
import {reconcileUniversalIntake,invalidateUniversalIntake} from "./universal-intake.js";
import {dispatchBusinessCases} from "./universal-dispatch.js";

// The lock is shared by processes using this fleet directory. A busy tick
// leaves the current review in charge; the next scheduled tick can retry.
// Bulk local intake has its own fleet lock so a slow commercial review
// cannot delay it. SQLite discovery leases still enforce the shared slot limit.
export async function discoveryTick(now=Date.now()){
  await withFleetLock(fleetDirectory(),"commercial-discovery",()=>runDiscoverySchedules(now,undefined,"bulk"));
}

export async function commercialTick(now=Date.now(),separateBulk=false){
  await withFleetLock(fleetDirectory(),"commercial-cycle",()=>executeCommercialCycle(now,separateBulk));
}

function hasAuthority(revision:number){
  return commercialEnabled() && commercialMandate()?.revision===revision;
}

function financialProgress(launch:number,now:number){
  const progress=ownerProgress(launch,now);
  if(!progress.available) throw Error("Financial evidence unavailable");
  return progress;
}

async function executeCommercialCycle(now:number,separateBulk:boolean){
  // Existing subscriptions need read-only reconciliation even when new work is paused.
  try{await refreshSubscriptions(1);}catch{console.warn("Subscription review unavailable.");}
  const mandate=commercialMandate();
  if(!mandate?.enabled || !commercialEnabled()) return;
  const {launch,revision}=mandate;
  // Shadow receipts rely only on current request evidence. Capture them even
  // when later financial or provider review work is unavailable.
  try{recordOpportunityShadowDecisions(now);}catch{recordOpportunityShadowFailure(now);}
  try{
    startCommercialClockIfReady(now);
    const checkoutRefresh=await refreshDueCustomerCheckouts(1);
    if(!hasAuthority(revision))return;
    advanceBusinessPartitions(now);
    const fulfilled=fulfilServiceOrders();
    reconcileCustomerRepeats();
    financialProgress(launch,now);
    const growth=growthSnapshot();
    // Resolve safe retirements before filling vacancies. A committed Sales
    // admission can be recovered by id after a crash between the two stores.
    const inputs=ventureEvidence(now,growth);
    reconcileVentures(inputs,now,ventureJobPending,revision);
    const intake=expandTrials(now,revision);
    refreshOfferDecisions(now);
    const current=ventureEvidence(now,growth);
    const reviews=await parallelReviews(current);
    if(!hasAuthority(revision)) return;
    financialProgress(launch,now);
    // No asynchronous gap between the final evidence read and decisions.
    // Never use stale worker output as authority to retire or spend.
    const reviewed=new Map(current.map((v,i)=>[v.key,{input:v,review:reviews[i]}]));
    function readReviewed(){
      const latest=growthSnapshot();
      const fresh=ventureEvidence(now,latest);
      for(const item of fresh){
        const result=reviewed.get(item.key);
        if(result && JSON.stringify(result.input)===JSON.stringify(item)){
          item.priority=result.review.priority;
          item.recommendation=result.review.recommendation;
        }
      }
      return {latest,fresh};
    }
    const reviewedEvidence=readReviewed();
    reconcileVentures(reviewedEvidence.fresh,now,ventureJobPending,revision);
    reconcileCustomerFinders(false);
    reconcileBaselineTeams(now);
    reconcileBusinessStaffing(now);
    await runDiscoverySchedules(now,discoverySources(),separateBulk?"standard":"all");
    if(!hasAuthority(revision)) return;
    // Discovery may have changed obligations or financial evidence while it
    // awaited a connector. Reconcile again before selecting further work.
    const progress=financialProgress(launch,now);
    const clock=progress.clock;
    const {latest,fresh}=readReviewed();
    const ventures=reconcileVentures(fresh,now,ventureJobPending,revision);
    let decision:ReturnType<typeof runCommercialDecisions>=null;
    try{decision=runCommercialDecisions(now);}catch{console.warn("Commercial decision evidence unavailable.");}
    const drafts=prepareParallelDrafts(20);
    const parallel={...intake,reviewed:reviews.length,drafts};
    const growthPlan=readCommercialGrowthPlan(now);
    const judge=judgePortfolio(latest,fresh,now,growthPlan);
    const hours=(now-launch)/3600000;
    const ids=approvedServiceIds();
    const signals=serviceSignals(ids,now);
    const ranks=rankServices(ids,signals);
    let editionBrief;
    try{
      if(!channels().length){
        publishEditions(signals,now);
        editionBrief=nextEditionBrief(ranks.filter(r=>r.score>=1).map(r=>r.serviceId));
      }
    }catch{console.warn("Edition publication unavailable. Review the direct catalogue.");}
    const preferred=ranks.find(r=>r.score>=0);
    const service=services.find(s=>s.id===preferred?.serviceId);
    const focus=service && preferred ? {template:service.id,name:service.name,scope:service.scope,reason:preferred.reason} : undefined;
    const chief=runChiefCycle(now,{publicDemand:intake.opportunities,growthPlan,decision:decision?{warnings:decision.warnings,pivot:decision.strongestPivot,ownerDecision:decision.ownerDecision,
      review:{focus:decision.focus,deadline:decision.deadline,netCents:decision.netCents,gapCents:decision.gapCents,
        backlog:decision.backlog,refundCents:decision.refundCents,reversedCents:decision.reversedCents,
        bank:decision.bank,unknowns:decision.unknowns,
        experiment:decision.experiments.find(e=>e.businessId===decision.strongestPivot?.businessId)??null}}:undefined,
      focus,editionBrief,digital:ids.length>0,...clock,judge:judge.reason,ventures,
      stage:hours>=72?"allocation review":hours>=48?"strategy review":hours>=24?"shortlist":"validation",
      missedGap:clock.milestones.filter(m=>m.gapAtDeadlineCents).at(-1)?.gapAtDeadlineCents??undefined,
      profitDue:progress.profitDeadline!==null && now>=progress.profitDeadline});
    if(!hasAuthority(revision)) return;
    try { refreshCommercialDeliveryLessons(now); } catch { /* Learning must not block commercial work. */ }
    let intakeReady=false;
    try{
      reconcileUniversalIntake(now);
      intakeReady=true;
    }catch{
      invalidateUniversalIntake();
      console.warn("Specialist case evidence unavailable.");
    }
    cloneDecisions.reconcile(now);
    await reconcileCloneProvisioning(now);
    if(!hasAuthority(revision)) return;
    const capacityReview=await reconcileManagedCapacity(now);
    if(!hasAuthority(revision))return;
    const specialistHires=await reconcileSpecialistHires(now);
    const staffingAssessments=reconcileBusinessStaffing(now);
    const staffingScopes=new Map(staffingAssessments.map(a=>[a.businessId,a.managerId]));
    const staffing=latestStaffingLifecycles([...staffingScopes].map(([businessId,managerId])=>({businessId,managerId})));
    if(!hasAuthority(revision))return;
    const teams=await dispatchTeams(now);
    if(!hasAuthority(revision)) return;
    let specialistWork:ReturnType<typeof dispatchBusinessCases>|undefined;
    if(intakeReady){
      try{specialistWork=dispatchBusinessCases(now);}
      catch{
        invalidateUniversalIntake();
        console.warn("Specialist case evidence unavailable.");
      }
    }
    dispatchAvailableBusinessWork(now);
    if(!hasAuthority(revision)) return;
    financialProgress(launch,now);
    const dispatchEvidence=readReviewed();
    reconcileVentures(dispatchEvidence.fresh,now,ventureJobPending,revision);
    const next=nextVenture(now,ventureJobId,revision) ??
      (dispatchEvidence.latest.reconciled && !dispatchEvidence.latest.customerCorrections && !dispatchEvidence.latest.dueFollowUps
        ? proposeSuccessor(now,ventureJobId,revision) : undefined);
    if(next)linkVentureTrial(next);
    const assignment=next && dispatchVenture(next,now);
    if(assignment?.jobId)markVentureAdmitted(assignment.jobId);
    saveOperationReport(revision,now,{chief,teams,specialistHires,staffing,specialistWork,judge,growthPlan,ventures,assignment,parallel,fulfilled,checkoutRefresh,focus});
  }catch{
    saveOperationReport(revision,now,{error:"Review unavailable. Check Jobs and Finance."});
  }
}
