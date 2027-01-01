import {createHash} from "node:crypto";

export type CorrectiveVariable="message"|"next step";
export type CorrectiveStatus="selected"|"held"|"failed"|"inconclusive";
export const correctiveControlCopyVersion="proposal-default-v1";
// Canonical structural template for the unchanged proposal copy. Dynamic
// business, buyer and offer values fill these slots; changing the body layout
// or its fixed copy requires a new version and template hash.
export const correctiveControlCopyTemplateHash=createHash("sha256").update(JSON.stringify([
  "proposal-default-v1",
  "{brand?}{serviceName} · {currency} ${price}",
  "Proposal {revision} · Seller: {sellerName} · ABN {sellerAbn} · {sellerContact}",
  "Scope: {scope}","Inputs: {inputs}","{editionOrAuthorizedInputInstruction}","Exclusions: {exclusions}",
  "{optionalMilestones}","{deliveryTerms}",
  "Acceptance requires the exact first line below. The delivered file must meet the scope and input specification.",
  "{acceptance}","Valid until {expiresAt} (UTC). Reply stop to opt out.",
])).digest("hex");
export const correctiveEvidenceGraceMs=7*24*60*60_000;
export type CorrectiveExperiment={
  id:string;businessId:string;trialId:number;source:string;variable:CorrectiveVariable|null;
  market:string;channel:string;offerVersion:string;costCapMills:number;costCapCents:number;timeLimitMinutes:number;
  usdRateCents:number|null;fxEvidence:string|null;
  attributableCostCents:number;costCurrency:"AUD";
  originalValue:"default proposal copy";changedValue:string|null;prediction:string;targetExposures:number;
  controlCopyTemplateHash:string;
  startedAt:number;endsAt:number;feedbackEndsAt:number;evidenceRecoveryEndsAt:number;feedbackWindowMs:number;
  baselineStartedAt:number;baselineEndsAt:number;
  baselineWindowVerified:boolean;baselineExposure:number;baselineResponse:number;
  actualCostCents:number|null;actualEffortMinutes:number|null;costEvidenceComplete:boolean;effortEvidenceComplete:boolean;
  baselineBuyerIds:string[];status:CorrectiveStatus;actualVariableChanged:boolean|null;actualExposures:number;result:string;
};
export type CorrectiveInput={businessId:string;trialId:number|null;source:string|null;variable:string;
  market:string|null;channel:string|null;offerVersion:string|null;costCapMills:number|null;timeLimitMinutes:number|null;
  attributableCostCents:number|null;actualCostCents:number|null;costCapCents:number|null;baselineExposure:number;baselineResponse:number;baselineBuyerIds:string[];
  baselineStartedAt:number;baselineEndsAt:number;baselineWindowVerified:boolean;actualEffortMinutes:number|null;
  at:number;feedbackWindowMs:number;usdRateCents?:number|null;fxEvidence?:string|null};
export type CorrectiveObservation={buyerId:string;at:number;variable:string;value:string;sent:boolean;
  response:boolean;acceptedQuote:boolean};
export type SharedCorrectiveExperiment=Omit<CorrectiveExperiment,"baselineBuyerIds">;

export function shareCorrectiveExperiment(experiment:CorrectiveExperiment):SharedCorrectiveExperiment{
  const {baselineBuyerIds:_,...shared}=experiment;
  return {...shared,feedbackEndsAt:Number.isSafeInteger(experiment.feedbackEndsAt)
    ?experiment.feedbackEndsAt:experiment.endsAt+experiment.feedbackWindowMs,
    evidenceRecoveryEndsAt:Number.isSafeInteger(experiment.evidenceRecoveryEndsAt)
    ?experiment.evidenceRecoveryEndsAt:experiment.endsAt+experiment.feedbackWindowMs*2+correctiveEvidenceGraceMs,
    usdRateCents:experiment.usdRateCents??null,fxEvidence:experiment.fxEvidence??null,
    costEvidenceComplete:experiment.costEvidenceComplete===true,effortEvidenceComplete:experiment.effortEvidenceComplete===true};
}

const values:Record<CorrectiveVariable,string>={
  message:"Here is the scope and price for your requested work.",
  "next step":"To proceed, reply with the exact first line below. The delivered file must meet the scope and input specification.",
};

