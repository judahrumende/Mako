// Colombia Compra Eficiente SECOP II open procurement records.
import type { GlobalNotice } from "./global-notice.js";

const day=86400000;
const maxNotices=2000;
const record=(v:unknown):Record<string,unknown>|undefined=>
  v!==null && typeof v==="object" && !Array.isArray(v)?v as Record<string,unknown>:undefined;
const clean=(v:unknown,max:number)=>
  typeof v==="string"?v.replace(/[\x00-\x1f\x7f-\x9f]+/g," ").trim().slice(0,max):"";

// Socrata calendar_date values in this Colombian dataset have no timezone.
// Colombia uses UTC-05:00 throughout the year.
function colombiaDate(v:unknown){
  if(typeof v!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?$/.test(v))return NaN;
  return Date.parse(v+"-05:00");
}
function noticeUrl(v:unknown){
  const raw=record(v)?.url;
  if(typeof raw!=="string" || raw.length>350)return "";
  try{
    const u=new URL(raw);
    if(u.protocol!=="https:" || u.hostname!=="community.secop.gov.co" || u.port ||
      u.username || u.password || u.hash || u.pathname!=="/Public/Tendering/OpportunityDetail/Index" ||
      [...u.searchParams.keys()].length!==1 || !/^CO1\.NTC\.\d{1,15}$/.test(u.searchParams.get("noticeUID")??""))return "";
    return u.href;
  }catch{return "";}
}
export function parseAmericasNotices(payload:unknown,now:number):GlobalNotice[]{
  if(!Array.isArray(payload))throw Error("Invalid SECOP II response.");
  const result:GlobalNotice[]=[],seen=new Set<string>();
  for(const raw of payload.slice(0,maxNotices)){
    const row=record(raw);
    if(!row || row.estado_resumen!=="Presentación de oferta" || row.estado_de_apertura_del_proceso!=="Abierto")continue;
    const process=clean(row.id_del_proceso,60),nit=clean(row.nit_entidad,30);
    const buyer=clean(row.entidad,200),title=clean(row.nombre_del_procedimiento,400);
    const published=colombiaDate(row.fecha_de_publicacion_del),deadline=colombiaDate(row.fecha_de_recepcion_de);
    const url=noticeUrl(row.urlproceso);
    if(!/^CO1\.REQ\.\d{1,15}$/.test(process) || !/^\d{6,15}$/.test(nit) || !buyer || !title ||
      !Number.isFinite(published) || published>now || published<now-30*day ||
      !Number.isFinite(deadline) || deadline<=now || !url || seen.has(process))continue;
    seen.add(process);
    result.push({id:"co-secop:"+process,buyerId:"co-nit:"+nit,buyer,country:"CO",title,url,published,deadline});
  }
  return result;
}
export function americasUrl(now:number){
  const url=new URL("https://www.datos.gov.co/resource/p6dx-8zbt.json");
  url.searchParams.set("$select","entidad,nit_entidad,id_del_proceso,nombre_del_procedimiento,fecha_de_publicacion_del,fecha_de_recepcion_de,estado_resumen,estado_de_apertura_del_proceso,urlproceso");
  const local=(time:number)=>new Date(time-5*3600000).toISOString().slice(0,19);
  url.searchParams.set("$where","estado_resumen = 'Presentación de oferta' AND estado_de_apertura_del_proceso = 'Abierto' AND fecha_de_recepcion_de > '"+local(now)+"' AND fecha_de_publicacion_del > '"+local(now-30*day)+"'");
  url.searchParams.set("$order","fecha_de_publicacion_del DESC, id_del_proceso DESC");
  url.searchParams.set("$limit",String(maxNotices));
  return url.href;
}
export async function fetchAmericas(signal:AbortSignal):Promise<GlobalNotice[]>{
  const now=Date.now();
  const response=await fetch(americasUrl(now),{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
    redirect:"error",headers:{accept:"application/json","user-agent":"Mako-PublicProcurement/1.0"}});
  if(!response.ok)throw Error("SECOP II returned HTTP "+response.status);
  const limit=8*1024*1024;
  if(Number(response.headers.get("content-length")??0)>limit){await response.body?.cancel();throw Error("SECOP II response too large.");}
  const reader=response.body?.getReader();
  if(!reader)throw Error("Empty SECOP II response.");
  const chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit)throw Error("SECOP II response too large.");
      chunks.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  return parseAmericasNotices(JSON.parse(Buffer.concat(chunks).toString("utf8")),Date.now());
}
