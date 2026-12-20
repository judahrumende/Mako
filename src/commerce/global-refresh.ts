import {fetchPoland,fetchUkraine} from "./eastern-feed.js";
import {indexPublicBuyers} from "./organisation-index.js";
import {fetchBrazil} from "./brazil-feed.js";
import {fetchFrance} from "./france-feed.js";
import {fetchCanada} from "./canada-feed.js";
import {withFleetLock} from "../dispatch-lock.js";
import {fleetDirectory} from "../fleet-paths.js";
import {commercialEnabled,operationStore} from "./commercial-mandate.js";
import {finderAssignmentsBatch} from "./customer-finder.js";
import {globalBindings,resolveProfiles} from "./global-source.js";
import {backoffFeed,feedsDue,publishPublicFeeds,type Feed} from "./shared-discovery.js";
import {fetchWorldBank} from "./world-bank-feed.js";
import {fetchEurope} from "./europe-feed.js";
import {fetchAmericas} from "./americas-feed.js";
import type {GlobalNotice} from "./global-notice.js";

export const globalFetchers={world:fetchWorldBank,europe:fetchEurope,americas:fetchAmericas,canada:fetchCanada,brazil:fetchBrazil,france:fetchFrance,poland:fetchPoland,ukraine:fetchUkraine};
export function publicResearchActive(){
  if(!globalBindings() || !commercialEnabled())return false;
  const ids=operationStore(false,db=>db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get()
    ?db.prepare<[],{businessId:string}>("SELECT businessId FROM customer_finders").all().map(r=>r.businessId):[]);
  const profiles=resolveProfiles(ids);
  const candidates=[...profiles.keys()];
  if([...finderAssignmentsBatch(candidates.slice(0,8)).values()].some(f=>f.status==="active"))return true;
  return [...finderAssignmentsBatch(candidates.slice(8)).values()].some(f=>f.status==="active");
}
export async function refreshGlobalDiscovery(signal:AbortSignal){
  if(!globalBindings())return;
  await withFleetLock(fleetDirectory(),"global-discovery",async()=>{
    if(!publicResearchActive())return;
    const due=feedsDue(Date.now());
    if(!due.length)return;
    const input:Partial<Record<Feed,GlobalNotice[]>>={};
    await Promise.all(due.map(async feed=>{
      try{input[feed]=await globalFetchers[feed](AbortSignal.any([signal,AbortSignal.timeout(90000)]));}
      catch{backoffFeed(feed);console.warn("Public procurement refresh unavailable",feed);}
    }));
    if(!signal.aborted && Object.keys(input).length && publicResearchActive()){
      await publishPublicFeeds(input,signal);
      if(!signal.aborted && publicResearchActive())for(const [feed,rows] of Object.entries(input)){
        indexPublicBuyers("procurement:"+feed,rows);
      }
    }
  });
}
