import {createHash} from "node:crypto";
import {constants,closeSync,fstatSync,openSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {publicSourceUrl,readPublicPage} from "../integrations/public-page.js";
import type {OrganisationRow} from "./organisation-index.js";

type Site={
  id:string;name:string;country:string;domain:string;permission:string;
  greenhouse?:string;lever?:string;website?:string;crawl?:string
};
type Lane="greenhouse"|"lever"|"website"|"crawl";
const lanes:Lane[]=["greenhouse","lever","website","crawl"];
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const record=(v:unknown):Record<string,unknown>=>v!==null && typeof v==="object" && !Array.isArray(v)?v as Record<string,unknown>:{};
const label=(v:unknown,max:number)=>typeof v==="string" && v.length<=max && !/[@\x00-\x1f\x7f]/.test(v)?v.trim():"";
const token=(v:unknown)=>typeof v==="string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(v)?v:undefined;
const host=(s:string)=>s.toLowerCase().replace(/^www\./,"");
function publicUrl(raw:unknown,domain:string){
  if(typeof raw!=="string")return;
  try{
    const url=publicSourceUrl(raw);
    if(url.protocol==="https:" && host(url.hostname)===domain && !url.search && !url.hash)return url.href;
  }catch{}
}
let cached:{path:string;stamp:string;sites:Site[];ids:Set<string>}|undefined;
function configured():Site[]{
  const path=join(fleetDirectory(),"organisation-sites.json");
  let fd:number;
  try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);}catch{return [];}
  try{
    const st=fstatSync(fd);
    if(!st.isFile() || st.size>64*1024*1024 || (st.mode&0o077)!==0)return [];
    const stamp=[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(":");
    if(cached?.path===path && cached.stamp===stamp)return cached.sites;
    const data:unknown=JSON.parse(readFileSync(fd,"utf8"));
    if(!Array.isArray(data)||data.length>50000)return [];
    const seen=new Set<string>(),sites:Site[]=[];
    for(const raw of data){
      const r=record(raw),id=token(r.id),name=label(r.name,180),country=label(r.country,2);
      const domain=label(r.domain,253).toLowerCase().replace(/^www\./,""),permission=label(r.permission,300);
      if(!id || seen.has(id) || !name || !/^[A-Z]{2}$/.test(country) || !permission ||
        !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(domain))continue;
      const site:Site={id,name,country,domain,permission};
      for(const lane of lanes){
        const value=lane==="greenhouse"||lane==="lever"?token(r[lane]):publicUrl(r[lane],domain);
        if(value)site[lane]=value;
      }
      if(!lanes.some(l=>site[l]))continue;
      seen.add(id);sites.push(site);
    }
    const ids=new Set(sites.flatMap(site=>lanes.filter(l=>!!site[l]).map(l=>feedId(site,l))));
    cached={path,stamp,sites,ids};return sites;
  }catch{return [];}finally{closeSync(fd);}
}
// A scope change changes the feed ID. Removed permissions stop reads immediately.
const feedId=(site:Site,lane:Lane)=>"site-"+lane+"-"+digest([site,lane]).slice(0,32);
function stillAllowed(site:Site,lane:Lane){
  const id=feedId(site,lane);
  const current=configured();
  return current===cached?.sites && cached.ids.has(id);
}
async function json(url:string,signal:AbortSignal,max=8*1024*1024){
  const response=await fetch(url,{redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),
    headers:{accept:"application/json","user-agent":"Mako public organisation research"}});
  if(!response.ok)throw Error("Public source returned HTTP "+response.status);
  if(Number(response.headers.get("content-length")??0)>max){await response.body?.cancel();throw Error("Response exceeds limit.");}
  const reader=response.body?.getReader();
  if(!reader)throw Error("Empty public source response.");
  const chunks:Uint8Array[]=[];let size=0;
  try{
    for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;
      if(size>max)throw Error("Response exceeds limit.");chunks.push(part.value);}
  }finally{await reader.cancel().catch(()=>{});}
  return Buffer.concat(chunks).toString("utf8");
}
function titleList(values:unknown[]){
  return [...new Set(values.map(v=>label(v,160)).filter(v=>v && !/[<>]/.test(v)))].sort().slice(0,16);
}
export function careerTitles(lane:"greenhouse"|"lever",payload:unknown):string[]{
  if(lane==="greenhouse"){
    const jobs=record(payload).jobs;
    if(!Array.isArray(jobs))throw Error("Invalid Greenhouse job board.");
    return titleList(jobs.slice(0,10000).map(j=>record(j).title));
  }
  if(!Array.isArray(payload))throw Error("Invalid Lever postings.");
  return titleList(payload.slice(0,10000).map(j=>record(j).text));
}
let crawlIndex:{id:string;until:number}|undefined;
async function latestCrawl(signal:AbortSignal){
  if(crawlIndex && crawlIndex.until>Date.now())return crawlIndex.id;
  const data:unknown=JSON.parse(await json("https://index.commoncrawl.org/collinfo.json",signal,512*1024));
  if(!Array.isArray(data))throw Error("Invalid Common Crawl collection list.");
  const id=label(record(data[0]).id,30);
  if(!/^CC-MAIN-\d{4}-\d{2}$/.test(id))throw Error("Invalid Common Crawl collection ID.");
  crawlIndex={id,until:Date.now()+6*3600000};return id;
}
// Common Crawl's index is shared infrastructure. Serialize and pace exact URL lookups.
let crawlQueue:Promise<unknown>=Promise.resolve();
let lastCrawl=0;
async function pacedCrawl(url:string,signal:AbortSignal){
  const work=crawlQueue.catch(()=>{}).then(async()=>{
    signal.throwIfAborted();
    const wait=Math.max(0,2000-(Date.now()-lastCrawl));
    if(wait)await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(done,wait);
      function done(){signal.removeEventListener("abort",abort);resolve();}
      function abort(){clearTimeout(timer);reject(signal.reason);}
      signal.addEventListener("abort",abort,{once:true});
    });
    signal.throwIfAborted();lastCrawl=Date.now();
    return json(url,signal,128*1024);
  });
  crawlQueue=work;return work;
}
export function crawlObservation(body:string,expectedUrl?:string){
  const rows=body.trim().split("\n").filter(Boolean).map(line=>record(JSON.parse(line)));
  const valid=rows.filter(r=>{
    if(expectedUrl){try{if(new URL(String(r.url)).href!==new URL(expectedUrl).href)return false;}catch{return false;}}
    return String(r.status)==="200" && /^\d{14}$/.test(String(r.timestamp)) &&
    typeof r.digest==="string" && /^[A-Z2-7]{20,64}$/.test(r.digest);
  }).sort((a,b)=>String(b.timestamp).localeCompare(String(a.timestamp)));
  return valid[0]?String(valid[0].digest):undefined;
}
const technologies=["Shopify","WooCommerce","WordPress","Magento","Webflow","Squarespace","Salesforce",
  "HubSpot","Zendesk","Wix","BigCommerce","Drupal","Adobe Commerce"];
