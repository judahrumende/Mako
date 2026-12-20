import {offerReviewContext,offerReviewObservations,recordOfferReviewEvidence} from "../commerce/offer-validation.js";
import type {OfferReviewEvidence} from "../commerce/offer-review-evidence.js";
import {readCommercialFunnelPage,readScopedCommercialFunnel} from "../commerce/commercial-funnel.js";
import {readCommercialFeasibilityPage,readCommercialFeasibilityDetail,recordPlanningEvidence,type PlanningEvidence} from "../commerce/commercial-feasibility.js";
import {finderAssignment} from "../commerce/customer-finder.js";
import {localReadOrMutation,readJsonBody,sendJson,type RouteHandler} from "./dashboard-http.js";

const pageSize=20;
function pageOffset(params:URLSearchParams){
  const offset=Number(params.get("offset")??0);
  if(!Number.isSafeInteger(offset) || offset<0 || offset>1_000_000)throw Error("Invalid offset.");
  return offset;
}
function scope(params:URLSearchParams){
  const businessId=params.get("businessId"),source=params.get("source");
  const trial=params.get("trialId");
  const trialId=trial===null || trial===""?null:Number(trial);
  if(!businessId || trialId!==null && (!Number.isSafeInteger(trialId) || trialId<0))throw Error("Invalid cohort.");
  return {businessId,trialId,source};
}

export const commercialProofRoute:RouteHandler=async({request,response,pathname,searchParams})=>{
  if(!["/api/commercial-proof/offer","/api/commercial-proof/funnel","/api/commercial-proof/feasibility"].includes(pathname))return false;
  if(!localReadOrMutation(request) || (request.method!=="GET" && !(request.method==="POST" && (pathname.endsWith("/offer") || pathname.endsWith("/feasibility")))))
    return sendJson(response,403,{error:"Local Owner access required."});
  try{
    if(pathname.endsWith("/offer")){
      if(request.method==="POST"){
        const body=await readJsonBody(request,16384) as {experimentId:number;evidence:OfferReviewEvidence;confirmed:boolean};
        if(!body || body.confirmed!==true || !body.evidence)throw Error("Confirm the sourced evidence.");
        recordOfferReviewEvidence(body.experimentId,body.evidence);
        return sendJson(response,200,offerReviewContext(body.experimentId));
      }
      if(!searchParams.has("experimentId"))return sendJson(response,200,offerReviewObservations(Number(searchParams.get("offset")??0)));
      return sendJson(response,200,offerReviewContext(Number(searchParams.get("experimentId"))));
    }
    if(pathname.endsWith("/feasibility") && request.method==="POST"){
      const body=await readJsonBody(request,16384) as {scope:Parameters<typeof recordPlanningEvidence>[0];evidence:PlanningEvidence;confirmed:boolean};
      if(!body || body.confirmed!==true)throw Error("Confirm the sourced evidence.");
      recordPlanningEvidence(body.scope,body.evidence);
      return sendJson(response,200,{saved:true});
    }
    if(searchParams.get("detail")==="1"){
      const selected=scope(searchParams);
      if(pathname.endsWith("/funnel")){
        const result=readScopedCommercialFunnel(selected);
        return sendJson(response,200,{availability:result.availability,cohort:result.cohorts[0]??null});
      }
      const rawDeadline=searchParams.get("deadline");
      const deadline=rawDeadline===null?null:Number(rawDeadline);
      if(deadline!==null && (!Number.isSafeInteger(deadline) || deadline<=0))throw Error("Invalid planning scope.");
      const cohort=readCommercialFeasibilityDetail({...selected,deadline});
      return sendJson(response,200,{availability:"available",cohort});
    }
    if(pathname.endsWith("/funnel")){
      const business=searchParams.get("businessId"),offset=pageOffset(searchParams);
      const finder=business===null?undefined:finderAssignment(business);
      if(business!==null && !finder)throw Error("Choose an existing Business.");
      const result=readCommercialFunnelPage(offset,pageSize,Date.now(),
        finder?{businessId:finder.businessId,managerId:finder.managerId}:undefined);
      return sendJson(response,200,{availability:result.availability,offset,total:result.total,
        cohorts:result.cohorts.map(({businessId,trialId,source,evidenceStrength,bottleneck})=>(
          {businessId,trialId,source,evidenceStrength,bottleneck:bottleneck.stage}))});
    }
    const offset=pageOffset(searchParams);
    const result=readCommercialFeasibilityPage(offset,pageSize);
    const {cohorts,...context}=result;
    return sendJson(response,200,{...context,offset,cohorts:cohorts.map(({businessId,trialId,source,planningScope,scenario})=>({
      businessId,trialId,source,planningScope,scenario:{ceilingCents:scenario.ceilingCents,
        gapCents:scenario.gapCents,shortfallCents:scenario.shortfallCents,limitingFactor:scenario.limitingFactor}
    }))});
  }catch{
    return sendJson(response,400,{error:"Proof unavailable or invalid. Check the current observation and sourced values before retrying."});
  }
};
