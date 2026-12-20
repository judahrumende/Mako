// Real public inputs only. Discard the local database, never touch a live fleet.
import {mkdtempSync,readFileSync,rmSync,statSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {globalFetchers} from "../src/commerce/global-refresh.ts";
import {allServices} from "../src/commerce/service-catalog.ts";
import {publishPublicFeeds,routeProfiles,publicPage,candidateCounts} from "../src/commerce/shared-discovery.ts";

const home=mkdtempSync(join(tmpdir(),"mako-international-"));
process.env.ARCHIPELAGO_HOME=home;
try{
  const source=process.argv[2];
  if(!source)throw Error("Pass --live for external reads or a folder containing mako-<feed>.json");
  const input={},signal=AbortSignal.timeout(150000);
  await Promise.all(Object.entries(globalFetchers).map(async ([name,fetchFeed])=>{
    input[name]=source==="--live"?await fetchFeed(signal):JSON.parse(readFileSync(join(source,"mako-"+name+".json"),"utf8"));
  }));
  const started=performance.now();
  const stats=await publishPublicFeeds(input,signal);
  const stored=performance.now(),now=Date.now();
  const profiles=new Map(Array.from({length:3000},(_,i)=>["business-"+i,{
    offers:[allServices[i%allServices.length].id],countries:["*"]
  }]));
  const routes=routeProfiles(profiles,now);
  const byProfile=candidateCounts(profiles,now);
  const routed=performance.now();
  const counts=[];
  for(const [id,p] of profiles){
    const buyers=new Set();
    if(routes.has(id)){
      let cursor=0;
      for(;;){
        const page=publicPage(p,cursor,now);
        for(const row of page.slice(0,500)){
          assert(p.offers.includes(row.offer));
          buyers.add(row.buyerId);cursor=row.seq;
        }
        if(page.length<=500)break;
      }
    }
    assert.equal(byProfile.get(id),buyers.size);
    counts.push(buyers.size);
  }
  const queried=performance.now();
  const replay=await publishPublicFeeds(input,signal);
  assert.equal(replay.changed,0);
  const path=join(home,"shared-discovery.db");
  const db=new Database(path,{readonly:true});
  try{
    const observed=db.prepare("SELECT count(*) notices,count(distinct buyerId) buyerKeys,count(distinct nullif(country,'ZZ')) countries,count(offer) titleMatches FROM notices").get();
    assert.equal(observed.notices,stats.accepted);
    console.log(JSON.stringify({inputs:Object.fromEntries(Object.entries(input).map(([k,v])=>[k,v.length])),
      observed,byFeed:db.prepare("SELECT feed,count(*) notices,count(distinct buyerId) buyerKeys FROM notices GROUP BY feed").all(),
      workers:stats.workers,storedBytes:statSync(path).size,ingestMs:Math.round(stored-started),routingMs:Math.round(routed-stored),
      readMs:Math.round(queried-routed),replayChanges:replay.changed,simulatedBusinesses:profiles.size,
      distinctOffers:allServices.length,businessesWithTitleCandidates:routes.size,
      minBuyerKeys:Math.min(...counts),maxBuyerKeys:Math.max(...counts),totalCandidatePairs:counts.reduce((a,b)=>a+b,0),
      qualification:"Measured separately in the Finder ledger test",target:300000000},null,2));
  }finally{db.close();}
}finally{rmSync(home,{recursive:true,force:true});}
