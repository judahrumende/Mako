import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore,withOperationReadSnapshot} from "./commercial-mandate.js";
import {discoverySources} from "./discovery-sources.js";
import {resolveDiscoveryPermissions,type DiscoveryPermissions} from "./discovery-scope.js";
import type {DiscoverySource} from "./discovery-scheduler.js";

export type DiscoveryAccess={
  businessId:string;sourceId:string;
  state:"available"|"unknown"|"unavailable"|"revoked";observedAt:number|null;
};
type Scope=Pick<DiscoveryAccess,"businessId"|"sourceId">;

// Access is evidence of a completed read under the current permission. The
// registry's permission alone never establishes that a source worked.
export function readDiscoveryAccessBatch(scopes:readonly Scope[],now=Date.now(),
  sources:readonly DiscoverySource[]=discoverySources(),permissions?:DiscoveryPermissions):DiscoveryAccess[]{
  if(!scopes.length)return [];
  const registry=new Map(sources.map(s=>[s.id,s]));
  const unknown=(s:Scope):DiscoveryAccess=>({...s,state:"unknown",observedAt:null});
  const project=()=>{
    const current=permissions??resolveDiscoveryPermissions(sources,groupScopes(),now);
    const withdrawn=new Map<string,ReadonlySet<string>>();
    for(const source of sources){
      if(!source.withdrawnCandidates)continue;
      const ids=scopes.filter(s=>s.sourceId===source.id && !current.get(source.id)?.has(s.businessId)).map(s=>s.businessId);
      if(ids.length)try{withdrawn.set(source.id,source.withdrawnCandidates(ids,now));}catch{}
    }
    const requested=scopes.map(s=>({scope:s,permission:current.get(s.sourceId)?.get(s.businessId)}));
    let last=new Map<string,{scopeKey:string;state:string;createdAt:number}>();
    if(existsSync(join(fleetDirectory(),"commercial-operation.db"))){
      last=operationStore(false,db=>{
        if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='discovery_attempts'").get())return new Map();
        const rows=db.prepare<[string,number],{businessId:string;sourceId:string;scopeKey:string;state:string;createdAt:number}>(`
          WITH requested AS (
            SELECT json_extract(value,'$.businessId') businessId,json_extract(value,'$.sourceId') sourceId
            FROM json_each(?)
          )
          SELECT r.businessId,r.sourceId,a.scopeKey,a.state,a.createdAt FROM requested r
          JOIN discovery_attempts a ON a.rowid=(
            SELECT rowid FROM discovery_attempts
            WHERE businessId=r.businessId AND sourceId=r.sourceId AND createdAt<=? AND state!='not-dispatched'
            ORDER BY createdAt DESC,rowid DESC LIMIT 1
          )`).all(JSON.stringify(scopes),now);
        return new Map(rows.map(r=>[JSON.stringify([r.businessId,r.sourceId]),r]));
      });
    }
    return requested.map(({scope,permission}):DiscoveryAccess=>{
      if(!permission)return {...scope,state:withdrawn.get(scope.sourceId)?.has(scope.businessId)?"revoked":"unavailable",observedAt:null};
      const row=last.get(JSON.stringify([scope.businessId,scope.sourceId]));
      const state=!row?"unknown":row.scopeKey!==permission.key?"revoked":
        row.state!=="complete"?"unavailable":now-row.createdAt>=12*3600000?"unknown":"available";
      return {...scope,state,observedAt:row?.createdAt??null};
    });
  };
  function groupScopes(){
    const grouped=new Map<string,Set<string>>();
    for(const s of scopes){
      if(!registry.has(s.sourceId))continue;
      const ids=grouped.get(s.sourceId)??new Set<string>();
      ids.add(s.businessId);grouped.set(s.sourceId,ids);
    }
    return grouped;
  }
  // An absent store must stay absent during a read.
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db"))){
    const current=permissions??resolveDiscoveryPermissions(sources,groupScopes(),now);
    return scopes.map(s=>current.get(s.sourceId)?.has(s.businessId)?unknown(s):
      {...s,state:"unavailable",observedAt:null});
  }
  try{return withOperationReadSnapshot(project);}catch{return scopes.map(unknown);}
}

export function readDiscoveryAccess(businessId:string,sourceId:string,now=Date.now(),
  sources:readonly DiscoverySource[]=discoverySources()):DiscoveryAccess{
  return readDiscoveryAccessBatch([{businessId,sourceId}],now,sources)[0];
}
