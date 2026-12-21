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
async function request(url:URL,token:string,body?:unknown,fetcher:typeof fetch=fetch,etsyKey?:string){
  if(!/^[\x21-\x7e]{1,4096}$/.test(token))throw Error("An authorised access token is required.");
  const response=await fetcher(url,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+token,
    ...(etsyKey?{"x-api-key":etsyKey}:{}),...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{}),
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

// Host and reviewed landing paths are a strict allowlist. Never retain query
// strings, arbitrary visitor paths or individual sessions.
export async function organicLandingResearch(input:{property:string;propertyId:string;paths:string[];start:string;end:string;token:string},
  fetcher:typeof fetch=fetch,now=Date.now()):Promise<ChannelEvidence[]>{
  const {a,b}=range(input.start,input.end,now);
  const site=new URL(propertyUrl(input.property));
  if(site.pathname!=="/"||site.port||!/^\d{1,18}$/.test(input.propertyId)||!Array.isArray(input.paths)||
    !input.paths.length||input.paths.length>100||input.paths.some(p=>typeof p!=="string"||!/^\/(?:en\/|es\/|pt\/|fr\/)?(?:industries|services)\/[a-z0-9-]{1,90}$/.test(p)))
    throw Error("Provide the approved property and public landing paths.");
  const fields=["hostName","landingPage","sessionDefaultChannelGroup"];
  const data=await request(new URL("https://analyticsdata.googleapis.com/v1beta/properties/"+input.propertyId+":runReport"),input.token,{
    dateRanges:[{startDate:input.start,endDate:input.end}],dimensions:fields.map(name=>({name})),metrics:[{name:"sessions"}],
    dimensionFilter:{andGroup:{expressions:[[site.hostname],input.paths,["Organic Search"]].map((values,i)=>({
      filter:{fieldName:fields[i],inListFilter:{values,caseSensitive:true}}}))}},limit:"100"},fetcher);
  if(data.rows===undefined&&(!data.rowCount||data.rowCount===0))return [];
  if(!Array.isArray(data.rows)||data.rows.length>100||!Array.isArray(data.dimensionHeaders)||
    fields.some((name,i)=>object((data.dimensionHeaders as unknown[])[i]).name!==name)||
    !Array.isArray(data.metricHeaders)||object(data.metricHeaders[0]).name!=="sessions")throw Error("Unexpected landing report.");
  return data.rows.flatMap(raw=>{
    const r=object(raw);
    if(!Array.isArray(r.dimensionValues)||!Array.isArray(r.metricValues))return [];
    const [host,path,channel]=r.dimensionValues.map(v=>object(v).value);
    const n=object(r.metricValues[0]).value;
    if(host!==site.hostname||channel!=="Organic Search"||typeof path!=="string"||!input.paths.includes(path)||
       typeof n!=="string"||!/^\d{1,14}$/.test(n)||Number(n)===0)return [];
    return [{channel:"search" as const,id:digest(["ga4",input.propertyId,host,path,input.start,input.end]),
      buyer:"",buyerId:"",country:"ZZ",locale:"und",title:path.split("/").at(-1)!.replaceAll("-"," "),
      url:site.origin+path,published:b,expires:Math.min(a+60*day,b+30*day),strength:"aggregate" as const,
      evidence:"GA4 organic search sessions from "+input.start+" to "+input.end+" total "+n+"."}];
  });
}

export async function etsyListingResearch(input:{shopId:number;userId:number;listingIds:number[]},
  fetcher:typeof fetch=fetch,now=Date.now()):Promise<ChannelEvidence[]>{
  const {etsySession}=await import("./etsy-session.js");
  const valid=(x:number)=>Number.isSafeInteger(x)&&x>0;
  if(!valid(input.shopId)||!valid(input.userId)||!Array.isArray(input.listingIds)||!input.listingIds.length||
    input.listingIds.length>10||!input.listingIds.every(valid))throw Error("Invalid approved Etsy scope.");
  const session=etsySession();
  if(!session||session.shopId!==input.shopId||session.userId!==input.userId||!(session.expiresAt>now+120000))
    throw Error("Reconnect the approved Etsy shop.");
  const current=()=>{
    const s=etsySession();
    if(!s||s.shopId!==session.shopId||s.userId!==session.userId||s.accessToken!==session.accessToken||!(s.expiresAt>Date.now()))
      throw Error("Etsy connection changed.");
  };
  const rows:ChannelEvidence[]=[];
  for(const id of new Set(input.listingIds)){
    current();
    const r=await request(new URL("https://api.etsy.com/v3/application/listings/"+id),session.accessToken,undefined,
      fetcher,session.keystring+":"+session.sharedSecret);
    current();
    if(r.listing_id!==id||r.shop_id!==session.shopId||r.user_id!==session.userId)throw Error("Etsy listing ownership mismatch.");
    const views=count(r.views),favorites=count(r.num_favorers);
    if(r.state!=="active"||typeof r.title!=="string"||!r.title.trim()||r.title.length>150||/[@\x00-\x1f]/.test(r.title)||
      views===undefined||favorites===undefined||(!views&&!favorites))continue;
    rows.push({channel:"ecommerce",id:digest(["etsy",session.shopId,id]),buyer:"",buyerId:"",country:"ZZ",locale:"und",
      title:r.title,url:"https://www.etsy.com/listing/"+id,published:now,expires:now+7*day,strength:"aggregate",
      evidence:"Etsy listing totals at observation: "+views+" views and "+favorites+" favourites."});
  }
  return rows;
}
