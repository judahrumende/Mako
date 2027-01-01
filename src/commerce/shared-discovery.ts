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
const refreshInterval=3600000;
const hash=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const version=hash(["international-v3",researchMatchRevision,allServices.map(s=>[s.id,s.keywords])]);
const hosts={
  world:["projects.worldbank.org"],europe:["ted.europa.eu"],americas:["community.secop.gov.co"],
  canada:["www.merx.com","portal.us.bn.cloud.ariba.com","discovery.ariba.com"],
  brazil:["www.pncp.gov.br"],france:["www.boamp.fr"],poland:["ezamowienia.gov.pl"],ukraine:["prozorro.gov.ua"]
};
export type Feed=keyof typeof hosts;
const publicationWindowDays:Record<Feed,number>={world:30,europe:7,americas:30,canada:30,brazil:30,france:30,poland:30,ukraine:30};
const publicationWindowSql=`CASE COALESCE(n.renewedFeed,n.publicationFeed) ${Object.entries(publicationWindowDays)
  .map(([feed,days])=>`WHEN '${feed}' THEN ${days}`).join(" ")} ELSE 30 END`;
export type Profile=Segment & {offers:string[];countries:string[]};
type Row=GlobalNotice & {observed:number;seq:number;offer:string;feed:Feed};
type ChangeKind="observed"|"baseline"|"reobserved"|"correction"|"renewal"|"withdrawal"|"expiry"|"aged-out"|"sample-omission"|"fetch-failure";
const listed=new Set<ChangeKind>(["observed","reobserved","correction","renewal"]);
type ChangeRow={seq:number;feed:Feed;nativeId:string|null;kind:ChangeKind;priorEvidence:"known"|"unavailable";
  previousSeq:number|null;fingerprint:string|null;publishedAt:number|null;renewedAt:number|null;observedAt:number|null;
  checkedAt:number|null;deadline:number|null;safeUrl:string|null;excerpt:string|null;recordedAt:number};
