import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {withOperationReadSnapshot} from "./commercial-mandate.js";
import {readPortfolioScoreboard} from "./portfolio-scoreboard.js";
import {readCommercialFunnel} from "./commercial-funnel.js";
import {projectCommercialFeasibility} from "./commercial-feasibility.js";
import {readDiscoveryAccessBatch} from "./discovery-access.js";
import {finderAssignment} from "./customer-finder.js";

/** One read context for Owner and Chief. Each source remains a separate
 * scenario; overlapping buyers and delivery capacity are never added. */
export function readCommercialProofProjection(now=Date.now()){
  const read=()=>{
  const score=readPortfolioScoreboard(now);
  const funnel=readCommercialFunnel(now);
  const feasibility=projectCommercialFeasibility(score,funnel,now);
  const scopes=funnel.cohorts.flatMap(c=>c.source?[{businessId:c.businessId,sourceId:c.source}]:[]);
  const active=new Map<string,boolean>();
  for(const {businessId} of scopes)if(!active.has(businessId))
    active.set(businessId,finderAssignment(businessId)?.status==="active");
  const access=readDiscoveryAccessBatch(scopes.filter(s=>active.get(s.businessId)),now);
  const seen=new Set(access.map(a=>JSON.stringify([a.businessId,a.sourceId])));
  for(const s of scopes)if(!active.get(s.businessId)){
    const key=JSON.stringify([s.businessId,s.sourceId]);
    if(!seen.has(key)){
      access.push({...s,state:"unavailable",observedAt:null});
      seen.add(key);
    }
  }
  return {score,funnel,feasibility,access};
  };
  return existsSync(join(fleetDirectory(),"commercial-operation.db"))?
    withOperationReadSnapshot(read):read();
}
