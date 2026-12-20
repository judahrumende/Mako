import {readCommercialFunnel,type FunnelCohort} from "./commercial-funnel.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {readCustomerIdentity} from "./customer-independence.js";
import {customerAcceptedBinding} from "./customer-checkout.js";
import {serviceOrders} from "./service-orders.js";
import {copyFor,sellerFor} from "./introduction-seller.js";
import {growthSnapshot} from "./growth-snapshot.js";
import {readCommercialFeasibility} from "./commercial-feasibility.js";
import {subscriptionRetention} from "./subscriptions.js";
import {calculateCommercialGrowthPlan,type GrowthPlanEvidence,type GrowthPlanPolicy} from "./commercial-growth-plan.js";

const DAY=86400000;
const unknown=():GrowthPlanEvidence=>({observedDays:null,deliveredOrders:null,newBuyers:null,
  activeBuyers:null,eligibleBuyers:null,retainedBuyers:null,contributionCents:null,
  netReceiptsCents:null,largestBuyerCents:null,settlementDelayMs:null,availableSlots:null,capacityWindowMs:null});
type Row={reference:string;buyer:string;at:number;net:number;trial:number};

// Only current, independently identified, settled and accepted deliveries enter
// the cohort. A buyer's first order and subsequent purchases are linked across
// trials within the same Business. Ambiguous source attribution stays unknown.
function observedRows(now:number){
  const ledger=readCustomerPaymentLedger(now);
  const payments=new Map(ledger.payments.map(p=>[p.reference,p]));
  const orders=serviceOrders();
  const history: Array<Row & {business:string;seller:string}>=[];
  const rows=orders.flatMap((o):Array<Row & {business:string;seller:string}>=>{
    const p=payments.get(o.reference);
    if(!p || p.independentAt===null || p.independentAt>now || p.paidAt>now ||
      p.observedAt>now || !p.history.some(h=>h.observedAt<=now && h.netCents>0 &&
        (h.state==="settled" || h.state==="refunded")))return [];
    const b=customerAcceptedBinding(o.reference),buyer=readCustomerIdentity(o.reference,now);
    if(!b || !buyer || b.experimentId!==o.experimentId || p.cohort!==String(o.experimentId) ||
      p.business!==b.business || p.sellerAbn!==b.seller.abn || p.amountCents!==o.priceCents)return [];
    const row={reference:o.reference,buyer,at:p.paidAt,net:p.netCents,trial:o.experimentId,
      business:b.business,seller:b.seller.abn};
    // A refunded first order still establishes prior acquisition.
    history.push(row);
    if(p.currency!=="AUD" || p.timePrecision!=="instant" || p.state!=="settled" || p.netCents<=0 ||
      p.refundedCents || p.reversedCents || !o.accepted || o.review || o.reversed ||
      !o.transmittedAt || o.transmittedAt>now || o.buyerAcceptance && o.buyerAcceptance.at>now)return [];
    return [row];
  });
  return {orders,ledger,rows,history};
}

