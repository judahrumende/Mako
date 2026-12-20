const DAY=86400000, MONTH=30*DAY;
const horizons=[30,90,180,365] as const;

export type GrowthPlanEvidence={
  observedDays:number|null;deliveredOrders:number|null;newBuyers:number|null;activeBuyers:number|null;
  eligibleBuyers:number|null;retainedBuyers:number|null;contributionCents:number|null;
  netReceiptsCents:number|null;largestBuyerCents:number|null;settlementDelayMs:number|null;
  availableSlots:number|null;capacityWindowMs:number|null;
};
export type GrowthPlanPolicy={
  reconciled:boolean;reserveShortfallCents:number|null;growthAvailableCents:number|null;obligationsClear:boolean;
};
const natural=(n:unknown):n is number=>typeof n==="number" && Number.isSafeInteger(n) && n>=0;
const safe=(n:number)=>Number.isSafeInteger(n)?n:null;
const ratio=(n:number,a:number,b:number)=>Number(BigInt(n)*BigInt(a)/BigInt(b));

// Conditional 30-day cohorts. Capacity is capped at the observed delivery pace.
// Retention and new-buyer acquisition remain at the measured rates. No future
// spend, funding or sales are assumed to be authorized.
export function calculateCommercialGrowthPlan(e:GrowthPlanEvidence,p:GrowthPlanPolicy){
  const valid=natural(e.observedDays) && e.observedDays>=30 &&
    natural(e.deliveredOrders) && e.deliveredOrders>0 && natural(e.newBuyers) &&
    natural(e.activeBuyers) && e.newBuyers<=e.activeBuyers && e.activeBuyers<=e.deliveredOrders &&
    natural(e.eligibleBuyers) && e.eligibleBuyers>0 && natural(e.retainedBuyers) &&
    e.retainedBuyers<=e.eligibleBuyers && e.eligibleBuyers<=e.activeBuyers &&
    typeof e.contributionCents==="number" && Number.isSafeInteger(e.contributionCents) &&
    natural(e.netReceiptsCents) && e.netReceiptsCents>0 &&
    natural(e.largestBuyerCents) && e.largestBuyerCents<=e.netReceiptsCents && natural(e.settlementDelayMs) &&
    natural(e.availableSlots) && natural(e.capacityWindowMs) && e.capacityWindowMs>0;
  const capacity=valid?ratio(e.deliveredOrders!,30,e.observedDays!):null;
  const acquired=valid?ratio(e.newBuyers!,30,e.observedDays!):null;
  const scenarios=horizons.map(day=>{
    const unknown={day,orders:null,withinWindowOrders:null,beyondWindowOrders:null,contributionCents:null,withoutLargestBuyerCents:null};
    if(!valid || capacity===null || acquired===null)return unknown;
    let previous=ratio(e.activeBuyers!,30,e.observedDays!),orders=0;
    const availableMs=Math.max(0,day*DAY-e.settlementDelayMs!);
    let windowUsed=0,beyondWindowOrders=0;
    for(let elapsed=0;elapsed<availableMs;elapsed+=MONTH){
      const full=Math.min(capacity,acquired+ratio(previous,e.retainedBuyers!,e.eligibleBuyers!));
      const duration=Math.min(MONTH,availableMs-elapsed);
      const inWindow=Math.max(0,Math.min(duration,e.capacityWindowMs!-elapsed));
      const before=ratio(full,inWindow,MONTH);
      const total=ratio(full,duration,MONTH);
      const within=Math.min(before,Math.max(0,e.availableSlots!-windowUsed));
      // Repeating observed throughput after the recorded window is conditional
      // on current spare capacity. Zero slots cannot establish that assumption.
      const beyond=e.availableSlots!>0?total-before:0;
      const count=within+beyond;
      windowUsed+=within;
      beyondWindowOrders+=beyond;
      orders+=count;
      if(!Number.isSafeInteger(orders))return unknown;
      previous=count;
    }
    const contribution=safe(Number(BigInt(orders)*BigInt(e.contributionCents!)/BigInt(e.deliveredOrders!)));
    const downside=contribution===null?null:safe(Number(BigInt(contribution)*
      BigInt(e.netReceiptsCents!-e.largestBuyerCents!)/BigInt(e.netReceiptsCents!)));
    return {day,orders,withinWindowOrders:windowUsed,beyondWindowOrders,
      contributionCents:contribution,withoutLargestBuyerCents:downside};
  });
  const policyReady=p.reconciled && p.obligationsClear && p.reserveShortfallCents===0 &&
    natural(p.growthAvailableCents) && p.growthAvailableCents>0;
  const viable=valid && e.availableSlots!>0 && e.contributionCents!>0 && scenarios.every(s=>
    s.withinWindowOrders!==null && s.withinWindowOrders>0 &&
    s.contributionCents!==null && s.contributionCents>0 && s.withoutLargestBuyerCents!==null && s.withoutLargestBuyerCents>0);
  return {currency:"AUD" as const,evidence:e,policy:p,observedMonthlyCapacity:capacity,
    observedMonthlyNewBuyers:acquired,scenarios,
    decision:viable && policyReady?"review expansion" as const:"decline expansion" as const,
    reason:!valid?"Evidence is incomplete or outside the supported range.":!policyReady?
      "Reconcile the saved budget, protected reserves and outstanding obligations.":!viable?
      "Current slots, settlement timing, contribution or concentration do not support expansion.":
      "Review the conditional scenarios within the saved policy before any commitment.",
    authorizesSpending:false as const,
    assumptions:["Conditional on the observed acquisition and retention rates continuing.",
      "One order per buyer per 30 days, capped at observed delivery throughput and recorded slots in their stated window.",
      "Orders beyond the recorded window assume observed throughput continues. These slots are unconfirmed.",
      "Settlement uses the longest observed delay. The concentration case removes the largest buyer share.",
      "Contribution scales at the observed average after attributable costs. Shared costs may change.",
      "No new spending, capacity or payments are authorized by this plan."]};
}
