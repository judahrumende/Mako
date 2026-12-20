import {commercialDeliveryLessons,refreshCommercialDeliveryLessons,reviewCommercialDeliveryLesson} from "../commerce/commercial-delivery-learning.js";
import {refreshSubscriptions} from "../commerce/subscriptions.js";
import {reconcileCustomerRepeats} from "../commerce/customer-retention.js";
import { authorizePartnerReferral, importPartnerReferrals, revokePartnerReferral, referralPanelData } from "../commerce/discovery-source-referrals.js";
import { importSignalSnapshot, recentSignalRows } from "../commerce/discovery-source-signals.js";
import { importTenderSnapshot, recentTenderRows } from "../commerce/discovery-source-tenders.js";
import { runCommercialDecisions, readCommercialDecisions } from "../commerce/commercial-decisions.js";
import { managerAcquisition, portfolioAcquisition } from "../commerce/acquisition-measures.js";
import { importMarketplaceSnapshot, marketplaceRows } from "../commerce/discovery-source-marketplace.js";
import { importDirectorySnapshot, recentDirectoryRows } from "../commerce/discovery-source-directory.js";
import { importPublicRequest, recentPublicRequests } from "../commerce/public-request-records.js";
import { bindRecordedRequests, unbindRecordedRequests, recordedRequestChoices } from "../commerce/discovery-recorded-requests.js";
import { runDiscoverySchedules, discoveryScheduleStatus } from "../commerce/discovery-scheduler.js";
import { businessSellerSummary, configureBusinessInbox, recordBusinessSupport } from "../commerce/business-sellers.js";
import { reconcileCustomerFinders, finderStatus, finderAssignment, managerProspects, managerProspectHistory, pauseCustomerFinder, replaceCustomerFinder } from "../commerce/customer-finder.js";
import {nextEditionBrief,publishEditions} from "../commerce/edition-publication.js";
import { fulfilServiceOrders } from "../commerce/service-orders.js";
import { refreshDueCustomerCheckouts } from "../commerce/customer-checkout.js";
import { approvedServiceIds } from "../commerce/service-mandate.js";
import { rankServices, serviceSignals } from "../commerce/service-discovery.js";
import { allServices as services } from "../commerce/service-catalog.js";
import { createHmac,randomBytes } from "node:crypto";
import { publicOffer } from "../commerce/public-offer.js";
import { judgePortfolio } from "../commerce/commercial-judge.js";
import { readCommercialGrowthPlan } from "../commerce/commercial-growth-evidence.js";
import { growthSnapshot } from "../commerce/growth-service.js";
import { commercialChecks, commercialEnabled, commercialMandate, decideOperation, saveOperationReport } from "../commerce/commercial-mandate.js";
import { ownerProgress, recordOwnerReceipt } from "../commerce/owner-progress.js";
import { commercialLaunchClock, startCommercialClockIfReady } from "../commerce/commercial-launch-clock.js";
import { commercialReadiness, confirmCommercialReadiness } from "../commerce/commercial-readiness.js";
import { dispatchTeams, teamRoster } from "../commerce/team-dispatch.js";
import { runChiefCycle } from "../commerce/chief-cycle.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { mailStatus } from "../sales-mail.js";
import { prepareParallelDrafts, salesSearchStatus } from "../sales.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";

import { linkVentureTrial, markVentureAdmitted, proposeSuccessor, nextVenture, reconcileVentures, venturePage, ventureSummary } from "../commerce/ventures.js";
import { ventureEvidence } from "../commerce/venture-evidence.js";
import { dispatchVenture, ventureJobId, ventureJobPending } from "../commerce/venture-work.js";

import {channelSelectionFor} from "../commerce/channel-selection.js";
import { refreshOfferDecisions, offerDecisionPage } from "../commerce/offer-validation.js";
import { expandTrials } from "../commerce/parallel-trials.js";
import { parallelReviews } from "../commerce/parallel-reviews.js";
import { bindIntroductionSeller, recordIntroductionPermission, revokeIntroductionPermission, introductionReview } from "../commerce/scoped-introductions.js";
import { withSalesLock } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";