export function readCommercialGrowthPlan(now=Date.now(),funnel=readCommercialFunnel(now)){
  if(!Number.isSafeInteger(now) || now<=0)throw Error("Invalid growth planning time.");
  let policy:GrowthPlanPolicy={reconciled:false,reserveShortfallCents:null,growthAvailableCents:null,obligationsClear:false};
  let observed:ReturnType<typeof observedRows>|null=null;
  let capacity:ReturnType<typeof readCommercialFeasibility>|null=null;
  try{
    observed=observedRows(now);
    capacity=readCommercialFeasibility(now);
    const growth=growthSnapshot();
    const obligationsClear=!growth.customerCorrections &&
      !growth.orders.some(o=>o.paid && (!o.deliveryReceipt || !o.accepted)) &&
      !growth.pilots.some(p=>p.activePaid && (!p.accepted || p.cancelledAt!==null)) &&
      !observed.orders.some(o=>o.review || o.paid && !o.accepted) &&
      !observed.ledger.review.length &&
      !observed.ledger.payments.some(p=>["held","disputed","partial","unverified"].includes(p.state));
    policy={reconciled:growth.configured && growth.reconciled,
      reserveShortfallCents:growth.reserveShortfallCents,growthAvailableCents:growth.growthAvailableCents,obligationsClear};
  }catch{/* Unavailable accounts cannot support expansion. */}
  const groups=new Map<string,FunnelCohort[]>();
  for(const c of funnel.cohorts){
    const key=JSON.stringify([c.businessId,c.trialId]);
    const list=groups.get(key)??[];list.push(c);groups.set(key,list);
  }
  const plans=[...groups.values()].map(group=>{
    const c=group[0],e=unknown();
    const seller=sellerFor(c.businessId),copy=seller?.enabled?copyFor(seller.copyId):undefined;
    if(funnel.availability==="available" && group.length===1 && c.source && c.trialId!==null &&
      c.since!==null && c.since<=now && copy && seller?.offerId===copy.template && observed){
      const rows=observed.rows.filter(r=>r.business===copy.brand && r.trial===c.trialId);
      const all=observed.rows.filter(r=>r.business===copy.brand &&
        rows.some(x=>x.seller===r.seller));
      const history=observed.history.filter(r=>r.business===copy.brand &&
        rows.some(x=>x.seller===r.seller));
      const first=new Map<string,Row>();
      for(const row of [...history].sort((a,b)=>a.at-b.at || a.reference.localeCompare(b.reference))){
        const key=JSON.stringify([row.seller,row.buyer]);
        if(!first.has(key))first.set(key,row);
      }
      const buyerKey=(r:typeof rows[number])=>JSON.stringify([r.seller,r.buyer]);
      const active=new Set(rows.map(buyerKey));
      const initial=rows.filter(r=>first.get(buyerKey(r))?.reference===r.reference);
      const due=initial.filter(r=>r.at+30*DAY<=now);
      const retained=due.filter(r=>all.some(x=>buyerKey(x)===buyerKey(r) &&
        x.reference!==r.reference && x.at>r.at && x.at<=r.at+30*DAY));
      const totals=new Map<string,number>();
      for(const r of rows)totals.set(buyerKey(r),(totals.get(buyerKey(r))??0)+r.net);
      const net=[...totals.values()].reduce((a,b)=>a+b,0);
      const contribution=c.financial.contributionBeforeSharedCents;
      const slot=capacity?.cohorts.find(x=>x.businessId===c.businessId && x.trialId===c.trialId && x.source===c.source);
      const slots=slot?.evidenceStates.deliverySlots==="current"?slot.scenario.evidence.deliverySlots?.value??null:null;
      const windowMs=capacity && typeof capacity.deadline==="number" && capacity.deadline>now
        ?capacity.deadline-now:null;
      // Reconcile to the funnel's full receipt total so unallocated, refunded,
      // foreign-currency and undelivered payments cannot disappear.
      if(rows.length && Number.isSafeInteger(net) && net===c.receipts.netCents &&
        contribution!==null && c.financial.settlement.observations>0 &&
        c.financial.settlement.maxMs!==null){
        Object.assign(e,{observedDays:Math.floor((now-c.since)/DAY),deliveredOrders:rows.length,
          newBuyers:initial.length,activeBuyers:active.size,eligibleBuyers:due.length,
          retainedBuyers:retained.length,contributionCents:contribution,netReceiptsCents:net,
          largestBuyerCents:Math.max(...totals.values()),settlementDelayMs:c.financial.settlement.maxMs,
          availableSlots:slots,capacityWindowMs:windowMs});
      }
    }
    return {businessId:c.businessId,trialId:c.trialId,source:group.length===1?c.source:null,
      plan:calculateCommercialGrowthPlan(e,policy)};
  });
  // Subscription releases do not establish accepted delivery costs or spare
  // capacity. Keep their verified retention separate from one-off margins.
  let recurring:ReturnType<typeof subscriptionRetention>["cohorts"]|null=null;
  try{recurring=subscriptionRetention(now).cohorts.filter(c=>c.mode==="live");}catch{/* Unknown. */}
  return {availability:funnel.availability,plans,recurring,authorizesSpending:false as const};
}
