import {expect,it} from "vitest";
import {selectCorrectiveExperiment,assessCorrectiveExperiment,correctiveReviewRemainsCurrent,
  correctiveControlCopyTemplateHash}
  from "../commerce/commercial-corrective-experiment.js";

it("freezes a linked single-copy change, prediction, exposure target and equal feedback window",()=>{
  const experiment=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
    market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
    baselineExposure:12,baselineResponse:2,baselineBuyerIds:Array.from({length:12},(_,i)=>"baseline-"+i),
    actualCostCents:100,costCapCents:150,baselineStartedAt:1000,baselineEndsAt:1000+48*60*60_000,
    baselineWindowVerified:true,actualEffortMinutes:30,at:1000+96*60*60_000,feedbackWindowMs:48*60*60_000});
  expect(experiment).toMatchObject({businessId:"b1",trialId:41,source:"requests",variable:"message",
    changedValue:"Here is the scope and price for your requested work.",prediction:expect.any(String),
    targetExposures:12,startedAt:1000+96*60*60_000,endsAt:1000+144*60*60_000,
    feedbackEndsAt:1000+192*60*60_000,evidenceRecoveryEndsAt:1000+192*60*60_000+7*24*60*60_000,
    status:"selected",controlCopyTemplateHash:correctiveControlCopyTemplateHash});
  expect(experiment.id).toEqual(expect.any(String));
});

it("verifies actual changed copy and classifies completed versus underexposed cohorts",()=>{
  const base=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
    market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
    baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
    actualCostCents:100,costCapCents:150,baselineStartedAt:800,baselineEndsAt:900,baselineWindowVerified:true,actualEffortMinutes:30,at:1000,feedbackWindowMs:100});
  const early=assessCorrectiveExperiment(base,1199,[{buyerId:"buyer-1",at:1100,variable:"message",
    value:base.changedValue,sent:true,response:true,acceptedQuote:false}]);
  expect(early).toMatchObject({status:"selected",result:expect.stringContaining("feedback window")});
  const low=assessCorrectiveExperiment(base,1200,[{buyerId:"buyer-1",at:1100,variable:"message",
    value:base.changedValue,sent:true,response:false,acceptedQuote:false}]);
  expect(low).toMatchObject({status:"inconclusive",actualVariableChanged:true,actualExposures:1});
  const mismatch=assessCorrectiveExperiment(base,1050,[{buyerId:"buyer-2",at:1001,variable:"next step",
    value:"different copy",sent:true,response:false,acceptedQuote:false}]);
  expect(mismatch).toMatchObject({status:"failed",actualVariableChanged:false});
  const enough=assessCorrectiveExperiment(base,1200,Array.from({length:10},(_,i)=>({buyerId:"buyer-"+i,
    at:1001+i,variable:"message",value:base.changedValue,sent:true,response:i<3,acceptedQuote:false})));
  expect(enough).toMatchObject({status:"selected",actualVariableChanged:true,actualExposures:10});
});

it("measures a next-step change by accepted quotes instead of any reply",()=>{
  const base=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"next step",
    market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
    baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
    actualCostCents:100,costCapCents:150,baselineStartedAt:800,baselineEndsAt:900,baselineWindowVerified:true,actualEffortMinutes:30,at:1000,feedbackWindowMs:100});
  const repliesOnly=assessCorrectiveExperiment(base,1200,Array.from({length:10},(_,i)=>({buyerId:"buyer-"+i,
    at:1001+i,variable:"next step",value:base.changedValue!,sent:true,response:true,acceptedQuote:false})));
  expect(repliesOnly.status).toBe("failed");
  const accepted=assessCorrectiveExperiment(base,1200,Array.from({length:10},(_,i)=>({buyerId:"buyer-"+i,
    at:1001+i,variable:"next step",value:base.changedValue!,sent:true,response:false,acceptedQuote:i<2})));
  expect(accepted.status).toBe("selected");
});

it("fails a positive outcome when verified actual cost exceeds the frozen cap",()=>{
  const base=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
    market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
    baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
    actualCostCents:151,costCapCents:150,baselineStartedAt:800,baselineEndsAt:900,baselineWindowVerified:true,actualEffortMinutes:30,
    at:1000,feedbackWindowMs:100});
  const observations=Array.from({length:10},(_,i)=>({buyerId:"buyer-"+i,at:1001+i,variable:"message",
    value:base.changedValue!,sent:true,response:true,acceptedQuote:false}));
  expect(assessCorrectiveExperiment(base,1200,observations)).toMatchObject({status:"failed",
    result:expect.stringContaining("cost cap")});
});

