// Replay projected public records without provisioning agents or contacting buyers.
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";
import {globalFetchers} from "../src/commerce/global-refresh.ts";
import {publishPublicFeeds,demandNotices} from "../src/commerce/shared-discovery.ts";
import {buildDemandPlans,portfolioDemand,provisionalBuyerKeys} from "../src/commerce/demand-businesses.ts";
import {allServices} from "../src/commerce/service-catalog.ts";
import {ventureCapacity} from "../src/commerce/venture-capacity.ts";
const [folder,baseline]=process.argv.slice(2);
if(!folder)throw Error("Provide a public capture directory and optionally an earlier capture.");
const home=mkdtempSync(join(tmpdir(),"mako-demand-replay-"));
process.env.ARCHIPELAGO_HOME=home;
const signal=AbortSignal.timeout(120000);
try{
  const services=allServices.map(s=>s.id);
  async function capture(path){
    const input=Object.fromEntries(Object.keys(globalFetchers).map(name=>[name,
      JSON.parse(readFileSync(join(path,"mako-"+name+".json"),"utf8"))]));
    await publishPublicFeeds(input,signal);
    const now=Date.now(),rows=demandNotices(now),{plans}=portfolioDemand(now,services);
    assert.deepEqual(plans,buildDemandPlans(rows,services));
    return {rows,plans,input};
  }
  const previous=baseline?await capture(baseline):null;
  const {rows,plans,input}=await capture(folder);
  const replay=await publishPublicFeeds(input,signal);
  assert.equal(replay.changed,0);
  const keyFor=provisionalBuyerKeys([...(previous?.rows??[]),...rows]);
  const old=new Set(previous?.rows.map(keyFor));
  const unseen=previous?rows.filter(r=>!old.has(keyFor(r))):[];
  const counts=new Map(buildDemandPlans(unseen,services,1).map(p=>[p.key,p.candidateBuyers]));
  const at=new Date().toISOString();
  console.log(JSON.stringify({at,mode:"Public snapshot replay in an isolated workspace. No funded agents or live trials.",
    operatingBusinessesTested:0,capacity:ventureCapacity(),openNotices:rows.length,sourceBuyerKeys:new Set(rows.map(r=>r.buyerId)).size,
    catalogueAssumption:"All catalogue offers considered for offline fit only",catalogueOffers:services.length,
    titleMatches:rows.filter(r=>r.offer).length,replayChanges:replay.changed,privatePlans:plans.length,
    supportedTrialCandidates:plans.filter(p=>p.state==="trial-candidate").length,
    comparison:previous?{earlierOpenNotices:previous.rows.length,newSourceBuyers:new Set(unseen.map(r=>r.buyerId)).size}:null,
    plans:plans.map(({key,name,market,state,candidateBuyers,notices,countries,examples})=>({
      key,name,market,state,candidateBuyers,notices,countries,
      additionalBuyersSinceEarlierCapture:previous?.plans.some(p=>p.key===key)?counts.get(key)??0:null,
      evidence:examples.slice(0,2).map(e=>e.url)})),
    catalogue:services.map(id=>({id,provisionalBuyerKeys:new Set(rows.filter(r=>r.offer===id).map(r=>r.buyerId)).size})),
    dailyYieldMeasured:false},null,2));
}finally{rmSync(home,{recursive:true,force:true});}
