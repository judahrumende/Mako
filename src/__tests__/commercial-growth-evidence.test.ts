import {expect,it,vi} from "vitest";

const fixture=vi.hoisted(()=>{
  const day=86400000,now=1_800_000_000_000;
  const orders=Array.from({length:20},(_,i)=>({
    reference:"order"+i,experimentId:2,priceCents:1000,accepted:true,review:false,reversed:false,
    transmittedAt:now-day,
  }));
  const payments=orders.map((o,i)=>({
    reference:o.reference,independentAt:now-day,paidAt:now-(i<12?40:20)*day,
    observedAt:now-day,history:[{observedAt:now-day,netCents:1000,state:"settled"}],
    business:"North",sellerAbn:"51824753556",amountCents:1000,cohort:"2",
    currency:"AUD",timePrecision:"instant",state:"settled",netCents:1000,refundedCents:0,reversedCents:0,
  }));
  const cohort={businessId:"b1",trialId:2,source:"directory",since:now-60*day,
    receipts:{netCents:20000},financial:{contributionBeforeSharedCents:10000,settlement:{observations:20,maxMs:0}}};
  const capacity={deadline:now+30*day,cohorts:[{businessId:"b1",trialId:2,source:"directory",
    evidenceStates:{deliverySlots:"current"},scenario:{evidence:{deliverySlots:{value:2}}}}]};
  return {day,now,orders,payments,cohort,capacity};
});
vi.mock("../commerce/commercial-funnel.js",()=>({readCommercialFunnel:()=>({availability:"available",cohorts:[fixture.cohort]})}));
vi.mock("../commerce/customer-payment-ledger.js",()=>({readCustomerPaymentLedger:()=>({payments:fixture.payments,review:[]})}));
vi.mock("../commerce/customer-independence.js",()=>({readCustomerIdentity:(ref:string)=>{
  const n=Number(ref.slice(5));return "buyer"+(n<12?n:n-12);
}}));
vi.mock("../commerce/customer-checkout.js",()=>({customerAcceptedBinding:()=>({
  experimentId:2,business:"North",seller:{abn:"51824753556"},
})}));
vi.mock("../commerce/service-orders.js",()=>({serviceOrders:()=>fixture.orders}));
vi.mock("../commerce/introduction-seller.js",()=>({
  sellerFor:()=>({enabled:true,copyId:"copy",offerId:"csv-cleanup"}),
  copyFor:()=>({brand:"North",template:"csv-cleanup"}),
}));
vi.mock("../commerce/growth-snapshot.js",()=>({growthSnapshot:()=>({
  configured:true,reconciled:true,reserveShortfallCents:0,growthAvailableCents:1000,
  customerCorrections:false,orders:[],pilots:[],
})}));
vi.mock("../commerce/commercial-feasibility.js",()=>({readCommercialFeasibility:()=>fixture.capacity}));
vi.mock("../commerce/subscriptions.js",()=>({subscriptionRetention:()=>({cohorts:[]})}));

import {readCommercialGrowthPlan} from "../commerce/commercial-growth-evidence.js";

it("uses current scoped capacity for conditional future cohorts and declines when slots are zero or stale",()=>{
  const read=()=>readCommercialGrowthPlan(fixture.now).plans[0].plan;
  const plan=read();
  expect(plan.evidence).toMatchObject({observedDays:60,deliveredOrders:20,newBuyers:12,
    activeBuyers:12,eligibleBuyers:12,retainedBuyers:8,availableSlots:2,capacityWindowMs:30*fixture.day});
  expect(plan.scenarios[1]).toMatchObject({day:90,withinWindowOrders:2});
  expect(plan.scenarios[1].beyondWindowOrders).toBeGreaterThan(0);
  expect(plan.decision).toBe("review expansion");
  fixture.capacity.cohorts[0].scenario.evidence.deliverySlots.value=0;
  try{
    const zero=read();
    expect(zero.scenarios.every(s=>s.orders===0)).toBe(true);
    expect(zero.decision).toBe("decline expansion");
    fixture.capacity.cohorts[0].evidenceStates.deliverySlots="stale";
    const stale=read();
    expect(stale.evidence.availableSlots).toBeNull();
    expect(stale.scenarios.every(s=>s.orders===null)).toBe(true);
    expect(stale.decision).toBe("decline expansion");
  }finally{
    fixture.capacity.cohorts[0].scenario.evidence.deliverySlots.value=2;
    fixture.capacity.cohorts[0].evidenceStates.deliverySlots="current";
  }
});
