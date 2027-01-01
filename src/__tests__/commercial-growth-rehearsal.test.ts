import {expect,it,vi} from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixture=vi.hoisted(()=>{
  const day=86400000,now=1_800_000_000_000;
  // Ten accepted, paid and delivered sales across six independent buyers.
  // Four buyers repeat within 30 days; buyer0 accounts for most net receipts.
  const buyers=[0,0,1,1,2,2,3,3,4,5];
  const amounts=[30000,500,1000,1000,1000,1000,1000,1000,1000,1000];
  const orders=buyers.map((_,i)=>({
    reference:"order"+i,experimentId:2,priceCents:amounts[i],accepted:true,review:false,reversed:false,
    transmittedAt:now-day,
  }));
  const payment=(reference:string,amount:number,state:string,paidAt:number,history:Array<{observedAt:number;netCents:number;state:string}>)=>({
    reference,independentAt:now-day,paidAt,observedAt:now-day,history,
    business:"North",sellerAbn:"51824753556",amountCents:amount,cohort:"2",
    currency:"AUD",timePrecision:"instant",state,netCents:state==="settled"?amount:0,refundedCents:0,
    reversedCents:state==="reversed"?amount:0,
  });
  const payments=orders.map((o,i)=>payment(o.reference,amounts[i],"settled",
    now-(i<8 && i%2===1?35:50)*day,[{observedAt:now-day,netCents:amounts[i],state:"settled"}]));
  // These are intentionally outside the accepted cohort: pending settlement,
  // a later reversal, and a cancelled order. They must not inflate its totals.
  orders.push(
    {reference:"pending",experimentId:2,priceCents:9000,accepted:true,review:false,reversed:false,transmittedAt:now-day},
    {reference:"reversed",experimentId:2,priceCents:8000,accepted:true,review:false,reversed:true,transmittedAt:now-day},
    {reference:"cancelled",experimentId:2,priceCents:7000,accepted:false,review:false,reversed:false,transmittedAt:now-day},
  );
  payments.push(
    payment("pending",9000,"held",now-20*day,[{observedAt:now-day,netCents:0,state:"held"}]),
    payment("reversed",8000,"reversed",now-20*day,[
      {observedAt:now-21*day,netCents:8000,state:"settled"},
      {observedAt:now-day,netCents:0,state:"reversed"},
    ]),
    payment("cancelled",7000,"settled",now-20*day,[{observedAt:now-day,netCents:7000,state:"settled"}]),
  );
  const buyerForReference=(reference:string)=>{
    const match=/^order(\d+)$/.exec(reference);
    return match?"buyer"+buyers[Number(match[1])]:reference;
  };
  const cohort={businessId:"b1",trialId:2,source:"directory",since:now-60*day,
    receipts:{netCents:orders.slice(0,10).reduce((sum,o)=>sum+o.priceCents,0)},
    financial:{contributionBeforeSharedCents:9000 as number|null,settlement:{observations:10,maxMs:5*day}}};
  const capacity={deadline:now+30*day,cohorts:[{businessId:"b1",trialId:2,source:"directory",
    evidenceStates:{deliverySlots:"current"},scenario:{evidence:{deliverySlots:{value:2}}}}]};
  const pending=payments.find(p=>p.reference==="pending")!;
  return {day,now,orders,payments:payments.filter(p=>p!==pending),pending,cohort,capacity,buyerForReference,
    useAccountingLedger:false};
});
vi.mock("../commerce/commercial-funnel.js",()=>({readCommercialFunnel:()=>({availability:"available",cohorts:[fixture.cohort]})}));
vi.mock("../commerce/customer-payment-ledger.js",()=>({readCustomerPaymentLedger:()=>({payments:fixture.payments,review:[]})}));
vi.mock("../commerce/customer-independence.js",()=>({readCustomerIdentity:(ref:string)=>{
  return fixture.buyerForReference(ref);
}}));
vi.mock("../commerce/customer-checkout.js",()=>({customerAcceptedBinding:()=>({
  experimentId:2,business:"North",seller:{abn:"51824753556"},
})}));
vi.mock("../commerce/service-orders.js",()=>({serviceOrders:()=>fixture.orders}));
vi.mock("../commerce/introduction-seller.js",()=>({
  sellerFor:()=>({enabled:true,copyId:"copy",offerId:"csv-cleanup"}),
  copyFor:()=>({brand:"North",template:"csv-cleanup"}),
}));
vi.mock("../commerce/growth-snapshot.js",async importOriginal=>{
  const original=await importOriginal<typeof import("../commerce/growth-snapshot.js")>();
  return {growthSnapshot:()=>fixture.useAccountingLedger?original.growthSnapshot():({
    configured:true,reconciled:true,reserveShortfallCents:0,growthAvailableCents:1000,
    customerCorrections:false,orders:[],pilots:[],
  })};
});
vi.mock("../commerce/commercial-feasibility.js",()=>({readCommercialFeasibility:()=>fixture.capacity}));
vi.mock("../commerce/subscriptions.js",()=>({subscriptionRetention:()=>({cohorts:[]})}));