export function selectCorrectiveExperiment(input:CorrectiveInput):CorrectiveExperiment{
  const supported=input.variable==="message"||input.variable==="next step";
  const complete=!!input.businessId && Number.isSafeInteger(input.trialId) && input.trialId!>0 &&
    !!input.source && Number.isSafeInteger(input.baselineExposure) && input.baselineExposure>=10 &&
    !!input.market && !!input.channel && !!input.offerVersion && Number.isSafeInteger(input.costCapMills) && input.costCapMills!>=0 &&
    Number.isSafeInteger(input.timeLimitMinutes) && input.timeLimitMinutes!>0 &&
    Number.isSafeInteger(input.attributableCostCents) && input.attributableCostCents!>=0 &&
    Array.isArray(input.baselineBuyerIds) && input.baselineBuyerIds.length===input.baselineExposure &&
    new Set(input.baselineBuyerIds).size===input.baselineBuyerIds.length &&
    Number.isSafeInteger(input.baselineResponse) && input.baselineResponse>=0 &&
    Number.isSafeInteger(input.baselineStartedAt) && Number.isSafeInteger(input.baselineEndsAt) &&
    input.baselineEndsAt-input.baselineStartedAt===input.feedbackWindowMs &&
    input.baselineEndsAt+input.feedbackWindowMs<=input.at &&
    input.baselineWindowVerified===true && (input.actualEffortMinutes===null ||
      Number.isSafeInteger(input.actualEffortMinutes) && input.actualEffortMinutes>=0) &&
    (input.actualCostCents===null || Number.isSafeInteger(input.actualCostCents) && input.actualCostCents>=0) &&
    Number.isSafeInteger(input.costCapCents) && input.costCapCents!>=0 &&
    (input.usdRateCents===undefined || input.usdRateCents===null || Number.isSafeInteger(input.usdRateCents) && input.usdRateCents>0) &&
    (input.usdRateCents===undefined || input.usdRateCents===null || !!input.fxEvidence?.trim()) &&
    Number.isSafeInteger(input.at) && input.at>0 && Number.isSafeInteger(input.feedbackWindowMs) && input.feedbackWindowMs>0;
  const variable=supported?input.variable as CorrectiveVariable:null;
  const id=createHash("sha256").update(JSON.stringify([input.businessId,input.trialId,input.source,input.at,variable])).digest("hex").slice(0,24);
  const selected=supported&&complete;
  return {id,businessId:input.businessId,trialId:input.trialId??0,source:input.source??"",variable,
    market:input.market??"",channel:input.channel??"",offerVersion:input.offerVersion??"",costCapCents:input.costCapCents??0,
    costCapMills:input.costCapMills??0,timeLimitMinutes:input.timeLimitMinutes??0,
    usdRateCents:input.usdRateCents??null,fxEvidence:input.fxEvidence?.trim()??null,
    attributableCostCents:input.attributableCostCents??0,costCurrency:"AUD",
    originalValue:"default proposal copy",changedValue:variable?values[variable]:null,
    controlCopyTemplateHash:correctiveControlCopyTemplateHash,
    prediction:variable==="message"?"Increase buyer replies per unique sent proposal.":
      variable==="next step"?"Increase accepted proposals per unique sent proposal.":"No prediction is selected for an unsupported change.",
    targetExposures:Math.max(10,input.baselineExposure),startedAt:input.at,endsAt:input.at+input.feedbackWindowMs,
    feedbackEndsAt:input.at+input.feedbackWindowMs*2,
    evidenceRecoveryEndsAt:input.at+input.feedbackWindowMs*2+correctiveEvidenceGraceMs,
    feedbackWindowMs:input.feedbackWindowMs,baselineStartedAt:input.baselineStartedAt,baselineEndsAt:input.baselineEndsAt,
    baselineWindowVerified:input.baselineWindowVerified,baselineExposure:input.baselineExposure,baselineResponse:input.baselineResponse,
    actualCostCents:input.actualCostCents,actualEffortMinutes:input.actualEffortMinutes,
    costEvidenceComplete:false,effortEvidenceComplete:false,
    baselineBuyerIds:input.baselineBuyerIds,
    status:selected?"selected":supported?"inconclusive":"held",actualVariableChanged:null,actualExposures:0,
    result:selected?"Waiting for the exact changed copy to reach the frozen cohort.":
      supported?"Insufficient frozen cohort evidence to start the experiment.":"This corrective variable has no verified application path."};
}

