import {writeFileSync,mkdtempSync,rmSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {candidateCounts,feedsDue,publicPage,publishPublicFeeds,routeProfiles,backoffFeed} from "../commerce/shared-discovery.js";

async function disposable(test:(home:string)=>Promise<void>){
  const home=mkdtempSync(join(tmpdir(),"mako-shared-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{await test(home);}finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
}
const profile={offers:["csv-cleanup"],countries:["*"]};
const signal=new AbortController().signal;
function row(i:number,now:number){
  return {id:"wb:fixture-"+i,buyerId:"synthetic:"+i,buyer:"Synthetic "+i,country:"KE",title:"CSV cleanup",
    url:"https://projects.worldbank.org/fixture/"+i,published:now-1000,deadline:now+172800000};
}
it("keeps public evidence once across profiles and handles amendments, expiry, failure and withdrawal",()=>disposable(async()=>{
  const now=Date.now(),a=row(1,now),b={...row(2,now),buyerId:a.buyerId};
  const profiles=new Map([["one",profile],["two",profile],["three",{...profile,countries:["US"]}]]);
  const data={world:[a,a,b,{...row(3,now),deadline:now-1},{...row(4,now),url:"https://example.org/"}]};
  expect(await publishPublicFeeds(data,signal)).toMatchObject({accepted:2,changed:2,matched:2});
  const t=Date.now();
  expect([...candidateCounts(profiles,t).values()]).toEqual([1,1,0]);
  expect(routeProfiles(profiles,t).size).toBe(2);
  expect(publicPage(profile,0,t)).toHaveLength(2);
  expect(publicPage(profile,0,t+86400000)).toHaveLength(0);
  expect(await publishPublicFeeds(data,signal)).toMatchObject({workers:0,changed:0});
  expect(feedsDue(Date.now())).not.toContain("world");
  backoffFeed("europe");
  expect(feedsDue(Date.now())).not.toContain("europe");
  expect(feedsDue(Date.now()+301000)).toContain("europe");
  await expect(publishPublicFeeds({world:[]},AbortSignal.abort())).rejects.toThrow();
  expect(publicPage(profile,0,Date.now())).toHaveLength(2);
  expect(await publishPublicFeeds({world:[{...a,title:"Other procurement"}]},signal)).toMatchObject({retired:1,changed:1,matched:0});
  expect(routeProfiles(profiles,Date.now()).size).toBe(0);
}),20000);

it.runIf(process.env.MAKO_SHARED_SCALE==="1")("indexes 100k synthetic titles for 3000 identical profiles without copying evidence",()=>disposable(async home=>{
  const now=Date.now();
  const rows=Array.from({length:100000},(_,i)=>row(i,now));
  const profiles=new Map(Array.from({length:3000},(_,i)=>[String(i),profile]));
  const {selectServices,catalogueRevision}=await import("../commerce/service-mandate.js");
  const {globalSource}=await import("../commerce/global-source.js");
  selectServices(profile.offers,0,catalogueRevision,true);
  writeFileSync(join(home,"global-discovery.json"),JSON.stringify({"*":profile}));
  const start=performance.now();
  const stats=await publishPublicFeeds({world:rows},signal);
  const indexed=performance.now();
  expect(stats.matched).toBe(100000);
  const routes=routeProfiles(profiles,Date.now());
  const counts=candidateCounts(profiles,Date.now());
  const routed=performance.now();
  expect(routes.size).toBe(3000);
  expect(counts.size).toBe(3000);
  expect(new Set(counts.values())).toEqual(new Set([100000]));
  let cursor:string|null=null;
  const scope=globalSource.inventory("0",Date.now())!;
  const buyers=new Set<string>();
  for(;;){
    const page=await globalSource.read({businessId:"0",scope,cursor,signal,requestId:"test"});
    for(const r of page.prospects)buyers.add(r.identity);
    cursor=page.nextCursor;
    if(page.exhausted)break;
  }
  expect(buyers.size).toBe(100000);
  console.log("Synthetic shared cohort",JSON.stringify({stats,profiles:counts.size,distinctProfiles:1,
    ingestMs:Math.round(indexed-start),routingAndCountsMs:Math.round(routed-indexed),
    oneCohortReadMs:Math.round(performance.now()-routed),databaseBytes:statSync(join(home,"shared-discovery.db")).size}));
}),120000);

it("applies buyer, need and exclusion terms equally to counts, reads and withdrawal checks",()=>disposable(async()=>{
  const {currentNotices}=await import("../commerce/shared-discovery.js");
  const {parseSegment}=await import("../commerce/buyer-segment.js");
  const now=Date.now();
  const rows=["Hôpital de Lyon","Hôpital privé","Other","Hôpital de Lille"].map((buyer,i)=>({
    ...row(i,now),buyer,title:i===3?"CSV cleanup for sales":"CSV cleanup for records"}));
  await publishPublicFeeds({world:rows},signal);
  const t=Date.now();
  const p={...profile,...parseSegment({buyerTerms:["HÔPITAL"],needTerms:["records"],excludeTerms:["privé"]})};
  const other={...profile,buyerTerms:["other"]};
  expect([...candidateCounts(new Map([["one",p],["two",other]]),t).values()]).toEqual([1,1]);
  expect(publicPage(p,0,t).map(r=>r.buyer)).toEqual(["Hôpital de Lyon"]);
  expect([...currentNotices(other,t).keys()]).toEqual([rows[2].id]);
  expect(parseSegment({buyerTerms:[" "]})).toBeUndefined();
  expect(parseSegment({excludeTerms:[]})).toBeUndefined();
}),20000);
