import {copyFileSync,mkdirSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import Database from "better-sqlite3";
import {advancePublicSourceChangeCheckpoint,backoffFeed,publicChangePage,publicPage,publicSourceChangeBatch,
  publicSourceChangeCheckpoint,publicSourceHistory,publishPublicFeeds} from "../commerce/shared-discovery.js";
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
  expect(publicSourceHistory("world",atBoundary.id,10,now+1).changes[0].kind).toBe("sample-omission");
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
  const restoredDb=new Database(join(restored,"shared-discovery.db"));
  expect(restoredDb.prepare("SELECT count(*) n FROM notices WHERE id=?").get(record.id)).toEqual({n:0});
  restoredDb.close();
  advancePublicSourceChangeCheckpoint(0,page.nextCursor,oneYearLater.getTime());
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