const sessionKey=randomBytes(32);
function confirmation(binding:string,revision:number){
  return createHmac("sha256",sessionKey).update(binding+"."+revision).digest("hex");
}
function mailbox(){
  const business=businessSalesStatus();
  return business.connected ? business.mailboxActive ? business.email : null : mailStatus().email;
}
function channels(){
  const business=businessSalesStatus();
  const search=salesSearchStatus();
  const issues:string[]=[];
  if(!(business.connected ? business.mailboxActive : mailStatus().connected)) issues.push("Connect an authorised sales inbox.");
  const digital=approvedServiceIds().length>0;
  if(search.demandTest?.serviceId && !digital) issues.push("Select services or start a new Sales test.");
  if(!digital && (!search.enabled || !search.configured)) issues.push("Enable discovery in Sales.");
  if(!search.demandTest || search.demandTest.blocker) issues.push("Approve an active demand test in Sales.");
  return issues;
}

export async function commercialTick(now=Date.now()){
  // Existing subscriptions need read-only reconciliation even when new work is paused.
  try{await refreshSubscriptions(1);}catch{console.warn("Subscription review unavailable.");}
  const mandate=commercialMandate();
  if(!mandate?.enabled || !commercialEnabled()) return;
  startCommercialClockIfReady(now);
  const {launch,revision}=mandate;
  try{
    const checkoutRefresh=await refreshDueCustomerCheckouts(1);
    if(!commercialEnabled() || commercialMandate()?.revision!==revision)return;
    const fulfilled=fulfilServiceOrders();
    reconcileCustomerRepeats();
    const progress=ownerProgress(launch,now);
    if(!progress.available) throw Error("Financial evidence unavailable");
    const clock=progress.clock;
    let decision:ReturnType<typeof runCommercialDecisions>=null;
    try{decision=runCommercialDecisions(now);}catch{console.warn("Commercial decision evidence unavailable.");}
    const growth=growthSnapshot();
    // Resolve safe retirements before filling vacancies. A committed Sales
    // admission can be recovered by id after a crash between the two stores.
    const inputs=ventureEvidence(now,growth);
    reconcileVentures(inputs,now,ventureJobPending,revision);
    const intake=expandTrials(now,revision);
    refreshOfferDecisions(now);
    const current=ventureEvidence(now,growth);
    const reviews=await parallelReviews(current);
    if(!commercialEnabled() || commercialMandate()?.revision!==revision) return;
    // No asynchronous gap between the final evidence read and decisions.
    // Never use stale worker output as authority to retire or spend.
    const reviewed=new Map(current.map((v,i)=>[v.key,{input:v,review:reviews[i]}]));
    const latest=growthSnapshot();
    const fresh=ventureEvidence(now,latest);
    for(const item of fresh){
      const result=reviewed.get(item.key);
      if(result && JSON.stringify(result.input)===JSON.stringify(item)){
        item.priority=result.review.priority;
        item.recommendation=result.review.recommendation;
      }
    }
    const ventures=reconcileVentures(fresh,now,ventureJobPending,revision);
    reconcileCustomerFinders(false);
    await runDiscoverySchedules(now);
    if(!commercialEnabled() || commercialMandate()?.revision!==revision) return;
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
    const chief=runChiefCycle(now,{growthPlan,decision:decision?{warnings:decision.warnings,pivot:decision.strongestPivot,ownerDecision:decision.ownerDecision,
      review:{focus:decision.focus,deadline:decision.deadline,netCents:decision.netCents,gapCents:decision.gapCents,
        backlog:decision.backlog,refundCents:decision.refundCents,reversedCents:decision.reversedCents,
        bank:decision.bank,unknowns:decision.unknowns,
        experiment:decision.experiments.find(e=>e.businessId===decision.strongestPivot?.businessId)??null}}:undefined,
      focus,editionBrief,digital:ids.length>0,...clock,judge:judge.reason,ventures,
      stage:hours>=72?"allocation review":hours>=48?"strategy review":hours>=24?"shortlist":"validation",
      missedGap:clock.milestones.filter(m=>m.gapAtDeadlineCents).at(-1)?.gapAtDeadlineCents??undefined,
      profitDue:progress.profitDeadline!==null && now>=progress.profitDeadline});
    if(!commercialEnabled() || commercialMandate()?.revision!==revision) return;
    try { refreshCommercialDeliveryLessons(now); } catch { /* Learning must not block commercial work. */ }
    const teams=await dispatchTeams(now);
    if(!commercialEnabled() || commercialMandate()?.revision!==revision) return;
    const next=nextVenture(now,ventureJobId,revision) ??
      (latest.reconciled && !latest.customerCorrections && !latest.dueFollowUps
        ? proposeSuccessor(now,ventureJobId,revision) : undefined);
    if(next)linkVentureTrial(next);
    const assignment=next && dispatchVenture(next,now);
    if(assignment?.jobId)markVentureAdmitted(assignment.jobId);
    saveOperationReport(revision,now,{chief,teams,judge,growthPlan,ventures,assignment,parallel,fulfilled,checkoutRefresh,focus});
  }catch{
    saveOperationReport(revision,now,{error:"Review unavailable. Check Jobs and Finance."});
  }
}

