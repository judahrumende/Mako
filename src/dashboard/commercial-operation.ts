import {createBusinessPartition,readBusinessPartition,retryBusinessPartitionUnit} from "../commerce/business-partitions.js";
import {demandPage} from "../commerce/demand-businesses.js";
import {discoveryPerformance} from "../commerce/discovery-monitor.js";
import {organisationPage} from "../commerce/organisation-discovery.js";
import {channels,mailbox} from "../commerce/commercial-channels.js";
export {commercialTick} from "../commerce/commercial-cycle.js";
import {commercialDeliveryLessons,reviewCommercialDeliveryLesson} from "../commerce/commercial-delivery-learning.js";
import { authorizePartnerReferral, importPartnerReferrals, revokePartnerReferral, referralPanelData } from "../commerce/discovery-source-referrals.js";
import { importSignalSnapshot, recentSignalRows } from "../commerce/discovery-source-signals.js";
import { importTenderSnapshot, recentTenderRows } from "../commerce/discovery-source-tenders.js";
import { readCommercialDecisions } from "../commerce/commercial-decisions.js";
import { managerAcquisition, portfolioAcquisition } from "../commerce/acquisition-measures.js";
import { importMarketplaceSnapshot, marketplaceRows } from "../commerce/discovery-source-marketplace.js";
import { importDirectorySnapshot, recentDirectoryRows } from "../commerce/discovery-source-directory.js";
import { importPublicRequest, recentPublicRequests } from "../commerce/public-request-records.js";
import { bindRecordedRequests, unbindRecordedRequests, recordedRequestChoices } from "../commerce/discovery-recorded-requests.js";
import { discoveryScheduleStatus } from "../commerce/discovery-scheduler.js";
import { businessSellerSummary, configureBusinessInbox, recordBusinessSupport } from "../commerce/business-sellers.js";
import { reconcileCustomerFinders, finderStatus, finderAssignment, managerProspects, managerProspectHistory, managerBuyingRequestHistory, pauseCustomerFinder, replaceCustomerFinder } from "../commerce/customer-finder.js";
import { approvedServiceIds } from "../commerce/service-mandate.js";
import { rankServices,serviceSignals } from "../commerce/service-discovery.js";
import { createHmac,randomBytes } from "node:crypto";
import { publicOffer } from "../commerce/public-offer.js";
import { commercialChecks, commercialEnabled, commercialMandate, decideOperation } from "../commerce/commercial-mandate.js";
import { ownerProgress, recordOwnerReceipt } from "../commerce/owner-progress.js";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { commercialReadiness, confirmCommercialReadiness } from "../commerce/commercial-readiness.js";
import { teamRoster } from "../commerce/team-dispatch.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { mailStatus } from "../sales-mail.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";

import { venturePage, ventureSummary } from "../commerce/ventures.js";

import {channelSelectionFor} from "../commerce/channel-selection.js";
import { offerDecisionFor, offerDecisionPage } from "../commerce/offer-validation.js";
import { bindIntroductionSeller, recordIntroductionPermission, revokeIntroductionPermission, introductionReview } from "../commerce/scoped-introductions.js";
import { withSalesLock } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";

const sessionKey=randomBytes(32);
function confirmation(binding:string,revision:number){
  return createHmac("sha256",sessionKey).update(binding+"."+revision).digest("hex");
}
function offerReviewPage(offset=0,experimentId?:number){
  const page=offerDecisionPage(offset,experimentId);
  return {...page,items:page.items.map(d=>({...d,channelSelection:channelSelectionFor(d.experimentId)}))};
}
function offerComparison(now=Date.now()){
  const {items}=offerDecisionPage();
  const ids=approvedServiceIds();
  const ranks=new Map(rankServices(ids,serviceSignals(ids,now)).map(r=>[r.serviceId,r]));
  const candidates=items.map(d=>{
    const current=offerDecisionFor(d.experimentId,now);
    return {
      experimentId:d.experimentId,checkedAt:d.checkedAt,decision:current?.decision??null,savedDecision:d.decision,
      decisionStatus:current?"current":"requires-refresh",reason:d.reason,nextStep:d.nextStep,
      buyer:d.buyer,problem:d.problem,source:d.source,observedAt:d.observedAt,
      recency:d.observedAt===null?"No dated buyer evidence":d.observedAt>now?"Invalid future observation":now-d.observedAt<30*86400000?"Current dated observation":"Stale dated observation",
      substitute:d.reviewEvidence?.workaround??"Unrecorded",
      scope:d.serviceId?d.serviceScope:"Supplier price-list comparison; quantities and margin outcome require validation.",
      existingScore:d.serviceId?ranks.get(d.serviceId)?.score??null:null,
      existingScoreReason:d.serviceId?ranks.get(d.serviceId)?.reason??"No existing score.":"No matching service score.",
      responseRoute:d.contact==="Unconfirmed"?null:d.contact,
      recipientPermission:"Unverified; no exact current recipient-permission evidence is linked.",
      price:d.price,cost:d.expectedCosts,settlement:d.paymentPath,deliveryCapacity:d.availableSlots,
      sample:d.sample,
    };
  });
  const preference=(d:typeof candidates[number])=>d.decision==="test"?0:d.decision==="defer"?1:2;
  const freshness=(d:typeof candidates[number])=>d.observedAt!==null&&d.observedAt<=now&&now-d.observedAt<30*86400000?0:1;
  const score=(d:typeof candidates[number])=>d.existingScore??Number.NEGATIVE_INFINITY;
  const ranked=[...candidates].sort((a,b)=>freshness(a)-freshness(b)||score(b)-score(a)||preference(a)-preference(b)||
    (b.observedAt??0)-(a.observedAt??0)||a.experimentId-b.experimentId);
  const validated=ranked.filter(d=>d.decisionStatus==="current"&&d.decision==="test"&&freshness(d)===0);
  return {checkedAt:now,authority:"private-research-only" as const,liveSelection:"unproven" as const,
    primary:validated[0]??null,fallback:validated[1]??null,candidates};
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
      ventures:launch?ventureSummary():undefined,offerDecisions:offerReviewPage(),offerComparison:offerComparison(now),teams:teamRoster(),lastCheck:mandate?.lastCheck,report:mandate?.report?JSON.parse(mandate.report):null};
  } catch {
    return {...basic,revision,teams:[],channels:[],blockers:["Check sales connections, funded assignments and Finance."]};
  }
}

