import {createHash} from "node:crypto";
import {existsSync,readFileSync,statSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {withFleetLock} from "../dispatch-lock.js";
import {readPublicPage} from "../integrations/public-page.js";
import {publicSource} from "../sales-store.js";
import {commercialEnabled,operationStore} from "./commercial-mandate.js";
import {finderAssignment} from "./customer-finder.js";
import {importChannelEvidence,withdrawChannelEvidence,type ChannelEvidence} from "./channel-evidence.js";
import {approvedServiceIds} from "./service-mandate.js";
import {researchMatch} from "./research-match.js";

type Site={businessId:string;channel:"website"|"ecommerce"|"reviews";url:string;buyer:string;buyerId:string;
  country:string;locale:string;serviceId:string;permission:string};
const hash=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0,32);
const siteId=(s:Site)=>"site-"+hash(s);
function configured():Site[]{
  const path=join(fleetDirectory(),"channel-websites.json");
  if(!existsSync(path) || statSync(path).size>1048576)return [];
  const input:unknown=JSON.parse(readFileSync(path,"utf8"));
  if(!Array.isArray(input) || input.length>2000)throw Error("Invalid website research configuration.");
  return input.filter((s):s is Site=>{
    if(!s || typeof s!=="object" || !["website","ecommerce","reviews"].includes(s.channel) ||
       typeof s.businessId!=="string" || typeof s.serviceId!=="string" ||
       typeof s.permission!=="string" || !s.permission.trim() || s.permission.length>300 ||
       !/^[A-Z]{2}$/.test(s.country) || !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(s.locale))return false;
    try{
      const url=publicSource(s.url);
      if(s.channel!=="website")return true;
      return typeof s.buyer==="string" && !!s.buyer.trim() && s.buyer.length<=180 &&
        s.buyerId==="domain:"+new URL(url).hostname.toLowerCase().replace(/^www\./,"");
    }catch{return false;}
  });
}
export function siteScopes(){
  const result=new Map<string,string[]>();
  for(const site of configured()){
    const ids=result.get(site.businessId)??[];
    ids.push(siteId(site));
    result.set(site.businessId,ids);
  }
  return result;
}
export function configuredSiteIds(businessId:string){
  try{return new Set(siteScopes().get(businessId)??[]);}
  catch{return new Set<string>();}
}
function eligible(s:Site){
  return commercialEnabled() && finderAssignment(s.businessId)?.status==="active" &&
    approvedServiceIds().includes(s.serviceId) && configured().some(x=>hash(x)===hash(s));
}
function checks(){
  return operationStore(true,db=>{
    db.exec("CREATE TABLE IF NOT EXISTS channel_site_checks(id TEXT PRIMARY KEY,at INTEGER NOT NULL,fingerprint TEXT)");
    return new Map(db.prepare<[],{id:string;at:number;fingerprint:string|null}>("SELECT * FROM channel_site_checks").all().map(r=>[r.id,r]));
  });
}
function saveCheck(id:string,fingerprint:string|null,at:number){
  operationStore(true,db=>db.prepare("INSERT OR REPLACE INTO channel_site_checks VALUES(?,?,?)").run(id,at,fingerprint));
}
export function websiteEvidence(s:Site,excerpt:string,now:number):ChannelEvidence|undefined{
  const sentences=excerpt.split(/(?<=[.!?])\s+|[\r\n]+/).map(x=>x.trim()).filter(x=>x.length>=12 && x.length<=400 && !/[@\x00-\x1f]/.test(x));
  const signal=sentences.find(x=>/\b(need|looking for|seeking|request|problem|issues?|errors?|duplicates?|manual|struggling|complaints?|necesit(?:o|amos|a)|buscamos|problemas?|errores?|duplicados?|besoin|recherchons|problèmes?|erreurs?|doublons?|precisamos|procuro|erros?|duplicatas?)\b/i.test(x) &&
    researchMatch(x,[s.serviceId])===s.serviceId);
  if(!signal)return;
  const aggregate=s.channel!=="website";
  return {channel:s.channel,id:siteId(s),buyer:aggregate?"":s.buyer,buyerId:aggregate?"":s.buyerId,
    country:s.country,locale:s.locale,title:signal.slice(0,400),url:publicSource(s.url),
    published:now,expires:now+7*86400000,evidence:signal.slice(0,900),strength:aggregate?"aggregate":"signal"};
}
export async function refreshChannelWebsites(signal:AbortSignal){
  if(!commercialEnabled() || signal.aborted)return;
  const sites=configured();
  if(!sites.length)return;
  await withFleetLock(fleetDirectory(),"channel-websites",async()=>{
    const previous=checks(),now=Date.now();
    const due=sites.filter(s=>(previous.get(siteId(s))?.at??0)<=now-3600000)
      .sort((a,b)=>(previous.get(siteId(a))?.at??0)-(previous.get(siteId(b))?.at??0));
    let checked=0;
    for(const site of due){
      if(signal.aborted || checked===20)break;
      if(!eligible(site))continue;
      checked++;
      const id=siteId(site);
      try{
        const url=publicSource(site.url);
        const {excerpt}=await readPublicPage(url,[url],()=>{if(signal.aborted || !eligible(site))throw Error("Research scope revoked.");});
        if(!eligible(site))continue;
        const evidence=websiteEvidence(site,excerpt,Date.now()),fingerprint=evidence?hash([evidence.title,evidence.evidence]):null;
        if(fingerprint!==previous.get(id)?.fingerprint){
          if(evidence)importChannelEvidence({confirmed:true,businessId:site.businessId,channel:site.channel,
            permission:site.permission,records:[evidence]});
          else withdrawChannelEvidence({confirmed:true,businessId:site.businessId,channel:site.channel,ids:[id]});
        }
        saveCheck(id,fingerprint,Date.now());
      }catch{saveCheck(id,previous.get(id)?.fingerprint??null,Date.now()-3300000);}
    }
  });
}