const path=()=>join(fleetDirectory(),"shared-discovery.db");
const initialSourceHistoryVersion=1,sourceRenewalVersion=2,publicRetentionVersion=3,publicationProvenanceVersion=4;
function addUtcMonths(timestamp:number,months:number){
  const source=new Date(timestamp),month=source.getUTCMonth()+months;
  const year=source.getUTCFullYear()+Math.floor(month/12),targetMonth=(month%12+12)%12;
  const lastDay=new Date(Date.UTC(year,targetMonth+1,0)).getUTCDate();
  return Date.UTC(year,targetMonth,Math.min(source.getUTCDate(),lastDay),source.getUTCHours(),source.getUTCMinutes(),
    source.getUTCSeconds(),source.getUTCMilliseconds());
}
// Writers create, migrate and purge. Passive reads go through read().
function store<T>(write:boolean,fn:(db:Database.Database)=>T,now=Date.now()){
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
        fingerprint TEXT NOT NULL,offer TEXT,observed INTEGER NOT NULL,renewedAt INTEGER,retentionUntil INTEGER,
        publicationVerified INTEGER NOT NULL DEFAULT 0,publicationFeed TEXT,renewedFeed TEXT);
      CREATE INDEX IF NOT EXISTS routing ON notices(offer,seq) WHERE offer IS NOT NULL;
      CREATE INDEX IF NOT EXISTS source_records ON notices(feed);
      CREATE TABLE IF NOT EXISTS source_changes(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,feed TEXT NOT NULL,nativeId TEXT,
        kind TEXT NOT NULL,priorEvidence TEXT NOT NULL,previousSeq INTEGER,fingerprint TEXT,
        publishedAt INTEGER,renewedAt INTEGER,observedAt INTEGER,checkedAt INTEGER,deadline INTEGER,
        safeUrl TEXT,excerpt TEXT,excerptUntil INTEGER NOT NULL,metadataUntil INTEGER NOT NULL,
        recordedAt INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS source_changes_subject ON source_changes(feed,nativeId,seq DESC);
      CREATE INDEX IF NOT EXISTS source_changes_native ON source_changes(nativeId,publishedAt);
      CREATE INDEX IF NOT EXISTS source_changes_retention ON source_changes(metadataUntil,seq);
      CREATE TABLE IF NOT EXISTS shared_discovery_migrations(version INTEGER PRIMARY KEY,appliedAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS source_change_checkpoints(
        consumer TEXT PRIMARY KEY,cursor INTEGER NOT NULL,updatedAt INTEGER NOT NULL);`);
    // One write lock covers each version check and the work it guards.
    if(write)db.transaction(()=>{migrateSourceHistory(db,now);purgeSourceHistory(db,now);}).immediate();
    return fn(db);
  }finally{db.close();}
}
function columns(db:Database.Database,table:string){
  return new Set(db.prepare<[],{name:string}>(`PRAGMA table_info(${table})`).all().map(row=>row.name));
}
function applied(db:Database.Database,migration:number){
  return columns(db,"shared_discovery_migrations").size>0&&
    !!db.prepare("SELECT 1 FROM shared_discovery_migrations WHERE version=?").get(migration);
}
function recordMigration(db:Database.Database,migration:number,now:number){
  db.prepare("INSERT OR IGNORE INTO shared_discovery_migrations VALUES(?,?)").run(migration,now);
}
function migrateSourceHistory(db:Database.Database,now:number){
  const add=(table:string,column:string,type:string)=>{
    if(!columns(db,table).has(column))db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  add("notices","renewedAt","INTEGER");
  add("notices","retentionUntil","INTEGER");
  add("notices","publicationVerified","INTEGER NOT NULL DEFAULT 0");
  add("notices","publicationFeed","TEXT");
  add("notices","renewedFeed","TEXT");
  add("notices","matchRevision","TEXT");
  add("source_changes","renewedAt","INTEGER");
  db.exec(`CREATE INDEX IF NOT EXISTS notice_retention ON notices(retentionUntil);
    CREATE INDEX IF NOT EXISTS notice_observed ON notices(observed)`);
  // A legacy observation stamped ahead of this clock must not buy extra retention.
  db.prepare("UPDATE notices SET observed=? WHERE publicationVerified=0 AND observed>?").run(now,now);
  if(!applied(db,initialSourceHistoryVersion)){
    const rows=db.prepare<[],{feed:Feed;id:string;fingerprint:string;observed:number;deadline:number;url:string;title:string;
      refreshed:number|null}>(`SELECT n.feed,n.id,n.fingerprint,n.observed,n.deadline,n.url,n.title,s.refreshed
        FROM notices n LEFT JOIN sources s ON s.feed=n.feed ORDER BY n.seq`).all();
    for(const row of rows)appendChange(db,{feed:row.feed,nativeId:row.id,kind:"baseline",priorEvidence:"unavailable",
      previousSeq:null,fingerprint:row.fingerprint,publishedAt:null,observedAt:row.observed,
      checkedAt:row.refreshed&&row.refreshed<=now?row.refreshed:null,deadline:row.deadline,safeUrl:row.url,
      excerpt:row.title,recordedAt:now},Math.min(row.observed,now));
    recordMigration(db,initialSourceHistoryVersion,now);
  }
  recordMigration(db,sourceRenewalVersion,now);
  db.prepare("INSERT OR IGNORE INTO source_change_checkpoints VALUES('opportunity-radar',0,?)").run(now);
  if(!applied(db,publicRetentionVersion)){
    const update=db.prepare("UPDATE notices SET retentionUntil=? WHERE id=?");
    for(const row of db.prepare<[],{id:string;observed:number}>("SELECT id,observed FROM notices WHERE retentionUntil IS NULL").all())
      update.run(addUtcMonths(row.observed,12),row.id);
    recordMigration(db,publicRetentionVersion,now);
  }
  if(!applied(db,publicationProvenanceVersion)){
    db.prepare("UPDATE source_changes SET publishedAt=NULL,renewedAt=NULL WHERE kind='baseline'").run();
    recordMigration(db,publicationProvenanceVersion,now);
  }
}
function purgeSourceHistory(db:Database.Database,now:number){
  db.prepare("UPDATE source_changes SET excerpt=NULL WHERE excerpt IS NOT NULL AND excerptUntil<=?").run(now);
  db.prepare("DELETE FROM source_changes WHERE metadataUntil<=?").run(now);
  // A notice title is an excerpt. The row is long out of its publication window by then.
  const removed=db.prepare("DELETE FROM notices WHERE observed<=? OR retentionUntil<=?").run(now-90*day,now);
  if(removed.changes){db.prepare("INSERT OR REPLACE INTO generation VALUES(1,?)").run(randomUUID());recent=undefined;}
}
// Expiry must not wait for research to be active.
export function maintainPublicSources(now=Date.now()){
  if(existsSync(path()))store(true,()=>{},now);
}
// A readonly snapshot: it never creates, migrates or purges, and works while a writer holds the store.
function read<T>(fn:(db:Database.Database)=>T){
  return store(false,db=>db.transaction(()=>fn(db))());
}
// A store written before publication provenance holds no verified current notice.
function hasVerifiedNotices(db:Database.Database){
  const found=columns(db,"notices");
  return ["publicationVerified","renewedFeed","retentionUntil"].every(column=>found.has(column));
}
function appendChange(db:Database.Database,change:{feed:Feed;nativeId:string|null;kind:ChangeKind;priorEvidence:"known"|"unavailable";
  previousSeq:number|null;fingerprint:string|null;publishedAt:number|null;renewedAt?:number|null;observedAt:number|null;checkedAt:number|null;
  deadline:number|null;safeUrl:string|null;excerpt:string|null;recordedAt:number},retainedFrom=change.recordedAt){
  db.prepare(`INSERT INTO source_changes
    (feed,nativeId,kind,priorEvidence,previousSeq,fingerprint,publishedAt,renewedAt,observedAt,checkedAt,deadline,
      safeUrl,excerpt,excerptUntil,metadataUntil,recordedAt)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(change.feed,change.nativeId,change.kind,change.priorEvidence,
      change.previousSeq,change.fingerprint,change.publishedAt,change.renewedAt??null,change.observedAt,change.checkedAt,change.deadline,
      change.safeUrl,change.excerpt,retainedFrom+90*day,addUtcMonths(retainedFrom,12),change.recordedAt);
  const seq=db.prepare<[],{seq:number}>("SELECT last_insert_rowid() seq").get()!.seq;
  if(change.nativeId!==null)db.prepare("UPDATE source_changes SET metadataUntil=? WHERE feed=? AND nativeId=?")
    .run(addUtcMonths(retainedFrom,12),change.feed,change.nativeId);
  return seq;
}
function latestChange(db:Database.Database,feed:Feed,nativeId:string){
  return db.prepare<[string,string],{seq:number;kind:ChangeKind;fingerprint:string|null}>(
    "SELECT seq,kind,fingerprint FROM source_changes WHERE feed=? AND nativeId=? ORDER BY seq DESC LIMIT 1").get(feed,nativeId);
}
function earliestVerifiedPublication(db:Database.Database,nativeId:string,incoming:{feed:Feed;published:number}){
  const history=db.prepare<[string],{feed:Feed;publishedAt:number}>(`SELECT feed,publishedAt FROM source_changes
    WHERE nativeId=? AND kind<>'baseline' AND publishedAt IS NOT NULL ORDER BY publishedAt,feed LIMIT 1`).get(nativeId);
  const current=db.prepare<[string],{publicationFeed:Feed;published:number}>(
    "SELECT publicationFeed,published FROM notices WHERE id=? AND publicationVerified=1").get(nativeId);
  return [incoming,history&&{feed:history.feed,published:history.publishedAt},current&&{feed:current.publicationFeed,published:current.published}]
    .filter((row):row is {feed:Feed;published:number}=>!!row).sort((a,b)=>a.published-b.published||a.feed.localeCompare(b.feed))[0];
}
function latestVerifiedRenewal(db:Database.Database,nativeId:string,incoming:{feed:Feed;renewedAt:number}|null){
  const history=db.prepare<[string],{feed:Feed;renewedAt:number}>(`SELECT feed,renewedAt FROM source_changes
    WHERE nativeId=? AND kind='renewal' AND renewedAt IS NOT NULL ORDER BY renewedAt DESC,seq DESC LIMIT 1`).get(nativeId);
  const current=db.prepare<[string],{renewedFeed:Feed;renewedAt:number}>(
    "SELECT renewedFeed,renewedAt FROM notices WHERE id=? AND publicationVerified=1 AND renewedAt IS NOT NULL").get(nativeId);
  return [incoming,history&&{feed:history.feed,renewedAt:history.renewedAt},current&&{feed:current.renewedFeed,renewedAt:current.renewedAt}]
    .filter((row):row is {feed:Feed;renewedAt:number}=>!!row)
    .sort((a,b)=>b.renewedAt-a.renewedAt||a.feed.localeCompare(b.feed))[0]??null;
}
function ensurePriorChange(db:Database.Database,feed:Feed,prior:{id:string;seq:number;fingerprint:string;published:number;
  deadline:number;url:string;title:string;observed:number;renewedAt:number|null;publicationVerified:number},now:number){
  const previous=latestChange(db,feed,prior.id);
  if(previous)return previous;
  const seq=appendChange(db,{feed,nativeId:prior.id,kind:"baseline",priorEvidence:"unavailable",previousSeq:null,
    fingerprint:prior.fingerprint,publishedAt:prior.publicationVerified?prior.published:null,
    renewedAt:prior.publicationVerified?prior.renewedAt:null,observedAt:prior.observed,
    checkedAt:now,deadline:prior.deadline,safeUrl:prior.url,excerpt:prior.title,recordedAt:now},Math.min(prior.observed,now));
  return {seq};
}
function valid(feed:Feed,n:GlobalNotice,now:number){
  const text=(s:string,max:number)=>typeof s==="string" && s.trim().length>0 && s.length<=max && !/[\x00-\x1f]/.test(s);
  const status=n.status??"open";
  if(!text(n.id,160)||!text(n.buyerId,200)||!text(n.buyer,300)||!text(n.title,900)||
     !/^[A-Z]{2}$/.test(n.country)||!text(n.url,500)||!Number.isSafeInteger(n.published)||n.published<=0||n.published>now||
     !Number.isSafeInteger(n.deadline)||n.deadline<=0||!(["open","withdrawn","renewed"] as string[]).includes(status))return false;
  if(n.renewedAt!==undefined&&(!Number.isSafeInteger(n.renewedAt)||n.renewedAt<=0||n.renewedAt>now))return false;
  if(n.renewedAt!==undefined&&status==="open")return false;
  if(status==="withdrawn")return publicUrl(feed,n.url);
  if(status==="renewed"&&(!Number.isSafeInteger(n.renewedAt)||n.renewedAt!<=n.published))return false;
  return publicUrl(feed,n.url);
}
function publicUrl(feed:Feed,url:string){
  try{const u=new URL(url);return u.protocol==="https:" && !u.port && hosts[feed].includes(u.hostname) && !u.username && !u.password;}catch{return false;}
}

// Each successful, bounded feed is an authoritative snapshot of its own sample.
// A failed fetch never clears other feeds. Rows absent from a new sample retire.
export async function publishPublicFeeds(input:Partial<Record<Feed,GlobalNotice[]>>,signal:AbortSignal,now=Date.now()){
  const feeds=Object.keys(input) as Feed[];
  const unique=new Map<string,{feed:Feed;n:GlobalNotice;fingerprint:string}>();
  const sourceObservations=new Map<Feed,Map<string,{feed:Feed;n:GlobalNotice;fingerprint:string}>>();
  const withdrawn=new Map<Feed,Map<string,{n:GlobalNotice;fingerprint:string}>>();
  const expired=new Map<Feed,Map<string,{n:GlobalNotice;fingerprint:string}>>();
  const aged=new Map<Feed,Set<string>>();
  for(const feed of feeds){
    if(!Object.hasOwn(hosts,feed))throw Error("Unknown feed.");
    const feedWithdrawn=new Map<string,{n:GlobalNotice;fingerprint:string}>(),feedExpired:typeof feedWithdrawn=new Map();
    const feedAged=new Set<string>();
    withdrawn.set(feed,feedWithdrawn);expired.set(feed,feedExpired);aged.set(feed,feedAged);
    for(const n of input[feed]!){
      if(!valid(feed,n,now))continue;
      const fingerprint=hash([feed,n.id,n.buyerId,n.buyer,n.title,n.country,n.url,n.published,n.deadline,n.renewedAt??null]);
      if(n.status==="withdrawn"){feedWithdrawn.set(n.id,{n,fingerprint});continue;}
      if(n.deadline<=now){feedExpired.set(n.id,{n,fingerprint});continue;}
      if((n.renewedAt??n.published)<now-publicationWindowDays[feed]*day){feedAged.add(n.id);continue;}
      const records=sourceObservations.get(feed)??new Map();
      records.set(n.id,{feed,n,fingerprint});
      sourceObservations.set(feed,records);
      const prior=unique.get(n.id);
      if(!prior||n.published<prior.n.published||(n.published===prior.n.published&&feed<prior.feed))
        unique.set(n.id,{feed,n,fingerprint});
    }
  }
  const existing=store(true,db=>new Map(db.prepare<[],{id:string;fingerprint:string;publicationVerified:number;
    matchRevision:string|null;observed:number}>("SELECT id,fingerprint,publicationVerified,matchRevision,observed FROM notices")
    .all().map(r=>[r.id,r])),now);
  // Same evidence under a new catalogue is rematched in place, keeping its observation and retention dates.
  const sameEvidence=(id:string,fingerprint:string)=>{
    const prior=existing.get(id);
    return !!prior?.publicationVerified&&prior.fingerprint===fingerprint&&prior.observed<=now;
  };
  const changed=[...unique.values()].filter(x=>{
    return !sameEvidence(x.n.id,x.fingerprint)||existing.get(x.n.id)!.matchRevision!==version;
  });
  const {workers,offers}=await parallelOffers(changed.map(x=>x.n),signal);
  signal.throwIfAborted();
  return store(true,db=>db.transaction(()=>{
    const save=db.prepare("INSERT INTO notices(feed,id,buyerId,buyer,country,title,url,published,deadline,fingerprint,offer,observed,renewedAt,retentionUntil,publicationVerified,publicationFeed,renewedFeed,matchRevision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)");
    const remove=db.prepare("DELETE FROM notices WHERE id=?");
    const refresh=db.prepare("INSERT OR REPLACE INTO sources VALUES(?,?,?,?)");
    let retired=0;
    for(const feed of feeds){
      const records=db.prepare<[string],{id:string;seq:number;fingerprint:string;published:number;deadline:number;
        url:string;title:string;observed:number;renewedAt:number|null;publicationVerified:number}>(
          "SELECT id,seq,fingerprint,published,deadline,url,title,observed,renewedAt,publicationVerified FROM notices WHERE feed=?").all(feed);
      const priorById=new Map(records.map(r=>[r.id,r]));
      const withdrawals=withdrawn.get(feed)!,expiries=expired.get(feed)!;
      const missingKind=(id:string,deadline:number|null):ChangeKind=>
        deadline!==null&&deadline<=now?"expiry":aged.get(feed)!.has(id)?"aged-out":"sample-omission";
      for(const prior of records){
        const next=sourceObservations.get(feed)?.get(prior.id);
        if(withdrawals.has(prior.id)){
          const previous=ensurePriorChange(db,feed,prior,now);
          appendChange(db,{feed,nativeId:prior.id,kind:"withdrawal",priorEvidence:prior.publicationVerified?"known":"unavailable",
            previousSeq:previous.seq,fingerprint:prior.fingerprint,publishedAt:prior.publicationVerified?prior.published:null,
            renewedAt:prior.publicationVerified?prior.renewedAt:null,
            observedAt:now,checkedAt:now,deadline:prior.deadline,safeUrl:prior.url,excerpt:null,recordedAt:now});
          retired+=remove.run(prior.id).changes;
          continue;
        }
        if(expiries.has(prior.id)){
          const previous=ensurePriorChange(db,feed,prior,now);
          appendChange(db,{feed,nativeId:prior.id,kind:"expiry",priorEvidence:prior.publicationVerified?"known":"unavailable",
            previousSeq:previous.seq,fingerprint:prior.fingerprint,publishedAt:prior.publicationVerified?prior.published:null,
            renewedAt:prior.publicationVerified?prior.renewedAt:null,
            observedAt:prior.observed,checkedAt:now,deadline:prior.deadline,safeUrl:prior.url,excerpt:null,recordedAt:now});
          retired+=remove.run(prior.id).changes;
          continue;
        }
        if(!next){
          const previous=ensurePriorChange(db,feed,prior,now);
          appendChange(db,{feed,nativeId:prior.id,kind:missingKind(prior.id,prior.deadline),
            priorEvidence:prior.publicationVerified?"known":"unavailable",previousSeq:previous.seq,fingerprint:prior.fingerprint,
            publishedAt:prior.publicationVerified?prior.published:null,renewedAt:prior.publicationVerified?prior.renewedAt:null,
            observedAt:prior.observed,checkedAt:now,deadline:prior.deadline,
            safeUrl:prior.url,excerpt:null,recordedAt:now});
          retired+=remove.run(prior.id).changes;
          continue;
        }
        if(next.fingerprint!==prior.fingerprint||!prior.publicationVerified){
          const previous=ensurePriorChange(db,feed,prior,now);
          const isRenewal=next.n.status==="renewed"&&next.n.renewedAt!>next.n.published;
          // Without verified prior evidence there is nothing known to have corrected.
          const kind=isRenewal?"renewal":prior.publicationVerified?"correction":"reobserved";
          appendChange(db,{feed,nativeId:prior.id,kind,
            priorEvidence:prior.publicationVerified?"known":"unavailable",previousSeq:previous.seq,fingerprint:next.fingerprint,
            publishedAt:next.n.published,renewedAt:next.n.renewedAt??prior.renewedAt,observedAt:now,
            checkedAt:now,deadline:next.n.deadline,safeUrl:next.n.url,excerpt:next.n.title,recordedAt:now});
        }
      }
      for(const next of sourceObservations.get(feed)?.values()??[]){
        if(priorById.has(next.n.id))continue;
        const previous=latestChange(db,feed,next.n.id);
        const stillListed=!!previous&&listed.has(previous.kind);
        if(stillListed&&previous.fingerprint===next.fingerprint)continue;
        const priorPublished=earliestVerifiedPublication(db,next.n.id,{feed,published:next.n.published});
        appendChange(db,{feed,nativeId:next.n.id,
          kind:next.n.status==="renewed"?"renewal":!previous?"observed":stillListed?"correction":"reobserved",
          priorEvidence:previous||priorPublished.feed!==feed?"known":"unavailable",
          previousSeq:previous?.seq??null,fingerprint:next.fingerprint,
          publishedAt:next.n.published,renewedAt:next.n.renewedAt??null,observedAt:now,
          checkedAt:now,deadline:next.n.deadline,safeUrl:next.n.url,excerpt:next.n.title,recordedAt:now});
      }
      const activeSources=db.prepare<[string],{seq:number;nativeId:string;fingerprint:string;publishedAt:number|null;
        renewedAt:number|null;observedAt:number|null;deadline:number|null;safeUrl:string|null}>(`SELECT c.seq,c.nativeId,c.fingerprint,
          c.publishedAt,c.renewedAt,c.observedAt,c.deadline,c.safeUrl FROM source_changes c
          WHERE c.feed=? AND c.nativeId IS NOT NULL AND c.seq=(SELECT max(latest.seq) FROM source_changes latest
            WHERE latest.feed=c.feed AND latest.nativeId=c.nativeId)
            AND c.kind IN (SELECT value FROM json_each('${JSON.stringify([...listed])}'))`).all(feed);
      for(const prior of activeSources){
        if(sourceObservations.get(feed)?.has(prior.nativeId)||withdrawals.has(prior.nativeId)||expiries.has(prior.nativeId))continue;
        appendChange(db,{feed,nativeId:prior.nativeId,kind:missingKind(prior.nativeId,prior.deadline),
          priorEvidence:"known",previousSeq:prior.seq,fingerprint:prior.fingerprint,publishedAt:prior.publishedAt,
          renewedAt:prior.renewedAt,observedAt:prior.observedAt,checkedAt:now,deadline:prior.deadline,
          safeUrl:prior.safeUrl,excerpt:null,recordedAt:now});
      }
      for(const [kind,tombstones] of [["withdrawal",withdrawals],["expiry",expiries]] as const){
        for(const tombstone of tombstones.values()){
          if(priorById.has(tombstone.n.id))continue;
          const previous=latestChange(db,feed,tombstone.n.id);
          if(previous?.kind===kind)continue;
          appendChange(db,{feed,nativeId:tombstone.n.id,kind,
            priorEvidence:previous?"known":"unavailable",previousSeq:previous?.seq??null,fingerprint:tombstone.fingerprint,
            publishedAt:tombstone.n.published,renewedAt:tombstone.n.renewedAt??null,observedAt:now,checkedAt:now,
            deadline:tombstone.n.deadline,safeUrl:tombstone.n.url,excerpt:null,recordedAt:now});
        }
      }
      refresh.run(feed,now,now+refreshInterval,version);
    }
    const rematch=db.prepare("UPDATE notices SET offer=?,matchRevision=? WHERE id=? AND fingerprint=?");
    changed.forEach(({feed,n,fingerprint},i)=>{
      if(sameEvidence(n.id,fingerprint)&&rematch.run(offers[i]??null,version,n.id,fingerprint).changes)return;
      const publication=earliestVerifiedPublication(db,n.id,{feed,published:n.published});
      const renewal=latestVerifiedRenewal(db,n.id,n.status==="renewed"&&n.renewedAt?{feed,renewedAt:n.renewedAt}:null);
      remove.run(n.id);
      save.run(feed,n.id,n.buyerId,n.buyer,n.country,n.title,n.url,publication.published,n.deadline,fingerprint,
        offers[i]??null,now,renewal?.renewedAt??null,addUtcMonths(now,12),publication.feed,renewal?.feed??null,version);
    });
    if(changed.length || retired)db.prepare("INSERT OR REPLACE INTO generation VALUES(1,?)").run(randomUUID());
    recent=undefined;
    return {workers,accepted:unique.size,changed:changed.length,retired,matched:offers.filter(Boolean).length};
  }).immediate(),now);
}

function changeSelect(db:Database.Database){
  const renewedAt=columns(db,"source_changes").has("renewedAt")?"renewedAt":"NULL";
  // Baselines recorded before provenance tracking must not pass their dates off as publication.
  const dated=(value:string)=>applied(db,publicationProvenanceVersion)?value:`CASE WHEN kind<>'baseline' THEN ${value} END`;
  return `SELECT seq,feed,nativeId,kind,priorEvidence,previousSeq,fingerprint,
    ${dated("publishedAt")} publishedAt,${dated(renewedAt)} renewedAt,observedAt,checkedAt,deadline,safeUrl,
    CASE WHEN excerptUntil>@now THEN excerpt ELSE NULL END excerpt,recordedAt
    FROM source_changes WHERE metadataUntil>@now`;
}
export function publicChangePage(afterSequence=0,limit=250,now=Date.now()):{
  items:ChangeRow[];nextCursor:number;hasMore:boolean;historyGap:boolean
}{
  if(!Number.isSafeInteger(afterSequence)||afterSequence<0||!Number.isSafeInteger(limit)||limit<1||limit>250)
    throw Error("Invalid public source history cursor or limit.");
  const empty={items:[],nextCursor:afterSequence,hasMore:false,historyGap:false};
  if(!existsSync(path()))return empty;
  return read(db=>{
    if(!columns(db,"source_changes").size)return empty;
    const rows=db.prepare<[Record<string,number>],ChangeRow>(changeSelect(db)+" AND seq>@after ORDER BY seq LIMIT @limit")
      .all({now,after:afterSequence,limit:limit+1});
    const hasMore=rows.length>limit,items=rows.slice(0,limit);
    let previous=afterSequence,historyGap=false;
    for(const row of items){if(row.seq!==previous+1)historyGap=true;previous=row.seq;}
    const highWater=db.prepare<[],{seq:number}>("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='source_changes'),0) seq").get()!.seq;
    if(!items.length&&highWater>afterSequence)historyGap=true;
    return {items,nextCursor:items.at(-1)?.seq??(historyGap?highWater:afterSequence),hasMore,historyGap};
  });
}

// This is a journal-sequence checkpoint for the Radar consumer. It is not the
// current-notice rowid or a Business-scoped Finder cursor.
export function publicSourceChangeCheckpoint(){
  if(!existsSync(path()))return 0;
  return read(db=>{
    if(!columns(db,"source_change_checkpoints").size)return 0;
    return db.prepare<[],{cursor:number}>(`SELECT cursor FROM source_change_checkpoints
      WHERE consumer='opportunity-radar'`).get()?.cursor??0;
  });
}

export function publicSourceChangeBatch(limit=250,now=Date.now()){
  const after=publicSourceChangeCheckpoint();
  return {after,...publicChangePage(after,limit,now)};
}

export function advancePublicSourceChangeCheckpoint(expected:number,next:number,now=Date.now()){
  if(!Number.isSafeInteger(expected)||expected<0||!Number.isSafeInteger(next)||next<expected)
    throw Error("Invalid public source history checkpoint.");
  return store(true,db=>db.transaction(()=>{
    const current=db.prepare<[],{cursor:number}>(`SELECT cursor FROM source_change_checkpoints
      WHERE consumer='opportunity-radar'`).get()?.cursor;
    if(current!==expected)throw Error("Public source history checkpoint changed.");
    if(next===expected)return expected;
    const page=db.prepare<[number],{seq:number}>("SELECT seq FROM source_changes WHERE seq>? ORDER BY seq LIMIT 250").all(expected);
    const highWater=db.prepare<[],{seq:number}>("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='source_changes'),0) seq").get()!.seq;
    const purgedGap=page.length===0&&next===highWater&&highWater>expected;
    if(!page.some(row=>row.seq===next)&&!purgedGap)
      throw Error("Checkpoint must be a sequence from the next bounded history page or a purged-history gap.");
    const updated=db.prepare(`UPDATE source_change_checkpoints SET cursor=?,updatedAt=?
      WHERE consumer='opportunity-radar' AND cursor=?`).run(next,now,expected);
    if(!updated.changes)throw Error("Public source history checkpoint changed.");
    return next;
  }).immediate(),now);
}

// Whether the publication evidence, across mirrors, is still inside its window.
function publicationSupported(db:Database.Database,nativeId:string,now:number){
  if(!applied(db,publicationProvenanceVersion))return false;
  const latest=(column:"publishedAt"|"renewedAt",where:string,order:string)=>db.prepare<[string,number],{feed:Feed;at:number}>(
    `SELECT feed,${column} at FROM source_changes WHERE nativeId=? AND metadataUntil>? AND ${column} IS NOT NULL
      AND ${where} ORDER BY ${column} ${order},feed LIMIT 1`).get(nativeId,now);
  const basis=latest("renewedAt","kind='renewal'","DESC")??latest("publishedAt","kind<>'baseline'","ASC");
  return !!basis&&basis.at>=now-publicationWindowDays[basis.feed]*day;
}
export function publicSourceHistory(feed:Feed,nativeId:string,limit=25,now=Date.now()):{
  currentState:"open"|"unconfirmed"|"withdrawn"|"expired"|"unavailable";
  changes:ChangeRow[];coverage:"current"|"stale"|"failed"|"unknown";lastVerifiedAt:number|null
}{
  if(!Object.hasOwn(hosts,feed)||!nativeId||nativeId.length>160||!Number.isSafeInteger(limit)||limit<1||limit>100)
    throw Error("Invalid public source history request.");
  const unavailable={currentState:"unavailable" as const,changes:[],coverage:"unknown" as const,lastVerifiedAt:null};
  if(!existsSync(path()))return unavailable;
  return read(db=>{
    if(!columns(db,"source_changes").size)return unavailable;
    const changes=db.prepare<[Record<string,number|string>],ChangeRow>(
      changeSelect(db)+" AND feed=@feed AND nativeId=@nativeId ORDER BY seq DESC LIMIT @limit").all({now,feed,nativeId,limit});
    const source=db.prepare<[string],{refreshed:number;retry:number}>("SELECT refreshed,retry FROM sources WHERE feed=?").get(feed);
    const fresh=!!source&&source.refreshed<=now&&source.refreshed>now-day;
    let coverage:"current"|"stale"|"failed"|"unknown"="unknown";
    if(source&&source.refreshed<=now){
      coverage=source.retry!==source.refreshed+refreshInterval?"failed":fresh?"current":"stale";
    }
    const latest=changes[0];
    let currentState:"open"|"unconfirmed"|"withdrawn"|"expired"|"unavailable"="unavailable";
    if(latest){
      if(latest.kind==="withdrawal")currentState="withdrawn";
      else if(latest.kind==="expiry")currentState="expired";
      else if(!listed.has(latest.kind))currentState="unconfirmed";
      else if(latest.deadline!==null&&latest.deadline<=now)currentState="expired";
      // A failed fetch keeps the last verified sample only while it is still fresh.
      else currentState=fresh&&publicationSupported(db,nativeId,now)?"open":"unconfirmed";
    }
    return {currentState,changes,coverage,lastVerifiedAt:source?.refreshed||null};
  });
}

export function feedsDue(now:number){
  return store(true,db=>{
    const get=db.prepare<[string],{refreshed:number;retry:number;revision:string}>(
      "SELECT refreshed,retry,revision FROM sources WHERE feed=?");
    const unverified=db.prepare("SELECT 1 FROM notices WHERE feed=? AND publicationVerified=0 LIMIT 1");
    return (Object.keys(hosts) as Feed[]).filter(feed=>{
      const row=get.get(feed);
      if(!row||row.retry<=now)return true;
      // A failed fetch keeps its backoff. A successful one is repeated early only to repair what cannot be read.
      if(row.retry!==row.refreshed+refreshInterval)return false;
      return row.revision!==version||row.refreshed>now||!!unverified.get(feed);
    });
  },now);
}
export function backoffFeed(feed:Feed,now=Date.now()){
  store(true,db=>db.transaction(()=>{
    const source=db.prepare<[string],{refreshed:number;retry:number}>("SELECT refreshed,retry FROM sources WHERE feed=?").get(feed);
    // One entry per outage, however many retries fail before the next success.
    const alreadyFailed=!!source&&source.retry!==source.refreshed+refreshInterval;
    db.prepare(`INSERT INTO sources VALUES(?,0,?,?)
      ON CONFLICT(feed) DO UPDATE SET retry=excluded.retry`).run(feed,now+300000,version);
    if(!alreadyFailed)appendChange(db,{feed,nativeId:null,kind:"fetch-failure",priorEvidence:"unavailable",previousSeq:null,
      fingerprint:null,publishedAt:null,renewedAt:null,observedAt:null,checkedAt:now,deadline:null,
      safeUrl:null,excerpt:null,recordedAt:now});
  }).immediate(),now);
}
const filterLive=` CROSS JOIN sources s ON n.feed=s.feed WHERE n.publicationVerified=1 AND s.revision=@version
  AND s.refreshed>@fresh AND s.refreshed<=@now AND n.observed<=@now AND n.deadline>@now AND n.retentionUntil>@now
  AND coalesce(n.renewedAt,n.published) BETWEEN @now-(${publicationWindowSql})*86400000 AND @now AND n.offer IS NOT NULL`;
const live=" FROM notices n"+filterLive;
const params=(now:number)=>({now,fresh:now-day,version});

type Index={epoch:string;at:number;until:number;token:string;groups:Map<string,Map<string,number>>};
let recent:Index|undefined;
function routingIndex(db:Database.Database,now:number){
  const token=db.prepare<[],{token:string}>("SELECT token FROM generation WHERE id=1").get()?.token;
  if(!token)return;
  if(recent && recent.token===token && now>=recent.at && now<recent.until)return recent;
  const rows=db.prepare<[ReturnType<typeof params>],{offer:string;country:string;seq:number;expiry:number}>(
    `SELECT offer,country,max(seq) seq,min(min(deadline,retentionUntil,coalesce(renewedAt,published)+(${publicationWindowSql})*86400000+1,refreshed+86400000)) expiry`+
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
  return read(db=>{
    if(!hasVerifiedNotices(db))return result;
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
  });
}
function filterSegment(db:Database.Database,p:Profile){
  if(!p.buyerTerms&&!p.needTerms&&!p.excludeTerms)return "";
  db.function("matches_segment",(buyer:string,title:string)=>+inSegment(p,buyer,title));
  return " AND matches_segment(n.buyer,n.title)";
}
export function publicPage(profile:Profile,after:number,now:number){
  return read(db=>!hasVerifiedNotices(db)?[]:db.prepare<[Record<string,string|number>],Row>(
    "SELECT n.seq,n.feed,n.id,n.buyerId,n.buyer,n.country,n.title,n.url,n.published,n.deadline,n.fingerprint,n.offer,n.observed,n.renewedAt FROM notices n NOT INDEXED"+
    filterLive+` AND n.seq>@after AND n.offer IN (SELECT value FROM json_each(@offers))
    AND (@world=1 OR country IN (SELECT value FROM json_each(@countries)))`+filterSegment(db,profile)+" ORDER BY seq LIMIT 501")
    .all({...params(now),after,offers:JSON.stringify(profile.offers),countries:JSON.stringify(profile.countries),
      world:+profile.countries.includes("*")}));
}

// Count the candidate pool once per equivalent set of filters. These are
// source-scoped buyer keys, never new relevant credits or a portfolio union.
export function candidateCounts(profiles:Map<string,Profile>,now:number){
  const counts=new Map<string,number>();
  if(!profiles.size || !existsSync(path()))return counts;
  return read(db=>{
    if(!hasVerifiedNotices(db))return new Map([...profiles.keys()].map(id=>[id,0]));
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
  });
}

// Lazy snapshot for a single Manager read. Never persist private routing
// criteria in the shared store or reopen SQLite for every scored observation.
export function currentNotices(profile:Profile,now:number){
  if(!existsSync(path()))return new Map<string,number>();
  return read(db=>new Map(!hasVerifiedNotices(db)?[]:db.prepare<[Record<string,string|number>],{id:string;observed:number}>(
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
  return read(db=>!hasVerifiedNotices(db)?[]:db.prepare<Record<string,number|string>,DemandNotice>(`
    SELECT n.seq,n.feed,n.id,n.buyerId,n.buyer,n.country,n.title,n.url,n.published,n.deadline,n.fingerprint,n.offer,n.observed,n.renewedAt
    FROM notices n JOIN sources s ON n.feed=s.feed
    WHERE s.revision=@version AND s.refreshed>@fresh AND s.refreshed<=@now
      AND n.publicationVerified=1 AND n.observed<=@now AND n.deadline>@now AND n.retentionUntil>@now
      AND coalesce(n.renewedAt,n.published)>=@now-(${publicationWindowSql})*86400000
      AND coalesce(n.renewedAt,n.published)<=@now
    ORDER BY n.published,n.id`).all(params(now)));
}
