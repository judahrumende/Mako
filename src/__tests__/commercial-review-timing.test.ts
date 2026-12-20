import {expect,it} from "vitest";
import {decisionSchedule,evaluateDecision,reviewFocus} from "../commerce/commercial-decisions.js";

const launch=1_700_000_000_000, hour=3_600_000;
const base={launch,now:launch,netCents:0,refundCents:0,reversedCents:0,bank:null,
  unknowns:[],backlog:1,credibleBuys:0,capacityCents:null,days:[],cohorts:[]};

it("admits each timed review at its exact elapsed cutoff and preserves the launch",()=>{
  for(const [hours,key] of [[6,"access-6"],[12,"access-12"],[24,"exposure-24"],
      [48,"results-48"],[72,"allocation-72"]] as const){
    expect(decisionSchedule(launch,launch+hours*hour-1)).not.toContain(key);
    expect(decisionSchedule(launch,launch+hours*hour)).toContain(key);
    expect(decisionSchedule(launch,launch+hours*hour+1)).toContain(key);
  }
  expect(decisionSchedule(launch,launch-1)).toEqual([]);
  expect(reviewFocus(launch,launch+6*hour)).toBe("access at 6 hours");
  expect(reviewFocus(launch,launch+12*hour)).toBe("access at 12 hours");
  expect(reviewFocus(launch,launch+24*hour)).toBe("exposure");
  expect(reviewFocus(launch,launch+48*hour)).toBe("results and costs");
  expect(reviewFocus(launch,launch+72*hour)).toBe("allocation");
});

it("keeps low exposure inconclusive and protects paid delivery when selecting a test",()=>{
  const cohort={businessId:"business-1",source:"source-1",costs:{currency:"AUD" as const,attributableCents:0},
    stages:[{name:"eligible exposure" as const,count:3}],
    bottleneck:{stage:"engagement",reason:"No replies",nextTest:"Observe replies"}};
  const result=evaluateDecision({...base,now:launch+48*hour,cohorts:[cohort]});
  expect(result.pivots[0].action.variable).toBe("observe");
  expect(result.pivots[0].action.test).toContain("inconclusive");
  const failed={...cohort,bottleneck:{stage:"delivery",reason:"Delivery failed",nextTest:"Review"}};
  expect(evaluateDecision({...base,now:launch+48*hour,cohorts:[failed]}).pivots[0].action.variable).toBe("pause offer");
});
