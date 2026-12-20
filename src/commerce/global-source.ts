import {parseSegment} from "./buyer-segment.js";
import {readSales} from "../sales-store.js";
import {operationStore} from "./commercial-mandate.js";
import {createHash} from "node:crypto";
import {existsSync,readFileSync,statSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {approvedServiceIds} from "./service-mandate.js";
import type {DiscoverySource,SourceScope} from "./discovery-scheduler.js";
import {currentNotices,publicPage,routeProfiles,type Profile} from "./shared-discovery.js";

// Use a file because a fleet of thousands can exceed the OS environment limit.
// An explicit per-Business entry (including null) overrides the fleet default.
export function globalBindings(){
  const path=join(fleetDirectory(),"global-discovery.json");
  if(!existsSync(path))return "automatic";
  try{
    if(statSync(path).size>4*1024*1024)return;
    const settings:unknown=JSON.parse(readFileSync(path,"utf8"));
    if(settings && typeof settings==="object" && !Array.isArray(settings))return settings as Record<string,unknown>;
  }catch{}
}
function assignedProfiles(ids:readonly string[],approved:string[]){
  const out=new Map<string,Profile>();
  if(!approved.length)return out;
  const trials=operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ventures'").get())return [];
    const bound=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='discovery_trial_bindings'").get();
    return db.prepare<[string],{id:string;key:string;trial:number|null;service:string|null}>(`
      SELECT v.id,v.key,${bound?"b.trialId trial,b.serviceId service":"NULL trial,NULL service"}
      FROM ventures v ${bound?"LEFT JOIN discovery_trial_bindings b ON b.businessId=v.id AND b.enabled=1":""}
      WHERE v.state!='retired' AND (v.key LIKE 'demand:%' OR v.key LIKE 'method-%')
      AND v.id IN (SELECT value FROM json_each(?))`
    ).all(JSON.stringify(ids));
  });
  const scoped:typeof trials=[];
  for(const row of trials){
    if(row.trial!==null)scoped.push({...row,key:"demand:"+row.trial});
    else if(row.key.startsWith("method-"))out.set(row.id,{offers:approved,countries:["*"]});
    else scoped.push(row);
  }
  if(!scoped.length)return out;
  readSales(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_experiments'").get())return;
    const now=Date.now();
    const offers=db.prepare<[string,number,number],{id:string;serviceId:string}>(`
      SELECT json_extract(v.value,'$.id') id,d.serviceId FROM json_each(?) v
      JOIN demand_experiments d ON 'demand:'||d.id=json_extract(v.value,'$.key')
      WHERE d.closedAt IS NULL AND d.serviceId IS NOT NULL AND d.automaticStop=0 AND d.startedAt<=? AND d.startedAt>?
        AND (json_extract(v.value,'$.service') IS NULL OR d.serviceId=json_extract(v.value,'$.service'))`).all(JSON.stringify(scoped),now,now-14*86400000);
    for(const row of offers)if(approved.includes(row.serviceId))out.set(row.id,{offers:[row.serviceId],countries:["*"]});
  });
  return out;
}
export function resolveProfiles(ids:readonly string[]){
  const out=new Map<string,Profile>(),bindings=globalBindings();
  if(!bindings || !ids.length)return out;
  const approved=approvedServiceIds();
  if(bindings==="automatic")return assignedProfiles(ids,approved);
  for(const id of ids){
    const raw=Object.hasOwn(bindings,id)?bindings[id]:bindings["*"];
    if(!raw || typeof raw!=="object")continue;
    const {offers,countries}=raw as Profile;
    if(!Array.isArray(offers)||!Array.isArray(countries)||!countries.length||countries.length>250||
      !countries.every(x=>typeof x==="string" && /^(?:[A-Z]{2}|\*)$/.test(x))||
      (countries.includes("*") && countries.length!==1))continue;
    const segment=parseSegment(raw as Profile);
    if(!segment)continue;
    const allowed=approved.filter(x=>offers.includes(x));
    if(allowed.length)out.set(id,{...segment,offers:allowed,countries:[...new Set(countries)].sort()});
  }
  return out;
}
function inventoryBatch(ids:readonly string[],now:number){
  const result=new Map<string,SourceScope>();
  for(const [id,key] of routeProfiles(resolveProfiles(ids),now)){
    result.set(id,{key,permission:"Public procurement research only",dailyPages:1000,
      dailyCostCents:0,pageCostCents:0,intervalMs:1000});
  }
  return result;
}
export const globalSource:DiscoverySource={
  id:"global-procurement",kind:"tenders",localBulk:true,inventoryBatch,
  inventory(id,now){return inventoryBatch([id],now).get(id);},
  retainCursor:(before,after)=>before.split(":")[0]===after.split(":")[0],
  async read({businessId,cursor,scope,signal}){
    signal.throwIfAborted();
    const profiles=resolveProfiles([businessId]),p=profiles.get(businessId),now=Date.now();
    if(!p || routeProfiles(profiles,now).get(businessId)!==scope.key ||
      (cursor!==null && !/^\d{1,15}$/.test(cursor)))throw Error("Global discovery scope changed.");
    const rows=publicPage(p,Number(cursor??0),now),page=rows.slice(0,500);
    return {costCents:0,nextCursor:page.length?String(page[page.length-1].seq):cursor,exhausted:rows.length<=500,
      prospects:page.map(r=>({
        identity:"procurement:"+createHash("sha256").update(r.buyerId).digest("hex"),
        source:r.url,observedAt:r.observed,deadline:r.deadline,intentKey:"global:"+r.id,
        fit:r.buyer+" ("+r.country+")",need:("Unverified opportunity. Check scope and eligibility. "+r.title).slice(0,1000),offerId:r.offer,contact:"unknown" as const,
        sourceKind:"signal" as const,fitEvidence:"unverified" as const,permission:scope.permission
      }))};
  }
};

export function globalDisposition(id:string,now:number){
  let active:Map<string,number>|undefined;
  return (p:{intentKey?:string;observedAt:number;identity:string})=>{
    if(!p.intentKey?.startsWith("global:") || !p.identity.startsWith("procurement:"))return;
    if(!active){
      const profile=resolveProfiles([id]).get(id);
      active=profile?currentNotices(profile,now):new Map();
    }
    const at=active.get(p.intentKey.slice(7));
    if(at===undefined)return {disposition:"withdrawn"};
    if(at!==p.observedAt)return {disposition:"superseded"};
  };
}