export const commercialRoute:RouteHandler=async({request,response,pathname,searchParams})=>{
  if(pathname==="/api/commercial-operation/partitions"){
    if(!localReadOrMutation(request)||!["GET","POST"].includes(request.method??""))
      return sendJson(response,403,{error:"Local Owner access required."});
    try{
      if(request.method==="GET"){
        const actor=searchParams.get("managerId"),reference=searchParams.get("reference");
        if(!actor||!reference)throw Error("Choose a Manager and order.");
        return sendJson(response,200,readBusinessPartition(actor,reference));
      }
      const body=await readJsonBody(request,32768) as Record<string,unknown>;
      if(body.confirmed!==true||typeof body.managerId!=="string"||typeof body.reference!=="string")
        throw Error("Confirm the Manager and order.");
      if(body.action==="retry"){
        if(typeof body.unitId!=="string")throw Error("Choose a unit.");
        retryBusinessPartitionUnit(body.managerId,body.reference,body.unitId,Date.now());
      }else if(body.action==="plan"){
        createBusinessPartition(body.managerId,body as unknown as Parameters<typeof createBusinessPartition>[1],Date.now());
      }else throw Error("Choose a partition action.");
      return sendJson(response,200,readBusinessPartition(body.managerId,body.reference));
    }catch(error){return sendJson(response,400,{error:error instanceof Error?error.message:"Partition unavailable."});}
  }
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
      return sendJson(response,200,{...offerReviewPage(offset,id===null?undefined:Number(id)),comparison:offerComparison()});
    }
    if(finders){
      const businessId=searchParams.get("businessId");
      if(businessId){
        const finder=finderAssignment(businessId);
        if(!finder) throw Error("Unknown Finder");
        const offset=Number(searchParams.get("offset")??0);
        if(searchParams.get("view")==="performance"){
          if(finder.status!=="active")return sendJson(response,403,{error:"An active Finder is required."});
          return sendJson(response,200,discoveryPerformance(businessId));
        }
        const changes=searchParams.get("view")==="organisation-changes";
        if(changes||searchParams.get("view")==="organisations"){
          if(finder.status!=="active")return sendJson(response,403,{error:"An active Finder is required."});
          return sendJson(response,200,organisationPage(businessId,offset,searchParams.get("q")??"",searchParams.get("country")??"",Date.now(),changes));
        }
        return sendJson(response,200,{finder,acquisition:managerAcquisition(businessId,finder.managerId),schedule:discoveryScheduleStatus(businessId,finder.managerId),recordedRequests:recordedRequestChoices(businessId),publicRequests:{services:approvedServiceIds(),records:recentPublicRequests(businessId)},directory:{records:recentDirectoryRows(businessId)},tenders:{records:recentTenderRows(businessId)},signals:{records:recentSignalRows(businessId)},marketplace:{services:approvedServiceIds(),records:marketplaceRows(businessId,0,20,true)},referrals:referralPanelData(businessId),prospects:managerProspects(businessId,finder.managerId,offset),history:managerProspectHistory(businessId,finder.managerId,offset),buyingRequestHistory:managerBuyingRequestHistory(businessId,finder.managerId,undefined,offset),introductions:introductionReview(businessId,offset),deliveryLessons:commercialDeliveryLessons(businessId,finder.managerId)});
      }
      const offset=Number(searchParams.get("offset")??0);
      return sendJson(response,200,{...finderStatus(offset),acquisition:portfolioAcquisition()});
    }
    if(ventures){
      const offset=Number(searchParams.get("offset")??0);
      const view=searchParams.get("view")??"active";
      if(view==="demand"&&Number.isSafeInteger(offset)&&offset>=0)return sendJson(response,200,demandPage(offset));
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