export function assessCorrectiveExperiment(experiment:CorrectiveExperiment,now:number,
  observations:CorrectiveObservation[]):CorrectiveExperiment{
  if(experiment.status==="held")return experiment;
  const feedbackEndsAt=Number.isSafeInteger(experiment.feedbackEndsAt)
    ?experiment.feedbackEndsAt:experiment.endsAt+experiment.feedbackWindowMs;
  const relevant=observations.filter(o=>o.sent&&o.at>=experiment.startedAt&&o.at<=experiment.endsAt);
  const wrong=relevant.some(o=>o.variable!==experiment.variable || o.value!==experiment.changedValue);
  const exact=relevant.filter(o=>o.variable===experiment.variable&&o.value===experiment.changedValue&&
    experiment.baselineBuyerIds.includes(o.buyerId));
  const unique=new Map(exact.map(o=>[o.buyerId,o]));
  const actualExposures=unique.size;
  const actualVariableChanged=relevant.length>0&&!wrong&&actualExposures>0;
  if(wrong)return {...experiment,status:"failed",actualVariableChanged:false,actualExposures,
    result:"A sent proposal did not match the frozen one-variable change."};
  if(now<feedbackEndsAt)return {...experiment,feedbackEndsAt,actualVariableChanged:actualExposures>0,actualExposures,
    result:actualExposures>=experiment.targetExposures?"Target reached; waiting for the equal feedback window to close.":"Waiting for the frozen exposure target and feedback window."};
  if(!experiment.baselineWindowVerified || experiment.actualCostCents===null || experiment.actualEffortMinutes===null)
    return {...experiment,status:"inconclusive",actualVariableChanged:actualExposures>0,actualExposures,
      result:"The equal-duration baseline or attributable cost and effort records are incomplete; no outcome is inferred."};
  if(experiment.actualCostCents>experiment.costCapCents || experiment.actualEffortMinutes>experiment.timeLimitMinutes)
    return {...experiment,status:"failed",actualVariableChanged:actualExposures>0,actualExposures,
      result:experiment.actualCostCents>experiment.costCapCents
        ?"Verified attributable cost exceeded the frozen corrective cost cap."
        :"Verified attributable effort exceeded the frozen corrective time limit."};
  if(actualExposures<experiment.targetExposures)return {...experiment,status:"inconclusive",actualVariableChanged:actualExposures>0,
    actualExposures,result:"Feedback window closed below the frozen unique-exposure target; no rejection is inferred."};
  const responses=[...unique.values()].filter(o=>experiment.variable==="next step"?o.acceptedQuote:o.response).length;
  if(responses*experiment.baselineExposure<=experiment.baselineResponse*actualExposures)
    return {...experiment,status:"failed",actualVariableChanged:true,actualExposures,
      result:"The predicted response rate did not improve over the frozen baseline."};
  return {...experiment,status:"selected",actualVariableChanged:true,actualExposures,
    result:"The exact one-variable change was sent and the predicted response rate improved."};
}

export function correctiveReviewRemainsCurrent(experiment:CorrectiveExperiment,now:number,latest:CorrectiveExperiment):boolean{
  const feedbackEndsAt=Number.isSafeInteger(experiment.feedbackEndsAt)
    ?experiment.feedbackEndsAt:experiment.endsAt+experiment.feedbackWindowMs;
  const evidenceRecoveryEndsAt=Number.isSafeInteger(experiment.evidenceRecoveryEndsAt)
    ?experiment.evidenceRecoveryEndsAt:feedbackEndsAt+correctiveEvidenceGraceMs;
  if(now<feedbackEndsAt)return latest.status==="selected" ||
    latest.status==="inconclusive" && !experiment.baselineWindowVerified;
  return now<evidenceRecoveryEndsAt && latest.status==="inconclusive" && (!experiment.baselineWindowVerified ||
    !latest.costEvidenceComplete || !latest.effortEvidenceComplete);
}
