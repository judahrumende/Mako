import {spawn} from "node:child_process";
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import Database from "better-sqlite3";
import {advancePublicSourceChangeCheckpoint,backoffFeed,candidateCounts,currentNotices,demandNotices,feedsDue,
  publicChangePage,publicPage,publicSourceChangeBatch,publicSourceChangeCheckpoint,publicSourceHistory,publishPublicFeeds,
  routeProfiles} from "../commerce/shared-discovery.js";
import type {GlobalNotice} from "../commerce/global-notice.js";

async function disposable(test:(home:string)=>Promise<void>){
  const home=mkdtempSync(join(tmpdir(),"mako-source-history-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{await test(home);}finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
}

const signal=new AbortController().signal;
const profile={offers:["csv-cleanup"],countries:["*"]};
const day=86400000;
function notice(id:string,now:number,title="Initial request"):GlobalNotice{
  return {id,buyerId:"registry:"+id,buyer:"Public buyer",country:"AU",title,
    url:"https://projects.worldbank.org/notices/"+id,published:now-1000,deadline:now+86400000};
}

it("keeps corrections and sample omissions as bounded, replayable source history",()=>disposable(async()=>{
  const now=Date.parse("2026-12-28T04:00:00Z"),original=notice("history-1",now);
  await publishPublicFeeds({world:[original]},signal,now);

  const first=publicChangePage(0,1,now);
  expect(first.items).toHaveLength(1);
  expect(first.items[0]).toMatchObject({kind:"observed",feed:"world",nativeId:original.id,
    publishedAt:original.published,checkedAt:now,excerpt:original.title,priorEvidence:"unavailable"});
  expect(first.hasMore).toBe(false);

  await publishPublicFeeds({world:[{...notice(original.id,now+1000,"Corrected request title"),published:original.published}]},signal,now+1000);
  const correctionPage=publicChangePage(first.nextCursor,1,now+1000);
  expect(correctionPage.items).toHaveLength(1);
  expect(correctionPage.items[0]).toMatchObject({kind:"correction",nativeId:original.id,
    previousSeq:first.items[0].seq,excerpt:"Corrected request title"});
  expect(correctionPage.hasMore).toBe(false);

  await publishPublicFeeds({world:[]},signal,now+2000);
  const history=publicSourceHistory("world",original.id,10,now+2000);
  expect(history.currentState).toBe("unconfirmed");
  expect(history.changes.map(change=>change.kind)).toEqual(["sample-omission","correction","observed"]);
  expect(history.changes[1]).toMatchObject({excerpt:"Corrected request title",publishedAt:original.published});
  expect(history.changes[2]).toMatchObject({excerpt:"Initial request",publishedAt:original.published});
}));

it("distinguishes authoritative renewal, withdrawal, expiry and failed coverage",()=>disposable(async()=>{
  const start=Date.parse("2026-12-01T04:00:00Z"),published=start-1000;
  const original={...notice("renewal-1",start),published,deadline:start+86400000};
  await publishPublicFeeds({world:[original]},signal,start);

  const renewedAt=start+20*86400000,renewal={...original,title:"CSV cleanup renewal",deadline:renewedAt+4*86400000,
    status:"renewed",renewedAt:renewedAt-2*86400000};
  await publishPublicFeeds({world:[renewal]},signal,renewedAt);
  let history=publicSourceHistory("world",original.id,10,renewedAt);
  expect(history.currentState).toBe("open");
  expect(history.changes[0]).toMatchObject({kind:"renewal",publishedAt:published,renewedAt:renewal.renewedAt});
  expect(publicPage(profile,0,renewedAt).map(row=>row.id)).toEqual([original.id]);

  backoffFeed("world",renewedAt+1);
  history=publicSourceHistory("world",original.id,10,renewedAt+1);
  expect(history).toMatchObject({currentState:"open",coverage:"failed",lastVerifiedAt:renewedAt});
  expect(publicPage(profile,0,renewedAt+1)).toHaveLength(1);

  const expiredAt=renewedAt+2,expires=notice("expiry-1",expiredAt-1);
  expires.deadline=expiredAt;
  await publishPublicFeeds({world:[{...renewal,status:"withdrawn"},expires]},signal,expiredAt-1);
  await publishPublicFeeds({world:[]},signal,expiredAt);
  expect(publicSourceHistory("world",original.id,10,expiredAt).changes[0].kind).toBe("withdrawal");
  expect(publicSourceHistory("world",expires.id,10,expiredAt).currentState).toBe("expired");
  expect(publicSourceHistory("world",expires.id,10,expiredAt).changes[0].kind).toBe("expiry");
}));

it("migrates legacy current rows once and replays an interrupted journal page from its durable checkpoint",()=>disposable(async home=>{
  const now=Date.parse("2026-12-28T05:00:00Z"),legacy=notice("legacy-1",now,"Legacy permitted request");
  const db=new Database(join(home,"shared-discovery.db"));
  db.exec(`CREATE TABLE sources(feed TEXT PRIMARY KEY,refreshed INTEGER,retry INTEGER,revision TEXT);
    CREATE TABLE generation(id INTEGER PRIMARY KEY,token TEXT);
    CREATE TABLE notices(seq INTEGER PRIMARY KEY AUTOINCREMENT,feed TEXT NOT NULL,id TEXT NOT NULL UNIQUE,
      buyerId TEXT NOT NULL,buyer TEXT NOT NULL,country TEXT NOT NULL,title TEXT NOT NULL,url TEXT NOT NULL,
      published INTEGER NOT NULL,deadline INTEGER NOT NULL,fingerprint TEXT NOT NULL,offer TEXT,observed INTEGER NOT NULL);
    INSERT INTO generation VALUES(0,'epoch'),(1,'generation');`);
  db.prepare("INSERT INTO sources VALUES(?,?,?,?)").run("world",now,now+3600000,"legacy-version");
  db.prepare(`INSERT INTO notices(feed,id,buyerId,buyer,country,title,url,published,deadline,fingerprint,offer,observed)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run("world",legacy.id,legacy.buyerId,legacy.buyer,legacy.country,legacy.title,legacy.url,
      legacy.published,legacy.deadline,"legacy-fingerprint","csv-cleanup",now);
  db.close();

  await publishPublicFeeds({world:[{...legacy,published:undefined,status:"renewed",renewedAt:now+500} as unknown as GlobalNotice]},signal,now+1000);
  let page=publicChangePage(0,10,now+1000);
  expect(page.items).toHaveLength(2);
  expect(page.items[0]).toMatchObject({kind:"baseline",nativeId:legacy.id,priorEvidence:"unavailable",
    publishedAt:null,excerpt:legacy.title});
  expect(publicPage(profile,0,now+1000)).toEqual([]);
  expect(page.items[1]).toMatchObject({kind:"sample-omission",previousSeq:page.items[0].seq});
  expect(page.items.some(change=>change.kind==="renewal")).toBe(false);

  await publishPublicFeeds({world:[]},signal,now+2000);
  expect(publicChangePage(0,10,now+2000).items).toHaveLength(2);
  const legacyPage=publicSourceChangeBatch(10,now+2000);
  advancePublicSourceChangeCheckpoint(0,legacyPage.nextCursor,now+2000);

  await publishPublicFeeds({world:[notice("batch-1",now),notice("batch-2",now),notice("batch-3",now)]},signal,now+3000);
  expect(publicSourceChangeCheckpoint()).toBe(2);
  const interrupted=publicSourceChangeBatch(1,now+3000);
  expect(interrupted.items).toHaveLength(1);
  expect(publicSourceChangeBatch(1,now+3000)).toEqual(interrupted);
  expect(publicSourceChangeCheckpoint()).toBe(2);

  expect(advancePublicSourceChangeCheckpoint(2,interrupted.nextCursor,now+3000)).toBe(interrupted.nextCursor);
  const resumed=publicSourceChangeBatch(1,now+3000);
  expect(resumed.items).toHaveLength(1);
  expect(resumed.items[0].nativeId).toBe("batch-2");
  expect(()=>advancePublicSourceChangeCheckpoint(2,resumed.nextCursor,now+3000)).toThrow(/checkpoint changed/i);
}));

it("keeps exact procurement age, refresh and deadline boundaries and does not let a mirror renew age",()=>disposable(async()=>{
  const now=Date.parse("2026-12-28T06:00:00Z");
  const atBoundary={...notice("age-boundary",now,"CSV cleanup"),published:now-30*day,deadline:now+2*day};
  const freshSource={...notice("fresh-source",now,"CSV cleanup"),published:now-29*day,deadline:now+2*day};
  const tooOld={...notice("age-old",now,"CSV cleanup"),published:now-30*day-1,deadline:now+2*day};
  const europeBoundary={...notice("europe-age-boundary",now,"CSV cleanup"),
    url:"https://ted.europa.eu/en/notice/europe-age-boundary",published:now-7*day,deadline:now+2*day};
  const europeMirror={...notice(europeBoundary.id,now,"CSV cleanup"),published:now-day,
    deadline:now+2*day};
  const europeOld={...notice("europe-age-old",now,"CSV cleanup"),
    url:"https://ted.europa.eu/en/notice/europe-age-old",published:now-7*day-1,deadline:now+2*day};
  const unmarkedRenewal={...notice("age-unmarked-renewal",now,"CSV cleanup"),published:now-31*day,
    deadline:now+2*day,renewedAt:now-1};
  const future={...notice("age-future",now,"CSV cleanup"),published:now+1,deadline:now+2*day};
  const deadline={...notice("deadline-boundary",now,"CSV cleanup"),deadline:now+1};
  await publishPublicFeeds({world:[atBoundary,freshSource,tooOld,unmarkedRenewal,future,deadline,europeMirror],
    europe:[europeBoundary,europeOld]},signal,now);
  expect(publicPage(profile,0,now).map(row=>row.id).sort()).toEqual([
    "age-boundary","deadline-boundary","europe-age-boundary","fresh-source",
  ]);

  expect(publicPage(profile,0,now+1).map(row=>row.id)).toEqual(["fresh-source"]);
  expect(publicPage(profile,0,now+day-1).map(row=>row.id)).toEqual(["fresh-source"]);
  expect(publicPage(profile,0,now+day)).toEqual([]);
  expect(publicPage(profile,0,now+day+1)).toEqual([]);

  await publishPublicFeeds({world:[atBoundary,freshSource]},signal,now+1);
  expect(publicPage(profile,0,now+1).map(row=>row.id)).toEqual(["fresh-source"]);
  expect(publicSourceHistory("world",atBoundary.id,10,now+1).changes[0].kind).toBe("aged-out");
}));

it("records a source-reported deadline correction as expiry",()=>disposable(async()=>{
  const now=Date.parse("2026-12-28T06:30:00Z"),initial=notice("source-expiry",now,"CSV cleanup");
  initial.deadline=now+day;
  await publishPublicFeeds({world:[initial]},signal,now);
  await publishPublicFeeds({world:[{...initial,deadline:now-1}]},signal,now+1);
  expect(publicSourceHistory("world",initial.id,10,now+1).changes[0]).toMatchObject({kind:"expiry",priorEvidence:"known"});
}));

it("purges excerpts and inactive public metadata when a restored store is opened",()=>disposable(async home=>{
  const now=Date.parse("2026-12-28T07:00:00Z"),record=notice("retained-1",now,"CSV cleanup request");
  await publishPublicFeeds({world:[record]},signal,now);

  const restored=join(home,"restored");
  mkdirSync(restored);
  copyFileSync(join(home,"shared-discovery.db"),join(restored,"shared-discovery.db"));
  vi.stubEnv("ARCHIPELAGO_HOME",restored);

  expect(publicSourceHistory("world",record.id,10,now+90*day-1).changes[0].excerpt).toBe(record.title);
  expect(publicSourceHistory("world",record.id,10,now+90*day).changes[0].excerpt).toBeNull();

  const oneYearLater=new Date(now);
  oneYearLater.setUTCFullYear(oneYearLater.getUTCFullYear()+1);
  const beforePurge=publicSourceHistory("world",record.id,10,oneYearLater.getTime()-1);
  expect(beforePurge.changes[0].kind).toBe("observed");
  expect(publicSourceHistory("world",record.id,10,oneYearLater.getTime())).toMatchObject({
    currentState:"unavailable",changes:[],coverage:"stale",
  });
  const page=publicSourceChangeBatch(10,oneYearLater.getTime());
  expect(page.items).toEqual([]);
  expect(page.historyGap).toBe(true);
  expect(page.nextCursor).toBeGreaterThan(0);
  expect(publicPage(profile,0,oneYearLater.getTime())).toEqual([]);
  advancePublicSourceChangeCheckpoint(0,page.nextCursor,oneYearLater.getTime());
  const restoredDb=new Database(join(restored,"shared-discovery.db"));
  expect(restoredDb.prepare("SELECT count(*) n FROM notices WHERE id=?").get(record.id)).toEqual({n:0});
  restoredDb.close();
  expect(publicSourceChangeCheckpoint()).toBe(page.nextCursor);
}));

it("keeps the earliest verified publication across mirrors and separates it from observation time",()=>disposable(async()=>{
  vi.useFakeTimers();
  try{
    const firstSeen=Date.parse("2027-01-01T00:00:00Z"),publication=firstSeen-30*day+day/2;
    vi.setSystemTime(firstSeen);
    await publishPublicFeeds({world:[{...notice("mirror-1",firstSeen,"CSV cleanup"),published:publication,deadline:firstSeen+90*day}]},signal);

    const mirrorSeen=firstSeen+1000,mirrorPublication=firstSeen-5*day;
    vi.setSystemTime(mirrorSeen);
    await publishPublicFeeds({canada:[{...notice("mirror-1",mirrorSeen,"CSV cleanup"),published:mirrorPublication,
      deadline:firstSeen+90*day,url:"https://www.merx.com/notices/mirror-1"}]},signal);

    const current=publicPage(profile,0,mirrorSeen);
    expect(current).toHaveLength(1);
    expect(current[0].published).toBe(publication);
    expect(current[0].observed).toBe(mirrorSeen);

    const history=publicSourceHistory("canada","mirror-1",10,mirrorSeen);
    expect(history.changes[0]).toMatchObject({publishedAt:mirrorPublication,observedAt:mirrorSeen});

    const later=firstSeen+day;
    vi.setSystemTime(later);
    await publishPublicFeeds({canada:[{...notice("mirror-1",later,"CSV cleanup"),published:later-day,
      deadline:later+90*day,url:"https://www.merx.com/notices/mirror-1"}]},signal);
    expect(publicPage(profile,0,later)).toEqual([]);
  }finally{vi.useRealTimers();}
}));

it("keeps the earliest publication when mirrors arrive in the same feed batch",()=>disposable(async()=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),publication=now-10*day;
  await publishPublicFeeds({
    world:[{...notice("batch-mirror-1",now,"CSV cleanup"),published:publication}],
    canada:[{...notice("batch-mirror-1",now,"CSV cleanup"),published:now-5*day,
      url:"https://www.merx.com/notices/batch-mirror-1"}],
  },signal,now);
  expect(publicPage(profile,0,now).map(row=>row.published)).toEqual([publication]);
  expect(publicSourceHistory("canada","batch-mirror-1",10,now).changes[0]).toMatchObject({publishedAt:now-5*day,observedAt:now});
  await publishPublicFeeds({canada:[]},signal,now+1000);
  expect(publicSourceHistory("canada","batch-mirror-1",10,now+1000)).toMatchObject({
    currentState:"unconfirmed",
  });
  expect(publicSourceHistory("canada","batch-mirror-1",10,now+1000).changes[0].kind).toBe("sample-omission");
}));

const legacySchema=`CREATE TABLE sources(feed TEXT PRIMARY KEY,refreshed INTEGER,retry INTEGER,revision TEXT);
  CREATE TABLE generation(id INTEGER PRIMARY KEY,token TEXT);
  CREATE TABLE notices(seq INTEGER PRIMARY KEY AUTOINCREMENT,feed TEXT NOT NULL,id TEXT NOT NULL UNIQUE,
    buyerId TEXT NOT NULL,buyer TEXT NOT NULL,country TEXT NOT NULL,title TEXT NOT NULL,url TEXT NOT NULL,
    published INTEGER NOT NULL,deadline INTEGER NOT NULL,fingerprint TEXT NOT NULL,offer TEXT,observed INTEGER NOT NULL);
  INSERT INTO generation VALUES(0,'epoch'),(1,'generation');`;
function legacyStore(home:string,observed:number,count=1){
  const db=new Database(join(home,"shared-discovery.db"));
  db.exec(legacySchema);
  db.prepare("INSERT INTO sources VALUES(?,?,?,?)").run("world",observed,observed+3600000,"legacy-version");
  const insert=db.prepare(`INSERT INTO notices(feed,id,buyerId,buyer,country,title,url,published,deadline,fingerprint,offer,observed)
    VALUES('world',?,?,'Public buyer','AU','Legacy request',?,?,?,'legacy','csv-cleanup',?)`);
  db.transaction(()=>{for(let i=0;i<count;i++)insert.run("legacy-"+i,"registry:"+i,
    "https://projects.worldbank.org/notices/legacy-"+i,observed-1000,observed+500*day,observed);})();
  db.close();
}
function readAll(now:number){
  const profiles=new Map([["one",profile]]);
  return {page:publicPage(profile,0,now),routes:routeProfiles(profiles,now).size,counts:candidateCounts(profiles,now).get("one"),
    current:currentNotices(profile,now).size,demand:demandNotices(now).length,changes:publicChangePage(0,10,now).items.length,
    batch:publicSourceChangeBatch(10,now).items.length,checkpoint:publicSourceChangeCheckpoint(),
    history:publicSourceHistory("world","legacy-0",10,now).currentState};
}

it("reads a legacy store as unverified without migrating it",()=>disposable(async home=>{
  const now=Date.parse("2027-01-01T00:00:00Z");
  legacyStore(home,now);
  const before=readFileSync(join(home,"shared-discovery.db"));
  expect(readAll(now)).toEqual({page:[],routes:0,counts:0,current:0,demand:0,changes:0,batch:0,checkpoint:0,history:"unavailable"});
  expect(readFileSync(join(home,"shared-discovery.db")).equals(before)).toBe(true);
}));

it("serves passive reads while another writer holds the store and never purges on read",()=>disposable(async home=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),record=notice("locked-1",now,"CSV cleanup request");
  await publishPublicFeeds({world:[record]},signal,now);
  const writer=new Database(join(home,"shared-discovery.db"));
  try{
    writer.exec("BEGIN IMMEDIATE");
    expect(readAll(now)).toMatchObject({routes:1,counts:1,current:1,demand:1,changes:1,batch:1,checkpoint:0});
    const later=Date.parse("2028-01-01T00:00:00Z");
    expect(publicChangePage(0,10,later)).toMatchObject({items:[],historyGap:true});
    expect(publicSourceHistory("world",record.id,10,later)).toMatchObject({currentState:"unavailable",changes:[]});
    expect(publicPage(profile,0,later)).toEqual([]);
    writer.exec("ROLLBACK");
    expect(writer.prepare("SELECT (SELECT count(*) FROM notices) notices,(SELECT count(*) FROM source_changes) changes").get())
      .toEqual({notices:1,changes:1});
    feedsDue(later);
    expect(writer.prepare("SELECT (SELECT count(*) FROM notices) notices,(SELECT count(*) FROM source_changes) changes").get())
      .toEqual({notices:0,changes:0});
  }finally{writer.close();}
}),20000);

it("dates legacy retention from the observation, so restoring an old copy extends nothing",()=>disposable(async home=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),observed=now-100*day;
  legacyStore(home,observed);
  feedsDue(now);
  expect(publicChangePage(0,10,now).items[0]).toMatchObject({kind:"baseline",observedAt:observed,excerpt:null});
  const aYearAfterObservation=Date.UTC(2027,8,23);
  expect(publicSourceHistory("world","legacy-0",10,aYearAfterObservation-1).changes).toHaveLength(1);
  expect(publicSourceHistory("world","legacy-0",10,aYearAfterObservation).changes).toEqual([]);
  rmSync(join(home,"shared-discovery.db"));
  legacyStore(home,now-400*day);
  feedsDue(now);
  expect(publicChangePage(0,10,now).items).toEqual([]);
}));

it("writes one baseline per legacy row when several processes upgrade at once",()=>disposable(async home=>{
  const now=Date.now(),count=3000,go=join(home,"go");
  legacyStore(home,now-day,count);
  const script=join(home,"upgrade.mts");
  writeFileSync(script,`import {existsSync,writeFileSync} from "node:fs";
    const {feedsDue}=await import(${JSON.stringify(new URL("../commerce/shared-discovery.ts",import.meta.url).href)});
    writeFileSync(process.argv[2],"");
    while(!existsSync(${JSON.stringify(go)}))await new Promise(r=>setTimeout(r,1));
    feedsDue(Date.now());`);
  const ready=Array.from({length:4},(_,i)=>join(home,"ready-"+i));
  const done=ready.map(file=>new Promise<void>((resolve,reject)=>{
    const child=spawn(process.execPath,["--import","tsx",script,file],{env:{...process.env,ARCHIPELAGO_HOME:home}});
    let error="";child.stderr.on("data",chunk=>error+=chunk);
    child.on("exit",code=>code===0?resolve():reject(Error(error)));
  }));
  while(!ready.every(file=>existsSync(file)))await new Promise(r=>setTimeout(r,10));
  writeFileSync(go,"");
  await Promise.all(done);
  const db=new Database(join(home,"shared-discovery.db"),{readonly:true});
  expect(db.prepare("SELECT count(*) n FROM source_changes WHERE kind='baseline'").get()).toEqual({n:count});
  db.close();
}),60000);

const kinds=(feed:"world"|"canada",id:string,now:number)=>publicSourceHistory(feed,id,20,now).changes.map(c=>c.kind);

it("appends nothing for a repeated withdrawal, expiry or failed fetch",()=>disposable(async()=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),gone=notice("gone-1",now),late={...notice("late-1",now),deadline:now+10};
  await publishPublicFeeds({world:[gone,late]},signal,now);
  for(const at of [now+20,now+30])
    await publishPublicFeeds({world:[{...gone,status:"withdrawn"},late]},signal,at);
  expect(kinds("world",gone.id,now+30)).toEqual(["withdrawal","observed"]);
  expect(kinds("world",late.id,now+30)).toEqual(["expiry","observed"]);

  const total=()=>publicChangePage(0,250,now+60).items.filter(c=>c.kind==="fetch-failure").length;
  backoffFeed("world",now+40);
  backoffFeed("world",now+50);
  expect(total()).toBe(1);
  await publishPublicFeeds({world:[]},signal,now+55);
  backoffFeed("world",now+60);
  expect(total()).toBe(2);
}));

it("records a mirror withdrawal once, without first calling it a sample omission",()=>disposable(async()=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),world=notice("both-1",now);
  const canada={...world,published:now-500,url:"https://www.merx.com/notices/both-1"};
  await publishPublicFeeds({world:[world],canada:[canada]},signal,now);
  for(const at of [now+1,now+2])await publishPublicFeeds({canada:[{...canada,status:"withdrawn"}]},signal,at);
  expect(kinds("canada",world.id,now+2)).toEqual(["withdrawal","observed"]);
}));

it("does not append history when mirrors refresh in turn with unchanged evidence",()=>disposable(async()=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),world=notice("turns-1",now);
  const canada={...world,url:"https://www.merx.com/notices/turns-1"};
  await publishPublicFeeds({world:[world]},signal,now);
  await publishPublicFeeds({canada:[canada]},signal,now+1);
  await publishPublicFeeds({world:[world]},signal,now+2);
  await publishPublicFeeds({canada:[canada]},signal,now+3);
  expect(publicChangePage(0,20,now+3).items.map(c=>c.feed)).toEqual(["world","canada"]);
}));

it("records ageing out of a still-listed notice separately from sample omission",()=>disposable(async()=>{
  const now=Date.parse("2027-01-01T00:00:00Z");
  const listed={...notice("aged-1",now),published:now-29*day,deadline:now+90*day};
  const dropped={...listed,id:"omitted-1",url:listed.url+"b"};
  await publishPublicFeeds({world:[listed,dropped]},signal,now);
  for(const at of [now+2*day,now+2*day+1])await publishPublicFeeds({world:[listed]},signal,at);
  expect(kinds("world",listed.id,now+2*day+1)).toEqual(["aged-out","observed"]);
  expect(kinds("world",dropped.id,now+2*day+1)).toEqual(["sample-omission","observed"]);
  expect(publicSourceHistory("world",listed.id,10,now+2*day+1).currentState).toBe("unconfirmed");
}));

it("does not report stale or aged evidence as open",()=>disposable(async()=>{
  const now=Date.parse("2027-01-01T00:00:00Z");
  const record={...notice("stale-1",now),deadline:now+90*day};
  const aging={...record,id:"aging-1",published:now-30*day+10};
  await publishPublicFeeds({world:[record,aging]},signal,now);
  expect(publicSourceHistory("world",aging.id,10,now+10).currentState).toBe("open");
  expect(publicSourceHistory("world",aging.id,10,now+11).currentState).toBe("unconfirmed");
  expect(publicSourceHistory("world",record.id,10,now+day-1).currentState).toBe("open");
  expect(publicSourceHistory("world",record.id,10,now+day)).toMatchObject({currentState:"unconfirmed",coverage:"stale"});
}));

it("keeps matching revisions out of source history",()=>disposable(async home=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),record=notice("rematch-1",now,"CSV cleanup request");
  await publishPublicFeeds({world:[record]},signal,now);
  const first=publicChangePage(0,10,now).items[0];
  vi.resetModules();
  vi.doMock("../commerce/research-match.js",async load=>({...await load<object>(),researchMatchRevision:"next-revision"}));
  try{
    const next=await import("../commerce/shared-discovery.js");
    expect(next.feedsDue(now+1)).toContain("world");
    expect(await next.publishPublicFeeds({world:[record]},signal,now+1)).toMatchObject({changed:1});
    expect(next.publicPage(profile,0,now+1)).toHaveLength(1);
    expect(next.publicChangePage(0,10,now+1).items).toEqual([first]);
  }finally{vi.doUnmock("../commerce/research-match.js");vi.resetModules();}
  const db=new Database(join(home,"shared-discovery.db"),{readonly:true});
  expect(db.prepare("SELECT fingerprint FROM notices").get()).toEqual({fingerprint:first.fingerprint});
  db.close();
}),20000);

const rows=<T=Record<string,unknown>>(home:string,sql:string)=>{
  const db=new Database(join(home,"shared-discovery.db"),{readonly:true});
  try{return db.prepare(sql).all() as T[];}finally{db.close();}
};

it("records an unchanged legacy publication as reobserved, once",()=>disposable(async home=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),observed=now-day;
  legacyStore(home,observed);
  const same:GlobalNotice={id:"legacy-0",buyerId:"registry:0",buyer:"Public buyer",country:"AU",title:"Legacy request",
    url:"https://projects.worldbank.org/notices/legacy-0",published:observed-1000,deadline:observed+500*day};
  for(const at of [now,now+1])await publishPublicFeeds({world:[same]},signal,at);
  expect(publicSourceHistory("world",same.id,10,now+1).changes.map(c=>[c.kind,c.priorEvidence]))
    .toEqual([["reobserved","unavailable"],["baseline","unavailable"]]);
}));

it("looks up mirror publication and renewal evidence by index",()=>disposable(async home=>{
  const now=Date.parse("2027-01-01T00:00:00Z");
  const batch=Array.from({length:200},(_,i)=>notice("plan-"+i,now,"CSV cleanup"));
  await publishPublicFeeds({world:batch},signal,now);
  const prepare=vi.spyOn(Database.prototype,"prepare");
  await publishPublicFeeds({world:batch.map(n=>({...n,title:"CSV cleanup amended"}))},signal,now+1);
  const lookups=[...new Set(prepare.mock.calls.map(call=>String(call[0]))
    .filter(sql=>/FROM source_changes\s+WHERE nativeId=\?/.test(sql)))];
  prepare.mockRestore();
  expect(lookups).toHaveLength(2);
  const db=new Database(join(home,"shared-discovery.db"),{readonly:true});
  try{
    for(const sql of lookups){
      const plan=(db.prepare("EXPLAIN QUERY PLAN "+sql).all("plan-1") as {detail:string}[]).map(r=>r.detail).join(";");
      expect(plan).toMatch(/SEARCH source_changes USING INDEX \S+ \(nativeId=\?/);
    }
  }finally{db.close();}
}),20000);

it("admits nothing stamped after the reading clock and refetches to repair it",()=>disposable(async()=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),record=notice("future-1",now-1000,"CSV cleanup");
  await publishPublicFeeds({world:[record]},signal,now);
  const early=now-1,profiles=new Map([["one",profile]]);
  expect([publicPage(profile,0,early).length,routeProfiles(profiles,early).size,candidateCounts(profiles,early).get("one"),
    currentNotices(profile,early).size]).toEqual([0,0,0,0]);
  expect(feedsDue(early)).toContain("world");
  await publishPublicFeeds({world:[record]},signal,early);
  expect(publicPage(profile,0,early)).toHaveLength(1);
}));

it("does not let a future legacy observation extend retention",()=>disposable(async home=>{
  const now=Date.parse("2027-01-01T00:00:00Z");
  legacyStore(home,now+300*day);
  feedsDue(now);
  feedsDue(Date.UTC(2028,0,1));
  expect(rows(home,"SELECT id FROM notices")).toEqual([]);
  expect(rows(home,"SELECT nativeId FROM source_changes")).toEqual([]);
}));

it("refetches an upgraded unverified feed at once but keeps failed-fetch backoff",()=>disposable(async home=>{
  const now=Date.parse("2027-01-01T00:00:00Z");
  await publishPublicFeeds({world:[]},signal,now);
  const [{revision}]=rows<{revision:string}>(home,"SELECT revision FROM sources");
  rmSync(join(home,"shared-discovery.db"));
  legacyStore(home,now);
  const db=new Database(join(home,"shared-discovery.db"));
  db.prepare("UPDATE sources SET revision=?").run(revision);
  db.close();
  expect(feedsDue(now+1)).toContain("world");
  backoffFeed("world",now+2);
  expect(feedsDue(now+3)).not.toContain("world");
  expect(feedsDue(now+2+300000)).toContain("world");
  await publishPublicFeeds({world:[]},signal,now+400000);
  expect(feedsDue(now+400001)).not.toContain("world");
}));

it("drops notice titles and excerpts after 90 days even when the catalogue rematched them",()=>disposable(async home=>{
  const now=Date.parse("2027-01-01T00:00:00Z"),record={...notice("title-1",now,"CSV cleanup request"),deadline:now+200*day};
  await publishPublicFeeds({world:[record]},signal,now);
  const dated="SELECT observed,retentionUntil FROM notices";
  const before=rows(home,dated);
  vi.resetModules();
  vi.doMock("../commerce/research-match.js",async load=>({...await load<object>(),researchMatchRevision:"next-revision"}));
  try{
    const next=await import("../commerce/shared-discovery.js");
    await next.publishPublicFeeds({world:[record]},signal,now+20*day);
    expect(next.publicPage(profile,0,now+20*day)).toHaveLength(1);
    expect(rows(home,dated)).toEqual(before);
    next.feedsDue(now+90*day-1);
    expect(rows(home,"SELECT title FROM notices")).toHaveLength(1);
    next.feedsDue(now+90*day);
  }finally{vi.doUnmock("../commerce/research-match.js");vi.resetModules();}
  expect(rows(home,"SELECT title FROM notices")).toEqual([]);
  expect(rows(home,"SELECT excerpt FROM source_changes WHERE excerpt IS NOT NULL")).toEqual([]);
}),20000);

it("removes expired titles during refresh maintenance while research is inactive",()=>disposable(async home=>{
  const then=Date.now()-91*day;
  await publishPublicFeeds({world:[notice("idle-1",then,"CSV cleanup request")]},signal,then);
  const {refreshGlobalDiscovery}=await import("../commerce/global-refresh.js");
  await refreshGlobalDiscovery(signal);
  expect(rows(home,"SELECT title FROM notices")).toEqual([]);
  expect(rows(home,"SELECT excerpt FROM source_changes WHERE excerpt IS NOT NULL")).toEqual([]);
}),60000);
