import type { VentureInput } from "./ventures.js";
import type { growthSnapshot } from "./growth-service.js";
import type { salesDemandHistory } from "../sales.js";
import type { readCommercialGrowthPlan } from "./commercial-growth-evidence.js";

type Results={experimentEconomics:Array<{id:number;customers:number;contributionBeforeSharedCostsCents:number}>} & Pick<ReturnType<typeof growthSnapshot>,"reconciled"|"unallocatedCash"|"unallocatedLabor"|"unallocatedPurchases"|"missingTax">;
type Trial=Pick<ReturnType<typeof salesDemandHistory>[number],"id"|"offers"|"minutes"|"pending"|"startedAt"|"closedAt"> &
  Partial<Pick<ReturnType<typeof salesDemandHistory>[number],"market"|"channel"|"offerVersion"|"businessCeilingMills"|"timeLimitMinutes">> &
  {buyerIdentityComplete?:boolean;uniquePermittedExposures?:number};

// The Judge compares records, never a Manager's self-reported earnings.
// A recommendation carries no power to spend, send or retire a team.
export function judgeTrials(results:Results,trials:Trial[],now:number){
  const hold=(reason:string)=>({winner:null,reason,analysis:{uncertainty:"No supported comparative decision.",sensitivity:"A changed offer, market, channel, exposure count, effort or observation window invalidates the comparison.",cheapestNextTest:"Run the smallest permitted cohort with the same frozen offer, market, channel, cost cap and observation window."}});
  if(!results.reconciled || results.unallocatedCash || results.unallocatedLabor || results.unallocatedPurchases || results.missingTax.length)
    return hold("Reconcile costs and tax before comparing offers.");
  const identityComplete=(t:Trial)=>typeof t.market==="string" && !!t.market.trim() &&
    typeof t.channel==="string" && !!t.channel.trim() && typeof t.offerVersion==="string" && !!t.offerVersion.trim() &&
    Number.isSafeInteger(t.businessCeilingMills) && t.businessCeilingMills!>=0 &&
    Number.isSafeInteger(t.timeLimitMinutes) && t.timeLimitMinutes!>0 && t.buyerIdentityComplete===true &&
    Number.isSafeInteger(t.uniquePermittedExposures) && t.uniquePermittedExposures!>0;
  const comparable=trials.filter(t=>identityComplete(t) && t.minutes>0 && !t.pending && (t.closedAt??now)-t.startedAt>=48*3600000);
  if(comparable.length<2)return hold("Missing frozen buyer identity or unique permitted exposure evidence.");
  const cohorts=new Map<string,Set<number>>();
  for(const t of comparable){
    const key=[t.market,t.channel,t.offerVersion,t.businessCeilingMills,
      t.timeLimitMinutes,t.offers,t.uniquePermittedExposures,t.minutes,
      Math.floor(((t.closedAt??now)-t.startedAt)/3600000)].join("/");
    if(!cohorts.has(key))cohorts.set(key,new Set());
    cohorts.get(key)!.add(t.id);
  }
  const baseline=comparable[0];
  if(!baseline)return hold("Waiting for completed quotes and 48 hours of evidence.");
  const group=[...cohorts.values()].sort((a,b)=>b.size-a.size)[0];
  const selected=comparable.filter(t=>group.has(t.id));
  const compared=selected[0];
  const ranked=results.experimentEconomics.filter(e=>group.has(e.id))
    .sort((a,b)=>b.contributionBeforeSharedCostsCents-a.contributionBeforeSharedCostsCents);
  if(ranked.length<2)return hold("No equivalent test with the same quote count and effort.");
  const [first,second]=ranked;
  if(!first.customers || first.contributionBeforeSharedCostsCents<=0 ||
     first.contributionBeforeSharedCostsCents===second.contributionBeforeSharedCostsCents)
    return hold("No unique profitable leader with verified demand.");
  const margin=first.contributionBeforeSharedCostsCents-second.contributionBeforeSharedCostsCents;
  return {winner:first.id,reason:"Test "+first.id+" leads by A$"+
    (margin/100).toFixed(2)+
    " before shared costs. Validate again without spending.",analysis:{uncertainty:"Small observed cohort; the margin may not repeat.",
      sensitivity:"The leader changes if its contribution advantage falls by A$"+(margin/100).toFixed(2)+" or more.",
      cheapestNextTest:"Repeat the same frozen offer, market, channel, exposure count and effort for an equal window.",
      compared:{market:compared.market,channel:compared.channel,offerVersion:compared.offerVersion,
        exposures:compared.uniquePermittedExposures,minutes:compared.minutes,
        windowHours:Math.floor(((compared.closedAt??now)-compared.startedAt)/3600000)}}};
}

// Use the full active portfolio for comparison, independent of the Sales
// history page. A linked order alone cannot establish a paying customer.
export function judgePortfolio(results:Results,inputs:VentureInput[],now:number,growthPlan?:ReturnType<typeof readCommercialGrowthPlan>){
  const trials:Trial[]=[];
  const experimentEconomics:Results["experimentEconomics"]=[];
  for(const v of inputs){
    if(!v.key.startsWith("demand:")||v.pending||v.netCents===null)continue;
    const id=Number(v.key.slice(7));
    trials.push({id,offers:v.exposure,startedAt:v.startedAt,closedAt:v.endedAt??null,
      minutes:v.minutes??0,pending:0,market:v.market,channel:v.channel,offerVersion:v.offerVersion,
      businessCeilingMills:v.costCapMills,timeLimitMinutes:v.timeLimitMinutes,
      buyerIdentityComplete:v.buyerIdentityComplete,uniquePermittedExposures:v.uniquePermittedExposures});
    experimentEconomics.push({id,customers:Number(v.netCents>0 && !!v.orders),
      contributionBeforeSharedCostsCents:v.netCents});
  }
  const comparison=judgeTrials({...results,experimentEconomics},trials,now);
  const summary=growthPlan ? " Growth review: "+growthPlan.plans.filter(p=>p.plan.decision==="review expansion").length+
    " of "+growthPlan.plans.length+" scoped plans merit review. Expansion requires separate authority." : "";
  return {...comparison,reason:comparison.reason+summary,growthPlan:growthPlan??null};
}
