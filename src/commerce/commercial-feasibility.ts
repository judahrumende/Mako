import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {readCommercialFunnel,readCommercialFunnelPage,readScopedCommercialFunnel,type CommercialFunnelScope} from "./commercial-funnel.js";
import {readPortfolioScoreboard} from "./portfolio-scoreboard.js";
import {operationStore} from "./commercial-mandate.js";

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
const maxAge=30*86400000;
function currentObservation(at:unknown,now:number):at is number{
  return natural(at) && at>0 && at<=now && now-at<maxAge;
}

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
  if(!sample || !sample.exposed || !currentObservation(input.conversion?.observedAt,now))
    missing.push("current observed conversion sample");
  if(slots===null)missing.push("available delivery slots");
  if(delay===null)missing.push("time to settlement");
  let ceilingCents:number|null=null,scenarioOrders:number|null=null;
  let limitingFactor:"unknown"|"settlement"|"delivery"|"conversion"|"reach"="unknown";
  if(!missing.length && deadline!==null && price!==null && reachable!==null && slots!==null &&
     delay!==null && sample && sample.exposed>0){
    const converted=Number(BigInt(reachable)*BigInt(sample.paid)/BigInt(sample.exposed));
    const inTime=now<=deadline && delay<=deadline-now;
    const orders=inTime?Math.min(converted,slots):0;
    const cents=BigInt(orders)*BigInt(price);
    if(cents>BigInt(Number.MAX_SAFE_INTEGER)){
      missing.push("scenario amount within safe range");
    }else{
      scenarioOrders=orders;
      ceilingCents=Number(cents);
      limitingFactor=!inTime?"settlement":slots<converted?"delivery":
        sample.paid<sample.exposed?"conversion":"reach";
    }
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
export type PlanningScope={businessId:string;trialId:number;source:string;deadline:number};
export type PlanningEvidence={reachableBuyers:FeasibilityEvidence<number>|null;
  deliverySlots:FeasibilityEvidence<number>|null;settlementDelayMs:FeasibilityEvidence<number>|null};
// Counts larger than this cannot be useful for a local first-order plan.
const maxPlanningCount=1_000_000_000;
const keys=["reachableBuyers","deliverySlots","settlementDelayMs"] as const;
function planningScope(scope:PlanningScope,now:number){
  const score=readPortfolioScoreboard(now);
  const milestone=score.milestones.find(m=>m.deadline!==null && now<=m.deadline)??score.milestones.at(-1);
  if(!scope || !natural(scope.trialId) || typeof scope.source!=="string" || !scope.source ||
    !natural(scope.deadline) || scope.deadline!==milestone?.deadline ||
    typeof scope.businessId!=="string" || !scope.businessId)return null;
  const funnel=readScopedCommercialFunnel(scope,now);
  return funnel.availability==="available"?funnel.cohorts[0]??null:null;
}
function currentEvidence(e:FeasibilityEvidence<number>|null,now:number){
  return !!e && natural(e.value) && natural(e.observedAt) && e.observedAt>0 &&
    e.observedAt<=now && now-e.observedAt<maxAge && typeof e.source==="string" &&
    !!e.source.trim() && e.source.length<=1000;
}
// Owner observations are planning inputs only. Each revision replaces the
// complete previous snapshot, including any values explicitly cleared.
export function recordPlanningEvidence(scope:PlanningScope,evidence:PlanningEvidence,now=Date.now()){
  const cohort=planningScope(scope,now);
  if(!cohort || !evidence || keys.some(k=>evidence[k]!==null && !currentEvidence(evidence[k],now)) ||
    (evidence.reachableBuyers?.value??0)>maxPlanningCount || (evidence.deliverySlots?.value??0)>maxPlanningCount)
    throw Error("Provide current sourced evidence within the planning limits for an existing cohort and deadline.");
  const price=cohort.priceUsdCents?.value;
  const counts=[evidence.reachableBuyers?.value,evidence.deliverySlots?.value].filter((n):n is number=>n!==undefined);
  // Bound the largest possible order count even if observed conversion rises.
  if(price!==undefined && counts.length && BigInt(Math.min(...counts))*BigInt(price)>BigInt(Number.MAX_SAFE_INTEGER))
    throw Error("The proposed scenario exceeds the safe amount range.");
  operationStore(true,db=>{
    db.exec(`CREATE TABLE IF NOT EXISTS commercial_planning_evidence(
      id INTEGER PRIMARY KEY,businessId TEXT NOT NULL,trialId INTEGER NOT NULL,
      source TEXT NOT NULL,deadline INTEGER NOT NULL,recordedAt INTEGER NOT NULL,evidence TEXT NOT NULL)`);
    db.prepare("INSERT INTO commercial_planning_evidence(businessId,trialId,source,deadline,recordedAt,evidence) VALUES(?,?,?,?,?,?)")
      .run(scope.businessId,scope.trialId,scope.source,scope.deadline,now,JSON.stringify(evidence));
  });
}
type EvidenceState="current"|"stale"|"unknown"|"unavailable";
type PlanningRead={evidence:PlanningEvidence|null;states:Record<typeof keys[number],EvidenceState>};
const emptyStates=(state:EvidenceState)=>({reachableBuyers:state,deliverySlots:state,settlementDelayMs:state});
const scopeKey=(s:PlanningScope)=>JSON.stringify([s.businessId,s.trialId,s.source,s.deadline]);
// Read the latest revision of each scope in one connection. Old revisions
// remain in the store and an explicit null in the latest revision stays null.
function planningEvidenceBatch(deadline:number|null,now:number,scopes:readonly PlanningScope[]){
  const result={available:true,plans:new Map<string,PlanningRead>()};
  if(deadline===null || !scopes.length || !existsSync(join(fleetDirectory(),"commercial-operation.db")))return result;
  try{
    return operationStore(false,db=>{
      if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='commercial_planning_evidence'").get())return result;
      const rows=db.prepare<[number,number,string],PlanningScope & {evidence:string}>(`
        SELECT businessId,trialId,source,deadline,evidence FROM (
          SELECT *,row_number() OVER(PARTITION BY businessId,trialId,source,deadline ORDER BY id DESC) rn
          FROM commercial_planning_evidence WHERE deadline=? AND recordedAt<=?
          AND (businessId,trialId,source) IN (
            SELECT json_extract(value,'$.businessId'),json_extract(value,'$.trialId'),json_extract(value,'$.source')
            FROM json_each(?))
        ) WHERE rn=1`).all(deadline,now,JSON.stringify(scopes));
      for(const row of rows){
        try{
          const raw=JSON.parse(row.evidence) as PlanningEvidence;
          const evidence={} as PlanningEvidence,states=emptyStates("unknown");
          for(const k of keys){
            const e=raw[k];
            if(currentEvidence(e,now) && (k==="settlementDelayMs" || e!.value<=maxPlanningCount)){
              evidence[k]=e;states[k]="current";
            }else{
              evidence[k]=null;
              if(e && natural(e.observedAt) && e.observedAt>0 && e.observedAt<=now && now-e.observedAt>=maxAge)
                states[k]="stale";
              else if(e!==null)states[k]="unavailable";
            }
          }
          result.plans.set(scopeKey(row),{evidence,states});
        }catch{result.plans.set(scopeKey(row),{evidence:null,states:emptyStates("unavailable")});}
      }
      return result;
    });
  }catch{
    // A failed read is distinct from a confirmed absence of planning records.
    result.available=false;
    return result;
  }
}
type Score=ReturnType<typeof readPortfolioScoreboard>;
type Funnel=ReturnType<typeof readCommercialFunnel>;
export function projectCommercialFeasibility(score:Score,funnel:Funnel,now:number){
  const milestone=score.milestones.find(m=>m.deadline!==null && now<=m.deadline)??score.milestones.at(-1);
  if(!milestone)return {availability:"unavailable" as const,cohorts:[]};
  const planningScopes=funnel.cohorts.flatMap(c=>
    c.trialId!==null && c.source && milestone.deadline!==null
      ?[{businessId:c.businessId,trialId:c.trialId,source:c.source,deadline:milestone.deadline}]:[]);
  const planningRead=planningEvidenceBatch(milestone.deadline,now,planningScopes);
  return {availability:funnel.availability,deadline:milestone.deadline,targetCents:milestone.targetCents,
    cohorts:funnel.cohorts.map(c=>{
      const scope=c.trialId!==null && c.source && milestone.deadline!==null?
        {businessId:c.businessId,trialId:c.trialId,source:c.source,deadline:milestone.deadline}:null;
      const plan=scope?planningRead.plans.get(scopeKey(scope)):undefined;
      const planning=plan?.evidence;
      const scenario=calculateCommercialFeasibility({now,deadline:milestone.deadline,
        targetCents:milestone.targetCents,settledCents:milestone.correctedCents,
        priceUsdCents:c.priceUsdCents,reachableBuyers:planning?.reachableBuyers??null,
        deliverySlots:planning?.deliverySlots??null,settlementDelayMs:planning?.settlementDelayMs??null,
        conversion:c.conversion && c.source && c.conversionObservedAt!==null && c.conversionObservedAt!==undefined?
          {value:c.conversion,source:c.source,observedAt:c.conversionObservedAt}:null});
      const conversionState:EvidenceState=c.source && c.conversion && c.conversion.exposed>0 &&
        currentObservation(c.conversionObservedAt,now)?"current":
        c.source && c.conversion && c.conversion.exposed>0 && natural(c.conversionObservedAt) &&
        c.conversionObservedAt>0 && c.conversionObservedAt<=now && now-c.conversionObservedAt>=maxAge?"stale":"unknown";
      return {businessId:c.businessId,trialId:c.trialId,source:c.source,planningScope:scope,
        evidenceStates:{...(plan?.states??emptyStates(planningRead.available?"unknown":"unavailable")),
          priceUsdCents:c.priceEvidenceState??(c.priceUsdCents?"current":"unknown"),
          conversion:conversionState},scenario};
    })};
}
export function readCommercialFeasibility(now=Date.now()){
  return projectCommercialFeasibility(readPortfolioScoreboard(now),readCommercialFunnel(now),now);
}
export function readCommercialFeasibilityPage(offset:number,limit:number,now=Date.now()){
  const funnel=readCommercialFunnelPage(offset,limit,now);
  return {...projectCommercialFeasibility(readPortfolioScoreboard(now),funnel,now),total:funnel.total};
}
export function readCommercialFeasibilityDetail(scope:CommercialFunnelScope & {deadline:number|null},now=Date.now()){
  if(!scope || scope.deadline!==null && !natural(scope.deadline))throw Error("Invalid planning scope.");
  const funnel=readScopedCommercialFunnel(scope,now);
  if(funnel.availability==="unavailable")throw Error("Commercial cohort evidence is unavailable.");
  const result=projectCommercialFeasibility(readPortfolioScoreboard(now),funnel,now);
  if(!("deadline" in result) || result.deadline!==scope.deadline)return null;
  return result.cohorts.find(c=>c.businessId===scope.businessId && c.trialId===scope.trialId &&
    c.source===scope.source)??null;
}
