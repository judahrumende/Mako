import type {DemandEvidence} from "./buying-request-demand.js";
// Qualification describes evidence for an offer. Contact permission is independent.
export type ProspectEvidence = {
  identity:string; source:string; observedAt:number; fit:string; need:string;
  contact:"unknown"|"allowed"|"denied"; intentKey?:string; deadline?:number;
  demand?:DemandEvidence;currentDemand?:DemandEvidence;
  sourceKind?:"request"|"inbound"|"directory"|"signal";
  offerId?:string; fitEvidence?:"supported"|"unsuitable"|"unverified";
  disposition?:string; permission?:string; aliases?:string[]; costCents?:number;
};
export type Qualification = {
  state:"qualified"|"watch"|"expired"|"rejected";
  score:number; reasons:string[]; contact:ProspectEvidence["contact"];
};
const day=86400000;

// Scores are ordinal priorities, not probabilities or permission to contact.
export function qualifyProspect(p:ProspectEvidence,now=Date.now(),offerId?:string):Qualification {
  const reasons:string[]=[];
  const source=p.sourceKind??"unknown";
  const age=now-p.observedAt;
  const explicit=source==="request" || source==="inbound";
  const supported=p.fitEvidence==="supported" && !!p.offerId && (!offerId || p.offerId===offerId);
  const unsuitable=p.fitEvidence==="unsuitable" || (!!offerId && !!p.offerId && p.offerId!==offerId);
  const invalid=["withdrawn","rejected","service no longer approved","expired","superseded"].includes(p.disposition??"");
  reasons.push("Source: "+source+(explicit?" buying request":" evidence"));
  const demand=p.currentDemand??p.demand;
  if(demand)reasons.push(...demand.reasons);
  if(invalid)reasons.push("Source status: "+p.disposition);
  reasons.push("Fit: "+(unsuitable?"unsuitable":supported?"supported for "+p.offerId:"unverified"));
  reasons.push(p.deadline!==undefined
    ? "Deadline: "+(p.deadline<=now?"passed":new Date(p.deadline).toISOString())
    : "No recorded deadline");
  reasons.push(age<0?"Observation is in the future":age>30*day?"Observation older than 30 days":
    age<=7*day?"Observed within 7 days":"Observed within 30 days");
  const result=(state:Qualification["state"],score:number):Qualification=>({state,score,reasons,contact:p.contact});
  if(unsuitable || p.disposition==="rejected" || p.disposition==="withdrawn")return result("rejected",0);
  if(invalid || age<0 || age>30*day || (p.deadline!==undefined && p.deadline<=now))return result("expired",0);
  if(source==="directory")return result("watch",0);
  if(!explicit || !supported)return result("watch",10+(supported?5:0));
  return result("qualified",60+(p.deadline!==undefined && p.deadline-now<=7*day?20:0)+(age<=7*day?10:0));
}
