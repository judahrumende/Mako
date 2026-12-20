import {createHash} from "node:crypto";
import type {ChannelEvidence} from "./channel-evidence.js";

const day=86400000;
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const object=(v:unknown):Record<string,unknown>=>v!==null && typeof v==="object" && !Array.isArray(v)?v as Record<string,unknown>:{};
const count=(v:unknown)=>typeof v==="number" && Number.isSafeInteger(v) && v>=0?v:undefined;
function date(s:string){
  const n=Date.parse(s+"T00:00:00Z");
  if(!/^\d{4}-\d\d-\d\d$/.test(s)||!Number.isFinite(n)||new Date(n).toISOString().slice(0,10)!==s)throw Error("Invalid UTC date.");
  return n;
}
function range(start:string,end:string,now:number){
  const a=date(start),b=date(end);
  if(a>b || b>now || b-a>29*day || now-a>60*day)throw Error("Use a recent range of at most 30 days.");
  return {a,b};
}
async function request(url:URL,token:string,body?:unknown,fetcher:typeof fetch=fetch){
  if(!/^[\x21-\x7e]{1,4096}$/.test(token))throw Error("An authorised access token is required.");
  const response=await fetcher(url,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+token,
    ...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{}),
    redirect:"error",signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw Error("Analytics request failed with HTTP "+response.status+".");
  if(!response.body)throw Error("Empty analytics response.");
  const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;
    if(size>4*1024*1024){await reader.cancel();throw Error("Analytics response exceeds limit.");}chunks.push(part.value);}
  return object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}
function propertyUrl(value:string){
  const url=new URL(value);
  if(url.protocol!=="https:" || url.username || url.password || url.search || url.hash)throw Error("Use an HTTPS URL-prefix property.");
  return url.href;
}
export async function searchConsoleResearch(input:{property:string;start:string;end:string;token:string},
  fetcher:typeof fetch=fetch,now=Date.now()):Promise<ChannelEvidence[]>{
  const {a,b}=range(input.start,input.end,now),property=propertyUrl(input.property);
  const url=new URL("https://www.googleapis.com/webmasters/v3/sites/"+encodeURIComponent(property)+"/searchAnalytics/query");
  const data=await request(url,input.token,{startDate:input.start,endDate:input.end,dimensions:["query"],rowLimit:500,dataState:"final"},fetcher);
  if(data.rows!==undefined && !Array.isArray(data.rows))throw Error("Invalid Search Console rows.");
  return ((data.rows??[]) as unknown[]).slice(0,500).flatMap(raw=>{
    const row=object(raw),title=Array.isArray(row.keys)?row.keys[0]:undefined,c=count(row.clicks),n=count(row.impressions);
    if(typeof title!=="string" || !title.trim() || title.length>150 || /[@\x00-\x1f]/.test(title) || c===undefined || n===undefined || !n || c>n)return [];
    return [{channel:"search" as const,id:digest([property,input.start,input.end,title]),buyer:"",buyerId:"",
      country:"ZZ",locale:"und",title,url:property,published:b,expires:Math.min(a+60*day,b+30*day),
      strength:"aggregate" as const,evidence:"Search Console "+input.start+" to "+input.end+" shows "+n+" impressions and "+c+" clicks."}];
  });
}
export async function ebayTrafficResearch(input:{listings:{id:string;title:string}[];start:string;end:string;token:string},
  fetcher:typeof fetch=fetch,now=Date.now()):Promise<ChannelEvidence[]>{
  const {a,b}=range(input.start,input.end,now);
  if(!input.listings.length || input.listings.length>100 ||
    input.listings.some(x=>!/^\d{6,20}$/.test(x.id)||!x.title.trim()||x.title.length>150||/[@\x00-\x1f]/.test(x.title)) ||
    new Set(input.listings.map(x=>x.id)).size!==input.listings.length)throw Error("Provide up to 100 distinct authorised listings.");
  const url=new URL("https://api.ebay.com/sell/analytics/v1/traffic_report");
  url.searchParams.set("dimension","LISTING");
  url.searchParams.set("filter","listing_ids:{"+input.listings.map(x=>x.id).join("|")+"},date_range:["+input.start.replaceAll("-","")+".."+input.end.replaceAll("-","")+"]");
  url.searchParams.set("metric","LISTING_IMPRESSION_SEARCH_RESULTS_PAGE,LISTING_VIEWS_TOTAL");
  url.searchParams.set("sort","LISTING_IMPRESSION_SEARCH_RESULTS_PAGE");
  const data=await request(url,input.token,undefined,fetcher);
  const header=object(data.header),metrics=Array.isArray(header.metrics)?header.metrics.map(x=>object(x).key):[];
  const dimensions=Array.isArray(header.dimensionKeys)?header.dimensionKeys.map(x=>object(x).key):[];
  const i=metrics.indexOf("LISTING_IMPRESSION_SEARCH_RESULTS_PAGE"),j=metrics.indexOf("LISTING_VIEWS_TOTAL");
  if((data.reportType!==undefined && data.reportType!=="TRAFFIC") || dimensions.length!==1 || dimensions[0]!=="LISTING" || i<0 || j<0 || !Array.isArray(data.records))throw Error("Invalid eBay traffic report.");
  const listings=new Map(input.listings.map(x=>[x.id,x]));
  return data.records.flatMap(raw=>{
    const row=object(raw),dim=Array.isArray(row.dimensionValues)?object(row.dimensionValues[0]):{},
      values=Array.isArray(row.metricValues)?row.metricValues:[],im=object(values[i]),views=object(values[j]);
    const id=String(dim.value),listing=listings.get(id),n=count(im.value),v=count(views.value);
    if(!listing || dim.applicable!==true || im.applicable!==true || views.applicable!==true || n===undefined || v===undefined || (!n&&!v))return [];
    return [{channel:"ecommerce" as const,id:digest(["ebay",id,input.start,input.end]),buyer:"",buyerId:"",
      country:"ZZ",locale:"und",title:listing.title,url:"https://www.ebay.com/itm/"+id,published:b,
      expires:Math.min(a+60*day,b+30*day),strength:"aggregate" as const,
      evidence:"eBay seller traffic "+input.start+" to "+input.end+" shows "+n+" search impressions and "+v+" listing views."}];
  });
}
