import {inSegment,type Segment} from "./buyer-segment.js";
import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {operationStore} from "./commercial-mandate.js";
import {finderAssignment} from "./customer-finder.js";
import {publicSource} from "../sales-store.js";
import {approvedServiceIds} from "./service-mandate.js";
import {researchMatch} from "./research-match.js";
import {resolveProfiles} from "./global-source.js";
import {configuredSiteIds} from "./channel-websites.js";

export const channelNames=["community","freelance","github","jobs","ecommerce","website","search","reviews"] as const;
export type ChannelName=typeof channelNames[number];
export type ChannelEvidence={
  channel:ChannelName; id:string; buyerId:string; buyer:string; country:string; locale:string;
  title:string; url:string; published:number; expires:number; evidence:string;
  strength:"request"|"signal"|"aggregate";
};
type Stored=ChannelEvidence & {seq:number; scope:string; observed:number; offer:string; permission:string};
const day=86400000;
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const present=(db:Database.Database)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='channel_evidence'").get();
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS channel_evidence(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT NOT NULL,channel TEXT NOT NULL,id TEXT NOT NULL,
    buyerId TEXT NOT NULL,buyer TEXT NOT NULL,country TEXT NOT NULL,locale TEXT NOT NULL,title TEXT NOT NULL,
    url TEXT NOT NULL,published INTEGER NOT NULL,expires INTEGER NOT NULL,evidence TEXT NOT NULL,
    strength TEXT NOT NULL,observed INTEGER NOT NULL,offer TEXT NOT NULL,permission TEXT NOT NULL,
    fingerprint TEXT NOT NULL,UNIQUE(scope,channel,id));
    CREATE INDEX IF NOT EXISTS channel_scope ON channel_evidence(scope,seq);
    CREATE INDEX IF NOT EXISTS channel_offer ON channel_evidence(offer,country,seq);
    CREATE TABLE IF NOT EXISTS channel_refresh(channel TEXT PRIMARY KEY,at INTEGER NOT NULL);
  `);
}
function clean(v:unknown,max:number,empty=false){
  if(typeof v!=="string" || (!empty && !v.trim()) || v.length>max || /[\x00-\x1f\x7f]/.test(v))throw Error("Invalid channel evidence text.");
  return v.trim();
}
function parse(raw:unknown,channel:ChannelName,now:number):ChannelEvidence{
  if(!raw || typeof raw!=="object")throw Error("Invalid channel evidence.");
  const r=raw as Record<string,unknown>;
  if(r.channel!==channel || (r.strength!=="request" && r.strength!=="signal" && r.strength!=="aggregate") ||
    !Number.isSafeInteger(r.published) || !Number.isSafeInteger(r.expires) ||
    Number(r.published)<=0 || Number(r.published)>now || Number(r.expires)<=Number(r.published))throw Error("Invalid channel evidence dates or kind.");
  const country=clean(r.country,2),locale=clean(r.locale,35);
  if(!/^[A-Z]{2}$/.test(country) || !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(locale))throw Error("Invalid country or locale.");
  const strength=r.strength;
  const buyerId=clean(r.buyerId,160,strength==="aggregate"),buyer=clean(r.buyer,200,strength==="aggregate");
  if(strength==="aggregate" && (buyerId || buyer))throw Error("Aggregate research cannot identify buyers.");
  if(strength!=="aggregate" && (!buyerId || !buyer))throw Error("Named buyer evidence is required.");
  if((channel==="search" || channel==="reviews") && strength!=="aggregate")throw Error("Search and review research must remain aggregate.");
  const url=publicSource(r.url);
  if(url.length>450)throw Error("Channel URL too long.");
  return {channel,id:clean(r.id,160),buyerId,buyer,country,locale,title:clean(r.title,400),url,
    published:Number(r.published),expires:Number(r.expires),evidence:clean(r.evidence,900),strength};
}
function writeRows(db:Database.Database,scope:string,channel:ChannelName,raw:readonly unknown[],
  permission:string,now:number,replace:boolean){
  const approved=approvedServiceIds();
  const rows=raw.map(r=>parse(r,channel,now));
  const unique=new Set(rows.map(r=>r.id));
  if(unique.size!==rows.length)throw Error("Duplicate channel evidence IDs.");
  const get=db.prepare<[string,string,string],{fingerprint:string}>(
    "SELECT fingerprint FROM channel_evidence WHERE scope=? AND channel=? AND id=?");
  const remove=db.prepare("DELETE FROM channel_evidence WHERE scope=? AND channel=? AND id=?");
  const insert=db.prepare(`INSERT INTO channel_evidence(scope,channel,id,buyerId,buyer,country,locale,title,url,
    published,expires,evidence,strength,observed,offer,permission,fingerprint) VALUES(
    @scope,@channel,@id,@buyerId,@buyer,@country,@locale,@title,@url,@published,@expires,@evidence,@strength,
    @observed,@offer,@permission,@fingerprint)`);
  let changed=0,retired=0;
  if(replace){
    const existing=db.prepare<[string,string],{id:string}>(
      "SELECT id FROM channel_evidence WHERE scope=? AND channel=?").all(scope,channel);
    for(const old of existing)if(!unique.has(old.id))retired+=remove.run(scope,channel,old.id).changes;
  }
  for(const r of rows){
    const offer=researchMatch(r.title+" "+r.evidence,approved)??"";
    const fingerprint=hash([r,permission,offer]);
    if(get.get(scope,channel,r.id)?.fingerprint===fingerprint)continue;
    remove.run(scope,channel,r.id);
    insert.run({...r,scope,observed:now,offer,permission,fingerprint});
    changed++;
  }
  return {changed,retired,accepted:rows.length};
}

export function publishChannelFeed(channel:ChannelName,rows:readonly ChannelEvidence[],now=Date.now()){
  if(!channelNames.includes(channel) || rows.length>5000)throw Error("Invalid public channel sample.");
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const result=writeRows(db,"",channel,rows,"Public research from the linked source",now,true);
      db.prepare("INSERT OR REPLACE INTO channel_refresh VALUES(?,?)").run(channel,now);
      return result;
    }).immediate();
  });
}

export function importChannelEvidence(input:Record<string,unknown>,now=Date.now()){
  const businessId=clean(input.businessId,100),channel=input.channel as ChannelName;
  if(input.confirmed!==true || !finderAssignment(businessId) || !channelNames.includes(channel) ||
    !Array.isArray(input.records) || !input.records.length || input.records.length>500)throw Error("Confirm the Business and permitted channel research.");
  const permission=clean(input.permission,300);
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>writeRows(db,businessId,channel,input.records as unknown[],permission,now,false)).immediate();
  });
}

export function channelResearchSummary(businessId:string,managerId:string,now=Date.now()){
  if(finderAssignment(businessId)?.managerId!==managerId)throw Error("Manager scope denied.");
  const global=resolveProfiles([businessId]).get(businessId);
  const offers=global?.offers??approvedServiceIds(),countries=global?.countries??["*"];
  return operationStore(false,db=>{
    if(!present(db))return [];
    const topic={needTerms:global?.needTerms,excludeTerms:global?.excludeTerms};
    db.function("channel_segment",(title:string,evidence:string)=>+inSegment(topic,"",title+" "+evidence));
    const rows=db.prepare<{id:string;public:number;fresh:number;now:number;offers:string;countries:string;world:number;sites:string},
      {channel:ChannelName;title:string;url:string;evidence:string;locale:string;published:number;n:number;pages:number}>(`
      WITH visible AS (
        SELECT channel,title,url,evidence,locale,published,seq,offer,lower(trim(title)) topic
        FROM channel_evidence WHERE strength='aggregate' AND channel_segment(title,evidence) AND expires>@now AND published>=@now-2592000000
          AND (scope=@id OR (scope='' AND @public=1 AND EXISTS(
            SELECT 1 FROM channel_refresh f WHERE f.channel=channel_evidence.channel AND f.at>@fresh)))
          AND (id NOT LIKE 'site-%' OR id IN (SELECT value FROM json_each(@sites)))
          AND offer IN (SELECT value FROM json_each(@offers))
          AND (@world=1 OR country IN (SELECT value FROM json_each(@countries)))
      ), repeated AS (
        SELECT offer,topic,count(DISTINCT url) pages FROM visible WHERE channel='reviews'
        GROUP BY offer,topic HAVING count(DISTINCT url)>1
      ), ranked AS (
        SELECT v.*,coalesce(r.pages,0) pages,count(*) OVER(PARTITION BY channel) n,
          row_number() OVER(PARTITION BY channel ORDER BY r.pages DESC,published DESC,seq DESC) rn
        FROM visible v LEFT JOIN repeated r ON v.channel='reviews' AND v.offer=r.offer AND v.topic=r.topic
      ) SELECT * FROM ranked WHERE rn<=3 ORDER BY channel,rn`)
      .all({id:businessId,public:+!!global,fresh:now-86400000,now,offers:JSON.stringify(offers),
        countries:JSON.stringify(countries),world:+countries.includes("*"),sites:JSON.stringify([...configuredSiteIds(businessId)])});
    const groups=new Map<ChannelName,{channel:ChannelName;research:number;examples:{title:string;url:string;evidence:string;locale:string;published:number;repeatedOnPages?:number}[]}>();
    for(const {channel,n,title,url,evidence,locale,published,pages} of rows){
      const group=groups.get(channel)??{channel,research:n,examples:[]};
      group.examples.push({title,url,evidence,locale,published,...(pages>1?{repeatedOnPages:pages}:{})});groups.set(channel,group);
    }
    return [...groups.values()];
  });
}

export function withdrawChannelEvidence(input:Record<string,unknown>){
  const businessId=clean(input.businessId,100),channel=input.channel as ChannelName;
  if(input.confirmed!==true || !finderAssignment(businessId) || !channelNames.includes(channel) ||
    !Array.isArray(input.ids) || !input.ids.length || input.ids.length>500)throw Error("Confirm scoped withdrawal.");
  const ids=input.ids.map(id=>clean(id,160));
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const remove=db.prepare("DELETE FROM channel_evidence WHERE scope=? AND channel=? AND id=?");
      let n=0;
      for(const id of ids)n+=remove.run(businessId,channel,id).changes;
      return {withdrawn:n};
    }).immediate();
  });
}
export function channelRows(businessId:string,now:number,offers:readonly string[],countries:readonly string[],after=0,allowPublic=false){
  return operationStore(false,db=>!present(db)?[]:db.prepare<[string,number,number,number,number,number,number,string,number,string],Stored>(
    `SELECT * FROM channel_evidence WHERE (scope=? OR (scope='' AND ?=1 AND EXISTS(SELECT 1 FROM channel_refresh f WHERE f.channel=channel_evidence.channel AND f.at>?-86400000))) AND seq>? AND expires>? AND published>=?-2592000000 AND published<=?
      AND strength!='aggregate' AND offer IN (SELECT value FROM json_each(?))
      AND (?=1 OR country IN (SELECT value FROM json_each(?))) ORDER BY seq LIMIT 501`)
    .all(businessId,+allowPublic,now,after,now,now,now,JSON.stringify(offers),+countries.includes("*"),JSON.stringify(countries)) as Stored[]);
}

export function channelCurrent(businessId:string,now:number,offers:readonly string[],countries:readonly string[],allowPublic=false,siteIds?:ReadonlySet<string>,segment:Segment={}){
  return operationStore(false,db=>{
    if(!present(db))return new Map<string,number>();
    const rows=db.prepare<[string,number,number,number,number,string,number,string],Stored>(`
      SELECT * FROM channel_evidence WHERE (scope=? OR (scope='' AND ?=1 AND EXISTS(SELECT 1 FROM channel_refresh f WHERE f.channel=channel_evidence.channel AND f.at>?-86400000))) AND expires>? AND published>=?-2592000000
      AND strength!='aggregate' AND offer IN (SELECT value FROM json_each(?))
      AND (?=1 OR country IN (SELECT value FROM json_each(?)))`)
      .all(businessId,+allowPublic,now,now,now,JSON.stringify(offers),+countries.includes("*"),JSON.stringify(countries));
    return new Map(rows.filter(r=>(!r.scope || !r.id.startsWith("site-") || siteIds?.has(r.id)) && inSegment(segment,r.buyer,r.title+" "+r.evidence))
      .map(r=>[hash([r.scope,r.channel,r.id]),r.observed]));
  });
}

export function channelStates(ids:readonly string[],now:number,
  profiles:Map<string,{offers:string[];countries:string[];allowPublic:boolean}>){
  const out=new Map<string,{count:number;max:number}>();
  if(!ids.length)return out;
  return operationStore(false,db=>{
    if(!present(db))return out;
    const rows=db.prepare<{ids:string;fresh:number;now:number},{scope:string;offer:string;country:string;seq:number;total:number}>(`
      SELECT scope,offer,country,max(seq) seq,count(*) total FROM channel_evidence WHERE
      (scope IN (SELECT value FROM json_each(@ids)) OR
       (scope='' AND EXISTS(SELECT 1 FROM channel_refresh f WHERE f.channel=channel_evidence.channel AND f.at>@fresh)))
      AND expires>@now AND published>=@now-2592000000 AND strength!='aggregate' AND offer!=''
      GROUP BY scope,offer,country`);
    const groups=new Map<string,Map<string,{seq:number;total:number}>>();
    for(const row of rows.all({ids:JSON.stringify(ids),fresh:now-86400000,now})){
      const key=JSON.stringify([row.scope,row.offer]),group=groups.get(key)??new Map<string,{seq:number;total:number}>();
      group.set(row.country,row);
      const any=group.get("*");
      group.set("*",{seq:Math.max(any?.seq??0,row.seq),total:(any?.total??0)+row.total});
      groups.set(key,group);
    }
    for(const id of ids){
      const p=profiles.get(id);
      if(!p)continue;
      let max=0,count=0;
      for(const offer of p.offers)for(const scope of p.allowPublic?[id,""]:[id]){
        const group=groups.get(JSON.stringify([scope,offer]));
        if(group)for(const country of p.countries){
          const matching=group.get(country);
          if(matching){max=Math.max(max,matching.seq);count+=matching.total;}
        }
      }
      if(max)out.set(id,{count,max});
    }
    return out;
  });
}
