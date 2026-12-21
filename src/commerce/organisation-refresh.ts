import {setTimeout as delay} from "node:timers/promises";
import {withFleetLock} from "../dispatch-lock.js";
import {fleetDirectory} from "../fleet-paths.js";
import {publicResearchActive} from "./global-refresh.js";
import {organisationStore,upsertOrganisations,type OrganisationRow} from "./organisation-index.js";
import {registryFeeds} from "./registry-feeds.js";
import {siteFeeds} from "./organisation-sites.js";

const hour=3600000;
type Status={feed:string;nextAt:number;failures:number};
function record(feed:string,success:boolean,now:number,failures:number){
  const interval=feed.startsWith("site-")&&!feed.startsWith("site-crawl-")?hour:24*hour;
  const retry=Math.min(24,2**Math.min(failures,5))*hour;
  organisationStore(true,db=>db.transaction(()=>{
    if(success && feed.startsWith("site-")){
      db.prepare("UPDATE org_events SET active=0 WHERE scope='' AND feed=? AND active=1 AND expires<=?").run(feed,now);
    }
    db.prepare(`INSERT INTO org_refresh VALUES(?,?,?,?) ON CONFLICT(feed) DO UPDATE SET
      nextAt=excluded.nextAt,lastSuccess=coalesce(excluded.lastSuccess,lastSuccess),failures=excluded.failures`)
      .run(feed,now+(success?interval:retry),success?now:null,success?0:failures+1);
  }).immediate());
}
export async function refreshOrganisations(signal:AbortSignal){
  if(signal.aborted||!publicResearchActive())return;
  await withFleetLock(fleetDirectory(),"organisation-monitor",async()=>{
    const now=Date.now(),sites=siteFeeds();
    const previous=organisationStore(true,db=>new Map(db.prepare<[],Status>("SELECT * FROM org_refresh").all().map(r=>[r.feed,r])));
    const due=(feed:string)=>(previous.get(feed)?.nextAt??0)<=now;
    // Each provider gets its own share so a large board cannot starve
    // websites or crawl lookups. Oldest due work is always selected first.
    const dueSites=Object.keys(sites).filter(due).sort((a,b)=>(previous.get(a)?.nextAt??0)-(previous.get(b)?.nextAt??0));
    const lanes=["site-greenhouse-","site-lever-","site-website-","site-crawl-"];
    const queue=lanes.flatMap(prefix=>dueSites.filter(feed=>feed.startsWith(prefix)).slice(0,90));
    const inputs:Record<string,(s:AbortSignal)=>Promise<OrganisationRow[]>>={...registryFeeds,...sites};
    const registries=Object.keys(registryFeeds).filter(f=>due(f)&&(f!=="osmExtract"||process.env.MAKO_OSM_EXTRACT));
    if(!queue.length&&!registries.length)return;
    const groups=[registries,queue.filter(k=>k.startsWith("site-greenhouse-")),queue.filter(k=>k.startsWith("site-lever-")),
      queue.filter(k=>k.startsWith("site-website-")),queue.filter(k=>k.startsWith("site-crawl-"))];
    await Promise.all(groups.map(async feeds=>{
      for(const feed of feeds){
        if(signal.aborted||!publicResearchActive())break;
        const site=feed.startsWith("site-");
        try{
          const rows=await inputs[feed](AbortSignal.any([signal,AbortSignal.timeout(60000)]));
          if(signal.aborted||!publicResearchActive())break;
          if(site&&!Object.hasOwn(siteFeeds(),feed))continue;
          if(site&&!rows.length)organisationStore(true,db=>db.prepare("UPDATE org_events SET active=0 WHERE scope='' AND feed=?").run(feed));
          for(let i=0;i<rows.length;i+=5000)upsertOrganisations(feed,rows.slice(i,i+5000),"",
            feed==="osmExtract"?"OpenStreetMap contributors, ODbL":site?"Approved public site observation only":"Public register research only");
          record(feed,true,Date.now(),0);
        }catch{
          if(signal.aborted)break;
          record(feed,false,Date.now(),previous.get(feed)?.failures??0);
          console.warn("Organisation research source unavailable",feed);
        }
        if(site&&feed!==feeds.at(-1))await delay(1000,undefined,{signal}).catch(()=>{});
      }
    }));
  });
}