export function technologyMentions(excerpt:string){
  return technologies.filter(t=>new RegExp("\\b"+t+"\\b","i").test(excerpt)).sort();
}
async function observe(site:Site,lane:Lane,signal:AbortSignal):Promise<OrganisationRow[]>{
  const allowed=()=>{signal.throwIfAborted();if(!stillAllowed(site,lane))throw Error("Public research permission changed.");};
  allowed();
  let detail:string,url:string,event:OrganisationRow["event"];
  if(lane==="greenhouse"||lane==="lever"){
    const board=site[lane]!;
    url=lane==="greenhouse"?"https://boards-api.greenhouse.io/v1/boards/"+board+"/jobs":
      "https://api.lever.co/v0/postings/"+board+"?mode=json&limit=100";
    const titles=careerTitles(lane,JSON.parse(await json(url,signal)));
    detail="Public job titles: "+(titles.join(" | ")||"(none)");event="hiring";
  }else if(lane==="website"){
    url=site.website!;
    const page=await readPublicPage(url,[url],allowed);
    const tech=technologyMentions(page.excerpt);
    detail="Public page mentions: "+(tech.join(", ")||"(none)");event="technology";
  }else{
    url=site.crawl!;
    const collection=await latestCrawl(signal);allowed();
    const query=new URL("https://index.commoncrawl.org/"+collection+"-index");
    query.search=new URLSearchParams({url,output:"json",filter:"status:200",limit:"1"}).toString();
    const body=await pacedCrawl(query.href,signal);
    const fingerprint=crawlObservation(body,url);
    if(!fingerprint)return [];
    detail="Public crawl content digest: "+fingerprint;event="website";
  }
  allowed();
  return [{key:feedId(site,lane),name:site.name,country:site.country,domain:site.domain,url,
    detail:detail.slice(0,3000),event}];
}
// The scheduler owns polling and retention. Each feed covers one configured target.
let feedCache:{sites:Site[];feeds:Record<string,(signal:AbortSignal)=>Promise<OrganisationRow[]>>}|undefined;
export function siteFeeds():Record<string,(signal:AbortSignal)=>Promise<OrganisationRow[]>>{
  const sites=configured();
  if(feedCache?.sites===sites)return feedCache.feeds;
  const feeds:Record<string,(signal:AbortSignal)=>Promise<OrganisationRow[]>>={};
  for(const site of sites)for(const lane of lanes){
    if(site[lane])feeds[feedId(site,lane)]=signal=>observe(site,lane,signal);
  }
  feedCache={sites,feeds};return feeds;
}
