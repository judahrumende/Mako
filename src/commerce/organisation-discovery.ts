import {hasOrganisations,organisationStore,orgDigest} from "./organisation-index.js";
import {siteFeeds} from "./organisation-sites.js";
import {resolveProfiles} from "./global-source.js";
import {approvedServiceIds} from "./service-mandate.js";
import {inSegment} from "./buyer-segment.js";
import type {Profile} from "./shared-discovery.js";
import type {DiscoverySource,SourceScope} from "./discovery-scheduler.js";

type Scope=Profile & {public:boolean};
type Event={scope:string;feed:string;seq:number;externalKey:string;country:string;name:string;
  sector:string|null;detail:string;offer:string;kind:string;url:string;permission:string;observed:number;expires:number};
function profiles(ids:readonly string[]){
  const global=resolveProfiles(ids),approved=approvedServiceIds();
  return new Map(ids.map(id=>[id,{...global.get(id)??{offers:approved,countries:["*"]},public:global.has(id)}]));
}
const current=` FROM org_events e JOIN organisations o USING(scope,feed,externalKey)
  WHERE e.active=1 AND e.expires>@now AND e.offer IS NOT NULL`;
function inventoryBatch(ids:readonly string[],now:number){
  const result=new Map<string,SourceScope>();
  if(!ids.length||!hasOrganisations())return result;
  const resolved=profiles(ids),allowed=new Set(Object.keys(siteFeeds()));
  return organisationStore(false,db=>{
    const epoch=db.prepare("SELECT token FROM org_epoch").pluck().get();
    const groups=new Map<string,Map<string,{seq:number;total:number}>>();
    const rows=db.prepare<{now:number;ids:string},{scope:string;feed:string;offer:string;country:string;seq:number;n:number}>(`
      SELECT scope,feed,e.offer,country,max(e.seq) seq,count(*) n ${current}
      AND (scope='' OR scope IN (SELECT value FROM json_each(@ids))) GROUP BY scope,feed,e.offer,country`);
    for(const r of rows.iterate({now,ids:JSON.stringify(ids)})){
      if(!r.scope&&!allowed.has(r.feed))continue;
      const key=JSON.stringify([r.scope,r.offer]),group=groups.get(key)??new Map<string,{seq:number;total:number}>();
      for(const market of [r.country,"*"]){
        const prev=group.get(market);
        group.set(market,{seq:Math.max(prev?.seq??0,r.seq),total:(prev?.total??0)+r.n});
      }
      groups.set(key,group);
    }
    for(const [id,p] of resolved){
      let seq=0,total=0;
      for(const offer of p.offers)for(const scope of p.public?[id,""]:[id]){
        const group=groups.get(JSON.stringify([scope,offer]));
        if(group)for(const code of p.countries){
          const v=group.get(code);
          if(v){seq=Math.max(seq,v.seq);total+=v.total;}
        }
      }
      if(seq)result.set(id,{key:orgDigest([epoch,id,p])+":"+seq+":"+total,
        permission:"Organisation research only",dailyPages:1000,dailyCostCents:0,pageCostCents:0,intervalMs:1000});
    }
    return result;
  });
}
function events(id:string,p:Scope,now:number,after:number,all=false){
  const live=p.public?new Set(Object.keys(siteFeeds())):new Set<string>();
  return organisationStore(false,db=>{
    db.function("permitted_site",(feed:string)=>+live.has(feed));
    db.function("organisation_fit",(name:string,sector:string|null,detail:string)=>+inSegment(p,name+" "+(sector??""),detail));
    return db.prepare<Record<string,string|number>,Event>(`SELECT e.*,o.name,o.country,o.sector,o.detail,o.url,o.permission
      ${current} AND e.seq>@after AND (scope=@id OR (scope='' AND permitted_site(feed)))
      AND e.offer IN (SELECT value FROM json_each(@offers))
      AND (@world=1 OR country IN (SELECT value FROM json_each(@countries)))
      AND organisation_fit(name,sector,detail) ORDER BY e.seq ${all?"":"LIMIT 501"}`)
      .all({now,after,id,offers:JSON.stringify(p.offers),countries:JSON.stringify(p.countries),world:+p.countries.includes("*")});
  });
}
const key=(row:Event)=>"organisation:"+orgDigest([row.scope,row.feed,row.externalKey]);
export const organisationSource:DiscoverySource={
  id:"organisation-monitor",kind:"signals",localBulk:true,inventoryBatch,
  inventory(id,now){return inventoryBatch([id],now).get(id);},
  retainCursor:(a,b)=>a.split(":")[0]===b.split(":")[0],
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    const now=Date.now(),p=profiles([businessId]).get(businessId)!;
    if((cursor!==null&&!/^\d{1,15}$/.test(cursor))||inventoryBatch([businessId],now).get(businessId)?.key!==scope.key)
      throw Error("Organisation scope changed.");
    const rows=events(businessId,p,now,Number(cursor??0)),page=rows.slice(0,500);
    return {nextCursor:page.length?String(page[page.length-1].seq):cursor,exhausted:rows.length<=500,costCents:0,
      prospects:page.map(r=>({identity:key(r),intentKey:key(r)+":"+r.seq,source:r.url,observedAt:r.observed,
        deadline:r.expires,offerId:r.offer,fit:r.name+" ("+r.country+")",need:(r.kind+" observation: "+r.detail).slice(0,1000),
        sourceKind:"signal" as const,fitEvidence:"unverified" as const,contact:"unknown" as const,permission:r.permission}))};
  }
};
export function organisationDisposition(id:string,now:number){
  let active:Map<string,string>|undefined;
  return (p:{intentKey?:string;identity:string})=>{
    if(!p.intentKey?.startsWith("organisation:"))return;
    if(!active){
      const rows=hasOrganisations()?events(id,profiles([id]).get(id)!,now,0,true):[];
      active=new Map(rows.map(r=>[key(r),key(r)+":"+r.seq]));
    }
    const intent=active.get(p.identity);
    if(intent!==p.intentKey)return {disposition:intent?"superseded":"withdrawn"};
  };
}

