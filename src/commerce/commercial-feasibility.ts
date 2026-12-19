import {readCommercialFunnel} from "./commercial-funnel.js";
import {readPortfolioScoreboard} from "./portfolio-scoreboard.js";
import {readSales} from "../sales-store.js";
import type {Proposal} from "./service-proposals.js";

export type FeasibilityEvidence<T>={value:T;source:string;observedAt:number};
type Conversion={exposed:number;paid:number};
export type FeasibilityInput={
  now:number;deadline:number|null;targetCents:number;settledCents:number|null;
  priceUsdCents:FeasibilityEvidence<number>|null;
  // Distinct permitted buyers not already counted as paid, within this horizon.
  reachableBuyers:FeasibilityEvidence<number>|null;
  conversion:FeasibilityEvidence<Conversion>|null;
  // Additional orders deliverable within the same horizon, net of commitments.
  deliverySlots:FeasibilityEvidence<number>|null;
  settlementDelayMs:FeasibilityEvidence<number>|null;
};
const natural=(n:unknown):n is number=>typeof n==="number" && Number.isSafeInteger(n) && n>=0;

// A conditional planning scenario for first orders, assuming one order per
// reachable buyer and the observed conversion rate continues. It is not a
// statistical upper bound or a promise of settlement.
export function calculateCommercialFeasibility(input:FeasibilityInput){
  const {now,deadline,targetCents,settledCents}=input;
  if(!natural(now) || !natural(targetCents) || deadline!==null && !natural(deadline) ||
    settledCents!==null && !natural(settledCents))throw Error("Invalid feasibility period or amounts.");
  function valid<T>(e:FeasibilityEvidence<T>|null):e is FeasibilityEvidence<T>{
    return !!e && typeof e.source==="string" && !!e.source.trim() && natural(e.observedAt) && e.observedAt<=now;
  }
  const number=(e:FeasibilityEvidence<number>|null)=>valid(e) && natural(e.value)?e.value:null;
  const rawPrice=number(input.priceUsdCents),price=rawPrice!==null && rawPrice>0?rawPrice:null;
  const reachable=number(input.reachableBuyers),slots=number(input.deliverySlots),delay=number(input.settlementDelayMs);
  const c=valid(input.conversion)?input.conversion.value:null;
  const sample=c && natural(c.exposed) && natural(c.paid) && c.paid<=c.exposed?c:null;
  const gapCents=settledCents===null?null:Math.max(0,targetCents-settledCents);
  const requiredOrders=price===null || gapCents===null?null:Math.ceil(gapCents/price);
  const missing:string[]=[];
  if(deadline===null)missing.push("deadline");
  if(gapCents===null)missing.push("settled revenue");
  if(price===null)missing.push("verified USD price");
  if(reachable===null)missing.push("reachable permitted buyers");
  if(!sample || !sample.exposed)missing.push("observed conversion sample");
  if(slots===null)missing.push("available delivery slots");
  if(delay===null)missing.push("time to settlement");
  let ceilingCents:number|null=null,scenarioOrders:number|null=null;
  let limitingFactor:"unknown"|"settlement"|"delivery"|"conversion"|"reach"="unknown";
  if(!missing.length && deadline!==null && price!==null && reachable!==null && slots!==null &&
     delay!==null && sample && sample.exposed>0){
    const converted=Number(BigInt(reachable)*BigInt(sample.paid)/BigInt(sample.exposed));
    const inTime=now<=deadline && delay<=deadline-now;
    scenarioOrders=inTime?Math.min(converted,slots):0;
    const cents=BigInt(scenarioOrders)*BigInt(price);
    if(cents>BigInt(Number.MAX_SAFE_INTEGER))throw Error("Feasibility amount exceeds safe range.");
    ceilingCents=Number(cents);
    limitingFactor=!inTime?"settlement":slots<converted?"delivery":
      sample.paid<sample.exposed?"conversion":"reach";
  }
  const shortfallCents=gapCents===null || ceilingCents===null?null:Math.max(0,gapCents-ceilingCents);
  const tests={
    unknown:"Check the smallest missing input with the existing permitted records before committing resources.",
    settlement:"Check the actual settlement delay on one matching paid order.",
    delivery:"Verify delivery slots against existing commitments for one supported order.",
    conversion:"Measure settled purchases in one small permitted exposure cohort.",
    reach:"Verify permission and availability for one distinct buyer in the existing source."
  };
  return {now,deadline,targetCents,settledCents,gapCents,requiredOrders,ceilingCents,scenarioOrders,
    shortfallCents,limitingFactor,sample,missing,nextTest:tests[limitingFactor],
    unconditionalFutureCents:0,
    assumptions:["One first order per reachable buyer.","Observed conversion continues for the same offer and source.",
      "All scenario orders have the stated USD price and settle within the stated delay.",
      "Delivery slots are available after existing commitments. No future purchase is guaranteed."],
    evidence:{priceUsdCents:valid(input.priceUsdCents)?input.priceUsdCents:null,
      reachableBuyers:valid(input.reachableBuyers)?input.reachableBuyers:null,
      conversion:valid(input.conversion)?input.conversion:null,
      deliverySlots:valid(input.deliverySlots)?input.deliverySlots:null,
      settlementDelayMs:valid(input.settlementDelayMs)?input.settlementDelayMs:null}};
}

// Read-only portfolio view. Each cohort is a separate scenario because the
// same buyer or delivery capacity may appear in multiple Businesses.
function observedPrice(trialId:number|null,now:number):FeasibilityEvidence<number>|null{
  if(trialId===null)return null;
  try{return readSales(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='accepted_proposals'").get())return null;
    const rows=db.prepare<[number,number],{terms:string;acceptedAt:number}>(`
      SELECT terms,acceptedAt FROM accepted_proposals
      WHERE json_extract(terms,'$.experimentId')=? AND acceptedAt<=? ORDER BY acceptedAt DESC`)
      .all(trialId,now);
    const prices=rows.map(r=>({p:JSON.parse(r.terms) as Proposal,at:r.acceptedAt}))
      .filter(r=>r.p.currency==="USD" && Number.isSafeInteger(r.p.priceCents) && r.p.priceCents>0);
    if(!prices.length || new Set(prices.map(r=>r.p.priceCents)).size!==1)return null;
    return {value:prices[0].p.priceCents,source:"Accepted USD proposal for trial "+trialId,observedAt:prices[0].at};
  })??null;}catch{return null;}
}
export function readCommercialFeasibility(now=Date.now()){
  const score=readPortfolioScoreboard(now),funnel=readCommercialFunnel(now);
  const milestone=score.milestones.find(m=>m.deadline!==null && now<=m.deadline)??score.milestones.at(-1);
  if(!milestone)return {availability:"unavailable" as const,cohorts:[]};
  return {availability:funnel.availability,deadline:milestone.deadline,targetCents:milestone.targetCents,
    cohorts:funnel.cohorts.map(c=>{
      const conversion=c.conversion;
      return {businessId:c.businessId,trialId:c.trialId,source:c.source,
        scenario:calculateCommercialFeasibility({now,deadline:milestone.deadline,
          targetCents:milestone.targetCents,settledCents:score.customer.netCents,
          priceUsdCents:observedPrice(c.trialId,now),reachableBuyers:null,deliverySlots:null,settlementDelayMs:null,
          conversion:conversion && c.source?{value:conversion,source:c.source,observedAt:c.until}:null})};
    })};
}