function offerReviewPage(offset=0,experimentId?:number){
  const page=offerDecisionPage(offset,experimentId);
  return {...page,items:page.items.map(d=>({...d,channelSelection:channelSelectionFor(d.experimentId)}))};
}

function status(clockOnly:boolean){
  const mandate=commercialMandate();
  if(clockOnly && !mandate) return {launch:null};
  const now=Date.now();
  const launch=mandate?.launch??null;
  const progress=ownerProgress(launch,now);
  const enabled=mandate?.enabled===1;
  const running=enabled && commercialEnabled();
  const basic={launch,now,enabled,running,progress,commercialClock:commercialLaunchClock(now)};
  if(clockOnly) return basic;
  // An unavailable connector or ledger must never hide the stop control.
  const revision=mandate?.revision??0;
  try {
    const {limits,blockers,binding}=commercialChecks();
    if(!progress.available) blockers.push("Check the financial records.");
    const changed=enabled && !blockers.length && binding!==mandate.binding;
    const readiness=commercialReadiness(now);
    return {...basic,readiness:{ready:readiness.ready,items:readiness.items.map(({binding:scopeBinding,...item})=>({
      ...item,confirmation:scopeBinding?confirmation(scopeBinding,0):null
    }))},changed,confirmation:confirmation(binding,revision),revision,limits,blockers,channels:channels(),
      ventures:launch?ventureSummary():undefined,offerDecisions:offerReviewPage(),teams:teamRoster(),lastCheck:mandate?.lastCheck,report:mandate?.report?JSON.parse(mandate.report):null};
  } catch {
    return {...basic,revision,teams:[],channels:[],blockers:["Check sales connections, funded assignments and Finance."]};
  }
}

