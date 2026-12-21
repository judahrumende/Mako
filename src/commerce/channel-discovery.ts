import {organisationDisposition} from "./organisation-discovery.js";
import {inSegment} from "./buyer-segment.js";
import {createHash} from "node:crypto";
import type {DiscoverySource,SourceScope} from "./discovery-scheduler.js";
import {channelCurrent,channelRows,channelStates} from "./channel-evidence.js";
import {resolveProfiles} from "./global-source.js";
import {configuredSiteIds,siteScopes} from "./channel-websites.js";
import {approvedServiceIds} from "./service-mandate.js";

const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
function profiles(ids:readonly string[]){
  const global=resolveProfiles(ids),approved=approvedServiceIds();
  return new Map(ids.map(id=>[id,{...(global.get(id)??{offers:approved,countries:["*"]}),allowPublic:global.has(id)}]));
}
function inventoryBatch(ids:readonly string[],now:number){
  const result=new Map<string,SourceScope>();
  const resolved=profiles(ids),states=channelStates(ids,now,resolved);
  if(!states.size)return result;
  const scopes=siteScopes();
  for(const [id,p] of resolved){
    const state=states.get(id);
    if(state?.max)result.set(id,{key:hash([id,p,scopes.get(id)?.sort()])+":"+state.max+":"+state.count,permission:"Scoped channel research",
      dailyPages:1000,dailyCostCents:0,pageCostCents:0,intervalMs:1000});
  }
  return result;
}
export const channelSource:DiscoverySource={
  id:"channel-research",kind:"signals",localBulk:true,inventoryBatch,
  inventory(id,now){return inventoryBatch([id],now).get(id);},
  retainCursor:(a,b)=>a.split(":")[0]===b.split(":")[0],
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    if(cursor!==null && !/^\d{1,15}$/.test(cursor))throw Error("Invalid channel cursor.");
    const p=profiles([businessId]).get(businessId)!;
    if(inventoryBatch([businessId],Date.now()).get(businessId)?.key!==scope.key)throw Error("Channel scope changed.");
    const rows=channelRows(businessId,Date.now(),p.offers,p.countries,Number(cursor??0),p.allowPublic),page=rows.slice(0,500);
    const sites=page.some(r=>r.scope && r.id.startsWith("site-"))?configuredSiteIds(businessId):new Set<string>();
    return {costCents:0,nextCursor:page.length?String(page[page.length-1].seq):cursor,exhausted:rows.length<=500,
      prospects:page.filter(r=>(!r.scope || !r.id.startsWith("site-") || sites.has(r.id)) && inSegment(p,r.buyer,r.title+" "+r.evidence)).map(r=>({
        identity:"channel-buyer:"+hash([r.channel,r.buyerId]),source:r.url,observedAt:r.observed,
        intentKey:"channel:"+hash([r.scope,r.channel,r.id]),deadline:r.expires,offerId:r.offer,
        fit:r.buyer+" ("+r.country+", "+r.locale+")",need:("Research evidence from "+r.channel+": "+r.title+" · "+r.evidence).slice(0,1000),
        sourceKind:"signal" as const,fitEvidence:"unverified" as const,contact:"unknown" as const,permission:r.permission
      }))};
  }
};
export function channelDisposition(id:string,now:number){
  const organisation=organisationDisposition(id,now);
  let active:Map<string,number>|undefined;
  return (p:{intentKey?:string;observedAt:number;identity:string})=>{
    if(!p.intentKey?.startsWith("channel:"))return organisation(p);
    if(!active){
      const profile=profiles([id]).get(id)!;
      active=channelCurrent(id,now,profile.offers,profile.countries,profile.allowPublic,configuredSiteIds(id),profile);
    }
    const at=active.get(p.intentKey.slice(8));
    if(at===undefined)return {disposition:"withdrawn"};
    if(at!==p.observedAt)return {disposition:"superseded"};
  };
}
