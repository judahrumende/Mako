import {inSegment,type Segment} from "./buyer-segment.js";
import Database from "better-sqlite3";
import {createHash,randomUUID} from "node:crypto";
import {existsSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import type {GlobalNotice} from "./global-notice.js";
import {parallelOffers} from "./global-match.js";
import {allServices} from "./service-catalog.js";
import {researchMatchRevision} from "./research-match.js";

const day=86400000;
const hash=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const version=hash(["international-v3",researchMatchRevision,allServices.map(s=>[s.id,s.keywords])]);
const hosts={
  world:["projects.worldbank.org"],europe:["ted.europa.eu"],americas:["community.secop.gov.co"],
  canada:["www.merx.com","portal.us.bn.cloud.ariba.com","discovery.ariba.com"],
  brazil:["www.pncp.gov.br"],france:["www.boamp.fr"],poland:["ezamowienia.gov.pl"],ukraine:["prozorro.gov.ua"]
};
export type Feed=keyof typeof hosts;
export type Profile=Segment & {offers:string[];countries:string[]};
type Row=GlobalNotice & {observed:number;seq:number;offer:string;feed:Feed};
const path=()=>join(fleetDirectory(),"shared-discovery.db");
function store<T>(write:boolean,fn:(db:Database.Database)=>T){
  if(write)mkdirSync(fleetDirectory(),{recursive:true,mode:0o700});
  const db=new Database(path(),{readonly:!write,fileMustExist:!write,timeout:3000});
  try{
    if(write)db.exec(`
      CREATE TABLE IF NOT EXISTS sources(feed TEXT PRIMARY KEY, refreshed INTEGER, retry INTEGER, revision TEXT);
      CREATE TABLE IF NOT EXISTS generation(id INTEGER PRIMARY KEY, token TEXT);
      INSERT OR IGNORE INTO generation VALUES(0,lower(hex(randomblob(16))));
      CREATE TABLE IF NOT EXISTS notices(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,feed TEXT NOT NULL,id TEXT NOT NULL UNIQUE,
        buyerId TEXT NOT NULL,buyer TEXT NOT NULL,country TEXT NOT NULL,title TEXT NOT NULL,
        url TEXT NOT NULL,published INTEGER NOT NULL,deadline INTEGER NOT NULL,
        fingerprint TEXT NOT NULL,offer TEXT,observed INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS routing ON notices(offer,seq) WHERE offer IS NOT NULL;
      CREATE INDEX IF NOT EXISTS source_records ON notices(feed);`);
    return fn(db);
  }finally{db.close();}
}
function valid(feed:Feed,n:GlobalNotice,now:number){
  const text=(s:string,max:number)=>typeof s==="string" && s.trim().length>0 && s.length<=max && !/[\x00-\x1f]/.test(s);
  if(!text(n.id,160)||!text(n.buyerId,200)||!text(n.buyer,300)||!text(n.title,900)||
     !/^[A-Z]{2}$/.test(n.country)||!text(n.url,500)||!Number.isSafeInteger(n.published)||
     n.published>now||n.published<now-30*day||!Number.isSafeInteger(n.deadline)||n.deadline<=now)return false;
  try{const u=new URL(n.url);return u.protocol==="https:" && !u.port && hosts[feed].includes(u.hostname) && !u.username && !u.password;}catch{return false;}
}

// Each successful, bounded feed is an authoritative snapshot of its own sample.
// A failed fetch never clears other feeds. Rows absent from a new sample retire.
export async function publishPublicFeeds(input:Partial<Record<Feed,GlobalNotice[]>>,signal:AbortSignal){
  const now=Date.now(),feeds=Object.keys(input) as Feed[];
  const unique=new Map<string,{feed:Feed;n:GlobalNotice;fingerprint:string}>();
  for(const feed of feeds){
    if(!Object.hasOwn(hosts,feed))throw Error("Unknown feed.");
    for(const n of input[feed]!){
      if(!valid(feed,n,now))continue;
      const fingerprint=hash([version,feed,n.id,n.buyerId,n.buyer,n.title,n.country,n.url,n.published,n.deadline]);
      unique.set(n.id,{feed,n,fingerprint});
    }
  }
  const existing=store(true,db=>new Map(db.prepare<[],{id:string;fingerprint:string}>(
    "SELECT id,fingerprint FROM notices").all().map(r=>[r.id,r.fingerprint])));
  const changed=[...unique.values()].filter(x=>existing.get(x.n.id)!==x.fingerprint);
  const {workers,offers}=await parallelOffers(changed.map(x=>x.n),signal);
  signal.throwIfAborted();
  return store(true,db=>db.transaction(()=>{
    const save=db.prepare("INSERT INTO notices(feed,id,buyerId,buyer,country,title,url,published,deadline,fingerprint,offer,observed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
    const remove=db.prepare("DELETE FROM notices WHERE id=?");
    const refresh=db.prepare("INSERT OR REPLACE INTO sources VALUES(?,?,?,?)");
    let retired=0;
    for(const feed of feeds){
      const records=db.prepare<[string],{id:string}>("SELECT id FROM notices WHERE feed=?").all(feed);
      for(const r of records)if(!unique.has(r.id))retired+=remove.run(r.id).changes;
      refresh.run(feed,now,now+3600000,version);
    }
    changed.forEach(({feed,n,fingerprint},i)=>{
      remove.run(n.id);
      save.run(feed,n.id,n.buyerId,n.buyer,n.country,n.title,n.url,n.published,n.deadline,fingerprint,offers[i]??null,now);
    });
    if(changed.length || retired)db.prepare("INSERT OR REPLACE INTO generation VALUES(1,?)").run(randomUUID());
    recent=undefined;
    return {workers,accepted:unique.size,changed:changed.length,retired,matched:offers.filter(Boolean).length};
  }).immediate());
}

export function feedsDue(now:number){
  return store(true,db=>{
    const get=db.prepare<[string],{retry:number;revision:string}>("SELECT retry,revision FROM sources WHERE feed=?");
    return (Object.keys(hosts) as Feed[]).filter(feed=>{
      const row=get.get(feed);return !row || row.revision!==version || row.retry<=now;
    });
  });
}
export function backoffFeed(feed:Feed){
  store(true,db=>db.prepare(`INSERT INTO sources VALUES(?,0,?,?)
    ON CONFLICT(feed) DO UPDATE SET retry=excluded.retry`).run(feed,Date.now()+300000,version));
}
const filterLive=` CROSS JOIN sources s ON n.feed=s.feed WHERE s.revision=@version
  AND s.refreshed>@fresh AND n.deadline>@now AND n.published>=@cutoff AND n.offer IS NOT NULL`;
const live=" FROM notices n"+filterLive;
const params=(now:number)=>({now,fresh:now-day,cutoff:now-30*day,version});

type Index={epoch:string;at:number;until:number;token:string;groups:Map<string,Map<string,number>>};
let recent:Index|undefined;
function routingIndex(db:Database.Database,now:number){
  const token=db.prepare<[],{token:string}>("SELECT token FROM generation WHERE id=1").get()?.token;
  if(!token)return;
  if(recent && recent.token===token && now>=recent.at && now<recent.until)return recent;
  const rows=db.prepare<[ReturnType<typeof params>],{offer:string;country:string;seq:number;expiry:number}>(
    "SELECT offer,country,max(seq) seq,min(min(deadline,published+2592000001,refreshed+86400000)) expiry"+
      live+" GROUP BY offer,country").all(params(now));
  const groups=new Map<string,Map<string,number>>();
  let until=Number.MAX_SAFE_INTEGER;
  for(const row of rows){
    const group=groups.get(row.offer)??new Map<string,number>();
    group.set(row.country,row.seq);
    group.set("*",Math.max(group.get("*")??0,row.seq));
    groups.set(row.offer,group);
    until=Math.min(until,row.expiry);
  }
  const epoch=db.prepare<[],{token:string}>("SELECT token FROM generation WHERE id=0").get()!.token;
  return recent={epoch,at:now,until,token,groups};
}
// One index entry per matched notice regardless of how many Businesses sell
// the same service. Invalidate at the first expiry or any new snapshot.
export function routeProfiles(profiles:Map<string,Profile>,now:number){
  const result=new Map<string,string>();
  if(!profiles.size || !existsSync(path()))return result;
  return store(false,db=>db.transaction(()=>{
    const index=routingIndex(db,now);
    if(!index)return result;
    for(const [id,p] of profiles){
      let seq=0;
      for(const offer of p.offers){
        const group=index.groups.get(offer);
        if(group)for(const country of p.countries)seq=Math.max(seq,group.get(country)??0);
      }
      if(seq)result.set(id,hash([version,index.epoch,id,p])+":"+seq+":"+index.token+":"+index.until);
    }
    return result;
  })());
}
function filterSegment(db:Database.Database,p:Profile){
  if(!p.buyerTerms&&!p.needTerms&&!p.excludeTerms)return "";
  db.function("matches_segment",(buyer:string,title:string)=>+inSegment(p,buyer,title));
  return " AND matches_segment(n.buyer,n.title)";
}
export function publicPage(profile:Profile,after:number,now:number){
  return store(false,db=>db.prepare<[Record<string,string|number>],Row>(
    "SELECT n.* FROM notices n NOT INDEXED"+filterLive+` AND n.seq>@after AND n.offer IN (SELECT value FROM json_each(@offers))
    AND (@world=1 OR country IN (SELECT value FROM json_each(@countries)))`+filterSegment(db,profile)+" ORDER BY seq LIMIT 501")
    .all({...params(now),after,offers:JSON.stringify(profile.offers),countries:JSON.stringify(profile.countries),
      world:+profile.countries.includes("*")}));
}

// Count the candidate pool once per equivalent set of filters. These are
// source-scoped buyer keys, never new relevant credits or a portfolio union.
export function candidateCounts(profiles:Map<string,Profile>,now:number){
  const counts=new Map<string,number>();
  if(!profiles.size || !existsSync(path()))return counts;
  return store(false,db=>db.transaction(()=>{
    const groups=new Map<string,number>();
    const sql="SELECT count(DISTINCT buyerId) n"+live+` AND n.offer IN (SELECT value FROM json_each(@offers))
       AND (@world=1 OR country IN (SELECT value FROM json_each(@countries)))`;
    const base=db.prepare<[Record<string,number|string>],{n:number}>(sql);
    for(const [id,p] of profiles){
      const key=JSON.stringify(p);
      let count=groups.get(key);
      if(count===undefined){
        const clause=filterSegment(db,p);
        const query=clause?db.prepare<[Record<string,number|string>],{n:number}>(sql+clause):base;
        count=query.get({...params(now),offers:JSON.stringify(p.offers),countries:JSON.stringify(p.countries),
          world:+p.countries.includes("*")})!.n;
        groups.set(key,count);
      }
      counts.set(id,count);
    }
    return counts;
  })());
}

// Lazy snapshot for a single Manager read. Never persist private routing
// criteria in the shared store or reopen SQLite for every scored observation.
export function currentNotices(profile:Profile,now:number){
  if(!existsSync(path()))return new Map<string,number>();
  return store(false,db=>new Map(db.prepare<[Record<string,string|number>],{id:string;observed:number}>(
    "SELECT id,observed"+live+` AND offer IN (SELECT value FROM json_each(@offers))
      AND (@world=1 OR country IN (SELECT value FROM json_each(@countries)))`+filterSegment(db,profile))
    .all({...params(now),offers:JSON.stringify(profile.offers),countries:JSON.stringify(profile.countries),
      world:+profile.countries.includes("*")}).map(r=>[r.id,r.observed])));
}

// Include unmet needs that have no catalogue match. The private business
// planner uses the same publication, refresh and withdrawal rules as Finders.
export type DemandNotice=GlobalNotice & {offer:string|null;feed:Feed;observed:number};
export function demandNotices(now:number):DemandNotice[]{
  if(!existsSync(path()))throw Error("No shared demand snapshot.");
  return store(false,db=>db.prepare<Record<string,number|string>,DemandNotice>(`
    SELECT n.* FROM notices n JOIN sources s ON n.feed=s.feed
    WHERE s.revision=@version AND s.refreshed>@fresh AND s.refreshed<=@now
      AND n.observed<=@now AND n.deadline>@now AND n.published BETWEEN @cutoff AND @now
    ORDER BY n.published,n.id`).all(params(now)));
}