// Owner-only directory view. A record can be visible without an active buying signal.
export function organisationPage(id:string,offset:number,query:string,country:string,now=Date.now(),changesOnly=false){
  if(!Number.isSafeInteger(offset)||offset<0||offset>10000000||query.length>100||(country&&!/^[A-Z]{2}$/.test(country)))
    throw Error("Invalid directory search.");
  if(!hasOrganisations())return {records:[],nextOffset:null};
  const p=profiles([id]).get(id)!,sites=siteFeeds();
  const text=query.toLowerCase().trim();
  return organisationStore(false,db=>{
    db.function("org_visible",(feed:string,name:string,sector:string|null,domain:string|null,detail:string|null)=>{
      if(feed.startsWith("site-")&&!Object.hasOwn(sites,feed))return 0;
      const buyer=name+" "+(sector??"");
      return +((buyer+" "+(domain??"")).toLowerCase().includes(text)&&inSegment(p,buyer,detail??""));
    });
    const rows=db.prepare<Record<string,string|number>,{name:string;country:string;feed:string}>(`
      SELECT o.feed,o.name,o.country,o.domain,o.sector,o.url,o.firstSeen,o.lastSeen,o.changedAt,
        ${changesOnly?`e.observed,e.expires,o.detail AS afterText,
          CASE WHEN org_visible(o.feed,o.name,o.sector,o.domain,b.detail) THEN b.detail END AS beforeText,`:""}
        CASE WHEN o.feed='osmExtract' THEN 'OpenStreetMap contributors, ODbL' END attribution,
        CASE WHEN e.previous IS NOT NULL THEN e.kind END changeKind,
        CASE WHEN e.offer IN (SELECT value FROM json_each(@offers)) THEN e.offer END researchOffer
      FROM organisations o LEFT JOIN org_events e ON e.scope=o.scope AND e.feed=o.feed
        AND e.externalKey=o.externalKey AND e.active=1 AND e.expires>@now
      ${changesOnly?"LEFT JOIN org_before b ON b.seq=e.seq":""}
      WHERE ${changesOnly?"e.previous IS NOT NULL AND":""}
        (o.scope=@id OR (@public=1 AND o.scope='')) AND (@country='' OR o.country=@country)
        AND (@world=1 OR o.country IN (SELECT value FROM json_each(@countries)))
        AND org_visible(o.feed,o.name,o.sector,o.domain,o.detail)
      ORDER BY ${changesOnly?"o.changedAt DESC,":""}o.scope,o.feed,o.externalKey LIMIT 51 OFFSET @offset`)
      .all({id,offset,now,country,public:+p.public,offers:JSON.stringify(p.offers),countries:JSON.stringify(p.countries),
        world:+p.countries.includes("*")});
    return {records:rows.slice(0,50),nextOffset:rows.length>50?offset+50:null};
  });
}
