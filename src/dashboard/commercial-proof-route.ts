import {offerReviewContext,offerReviewObservations,recordOfferReviewEvidence} from "../commerce/offer-validation.js";
import type {OfferReviewEvidence} from "../commerce/offer-review-evidence.js";
import {readCommercialFunnel,managerCommercialFunnel} from "../commerce/commercial-funnel.js";
import {readCommercialFeasibility,recordPlanningEvidence,type PlanningEvidence} from "../commerce/commercial-feasibility.js";
import {finderAssignment} from "../commerce/customer-finder.js";
import {localReadOrMutation,readJsonBody,sendJson,type RouteHandler} from "./dashboard-http.js";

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
      return sendJson(response,200,readCommercialFeasibility());
    }
    if(pathname.endsWith("/funnel")){
      const business=searchParams.get("businessId");
      if(business!==null){
        const finder=finderAssignment(business);
        if(!finder)throw Error("Choose an existing Business.");
        return sendJson(response,200,{availability:"available",cohorts:managerCommercialFunnel(business,finder.managerId)});
      }
      return sendJson(response,200,readCommercialFunnel());
    }
    return sendJson(response,200,readCommercialFeasibility());
  }catch{
    return sendJson(response,400,{error:"Proof unavailable or invalid. Check the current observation and sourced values before retrying."});
  }
};