import {readCommercialGrowthPlan} from "../commerce/commercial-growth-evidence.js";
import {growthSnapshot} from "../commerce/growth-snapshot.js";
import {ownerProgress} from "../commerce/owner-progress.js";
import {growthAccounting} from "../growth-accounting.js";
import {growthCostFingerprint} from "../growth-cost-sources.js";
import {withFinanceDatabase} from "../manual-finance.js";

it("rehearses ten accepted sales across repeat buyers and excludes pending, reversed and cancelled orders",()=>{
  const read=()=>readCommercialGrowthPlan(fixture.now).plans[0].plan;
  const payments=fixture.payments;
  fixture.payments=[...payments,fixture.pending];
  try{
    const blocked=read();
    expect(blocked.evidence.deliveredOrders).toBe(10);
    expect(blocked.decision).toBe("decline expansion");
    expect(blocked.reason).toMatch(/obligations/);
    fixture.payments=payments;
    const plan=read();
    expect(fixture.orders).toHaveLength(13);
    expect(plan.evidence).toMatchObject({observedDays:60,deliveredOrders:10,newBuyers:6,
      activeBuyers:6,eligibleBuyers:6,retainedBuyers:4,netReceiptsCents:38500,
      largestBuyerCents:30500,contributionCents:9000,settlementDelayMs:5*fixture.day,
      availableSlots:2,capacityWindowMs:30*fixture.day});
    expect(plan.scenarios[1]).toMatchObject({day:90,withinWindowOrders:2});
    expect(plan.scenarios[1].beyondWindowOrders).toBeGreaterThan(0);
    expect(plan.scenarios[1].withoutLargestBuyerCents).toBeGreaterThan(0);
    expect(plan.decision).toBe("review expansion");
    expect(plan.authorizesSpending).toBe(false);
  }finally{
    fixture.payments=payments;
  }
});

it("keeps the ten-sale reinvestment signal separate from canonical Owner payable",()=>{
  const dir=mkdtempSync(join(tmpdir(),"growth-owner-payable-"));
  vi.stubEnv("ARCHIPELAGO_HOME",dir);
  const launch=fixture.now-60*fixture.day;
  try{
    withFinanceDatabase((db,finance)=>{
      finance.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:25,minimumReturnPercent:200});
      for(const order of fixture.orders.slice(0,10)){
        const paidAt=fixture.payments.find(payment=>payment.reference===order.reference)!.paidAt;
        finance.confirm({reference:order.reference,agent:"chief-of-staff",statementId:`BANK-${order.reference}`,
          amountCents:order.priceCents,receivedAt:paidAt});
        growthAccounting(db).accept({reference:order.reference,customerId:fixture.buyerForReference(order.reference),
          kind:"audit",period:null,evidence:"Accepted ten-sale rehearsal order",acceptedAt:launch+1,
          deliveryCostCents:0,gstCents:0});
      }
      const accounting=growthAccounting(db);
      accounting.reconcile({evidence:"Fixture costs",cashExpensesCents:1000,laborCents:1000,
        holdsCents:0,otherCommitmentsCents:0,reconciledAt:fixture.now,
        sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
    });

    fixture.useAccountingLedger=true;
    const plan=readCommercialGrowthPlan(fixture.now).plans[0].plan;
    expect(plan.evidence).toMatchObject({deliveredOrders:10,netReceiptsCents:38500});
    const growth=growthSnapshot();
    expect(growth).toMatchObject({acceptedCents:38500,contributionCents:36500,growthAvailableCents:9125});
    expect(plan.policy.growthAvailableCents).toBe(growth.growthAvailableCents);
    const owner=ownerProgress(launch,fixture.now);
    expect(owner.available).toBe(true);
    expect(owner).toMatchObject({revenueCents:38500,payableCents:36500});
  }finally{
    fixture.useAccountingLedger=false;
    vi.unstubAllEnvs();
    rmSync(dir,{recursive:true,force:true});
  }
});

it("declines the same ten-order rehearsal when contribution is unknown or current capacity is exhausted",()=>{
  const originalContribution=fixture.cohort.financial.contributionBeforeSharedCents;
  const originalSlots=fixture.capacity.cohorts[0].scenario.evidence.deliverySlots.value;
  const read=()=>readCommercialGrowthPlan(fixture.now).plans[0].plan;
  try{
    fixture.cohort.financial.contributionBeforeSharedCents=null;
    const missingCost=read();
    expect(missingCost.reason).toMatch(/incomplete/);
    expect(missingCost.evidence.contributionCents).toBeNull();
    expect(missingCost.decision).toBe("decline expansion");
    fixture.cohort.financial.contributionBeforeSharedCents=originalContribution;
    fixture.capacity.cohorts[0].scenario.evidence.deliverySlots.value=0;
    const exhausted=read();
    expect(exhausted.reason).toMatch(/Current slots/);
    expect(exhausted.evidence).toMatchObject({deliveredOrders:10,availableSlots:0});
    expect(exhausted.scenarios.every(s=>s.orders===0)).toBe(true);
    expect(exhausted.decision).toBe("decline expansion");
  }finally{
    fixture.cohort.financial.contributionBeforeSharedCents=originalContribution;
    fixture.capacity.cohorts[0].scenario.evidence.deliverySlots.value=originalSlots;
  }
});

it("declines when current slot evidence is stale",()=>{
  const read=()=>readCommercialGrowthPlan(fixture.now).plans[0].plan;
  try{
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