export const commercialRoute:RouteHandler=async({request,response,pathname,searchParams})=>{
  const seller=pathname==="/api/commercial-operation/business-seller";
  if(seller){
    if(!localReadOrMutation(request) || !["GET","POST"].includes(request.method??""))
      return sendJson(response,403,{error:"Local Owner access required."});
    try{
      const input=request.method==="POST" ? await readJsonBody(request,2048) as Record<string,unknown> : null;
      const id=input?.businessId??searchParams.get("businessId");
      if(typeof id!=="string")throw Error("Choose a Business.");
      const view=businessSellerSummary(id);
      if(!view)throw Error("No branded Business record.");
      const business=businessSalesStatus(), gmail=mailStatus();
      const accounts=[...(business.mailboxActive && business.email?[business.email]:[]),...(gmail.connected && gmail.email?[gmail.email]:[])];
      if(input){
        if(input.action==="support"){
          recordBusinessSupport(view.seller.copyId,String(input.reference),String(input.kind),String(input.evidence),String(input.requestId),input.confirmed===true);
          return sendJson(response,200,businessSellerSummary(id));
        }
        if(input.confirmed!==true || typeof input.account!=="string" || !accounts.includes(input.account))throw Error("Confirm a connected inbox.");
        configureBusinessInbox(view.seller.copyId,input.account,true);
        return sendJson(response,200,businessSellerSummary(id));
      }
      return sendJson(response,200,{...view,accounts:[...new Set(accounts)]});
    }catch(error){return sendJson(response,400,{error:error instanceof Error?error.message:"Business unavailable."});}
  }
  const decisions=pathname==="/api/commercial-operation/decisions";
  const offers=pathname==="/api/commercial-operation/offer-decisions";
  const clock=pathname==="/api/commercial-operation/clock";
  const ventures=pathname==="/api/commercial-operation/ventures";
  const finders=pathname==="/api/commercial-operation/finders";
  if(!decisions && !offers && !ventures && !finders && !clock && pathname!=="/api/commercial-operation") return false;
  if(!localReadOrMutation(request) || (request.method!=="GET" && (decisions||offers||ventures||finders||clock||request.method!=="POST")))
    return sendJson(response,403,{error:"Local Owner access required."});
  try{
    if(decisions)return sendJson(response,200,readCommercialDecisions());
    if(offers){
      const offset=Number(searchParams.get("offset")??0);
      const id=searchParams.get("experimentId");
      return sendJson(response,200,offerReviewPage(offset,id===null?undefined:Number(id)));
    }
    if(finders){
      const businessId=searchParams.get("businessId");
      if(businessId){
        const finder=finderAssignment(businessId);
        if(!finder) throw Error("Unknown Finder");
        const offset=Number(searchParams.get("offset")??0);
        return sendJson(response,200,{finder,acquisition:managerAcquisition(businessId,finder.managerId),schedule:discoveryScheduleStatus(businessId,finder.managerId),recordedRequests:recordedRequestChoices(businessId),publicRequests:{services:approvedServiceIds(),records:recentPublicRequests(businessId)},directory:{records:recentDirectoryRows(businessId)},tenders:{records:recentTenderRows(businessId)},signals:{records:recentSignalRows(businessId)},marketplace:{services:approvedServiceIds(),records:marketplaceRows(businessId,0,20,true)},referrals:referralPanelData(businessId),prospects:managerProspects(businessId,finder.managerId,offset),history:managerProspectHistory(businessId,finder.managerId,offset),introductions:introductionReview(businessId,offset),deliveryLessons:commercialDeliveryLessons(businessId,finder.managerId)});
      }
      const offset=Number(searchParams.get("offset")??0);
      return sendJson(response,200,{...finderStatus(offset),acquisition:portfolioAcquisition()});
    }
    if(ventures){
      const offset=Number(searchParams.get("offset")??0);
      const view=searchParams.get("view")??"active";
      if(!Number.isSafeInteger(offset)||offset<0||!["active","retired"].includes(view))
        return sendJson(response,400,{error:"Invalid business page."});
      return sendJson(response,200,venturePage(view,offset));
    }
    if(request.method==="POST"){
      const body=await readJsonBody(request,98304) as Record<string,unknown>;
      if(body.action==="readiness-confirm"){
        const item=commercialReadiness().items.find(i=>i.id===body.id);
        if(!item || body.confirmation!==confirmation(item.binding,0))throw Error("Readiness changed");
        confirmCommercialReadiness(item.id,body.source as string,body.confirmed===true,Date.now(),item.binding);
        return sendJson(response,200,status(false));
      }
      if(body.action==="offer"){
        const email=mailbox();
        if(!commercialEnabled() || !email || channels().length)throw Error("Check inbox");
        const html=publicOffer(email);
        return sendJson(response,200,{html});
      }
      if(body.action==="finder-referral-authorize")return sendJson(response,200,authorizePartnerReferral(body));
      if(body.action==="finder-referral-import")return sendJson(response,200,importPartnerReferrals(body));
      if(body.action==="finder-referral-revoke"){
        if(typeof body.businessId!=="string" || typeof body.partnerId!=="string" || typeof body.purpose!=="string")
          throw Error("Select a partner permission.");
        return sendJson(response,200,revokePartnerReferral(body.businessId,body.partnerId,body.purpose,body.confirmed===true));
      }
      if(body.action==="finder-signal-import"){
        return sendJson(response,200,importSignalSnapshot(body));
      }
      if(body.action==="finder-tender-import"){
        return sendJson(response,200,importTenderSnapshot(body));
      }
      if(body.action==="finder-marketplace-import"){
        return sendJson(response,200,importMarketplaceSnapshot(body));
      }
      if(body.action==="finder-directory-import"){
        return sendJson(response,200,importDirectorySnapshot(body));
      }
      if(body.action==="delivery-lesson-review"){
        return sendJson(response,200,reviewCommercialDeliveryLesson(String(body.businessId),body.version as number,
          String(body.decision),body.confirmed===true));
      }
      if(["introduction-seller","introduction-permission","introduction-withdraw"].includes(String(body.action))){
        const result=await withSalesLock(fleetDirectory(),async()=>{
          if(body.action==="introduction-seller")return bindIntroductionSeller(body);
          if(body.action==="introduction-permission")return recordIntroductionPermission(body);
          return revokeIntroductionPermission(String(body.businessId),String(body.buyerId),body.confirmed===true);
        });
        if(!result)throw Error("Sales is busy. Try again after the current operation.");
        return sendJson(response,200,result);
      }
      if(body.action==="finder-public-request"){
        return sendJson(response,200,importPublicRequest(body));
      }else if(body.action==="finder-source-bind" || body.action==="finder-source-unbind"){
        if(typeof body.businessId!=="string" || body.confirmed!==true)throw Error("Confirm the source binding.");
        if(body.action==="finder-source-bind")bindRecordedRequests(body.businessId,body.trialId as number,true);
        else unbindRecordedRequests(body.businessId,true);
      }else if(body.action==="finder-pause" || body.action==="finder-replace"){
        if(body.confirmed!==true || typeof body.businessId!=="string") throw Error("Confirm Finder action");
        if(body.action==="finder-pause") pauseCustomerFinder(body.businessId,body.paused as boolean);
        else replaceCustomerFinder(body.businessId);
      }else if(body.action==="start" || body.action==="stop"){
        const start=body.action==="start";
        if(start && (body.confirmation!==confirmation(commercialChecks().binding,commercialMandate()?.revision??0) || !commercialReadiness().ready || channels().length || !ownerProgress(commercialMandate()?.launch??null,Date.now()).available))
          throw Error("Incomplete setup");
        decideOperation(start,body.revision as number,body.confirmed===true);
      }else if(body.action==="receipt"){
        const launch=commercialMandate()?.launch;
        if(!launch) throw Error("No launch");
        recordOwnerReceipt(launch,{reference:body.reference as string,statementId:body.statementId as string,
          cents:body.cents as number,confirmed:body.confirmed===true});
      }else throw Error("Unknown action");
    }
    sendJson(response,200,status(clock));
  }catch{
    sendJson(response,request.method==="POST"?409:503,{error:"Check the current setup, approvals and evidence. Refresh before retrying."});
  }
};
