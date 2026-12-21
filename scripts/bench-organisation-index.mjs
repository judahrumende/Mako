// Only projected public samples enter the disposable fleet. No real agents are created.
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import assert from "node:assert/strict";
import {allServices} from "../src/commerce/service-catalog.ts";
import {selectServices,catalogueRevision} from "../src/commerce/service-mandate.ts";
import {globalFetchers} from "../src/commerce/global-refresh.ts";
import {indexPublicBuyers,organisationStore,upsertOrganisations} from "../src/commerce/organisation-index.ts";
import {organisationPage,organisationSource} from "../src/commerce/organisation-discovery.ts";
import {globalSource} from "../src/commerce/global-source.ts";
import {publishPublicFeeds} from "../src/commerce/shared-discovery.ts";
import {acquisitionSchema,recordAcquisition} from "../src/commerce/acquisition-ledger.ts";

const [folder,registers,companies,sites]=process.argv.slice(2);
if(!folder)throw Error("Supply projected public procurement samples, then optional registry, UK and site JSON paths.");
const home=mkdtempSync(join(tmpdir(),"mako-org-check-"));
process.env.ARCHIPELAGO_HOME=home;
const json=path=>JSON.parse(readFileSync(path,"utf8"));
try{
  const markets="* US CA MX BR CO AR CL PE GB FR ES PT DE IT NL AT CH BE PL CZ DK SE NO FI RO GR HU SK BG HR IE EE LT LV UA TR IN JP CN KR SG ID MY PH VN TH NZ AU ZA KE NG GH EG AE SA".split(" ");
  const profiles=Object.fromEntries(Array.from({length:3000},(_,i)=>["test-"+i,{
    offers:[allServices[i%allServices.length].id],countries:[markets[Math.floor(i/allServices.length)]]}]));
  const ids=Object.keys(profiles);
  assert.equal(new Set(Object.values(profiles).map(p=>JSON.stringify(p))).size,3000);
  assert(Object.values(profiles).every(p=>p.countries[0]));
  selectServices(allServices.map(s=>s.id),0,catalogueRevision,true);
  writeFileSync(join(home,"global-discovery.json"),JSON.stringify(profiles),{mode:0o600});
  const input=Object.fromEntries(Object.keys(globalFetchers).map(feed=>[feed,json(join(folder,"mako-"+feed+".json"))]));
  const extra={...registers?json(registers):{},...companies?{"companies-house:free":json(companies)}:{},...sites?json(sites):{}};
  const signal=AbortSignal.timeout(120000),start=performance.now();
  const publish=()=>{
    for(const [feed,rows] of Object.entries(input))indexPublicBuyers("procurement:"+feed,rows);
    for(const [feed,rows] of Object.entries(extra))upsertOrganisations(feed,rows,"","Isolated public sample. Research only.");
  };
  const stats=await publishPublicFeeds(input,signal);
  publish();
  const snapshot=()=>organisationStore(false,db=>db.prepare(`
    SELECT feed,count(*) records,sum(changedAt) revisions FROM organisations GROUP BY feed ORDER BY feed`).all());
  const before=snapshot();
  publish();
  assert.deepEqual(snapshot(),before);
  const replay=await publishPublicFeeds(input,signal);
  assert.equal(replay.changed,0);
  const now=Date.now(),counts=new Map(ids.map(id=>[id,0]));
  let profilesWithDirectoryRows=0;
  for(const id of ids){
    const {records}=organisationPage(id,0,"","",now);
    assert(records.length<=50);
    for(const record of records)assert(profiles[id].countries.includes("*")||profiles[id].countries.includes(record.country));
    if(records.length)profilesWithDirectoryRows++;
  }
  const matched=[];
  for(const source of [organisationSource,globalSource]){
    const scopes=source.inventoryBatch(ids,now);
    for(const [businessId,scope] of scopes){
      let cursor=null;
      do{
        const page=await source.read({businessId,scope,signal,cursor,requestId:"sample"});
        for(const p of page.prospects){
          assert(profiles[businessId].offers.includes(p.offerId));
          assert.equal(p.contact,"unknown");
          assert.equal(p.fitEvidence,"unverified");
          matched.push([businessId,p,source.id]);
          counts.set(businessId,counts.get(businessId)+1);
        }
        if(page.exhausted||!page.nextCursor)break;
        assert.notEqual(cursor,page.nextCursor);cursor=page.nextCursor;
      }while(true);
    }
  }
  const summary=organisationStore(true,db=>{
    acquisitionSchema(db);
    for(const [id,p,sourceId] of matched)recordAcquisition(db,id,p.identity,p,"first",Date.now(),{sourceId});
    const total=db.prepare("SELECT count(*) n,count(DISTINCT nullif(country,'ZZ')) countries FROM organisations").get();
    const firstRelevant=db.prepare("SELECT count(*) FROM acquisition_first").pluck().get();
    return {...total,firstRelevant};
  });
  assert(summary.n>=3000,"The sample does not cover 3,000 source records.");
  console.log(JSON.stringify({at:new Date().toISOString(),mode:"Public observations with simulated offer and country profiles",
    operatingBusinessesTested:0,profilesEvaluated:counts.size,profilesWithDirectoryRows,offers:allServices.length,procurementNotices:stats.accepted,
    sourceScopedRecords:summary.n,knownCountries:summary.countries,
    byFeed:before.map(({feed,records})=>({feed:feed.replace(/-[a-f0-9]{32}$/,""),records})),
    replayChanges:replay.changed,profilesWithSignals:[...counts.values()].filter(Boolean).length,
    researchSignals:matched.length,firstRelevant:summary.firstRelevant,dailyTargetProven:false,
    elapsedMs:Math.round(performance.now()-start)},null,2));
}finally{rmSync(home,{recursive:true,force:true});}
