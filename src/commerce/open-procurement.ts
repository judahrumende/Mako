// Public, read-only UK procurement notices. No supplier contact details are retained.
export type ProcurementSource = "fts" | "contracts";
export type PublicNotice = {
  id:string; buyerId:string; buyer:string; url:string; title:string;
  observedAt:number; deadline:number;
};
const day=86400000;
const hosts={fts:"www.find-tender.service.gov.uk",contracts:"www.contractsfinder.service.gov.uk"};
const object=(v:unknown):Record<string,unknown>|undefined=>
  v!==null && typeof v==="object" && !Array.isArray(v)?v as Record<string,unknown>:undefined;
const clean=(v:unknown,max:number)=>
  typeof v==="string"?v.replace(/[\x00-\x1f\x7f]+/g," ").trim().slice(0,max):"";
function date(v:unknown){
  if(typeof v!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v))return NaN;
  return Date.parse(v);
}
function noticeUrl(v:unknown,source:ProcurementSource){
  if(typeof v!=="string" || v.length>350)return "";
  try{
    const u=new URL(v);
    if(u.protocol!=="https:" || u.hostname!==hosts[source] || u.port || u.username || u.password ||
      u.search || u.hash || !/^\/Notice\/[a-zA-Z0-9-]+\/?$/.test(u.pathname))return "";
    return u.href;
  }catch{return "";}
}
// Collapse releases by procurement process before checking status. A later award,
// withdrawal or cancellation in the same page supersedes an earlier tender.
export function parsePublicNotices(payload:unknown,source:ProcurementSource,now:number):PublicNotice[]{
  const releases=object(payload)?.releases;
  if(!Array.isArray(releases))throw Error("Invalid OCDS release package.");
  const latest=new Map<string,{row:Record<string,unknown>;at:number}>();
  for(const raw of releases){
    const row=object(raw), id=clean(row?.ocid,160), at=date(row?.date);
    if(!row || !id || !Number.isFinite(at) || at>now || at<now-7*day)continue;
    const prior=latest.get(id);
    if(!prior || at>prior.at)latest.set(id,{row,at});
  }
  const results:PublicNotice[]=[];
  for(const [ocid,{row}] of latest){
    const tags=row.tag, tender=object(row.tender), buyer=object(row.buyer);
    if(!Array.isArray(tags) || !tags.includes("tender") ||
      tags.some(t=>["award","contract","cancelled"].includes(String(t))) ||
      tender?.status!=="active")continue;
    const deadline=date(object(tender.tenderPeriod)?.endDate);
    const buyerId=clean(buyer?.id,150), buyerName=clean(buyer?.name,200);
    const title=clean(tender.title,400);
    // Require a registered organisation identifier and an official notice link.
    if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,149}$/.test(buyerId) || !buyerName || !title ||
      !Number.isFinite(deadline) || deadline<=now)continue;
    const docs=Array.isArray(tender.documents)?tender.documents:[];
    const url=docs.map(object).filter(d=>d?.documentType==="tenderNotice")
      .map(d=>noticeUrl(d?.url,source)).find(Boolean);
    if(!url)continue;
    results.push({id:source+":"+ocid,buyerId:"GB:"+buyerId,buyer:buyerName,url,title,
      observedAt:now,deadline});
  }
  return results;
}
export function procurementUrl(source:ProcurementSource,now:number){
  const start=new Date(now-7*day).toISOString(), end=new Date(now).toISOString();
  if(source==="fts"){
    const u=new URL("https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages");
    u.searchParams.set("limit","100");
    u.searchParams.set("updatedFrom",start.slice(0,19));
    u.searchParams.set("updatedTo",end.slice(0,19));
    return u.href;
  }
  if(source!=="contracts")throw Error("Unknown procurement source.");
  const u=new URL("https://www.contractsfinder.service.gov.uk/Published/Notices/OCDS/Search");
  u.searchParams.set("publishedFrom",start.slice(0,10));
  u.searchParams.set("publishedTo",end.slice(0,10));
  u.searchParams.set("stages","tender");
  return u.href;
}
export async function fetchPublicNotices(source:ProcurementSource,signal:AbortSignal):Promise<PublicNotice[]>{
  const now=Date.now();
  const response=await fetch(procurementUrl(source,now),{
    signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
    redirect:"error",headers:{accept:"application/json","user-agent":"Mako-PublicProcurement/1.0"}
  });
  if(!response.ok)throw Error("Public procurement source returned HTTP "+response.status);
  // Bound response bytes even when Content-Length is absent.
  const limit=12*1024*1024;
  if(Number(response.headers.get("content-length")??0)>limit){await response.body?.cancel();throw Error("Procurement response too large.");}
  const reader=response.body?.getReader();
  if(!reader)throw Error("Empty procurement response.");
  const chunks:Uint8Array[]=[]; let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit)throw Error("Procurement response too large.");
      chunks.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  const data:unknown=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return parsePublicNotices(data,source,Date.now());
}
