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
type ChangeKind="observed"|"baseline"|"reobserved"|"correction"|"renewal"|"withdrawal"|"expiry"|"sample-omission"|"fetch-failure";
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
      CREATE INDEX IF NOT EXISTS source_changes_retention ON source_changes(metadataUntil,seq);
      CREATE TABLE IF NOT EXISTS shared_discovery_migrations(version INTEGER PRIMARY KEY,appliedAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS source_change_checkpoints(
        consumer TEXT PRIMARY KEY,cursor INTEGER NOT NULL,updatedAt INTEGER NOT NULL);`);
    if(write){migrateSourceHistory(db,now);purgeSourceHistory(db,now);}
    return fn(db);
  }finally{db.close();}
}
function migrateSourceHistory(db:Database.Database,now:number){
  db.transaction(()=>{
    const hasColumn=(table:string,column:string)=>db.prepare<[],{name:string}>(
      `PRAGMA table_info(${table})`).all().some(row=>row.name===column);
    if(!hasColumn("notices","renewedAt"))db.exec("ALTER TABLE notices ADD COLUMN renewedAt INTEGER");
    if(!hasColumn("notices","retentionUntil"))db.exec("ALTER TABLE notices ADD COLUMN retentionUntil INTEGER");
    if(!hasColumn("notices","publicationVerified"))db.exec("ALTER TABLE notices ADD COLUMN publicationVerified INTEGER NOT NULL DEFAULT 0");
    if(!hasColumn("notices","publicationFeed"))db.exec("ALTER TABLE notices ADD COLUMN publicationFeed TEXT");
    if(!hasColumn("notices","renewedFeed"))db.exec("ALTER TABLE notices ADD COLUMN renewedFeed TEXT");
    if(!hasColumn("source_changes","renewedAt"))db.exec("ALTER TABLE source_changes ADD COLUMN renewedAt INTEGER");
    db.exec("CREATE INDEX IF NOT EXISTS notice_retention ON notices(retentionUntil)");
  }).immediate();
  if(!db.prepare("SELECT 1 FROM shared_discovery_migrations WHERE version=?").get(initialSourceHistoryVersion)){
    db.transaction(()=>{
      const insert=db.prepare(`INSERT INTO source_changes
        (feed,nativeId,kind,priorEvidence,previousSeq,fingerprint,publishedAt,renewedAt,observedAt,checkedAt,deadline,
          safeUrl,excerpt,excerptUntil,metadataUntil,recordedAt)
        SELECT n.feed,n.id,'baseline','unavailable',NULL,n.fingerprint,NULL,NULL,n.observed,
          CASE WHEN s.refreshed>0 AND s.refreshed<=? THEN s.refreshed ELSE NULL END,
          n.deadline,n.url,n.title,?,?,?
        FROM notices n LEFT JOIN sources s ON s.feed=n.feed`);
      insert.run(now,now+90*day,addUtcMonths(now,12),now);
      db.prepare("INSERT OR IGNORE INTO source_change_checkpoints VALUES('opportunity-radar',0,?)").run(now);
      db.prepare("INSERT OR IGNORE INTO shared_discovery_migrations VALUES(?,?)").run(initialSourceHistoryVersion,now);
    }).immediate();
  }
  if(!db.prepare("SELECT 1 FROM shared_discovery_migrations WHERE version=?").get(sourceRenewalVersion))
    db.prepare("INSERT OR IGNORE INTO shared_discovery_migrations VALUES(?,?)").run(sourceRenewalVersion,now);
  db.prepare("INSERT OR IGNORE INTO source_change_checkpoints VALUES('opportunity-radar',0,?)").run(now);
  if(!db.prepare("SELECT 1 FROM shared_discovery_migrations WHERE version=?").get(publicRetentionVersion)){
    const update=db.prepare("UPDATE notices SET retentionUntil=? WHERE id=?");
    const migrate=db.transaction(()=>{
      for(const row of db.prepare<[],{id:string;observed:number}>("SELECT id,observed FROM notices WHERE retentionUntil IS NULL").all())
        update.run(addUtcMonths(row.observed,12),row.id);
      db.prepare("INSERT OR IGNORE INTO shared_discovery_migrations VALUES(?,?)").run(publicRetentionVersion,now);
    });
    migrate.immediate();
  }
  if(!db.prepare("SELECT 1 FROM shared_discovery_migrations WHERE version=?").get(publicationProvenanceVersion)){
    db.transaction(()=>{
      db.prepare("UPDATE source_changes SET publishedAt=NULL,renewedAt=NULL WHERE kind='baseline'").run();
      db.prepare("INSERT OR IGNORE INTO shared_discovery_migrations VALUES(?,?)").run(publicationProvenanceVersion,now);
    }).immediate();
  }
}
function purgeSourceHistory(db:Database.Database,now:number){
  db.prepare("UPDATE source_changes SET excerpt=NULL WHERE excerpt IS NOT NULL AND excerptUntil<=?").run(now);
  db.prepare("DELETE FROM source_changes WHERE metadataUntil<=?").run(now);
  const removed=db.prepare("DELETE FROM notices WHERE retentionUntil IS NOT NULL AND retentionUntil<=?").run(now);
  if(removed.changes){db.prepare("INSERT OR REPLACE INTO generation VALUES(1,?)").run(randomUUID());recent=undefined;}
}
function appendChange(db:Database.Database,change:{feed:Feed;nativeId:string|null;kind:ChangeKind;priorEvidence:"known"|"unavailable";
  previousSeq:number|null;fingerprint:string|null;publishedAt:number|null;renewedAt?:number|null;observedAt:number|null;checkedAt:number|null;
  deadline:number|null;safeUrl:string|null;excerpt:string|null;recordedAt:number}){
  db.prepare(`INSERT INTO source_changes
    (feed,nativeId,kind,priorEvidence,previousSeq,fingerprint,publishedAt,renewedAt,observedAt,checkedAt,deadline,
      safeUrl,excerpt,excerptUntil,metadataUntil,recordedAt)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(change.feed,change.nativeId,change.kind,change.priorEvidence,
      change.previousSeq,change.fingerprint,change.publishedAt,change.renewedAt??null,change.observedAt,change.checkedAt,change.deadline,
      change.safeUrl,change.excerpt,change.recordedAt+90*day,addUtcMonths(change.recordedAt,12),change.recordedAt);
  const seq=db.prepare<[],{seq:number}>("SELECT last_insert_rowid() seq").get()!.seq;
  if(change.nativeId!==null)db.prepare("UPDATE source_changes SET metadataUntil=? WHERE feed=? AND nativeId=?")
    .run(addUtcMonths(change.recordedAt,12),change.feed,change.nativeId);
  return seq;
}
function latestChange(db:Database.Database,feed:Feed,nativeId:string){
  return db.prepare<[string,string],{seq:number}>("SELECT seq FROM source_changes WHERE feed=? AND nativeId=? ORDER BY seq DESC LIMIT 1").get(feed,nativeId);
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
    checkedAt:now,deadline:prior.deadline,safeUrl:prior.url,excerpt:prior.title,recordedAt:now});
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
  const withdrawn=new Map<string,{feed:Feed;n:GlobalNotice;fingerprint:string}>();
  const expired=new Map<string,{feed:Feed;n:GlobalNotice;fingerprint:string}>();
  for(const feed of feeds){
    if(!Object.hasOwn(hosts,feed))throw Error("Unknown feed.");
    for(const n of input[feed]!){
      if(!valid(feed,n,now))continue;
      const fingerprint=hash([version,feed,n.id,n.buyerId,n.buyer,n.title,n.country,n.url,n.published,n.deadline,n.renewedAt??null]);
      if(n.status==="withdrawn"){withdrawn.set(n.id,{feed,n,fingerprint});continue;}
      if(n.deadline<=now){expired.set(n.id,{feed,n,fingerprint});continue;}
      if((n.renewedAt??n.published)<now-publicationWindowDays[feed]*day)continue;
      const records=sourceObservations.get(feed)??new Map();
      records.set(n.id,{feed,n,fingerprint});
      sourceObservations.set(feed,records);
      const prior=unique.get(n.id);
      if(!prior||n.published<prior.n.published||(n.published===prior.n.published&&feed<prior.feed))
        unique.set(n.id,{feed,n,fingerprint});
    }
  }
  const existing=store(true,db=>new Map(db.prepare<[],{id:string;fingerprint:string;publicationVerified:number}>(
    "SELECT id,fingerprint,publicationVerified FROM notices").all().map(r=>[r.id,r])),now);
  const changed=[...unique.values()].filter(x=>{
    const prior=existing.get(x.n.id);return !prior?.publicationVerified||prior.fingerprint!==x.fingerprint;
  });
  const {workers,offers}=await parallelOffers(changed.map(x=>x.n),signal);
  signal.throwIfAborted();
  return store(true,db=>db.transaction(()=>{
    const save=db.prepare("INSERT INTO notices(feed,id,buyerId,buyer,country,title,url,published,deadline,fingerprint,offer,observed,renewedAt,retentionUntil,publicationVerified,publicationFeed,renewedFeed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)");
    const remove=db.prepare("DELETE FROM notices WHERE id=?");
    const refresh=db.prepare("INSERT OR REPLACE INTO sources VALUES(?,?,?,?)");
    let retired=0;
    for(const feed of feeds){
      const records=db.prepare<[string],{id:string;seq:number;fingerprint:string;published:number;deadline:number;
        url:string;title:string;observed:number;renewedAt:number|null;publicationVerified:number}>(
          "SELECT id,seq,fingerprint,published,deadline,url,title,observed,renewedAt,publicationVerified FROM notices WHERE feed=?").all(feed);
      const priorById=new Map(records.map(r=>[r.id,r]));
      const currentRows=[...unique.values()].filter(row=>row.feed===feed);
      for(const prior of records){
        const next=sourceObservations.get(feed)?.get(prior.id);
        const withdrawal=withdrawn.get(prior.id);
        const expiry=expired.get(prior.id);
        if(withdrawal?.feed===feed){
          const previous=ensurePriorChange(db,feed,prior,now);
          appendChange(db,{feed,nativeId:prior.id,kind:"withdrawal",priorEvidence:prior.publicationVerified?"known":"unavailable",
            previousSeq:previous.seq,fingerprint:prior.fingerprint,publishedAt:prior.publicationVerified?prior.published:null,
            renewedAt:prior.publicationVerified?prior.renewedAt:null,
            observedAt:now,checkedAt:now,deadline:prior.deadline,safeUrl:prior.url,excerpt:null,recordedAt:now});
          retired+=remove.run(prior.id).changes;
          continue;
        }
        if(expiry?.feed===feed){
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
          appendChange(db,{feed,nativeId:prior.id,kind:prior.deadline<=now?"expiry":"sample-omission",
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
          const kind=isRenewal?"renewal":next.fingerprint===prior.fingerprint?"reobserved":"correction";
          appendChange(db,{feed,nativeId:prior.id,kind,
            priorEvidence:prior.publicationVerified?"known":"unavailable",previousSeq:previous.seq,fingerprint:next.fingerprint,
            publishedAt:next.n.published,renewedAt:next.n.renewedAt??prior.renewedAt,observedAt:now,
            checkedAt:now,deadline:next.n.deadline,safeUrl:next.n.url,excerpt:next.n.title,recordedAt:now});
        }
      }
      for(const next of currentRows){
        if(priorById.has(next.n.id))continue;
        const previous=latestChange(db,feed,next.n.id);
        const priorPublished=earliestVerifiedPublication(db,next.n.id,{feed,published:next.n.published});
        appendChange(db,{feed,nativeId:next.n.id,kind:next.n.status==="renewed"?"renewal":previous?"reobserved":"observed",
          priorEvidence:previous||priorPublished.feed!==feed?"known":"unavailable",
          previousSeq:previous?.seq??null,fingerprint:next.fingerprint,
          publishedAt:next.n.published,renewedAt:next.n.renewedAt??null,observedAt:now,
          checkedAt:now,deadline:next.n.deadline,safeUrl:next.n.url,excerpt:next.n.title,recordedAt:now});
      }
      for(const next of sourceObservations.get(feed)?.values()??[]){
        if(unique.get(next.n.id)?.feed===feed)continue;
        const previous=latestChange(db,feed,next.n.id);
        const prior=db.prepare<[string,string],{kind:ChangeKind;fingerprint:string|null}>(
          "SELECT kind,fingerprint FROM source_changes WHERE feed=? AND nativeId=? ORDER BY seq DESC LIMIT 1").get(feed,next.n.id);
        if(prior?.fingerprint===next.fingerprint&&prior.kind!=="sample-omission"&&prior.kind!=="withdrawal"&&prior.kind!=="expiry")continue;
        const priorPublished=earliestVerifiedPublication(db,next.n.id,{feed,published:next.n.published});
        const resumed=prior?.kind==="sample-omission"||prior?.kind==="withdrawal"||prior?.kind==="expiry";
        const kind=next.n.status==="renewed"?"renewal":prior?(resumed?"reobserved":"correction"):"observed";
        appendChange(db,{feed,nativeId:next.n.id,kind,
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
            AND c.kind IN ('observed','reobserved','correction','renewal')`).all(feed);
      for(const prior of activeSources){
        if(sourceObservations.get(feed)?.has(prior.nativeId))continue;
        appendChange(db,{feed,nativeId:prior.nativeId,kind:prior.deadline!==null&&prior.deadline<=now?"expiry":"sample-omission",
          priorEvidence:"known",previousSeq:prior.seq,fingerprint:prior.fingerprint,publishedAt:prior.publishedAt,
          renewedAt:prior.renewedAt,observedAt:prior.observedAt,checkedAt:now,deadline:prior.deadline,
          safeUrl:prior.safeUrl,excerpt:null,recordedAt:now});
      }
      for(const tombstone of [...withdrawn.values(),...expired.values()]){
        if(tombstone.feed!==feed||priorById.has(tombstone.n.id))continue;
        const previous=latestChange(db,feed,tombstone.n.id);
        appendChange(db,{feed,nativeId:tombstone.n.id,kind:tombstone.n.status==="withdrawn"?"withdrawal":"expiry",
          priorEvidence:previous?"known":"unavailable",previousSeq:previous?.seq??null,fingerprint:tombstone.fingerprint,
          publishedAt:tombstone.n.published,renewedAt:tombstone.n.renewedAt??null,observedAt:now,checkedAt:now,
          deadline:tombstone.n.deadline,safeUrl:tombstone.n.url,excerpt:null,recordedAt:now});
      }
      refresh.run(feed,now,now+refreshInterval,version);
    }
    changed.forEach(({feed,n,fingerprint},i)=>{
      const publication=earliestVerifiedPublication(db,n.id,{feed,published:n.published});
      const renewal=latestVerifiedRenewal(db,n.id,n.status==="renewed"&&n.renewedAt?{feed,renewedAt:n.renewedAt}:null);
      remove.run(n.id);
      save.run(feed,n.id,n.buyerId,n.buyer,n.country,n.title,n.url,publication.published,n.deadline,fingerprint,
        offers[i]??null,now,renewal?.renewedAt??null,addUtcMonths(now,12),publication.feed,renewal?.feed??null);
    });
    if(changed.length || retired)db.prepare("INSERT OR REPLACE INTO generation VALUES(1,?)").run(randomUUID());
    recent=undefined;
    return {workers,accepted:unique.size,changed:changed.length,retired,matched:offers.filter(Boolean).length};
  }).immediate(),now);
}

export function publicChangePage(afterSequence=0,limit=250,now=Date.now()):{
  items:ChangeRow[];nextCursor:number;hasMore:boolean;historyGap:boolean
}{
  if(!Number.isSafeInteger(afterSequence)||afterSequence<0||!Number.isSafeInteger(limit)||limit<1||limit>250)
    throw Error("Invalid public source history cursor or limit.");
  if(!existsSync(path()))return {items:[],nextCursor:afterSequence,hasMore:false,historyGap:false};
  return store(true,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='source_changes'").get())
      return {items:[],nextCursor:afterSequence,hasMore:false,historyGap:false};
    const rows=db.prepare<[number,number,number],ChangeRow>(`SELECT seq,feed,nativeId,kind,priorEvidence,previousSeq,fingerprint,
      publishedAt,renewedAt,observedAt,checkedAt,deadline,safeUrl,
      CASE WHEN excerptUntil>? THEN excerpt ELSE NULL END excerpt,recordedAt
      FROM source_changes WHERE seq>? ORDER BY seq LIMIT ?`).all(now,afterSequence,limit+1);
    const hasMore=rows.length>limit,items=rows.slice(0,limit);
    let previous=afterSequence,historyGap=false;
    for(const row of items){if(row.seq!==previous+1)historyGap=true;previous=row.seq;}
    const highWater=db.prepare<[],{seq:number}>("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='source_changes'),0) seq").get()!.seq;
    if(!items.length&&highWater>afterSequence)historyGap=true;
    return {items,nextCursor:items.at(-1)?.seq??(historyGap?highWater:afterSequence),hasMore,historyGap};
  },now);
}

// This is a journal-sequence checkpoint for the Radar consumer. It is not the
// current-notice rowid or a Business-scoped Finder cursor.
export function publicSourceChangeCheckpoint(){
  if(!existsSync(path()))return 0;
  return store(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='source_change_checkpoints'").get())return 0;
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

export function publicSourceHistory(feed:Feed,nativeId:string,limit=25,now=Date.now()):{
  currentState:"open"|"unconfirmed"|"withdrawn"|"expired"|"unavailable";
  changes:ChangeRow[];coverage:"current"|"stale"|"failed"|"unknown";lastVerifiedAt:number|null
}{
  if(!Object.hasOwn(hosts,feed)||!nativeId||nativeId.length>160||!Number.isSafeInteger(limit)||limit<1||limit>100)
    throw Error("Invalid public source history request.");
  if(!existsSync(path()))return {currentState:"unavailable",changes:[],coverage:"unknown",lastVerifiedAt:null};
  return store(true,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='source_changes'").get())
      return {currentState:"unavailable",changes:[],coverage:"unknown",lastVerifiedAt:null};
    const changes=db.prepare<[number,string,string,number],ChangeRow>(`SELECT seq,feed,nativeId,kind,priorEvidence,previousSeq,fingerprint,
      publishedAt,renewedAt,observedAt,checkedAt,deadline,safeUrl,
      CASE WHEN excerptUntil>? THEN excerpt ELSE NULL END excerpt,recordedAt
      FROM source_changes WHERE feed=? AND nativeId=? ORDER BY seq DESC LIMIT ?`).all(now,feed,nativeId,limit);
    const latest=changes[0];
    let currentState:"open"|"unconfirmed"|"withdrawn"|"expired"|"unavailable"="unavailable";
    if(latest){
      if(latest.kind==="baseline"||latest.kind==="sample-omission")currentState="unconfirmed";
      else if(latest.kind==="withdrawal")currentState="withdrawn";
      else if(latest.kind==="expiry" || (latest.deadline!==null&&latest.deadline<=now))currentState="expired";
      else currentState="open";
    }
    const source=db.prepare<[string],{refreshed:number;retry:number}>("SELECT refreshed,retry FROM sources WHERE feed=?").get(feed);
    let coverage:"current"|"stale"|"failed"|"unknown"="unknown";
    if(source){
      coverage=source.refreshed>now?"unknown":source.retry!==source.refreshed+refreshInterval?"failed":source.refreshed>now-day?"current":"stale";
    }
    return {currentState,changes,coverage,lastVerifiedAt:source?.refreshed||null};
  },now);
}

export function feedsDue(now:number){
  return store(true,db=>{
    const get=db.prepare<[string],{retry:number;revision:string}>("SELECT retry,revision FROM sources WHERE feed=?");
    return (Object.keys(hosts) as Feed[]).filter(feed=>{
      const row=get.get(feed);return !row || row.revision!==version || row.retry<=now;
    });
  },now);
}
export function backoffFeed(feed:Feed,now=Date.now()){
  store(true,db=>db.transaction(()=>{
    db.prepare(`INSERT INTO sources VALUES(?,0,?,?)
      ON CONFLICT(feed) DO UPDATE SET retry=excluded.retry`).run(feed,now+300000,version);
    appendChange(db,{feed,nativeId:null,kind:"fetch-failure",priorEvidence:"unavailable",previousSeq:null,
      fingerprint:null,publishedAt:null,renewedAt:null,observedAt:null,checkedAt:now,deadline:null,
      safeUrl:null,excerpt:null,recordedAt:now});
  }).immediate(),now);
}
const filterLive=` CROSS JOIN sources s ON n.feed=s.feed WHERE n.publicationVerified=1 AND s.revision=@version
  AND s.refreshed>@fresh AND n.deadline>@now
  AND coalesce(n.renewedAt,n.published)>=@now-(${publicationWindowSql})*86400000 AND n.offer IS NOT NULL`;
const live=" FROM notices n"+filterLive;
const params=(now:number)=>({now,fresh:now-day,version});

type Index={epoch:string;at:number;until:number;token:string;groups:Map<string,Map<string,number>>};
let recent:Index|undefined;
function routingIndex(db:Database.Database,now:number){
  const token=db.prepare<[],{token:string}>("SELECT token FROM generation WHERE id=1").get()?.token;
  if(!token)return;
  if(recent && recent.token===token && now>=recent.at && now<recent.until)return recent;
  const rows=db.prepare<[ReturnType<typeof params>],{offer:string;country:string;seq:number;expiry:number}>(
    `SELECT offer,country,max(seq) seq,min(min(deadline,coalesce(renewedAt,published)+(${publicationWindowSql})*86400000+1,refreshed+86400000)) expiry`+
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
  return store(true,db=>db.transaction(()=>{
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
  })(),now);
}
function filterSegment(db:Database.Database,p:Profile){
  if(!p.buyerTerms&&!p.needTerms&&!p.excludeTerms)return "";
  db.function("matches_segment",(buyer:string,title:string)=>+inSegment(p,buyer,title));
  return " AND matches_segment(n.buyer,n.title)";
}
export function publicPage(profile:Profile,after:number,now:number){
  return store(true,db=>db.prepare<[Record<string,string|number>],Row>(
    "SELECT n.seq,n.feed,n.id,n.buyerId,n.buyer,n.country,n.title,n.url,n.published,n.deadline,n.fingerprint,n.offer,n.observed,n.renewedAt FROM notices n NOT INDEXED"+
    filterLive+` AND n.seq>@after AND n.offer IN (SELECT value FROM json_each(@offers))
    AND (@world=1 OR country IN (SELECT value FROM json_each(@countries)))`+filterSegment(db,profile)+" ORDER BY seq LIMIT 501")
    .all({...params(now),after,offers:JSON.stringify(profile.offers),countries:JSON.stringify(profile.countries),
      world:+profile.countries.includes("*")}),now);
}

// Count the candidate pool once per equivalent set of filters. These are
// source-scoped buyer keys, never new relevant credits or a portfolio union.
export function candidateCounts(profiles:Map<string,Profile>,now:number){
  const counts=new Map<string,number>();
  if(!profiles.size || !existsSync(path()))return counts;
  return store(true,db=>db.transaction(()=>{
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
  })(),now);
}

// Lazy snapshot for a single Manager read. Never persist private routing
// criteria in the shared store or reopen SQLite for every scored observation.
export function currentNotices(profile:Profile,now:number){
  if(!existsSync(path()))return new Map<string,number>();
  return store(true,db=>new Map(db.prepare<[Record<string,string|number>],{id:string;observed:number}>(
    "SELECT id,observed"+live+` AND offer IN (SELECT value FROM json_each(@offers))
      AND (@world=1 OR country IN (SELECT value FROM json_each(@countries)))`+filterSegment(db,profile))
    .all({...params(now),offers:JSON.stringify(profile.offers),countries:JSON.stringify(profile.countries),
      world:+profile.countries.includes("*")}).map(r=>[r.id,r.observed])),now);
}

// Include unmet needs that have no catalogue match. The private business
// planner uses the same publication, refresh and withdrawal rules as Finders.
export type DemandNotice=GlobalNotice & {offer:string|null;feed:Feed;observed:number};
export function demandNotices(now:number):DemandNotice[]{
  if(!existsSync(path()))throw Error("No shared demand snapshot.");
  return store(true,db=>db.prepare<Record<string,number|string>,DemandNotice>(`
    SELECT n.seq,n.feed,n.id,n.buyerId,n.buyer,n.country,n.title,n.url,n.published,n.deadline,n.fingerprint,n.offer,n.observed,n.renewedAt
    FROM notices n JOIN sources s ON n.feed=s.feed
    WHERE s.revision=@version AND s.refreshed>@fresh AND s.refreshed<=@now
      AND n.publicationVerified=1 AND n.observed<=@now AND n.deadline>@now
      AND coalesce(n.renewedAt,n.published)>=@now-(${publicationWindowSql})*86400000
      AND coalesce(n.renewedAt,n.published)<=@now
    ORDER BY n.published,n.id`).all(params(now)),now);
}
