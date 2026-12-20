import {indexPublicBuyers} from "./organisation-index.js";
import {withFleetLock} from "../dispatch-lock.js";
import {fleetDirectory} from "../fleet-paths.js";
import {commercialEnabled,operationStore} from "./commercial-mandate.js";
import {finderAssignmentsBatch} from "./customer-finder.js";
import {globalBindings,resolveProfiles} from "./global-source.js";
import {publishChannelFeed,type ChannelEvidence} from "./channel-evidence.js";
import {fetchCommunity} from "./channel-community.js";
import {fetchFreelance} from "./channel-freelance.js";
import {fetchGithubIssues} from "./channel-github.js";
import {fetchJobs} from "./channel-jobs.js";

export const channelFetchers={community:fetchCommunity,freelance:fetchFreelance,github:fetchGithubIssues,jobs:fetchJobs};
function authorised(){
  if(!globalBindings() || !commercialEnabled())return false;
  const ids=operationStore(false,db=>db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get()
    ?db.prepare<[],{businessId:string}>("SELECT businessId FROM customer_finders").all().map(r=>r.businessId):[]);
  return [...finderAssignmentsBatch([...resolveProfiles(ids).keys()]).values()].some(f=>f.status==="active");
}
export async function refreshChannelFeeds(signal:AbortSignal){
  if(!globalBindings())return;
  await withFleetLock(fleetDirectory(),"channel-discovery",async()=>{
    if(!authorised())return;
    const times=operationStore(false,db=>db.prepare("SELECT 1 FROM sqlite_master WHERE name='channel_refresh'").get()
      ?new Map(db.prepare<[],{channel:string;at:number}>("SELECT * FROM channel_refresh").all().map(r=>[r.channel,r.at])):new Map<string,number>());
    const pending=(Object.keys(channelFetchers) as (keyof typeof channelFetchers)[]).filter(c=>(times.get(c)??0)<=Date.now()-3600000);
    await Promise.all(pending.map(async channel=>{
      let rows:ChannelEvidence[];
      try{rows=await channelFetchers[channel](AbortSignal.any([signal,AbortSignal.timeout(30000)]));}
      catch{console.warn("Public channel unavailable",channel);return;}
      if(!signal.aborted && authorised()){
        publishChannelFeed(channel,rows);
        indexPublicBuyers("channel:"+channel,rows);
      }
    }));
  });
}