it("holds unsupported changes and never treats no reach as rejection",()=>{
  const held=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"offer",
    market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
    baselineExposure:20,baselineResponse:5,baselineBuyerIds:Array.from({length:20},(_,i)=>"buyer-"+i),
    actualCostCents:100,costCapCents:150,baselineStartedAt:800,baselineEndsAt:900,baselineWindowVerified:true,actualEffortMinutes:30,at:1000,feedbackWindowMs:100});
  expect(held).toMatchObject({status:"held",variable:null,changedValue:null});
  const incomplete=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
    market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:null,
    baselineExposure:2,baselineResponse:0,baselineBuyerIds:["buyer-1","buyer-2"],actualCostCents:null,costCapCents:null,baselineStartedAt:700,baselineEndsAt:800,
    baselineWindowVerified:false,actualEffortMinutes:null,at:1000,feedbackWindowMs:100});
  expect(incomplete.status).toBe("inconclusive");
  expect(correctiveReviewRemainsCurrent(incomplete,1050,incomplete)).toBe(true);
  expect(assessCorrectiveExperiment(incomplete,1100,[]).status).toBe("inconclusive");
});

it("keeps the measured result inconclusive when comparable baseline, cost, or effort evidence is missing",()=>{
  const base=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
    market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
    baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
    actualCostCents:null,costCapCents:null,baselineStartedAt:700,baselineEndsAt:800,baselineWindowVerified:false,actualEffortMinutes:null,at:1000,feedbackWindowMs:100});
  const observations=Array.from({length:10},(_,i)=>({buyerId:"buyer-"+i,at:1001+i,variable:"message",
    value:base.changedValue!,sent:true,response:true,acceptedQuote:false}));
  expect(assessCorrectiveExperiment(base,1200,observations)).toMatchObject({status:"inconclusive",
    result:expect.stringContaining("equal-duration baseline or attributable cost and effort records are incomplete")});
});

it("keeps selected corrections through their full feedback period and while Owner evidence is pending",()=>{
  const base=selectCorrectiveExperiment({businessId:"b1",trialId:41,source:"requests",variable:"message",
    market:"AU",channel:"buyer-requests",offerVersion:"standard",costCapMills:1000,timeLimitMinutes:60,attributableCostCents:500,
    baselineExposure:10,baselineResponse:1,baselineBuyerIds:Array.from({length:10},(_,i)=>"buyer-"+i),
    actualCostCents:null,costCapCents:150,baselineStartedAt:700,baselineEndsAt:800,baselineWindowVerified:true,
    actualEffortMinutes:null,at:1000,feedbackWindowMs:100});
  const beforeFeedbackEnd=assessCorrectiveExperiment(base,1199,[]);
  expect(correctiveReviewRemainsCurrent(base,1199,beforeFeedbackEnd)).toBe(true);
  const observations=Array.from({length:10},(_,i)=>({buyerId:"buyer-"+i,at:1001+i,variable:"message",
    value:base.changedValue!,sent:true,response:i<2,acceptedQuote:false}));
  const missing=assessCorrectiveExperiment(base,1200,observations);
  expect(missing.status).toBe("inconclusive");
  expect(correctiveReviewRemainsCurrent(base,1200,missing)).toBe(true);
  const complete={...base,actualCostCents:100,actualEffortMinutes:30};
  const completeAssessment=assessCorrectiveExperiment(complete,1200,observations);
  expect(completeAssessment.status).toBe("selected");
  expect(correctiveReviewRemainsCurrent(complete,1200,completeAssessment)).toBe(false);
  const unverified={...base,baselineWindowVerified:false,costEvidenceComplete:true,effortEvidenceComplete:true};
  const unverifiedAssessment=assessCorrectiveExperiment({...unverified,actualCostCents:100,actualEffortMinutes:30},1200,observations);
  expect(unverifiedAssessment.status).toBe("inconclusive");
  expect(correctiveReviewRemainsCurrent(unverified,1200,unverifiedAssessment)).toBe(true);
  expect(correctiveReviewRemainsCurrent(unverified,unverified.evidenceRecoveryEndsAt,unverifiedAssessment)).toBe(false);
});
