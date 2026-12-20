import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore,withOperationReadSnapshot} from "./commercial-mandate.js";
import {readPortfolioScoreboard} from "./portfolio-scoreboard.js";
import {readCommercialFunnel} from "./commercial-funnel.js";
import {projectCommercialFeasibility} from "./commercial-feasibility.js";
import {readDiscoveryAccessBatch} from "./discovery-access.js";
import {finderAssignmentsBatch} from "./customer-finder.js";
import {discoverySources} from "./discovery-sources.js";
import {resolveDiscoveryPermissions} from "./discovery-scope.js";

/** One read context for Owner and Chief. Each source remains a separate
 * scenario; overlapping buyers and delivery capacity are never added. */
export function readCommercialProofProjection(now=Date.now()){
  const read=()=>{
  const score=readPortfolioScoreboard(now);
  const funnel=readCommercialFunnel(now);
  const feasibility=projectCommercialFeasibility(score,funnel,now);
  const businessIds=[...new Set(funnel.cohorts.map(c=>c.businessId))];
  const assignments=finderAssignmentsBatch(businessIds);
  const active=new Map(businessIds.map(id=>[id,assignments.get(id)?.status==="active"]));
  const byScope=new Map<string,{businessId:string;sourceId:string}>();
  const add=(businessId:string,sourceId:string)=>byScope.set(JSON.stringify([businessId,sourceId]),{businessId,sourceId});
  for(const c of funnel.cohorts)if(c.source)add(c.businessId,c.source);
  const sources=discoverySources();
  const businesses=new Map<string,Set<string>>();
  if(existsSync(join(fleetDirectory(),"commercial-operation.db"))){
    operationStore(false,db=>{
      if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='discovery_attempts'").get())return;
      const rows=db.prepare<[string,number],{businessId:string;sourceId:string}>(`
        SELECT DISTINCT businessId,sourceId FROM discovery_attempts
        WHERE businessId IN (SELECT value FROM json_each(?)) AND createdAt<=?`).all(JSON.stringify(businessIds),now);
      for(const r of rows)add(r.businessId,r.sourceId);
    });
    const ids=new Set(businessIds);
    for(const source of sources){
      const configured=source.configuredCandidates?.()??source.candidates?.();
      const candidates=new Set((configured??businessIds).filter(id=>ids.has(id)));
      // Only explicit configuration or observed evidence can introduce a
      // source into the projection. An unbound adapter is not a failed source.
      for(const id of configured??[])
        if(ids.has(id))add(id,source.id);
      for(const scope of byScope.values())if(scope.sourceId===source.id)candidates.add(scope.businessId);
      businesses.set(source.id,candidates);
    }
  }
  const permissions=resolveDiscoveryPermissions(sources,businesses,now);
  for(const [sourceId,scopes] of permissions)
    for(const id of scopes.keys())add(id,sourceId);
  const scopes=[...byScope.values()];
  const access=readDiscoveryAccessBatch(scopes.filter(s=>active.get(s.businessId)),now,sources,permissions);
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
