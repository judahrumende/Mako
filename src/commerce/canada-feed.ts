// CanadaBuys publishes a daily CSV containing both notices and contact columns.
// Only the research fields below are retained in returned records.
import {createHash} from "node:crypto";
import type {GlobalNotice} from "./global-notice.js";

const endpoint="https://canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv";
const required=["title-titre-eng","referenceNumber-numeroReference","publicationDate-datePublication",
  "tenderClosingDate-appelOffresDateCloture","tenderStatus-appelOffresStatut-eng",
  "contractingEntityName-nomEntitContractante-eng","noticeURL-URLavis-eng"] as const;
const clean=(s:string,max:number)=>s.replace(/[\x00-\x1f\x7f-\x9f]+/g," ").trim().slice(0,max);
const hash=(s:string)=>createHash("sha256").update(s.normalize("NFKC").toLowerCase().replace(/\s+/g," ").trim()).digest("hex");

// RFC 4180 quoting, including embedded newlines and escaped quotes. The CSV
// has a fixed column count and a bounded number of records.
function* csvRows(text:string):Generator<string[]>{
  let row:string[]=[],field="",quoted=false,closed=false,count=0;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c==='"'){
        if(text[i+1]==='"'){field+='"';i++;}
        else{quoted=false;closed=true;}
      }else field+=c;
    }else if(c===","){
      row.push(field);field="";closed=false;
      if(row.length>100)throw Error("Invalid CanadaBuys columns.");
    }else if(c==="\n" || c==="\r"){
      if(c==="\r" && text[i+1]==="\n")i++;
      row.push(field);field="";closed=false;
      if(++count>5001)throw Error("Too many CanadaBuys rows.");
      yield row;row=[];
    }else if(c==='"' && !field && !closed){quoted=true;}
    else{
      if(closed || c==='"')throw Error("Invalid CanadaBuys CSV.");
      field+=c;
    }
  }
  if(quoted)throw Error("Incomplete CanadaBuys CSV.");
  if(field || row.length){row.push(field);yield row;}
}
function noticeUrl(raw:string){
  if(raw.length>350)return "";
  try{
    const u=new URL(raw);
    if(u.protocol!=="https:" || u.username || u.password || u.port)return "";
    if(u.hostname==="www.merx.com" && /^\/public\/solicitations\/\d{6,20}\/abstract$/.test(u.pathname) &&
      !u.hash && [...u.searchParams.keys()].length===1 && u.searchParams.get("language")==="EN")return u.href;
    if(u.hostname==="discovery.ariba.com" && /^\/rfx\/\d{5,20}$/.test(u.pathname) && !u.hash &&
      [...u.searchParams.keys()].length===1 && /^[A-Za-z0-9+/=]{1,100}$/.test(u.searchParams.get("extsite")??""))return u.href;
    if(u.hostname==="portal.us.bn.cloud.ariba.com" &&
      u.pathname==="/dashboard/public/appext/comsapsbncdiscoveryui" && !u.search &&
      /^#\/RfxEvent\/preview\/\d{5,20}\?anId=ANONYMOUS$/.test(u.hash))return u.href;
    return "";
  }catch{return "";}
}
export function parseCanadaNotices(csv:string,now:number):GlobalNotice[]{
  const rows=csvRows(csv.replace(/^\uFEFF/,""));
  const header=rows.next().value as string[]|undefined;
  if(!header)throw Error("Missing CanadaBuys header.");
  const index=Object.fromEntries(required.map(k=>[k,header.indexOf(k)])) as Record<typeof required[number],number>;
  if(required.some(k=>index[k]<0))throw Error("Invalid CanadaBuys header.");
  const result:GlobalNotice[]=[],seen=new Set<string>();
  for(const row of rows){
    if(row.length!==header.length || row[index["tenderStatus-appelOffresStatut-eng"]]!=="Open")continue;
    const title=clean(row[index["title-titre-eng"]],400);
    const buyer=clean(row[index["contractingEntityName-nomEntitContractante-eng"]],200);
    const ref=clean(row[index["referenceNumber-numeroReference"]],100);
    const publishedText=row[index["publicationDate-datePublication"]];
    const deadlineText=row[index["tenderClosingDate-appelOffresDateCloture"]];
    if(!/^\d{4}-\d\d-\d\d$/.test(publishedText) ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(deadlineText))continue;
    const published=Date.parse(publishedText+"T00:00:00-05:00");
    const deadline=Date.parse(deadlineText+"-05:00");
    const url=noticeUrl(row[index["noticeURL-URLavis-eng"]]);
    if(!title || !buyer || /@/.test(title+buyer) || !/^[A-Za-z0-9][A-Za-z0-9._-]{3,99}$/.test(ref) ||
      !Number.isFinite(published) || published>now || !Number.isFinite(deadline) || deadline<=now || !url || seen.has(ref))continue;
    seen.add(ref);
    result.push({id:"ca-canadabuys:"+ref,buyerId:"ca-buyer-name:"+hash(buyer),buyer,country:"CA",title,url,published,deadline});
  }
  return result;
}
export async function fetchCanada(signal:AbortSignal):Promise<GlobalNotice[]>{
  const response=await fetch(endpoint,{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
    redirect:"error",headers:{"user-agent":"Mako-PublicProcurement/1.0"}});
  if(!response.ok)throw Error("CanadaBuys returned HTTP "+response.status);
  const limit=16*1024*1024;
  if(Number(response.headers.get("content-length")??0)>limit){await response.body?.cancel();throw Error("CanadaBuys response too large.");}
  const reader=response.body?.getReader();
  if(!reader)throw Error("Empty CanadaBuys response.");
  const chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit)throw Error("CanadaBuys response too large.");
      chunks.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  return parseCanadaNotices(Buffer.concat(chunks).toString("utf8"),Date.now());
}
