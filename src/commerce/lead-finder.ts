import type { ProspectEvidence } from "./prospect-qualification.js";

// Research priority is independent of qualification and contact authority.
// Only recorded structured evidence contributes to the score.
export function leadResearchRank(e:ProspectEvidence, now:number) {
  const fresh=now>=e.observedAt && now-e.observedAt<=30*86400000 &&
    (e.deadline===undefined || e.deadline>now);
  const usable=fresh && !["withdrawn","rejected","expired","superseded","service no longer approved"].includes(e.disposition??"");
  const fit=!usable || e.fitEvidence==="unsuitable" ? 0 :
    e.fitEvidence==="supported" && e.offerId ? 9 : e.fitEvidence==="unverified" ? 4 : 2;
  const signal=!usable ? 0 : e.sourceKind==="request" || e.sourceKind==="inbound" ?
    (e.deadline!==undefined ? 10 : 8) : e.sourceKind==="signal" ? 5 : 2;
  const reach=!usable || e.contact==="denied" ? 1 : e.contact==="allowed" ? 8 : 3;
  const score=fit<3 ? 0 : 4*fit+4*signal+2*reach;
  return {score,fit,signal,reach};
}

export type ResearchRow = {
  buyerId:string; firstSeenAt:number; evidence:ProspectEvidence;
  buyerDisposition:string; qualification:{state:string;score:number;reasons:string[];contact:ProspectEvidence["contact"]};
};

// A bounded sample of observed evidence supports a provisional profile.
// Qualification is an intermediate outcome and cannot establish customer value.
export function leadResearchBrief(rows:ResearchRow[], now:number, priorities:ReadonlyMap<string,number>=new Map()) {
  const counts={sample:rows.length,qualified:0,watch:0,rejected:0,expired:0};
  const offers=new Map<string,{observed:number;qualified:number}>();
  for(const row of rows){
    const state=row.qualification.state;
    if(state==="qualified" || state==="watch" || state==="rejected" || state==="expired")counts[state]++;
    const id=row.evidence.offerId;
    if(!id)continue;
    const value=offers.get(id)??{observed:0,qualified:0};
    value.observed++;
    if(state==="qualified")value.qualified++;
    offers.set(id,value);
  }
  const shortlist=rows.map(row=>({row,research:leadResearchRank(row.evidence,now)}))
    .filter(({research})=>research.score>0)
    .sort((a,b)=>(b.research.score+(priorities.get(b.row.evidence.offerId??"")??0))-(a.research.score+(priorities.get(a.row.evidence.offerId??"")??0)) ||
      b.row.qualification.score-a.row.qualification.score ||
      b.row.evidence.observedAt-a.row.evidence.observedAt ||
      a.row.buyerId.localeCompare(b.row.buyerId))
    .slice(0,10);
  return {
    profile:{basis:"bounded Finder evidence, provisional",...counts,
      paidCustomerProfile:"See separately linked verified payment sample when available",
      offers:[...offers].sort(([a],[b])=>a.localeCompare(b)).map(([offerId,stats])=>({offerId,...stats}))},
    shortlist,
    watch:rows.filter(row=>row.qualification.state==="watch" &&
      leadResearchRank(row.evidence,now).score===0).slice(0,5)
  };
}
