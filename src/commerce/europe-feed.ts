import {setTimeout as delay} from "node:timers/promises";
import type {GlobalNotice} from "./global-notice.js";

// TED uses ISO alpha-3 country codes. Unknown codes stay unknown.
const countries:Record<string,string> = {
  AUT:"AT",BEL:"BE",BGR:"BG",HRV:"HR",CYP:"CY",CZE:"CZ",DNK:"DK",EST:"EE",
  FIN:"FI",FRA:"FR",DEU:"DE",GRC:"GR",HUN:"HU",IRL:"IE",ITA:"IT",LVA:"LV",
  LTU:"LT",LUX:"LU",MLT:"MT",NLD:"NL",POL:"PL",PRT:"PT",ROU:"RO",SVK:"SK",
  SVN:"SI",ESP:"ES",SWE:"SE",ISL:"IS",LIE:"LI",NOR:"NO",CHE:"CH",GBR:"GB",
  ALB:"AL",BIH:"BA",MNE:"ME",MKD:"MK",SRB:"RS",UKR:"UA",TUR:"TR",MDA:"MD",JOR:"JO"
};
const obj=(v:unknown):Record<string,unknown>|undefined=>
  v!==null && typeof v==="object" && !Array.isArray(v)?v as Record<string,unknown>:undefined;
const pageSize=250,maxPages=20;
function clean(v:unknown,max:number){
  return typeof v==="string"?v.replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,max):"";
}
// TED dates have a date and an optional timezone, without a time of day.
// Use midnight at the start of the date as a conservative deadline.
function date(v:unknown){
  if(typeof v!=="string")return NaN;
  const match=/^(\d{4}-\d\d-\d\d)(Z|[+-]\d\d:\d\d)?$/.exec(v);
  return match?Date.parse(match[1]+"T00:00:00"+(match[2]??"Z")):NaN;
}
function title(v:unknown){
  const names=obj(v);
  return clean(names?.eng??names?.en??Object.values(names??{})[0],400);
}
function single(v:unknown,max:number){
  if(!Array.isArray(v) || v.length!==1)return "";
  return clean(v[0],max);
}
function buyerName(v:unknown){
  const names=obj(v);
  if(!names)return "";
  const values=Object.values(names).flatMap(x=>Array.isArray(x)?x:[]);
  const distinct=[...new Set(values.filter((x):x is string=>typeof x==="string"))];
  return distinct.length===1?clean(distinct[0],200):"";
}
export function parseEuropeNotices(payload:unknown,now:number):GlobalNotice[]{
  const data=obj(payload);
  if(!Array.isArray(data?.notices) || data.timedOut===true)throw Error("Invalid TED search response.");
  const seen=new Set<string>(),out:GlobalNotice[]=[];
  for(const raw of data.notices.slice(0,pageSize)){
    const n=obj(raw);
    if(!n || n["notice-type"]!=="cn-standard")continue;
    const id=clean(n["publication-number"],30),buyerId=single(n["buyer-identifier"],150);
    const buyer=buyerName(n["buyer-name"]),countryCode=single(n["buyer-country"],3);
    const country=countries[countryCode]??"ZZ",name=title(n["notice-title"]);
    const published=date(n["publication-date"]);
    const deadlines=Array.isArray(n["deadline-receipt-tender-date-lot"])
      ? n["deadline-receipt-tender-date-lot"].map(date).filter(Number.isFinite):[];
    const deadline=deadlines.length?Math.min(...deadlines):NaN;
    if(!/^\d{6,8}-\d{4}$/.test(id) || !/^[\p{L}\p{N}._:-]{2,150}$/u.test(buyerId) ||
      !/^[A-Z]{3}$/.test(countryCode) || !buyer || !name || !Number.isFinite(published) ||
      published>now || !Number.isFinite(deadline) || deadline<=now || seen.has(id))continue;
    seen.add(id);
    out.push({id:"ted:"+id,buyerId:"ted:"+countryCode+":"+buyerId,buyer,country,title:name,
      url:"https://ted.europa.eu/en/notice/-/detail/"+id,published,deadline});
  }
  return out;
}
async function searchPage(query:string,page:number,signal:AbortSignal):Promise<unknown>{
  const response=await fetch("https://api.ted.europa.eu/v3/notices/search",{
    method:"POST",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
    headers:{"content-type":"application/json",accept:"application/json"},
    body:JSON.stringify({query,fields:["publication-number","publication-date","notice-title",
      "buyer-name","buyer-identifier","buyer-country","deadline-receipt-tender-date-lot","notice-type"],
      limit:pageSize,page,scope:"ACTIVE",paginationMode:"PAGE_NUMBER"})
  });
  if(!response.ok)throw Error("TED search failed: "+response.status);
  const limit=8*1024*1024;
  if(Number(response.headers.get("content-length")??0)>limit){
    await response.body?.cancel();throw Error("TED response too large.");
  }
  const reader=response.body?.getReader();
  if(!reader)throw Error("Empty TED response.");
  const chunks:Uint8Array[]=[];let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit)throw Error("TED response too large.");
      chunks.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// Page-number searches are capped at twenty sequential requests. Search results
// can shift while paging, so deduplicate by publication number.
export async function fetchEurope(signal:AbortSignal):Promise<GlobalNotice[]>{
  const now=Date.now();
  const stamp=(ms:number)=>new Date(ms).toISOString().slice(0,10).replaceAll("-","");
  const query="notice-type=cn-standard AND publication-date>="+stamp(now-7*86400000)+
    " AND deadline-receipt-tender-date-lot>="+stamp(now+86400000);
  const rows=new Map<string,GlobalNotice>();
  for(let page=1;page<=maxPages;page++){
    signal.throwIfAborted();
    const payload=await searchPage(query,page,signal);
    for(const row of parseEuropeNotices(payload,Date.now()))rows.set(row.id,row);
    const data=obj(payload)!;
    if(!Array.isArray(data.notices) || data.notices.length<pageSize ||
      (typeof data.totalNoticeCount==="number" && page*pageSize>=data.totalNoticeCount))break;
    if(page<maxPages)await delay(500,undefined,{signal});
  }
  return [...rows.values()];
}
