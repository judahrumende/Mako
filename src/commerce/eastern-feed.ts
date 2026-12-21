import {day,record,validDate} from "./channel-http.js";
import type {GlobalNotice} from "./global-notice.js";

const clean=(v:unknown,max:number)=>typeof v==="string"?v.replace(/\s+/gu," ").trim().slice(0,max):"";
const timestamp=(v:unknown)=>typeof v==="string" && /(Z|[+-]\d\d:\d\d)$/.test(v)?Date.parse(v):NaN;
const guid=/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export function polishNotices(data:unknown,now:number):GlobalNotice[]{
  if(!Array.isArray(data)||data.length>100)throw Error("Unexpected BZP response.");
  const rows=new Map<string,GlobalNotice>();
  for(const raw of data){
    const r=record(raw),published=timestamp(r.publicationDate),deadline=timestamp(r.submittingOffersDate);
    const buyer=clean(r.organizationName,280),title=clean(r.orderObject,850);
    const key=r.organizationId,tender=r.tenderId,id=r.objectId;
    if(r.noticeType!=="ContractNotice"||r.organizationCountry!=="PL"||r.outdated===true||
      !validDate(published,now)||!(deadline>now)||!buyer||!title||typeof key!=="string"||!/^\d{1,18}$/.test(key)||
      typeof id!=="string"||!guid.test(id)||typeof tender!=="string"||!tender.startsWith("ocds-148610-")||!guid.test(tender.slice(12)))continue;
    rows.set(id,{id:"pl-bzp:"+id,buyerId:"pl-bzp-org:"+key,buyer,country:"PL",title,published,deadline,
      url:"https://ezamowienia.gov.pl/mp-client/search/list/ocds-148610-"+tender.slice(12)});
  }
  return [...rows.values()];
}

export function ukrainianNotice(data:unknown,id:string,now:number):GlobalNotice|undefined{
  const r=record(record(data).data),period=record(r.tenderPeriod),entity=record(r.procuringEntity),code=record(entity.identifier);
  const published=timestamp(period.startDate),deadline=timestamp(period.endDate);
  const buyer=clean(entity.name,280),title=clean(r.title,850);
  if(r.id!==id||!/^([a-f0-9]{32})$/.test(id)||r.status!=="active.tendering"||!buyer||!title||
    code.scheme!=="UA-EDR"||typeof code.id!=="string"||!/^\d{8}$/.test(code.id)||
    !validDate(published,now)||!(deadline>now)||typeof r.tenderID!=="string"||!/^UA-\d{4}-\d\d-\d\d-\d{6}-[a-z]$/.test(r.tenderID))return;
  return {id:"ua-prozorro:"+id,buyerId:"ua-edr:"+code.id,buyer,title,country:"UA",published,deadline,
    url:"https://prozorro.gov.ua/uk/tender/"+r.tenderID};
}

async function read(url:string,signal:AbortSignal){
  const res=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),redirect:"error",headers:{accept:"application/json"}});
  if(!res.ok||!res.body){await res.body?.cancel();throw Error("Public notice HTTP "+res.status);}
  const reader=res.body.getReader(),parts:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const chunk=await reader.read();
      if(chunk.done)break;
      size+=chunk.value.length;
      if(size>8*1024*1024)throw Error("Public notice size limit.");
      parts.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
  }finally{await reader.cancel().catch(()=>{});}
}
export async function fetchPoland(signal:AbortSignal){
  const now=Date.now(),date=(n:number)=>new Date(n).toISOString().slice(0,10);
  const url=new URL("https://ezamowienia.gov.pl/mo-board/api/v1/notice");
  const result=new Map<string,GlobalNotice>();
  for(let i=0;i<4;i++){
    url.search=new URLSearchParams({NoticeType:"ContractNotice",PublicationDateFrom:date(now-i*day),
      PublicationDateTo:date(now+(1-i)*day),PageSize:"100"}).toString();
    for(const row of polishNotices(await read(url.href,signal),now))result.set(row.id,row);
  }
  return [...result.values()];
}
export async function fetchUkraine(signal:AbortSignal){
  const base="https://api.prozorro.gov.ua/api/2.5/tenders";
  const {data}=record(await read(base+"?descending=1&limit=1000&opt_fields=status",signal));
  if(!Array.isArray(data)||data.length>1000)throw Error("Unexpected Prozorro response.");
  const ids=new Set<string>();
  for(const row of data){
    const {id,status}=record(row);
    if(status==="active.tendering"&&typeof id==="string"&&/^[a-f0-9]{32}$/.test(id))ids.add(id);
    if(ids.size>=24)break;
  }
  const queue=ids.values(),results:GlobalNotice[]=[];
  const stop=new AbortController(),scope=AbortSignal.any([signal,stop.signal]);
  async function consume(){
    for(const id of queue){
      scope.throwIfAborted();
      const row=ukrainianNotice(await read(base+"/"+id,scope),id,Date.now());
      if(row)results.push(row);
    }
  }
  try{await Promise.all([consume(),consume()]);}finally{stop.abort();}
  return results.sort((a,b)=>a.id.localeCompare(b.id));
}
