// Real public inputs only. Discard the local database, never touch a live fleet.
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {globalFetchers} from "../src/commerce/global-refresh.ts";
import {acquisitionSchema,recordAcquisition} from "../src/commerce/acquisition-ledger.ts";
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
  const markets="* US CA MX BR CO AR CL PE GB FR ES PT DE IT NL AT CH BE PL CZ DK SE NO FI RO GR HU SK BG HR IE EE LT LV UA TR IN JP CN KR SG ID MY PH VN TH NZ AU ZA KE NG GH EG AE SA".split(" ");
  const profiles=new Map(Array.from({length:3000},(_,i)=>["business-"+i,{
    offers:[allServices[i%allServices.length].id],countries:[markets[Math.floor(i/allServices.length)]]
  }]));
  assert.equal(new Set([...profiles.values()].map(p=>JSON.stringify(p))).size,3000);
  assert([...profiles.values()].every(p=>p.countries[0]));
  const ledger=new Database(":memory:");
  acquisitionSchema(ledger);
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
          assert(p.countries.includes("*") || p.countries.includes(row.country));
          buyers.add(row.buyerId);cursor=row.seq;
          recordAcquisition(ledger,id,row.buyerId,{
            identity:row.buyerId,source:row.url,observedAt:row.observed,intentKey:"global:"+row.id,
            fit:row.buyer,need:row.title,deadline:row.deadline,offerId:row.offer,contact:"unknown",
            sourceKind:"signal",fitEvidence:"unverified"
          },"first",now,{sourceId:"global-procurement"});
        }
        if(page.length<=500)break;
      }
    }
    assert.equal(byProfile.get(id),buyers.size);
    counts.push(buyers.size);
  }
  const firstRelevant=ledger.prepare("SELECT count(*) FROM acquisition_first").pluck().get();
  if(process.argv[3]){
    const totals=new Map(ledger.prepare("SELECT business,count(*) n FROM acquisition_first GROUP BY business").all().map(r=>[r.business,r.n]));
    const lines=["simulated_profile,offer,market,provisional_buyer_keys,first_relevant"];
    for(const [id,profile] of profiles)lines.push([id,profile.offers[0],profile.countries[0],byProfile.get(id),totals.get(id)??0].join(","));
    writeFileSync(process.argv[3],lines.join("\n")+"\n",{flag:"wx",mode:0o600});
  }
  ledger.close();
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
      firstRelevant,distinctTestProfiles:profiles.size,startedUTC:new Date(now).toISOString(),
      measurement:"One public snapshot, simulated offer and country assignments, no operating fleet",target:300000000},null,2));
  }finally{db.close();}
}finally{rmSync(home,{recursive:true,force:true});}
