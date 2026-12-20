import {readCustomerIndependence} from "./customer-independence.js";
import { commercialMandate } from "./commercial-mandate.js";
import { commercialLaunchClock } from "./commercial-launch-clock.js";
import { readCustomerPaymentLedger, type CustomerPayment } from "./customer-payment-ledger.js";
import { ownerProgress } from "./owner-progress.js";
import { growthSnapshot } from "./growth-snapshot.js";
import { readBankEvidence } from "./portfolio-bank-evidence.js";

const DAY=86_400_000;
const localDay=(at:number)=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(at);
// Find the actual local day boundaries, including daylight-saving changes.
function dayBounds(at:number):[number,number]{
  const day=localDay(at);
  function boundary(lo:number,hi:number,predicate:(n:number)=>boolean){
    while(hi-lo>1){const mid=Math.floor((lo+hi)/2);if(predicate(mid))hi=mid;else lo=mid;}
    return hi;
  }
  return [boundary(at-2*DAY,at,n=>localDay(n)>=day),boundary(at,at+2*DAY,n=>localDay(n)>day)-1];
}
function activeNet(p:CustomerPayment,knownAt:number){
  if(p.independentAt===null || p.independentAt>knownAt ||
    (p.state!=="settled" && p.state!=="refunded"))return 0;
  const h=p.history.filter(h=>h.observedAt<=knownAt).at(-1);
  return h && (h.state==="settled" || h.state==="refunded") ? h.netCents : 0;
}
export function readPortfolioScoreboard(now=Date.now()){
  const clock=commercialLaunchClock(now);
  let ledger:ReturnType<typeof readCustomerPaymentLedger>|null=null;
  try{ledger=readCustomerPaymentLedger(now);}catch{/* unavailable evidence remains unknown */}
  const launch=clock.launch;
  const review=[...(ledger?.review??[])];
  const usd=(ledger?.payments??[]).filter(p=>p.currency==="USD" && p.state!=="test");
  for(const p of ledger?.payments??[])if(p.independentAt===null && (p.state==="settled" || p.state==="refunded"))
    review.push({reference:p.reference,reason:"Independent buyer evidence required."});
  const ambiguous=new Set<string>();
  const milestones=clock.milestones.map(m=>{
    const deadline=m.deadline;
    const row={...m,originalCents:null as number|null,correctedCents:null as number|null,
      gapCents:null as number|null,status:"waiting" as "waiting"|"upcoming"|"due"|"met"|"missed"|"review"|"unavailable"};
    if(launch===null || deadline===null || now<launch)return row;
    if(!ledger)return {...row,status:"unavailable" as const};
    const cutoff=Math.min(now,deadline);
    let original=0,corrected=0,uncertain=false;
    let originalPayments=usd;
    if(now>deadline){
      try{originalPayments=readCustomerPaymentLedger(deadline).payments.filter(p=>p.currency==="USD");}
      catch{return {...row,status:"unavailable" as const};}
    }
    for(const p of usd){
      const [first,last]=p.timePrecision==="date"?dayBounds(p.paidAt):[p.paidAt,p.paidAt];
      if(last<launch || first>cutoff)continue;
      if(first<launch || (now>=deadline && last>deadline)){
        if(activeNet(p,now)>0){uncertain=true;ambiguous.add(p.reference);}
        continue;
      }
      corrected+=activeNet(p,now);
    }
    for(const p of originalPayments){
      const [first,last]=p.timePrecision==="date"?dayBounds(p.paidAt):[p.paidAt,p.paidAt];
      if(first>=launch && first<=cutoff && (now<deadline || last<=deadline))original+=activeNet(p,cutoff);
      else if(first<=cutoff && last>=launch && activeNet(p,cutoff)>0){
        uncertain=true;ambiguous.add(p.reference);
      }
    }
    if(!Number.isSafeInteger(original)||!Number.isSafeInteger(corrected))return {...row,status:"unavailable" as const};
    const gapCents=Math.max(0,m.targetCents-corrected);
    const status=now>deadline?(original>=m.targetCents?"met":uncertain?"review":"missed"):
      corrected>=m.targetCents?"met":uncertain?"review":now===deadline?"due":"upcoming";
    return {...row,originalCents:original,correctedCents:corrected,gapCents,status} as typeof row;
  });
  for(const reference of ambiguous)review.push({reference,reason:"Date-only payment spans a launch or deadline boundary."});
  const withinLaunch=(p:CustomerPayment)=>launch!==null && p.paidAt<=now &&
    (p.timePrecision==="date"?dayBounds(p.paidAt)[0]>=launch:p.paidAt>=launch);
  const eligible=usd.filter(p=>withinLaunch(p) &&
    p.independentAt!==null && (p.state==="settled"||p.state==="refunded"));
  const total=(f:(p:CustomerPayment)=>number)=>ledger && launch!==null?
    eligible.reduce((n,p)=>n+f(p),0):null;
  let economics:{currency:"AUD";orderContributionCents:number|null;profitCents:number|null;ownerPayoutCents:number|null;usdRateCents:number|null;reconciledAt:number|null}=
    {currency:"AUD",orderContributionCents:null,profitCents:null,ownerPayoutCents:null,usdRateCents:null,reconciledAt:null};
  try{
    const owner=ownerProgress(commercialMandate()?.launch??null,now), growth=growthSnapshot();
    economics={currency:"AUD",orderContributionCents:growth.reconciled?growth.economics.reduce((sum,order)=>sum+order.contributionBeforeSharedCostsCents,0):null,
      profitCents:owner.available?owner.profitCents:null,ownerPayoutCents:owner.available?owner.paidCents:null,
      usdRateCents:growth.reconciled?growth.review?.usdRateCents??null:null,
      reconciledAt:growth.reconciled?growth.review?.reconciledAt??null:null};
  }catch{/* do not infer reconciled profit from receipts */}
  const bank=readBankEvidence(now);
  const audPayments=(ledger?.payments??[]).filter(p=>p.currency==="AUD" && p.state!=="test" &&
    withinLaunch(p) && p.independentAt!==null && (p.state==="settled" || p.state==="refunded"));
  const audNetCents=ledger && launch!==null?audPayments.reduce((sum,p)=>sum+p.netCents,0):null;
  const bankGoal={targetCents:600_000_000,deadline:clock.milestones.at(-1)?.deadline??null,
    balanceGapCents:bank.balanceCents===null || bank.requiresReview?null:Math.max(0,600_000_000-bank.balanceCents)};
  return {checkedAt:now,launch,milestones,customer:{currency:"USD" as const,
    netCents:total(p=>p.netCents),refundedCents:total(p=>p.refundedCents),
    reversedCents:total(p=>p.reversedCents)},audCustomerNetCents:audNetCents,economics,bank,bankGoal,reviewCount:review.length,
    independenceReview:(ledger?.payments??[]).filter(p=>p.independentAt===null && (p.state==="settled" || p.state==="refunded"))
      .map(p=>({reference:p.reference,previousId:readCustomerIndependence(p.reference,now).id})),
    evidenceAvailable:ledger!==null};
}
