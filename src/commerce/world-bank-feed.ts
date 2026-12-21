import {createHash} from "node:crypto";
import type {GlobalNotice} from "./global-notice.js";

const endpoint="https://search.worldbank.org/api/v2/procnotices";
const kinds=["Request for Expression of Interest","Invitation for Bids","Invitation for Prequalification"] as const;
const countryNames=new Intl.DisplayNames(["en"],{type:"region"});
const countries=new Map<string,string>();
// ISO 3166-1 alpha-2 codes. Intl also recognizes retired codes, so restrict
// the reverse lookup to current country and territory codes.
const isoCodes="AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(" ");
for(const code of isoCodes){
  const name=countryNames.of(code);
  if(name && name!==code)countries.set(name.toLowerCase(),code);
}
for(const [name,code] of Object.entries({
  "congo, democratic republic of":"CD","congo, republic of":"CG","cote d'ivoire":"CI",
  "côte d’ivoire":"CI","côte d'ivoire":"CI","lao pdr":"LA","kyrgyz republic":"KG",
  "egypt, arab rep.":"EG","yemen, rep.":"YE","gambia, the":"GM","bahamas, the":"BS",
  "venezuela, rb":"VE","iran, islamic rep.":"IR","korea, rep.":"KR","turkiye":"TR"
}))countries.set(name,code);

const clean=(v:unknown,max:number)=>typeof v==="string"?
  v.replace(/[\x00-\x1f\x7f]+/g," ").trim().slice(0,max):"";
const organization=/\b(ministry|ministere|ministère|department|departamento|departement|département|authority|agency|agencia|agence|administration|administración|administration|council|conseil|consejo|municipality|municipal|municipio|government|gouvernement|gobierno|project|proyecto|projet|university|université|universidad|office|bureau|board|directorate|dirección|direccion|direction|secretariat|secrétariat|secretaría|corporation|corporación|institute|institut|instituto|fund|fundación|fundação|management group|commission|comisión|commission|service|services|works|publicas|públicas|risa)\b/i;
function dateOnly(v:unknown):number{
  const value=clean(v,40);
  if(!/^\d{4}-\d\d-\d\dT00:00:00Z$/.test(value))return NaN;
  const d=Date.parse(value);
  return Number.isFinite(d) && new Date(d).toISOString().slice(0,10)===value.slice(0,10)?d:NaN;
}
function publishedDate(v:unknown):number{
  const s=clean(v,20);
  if(!/^\d{2}-[A-Z][a-z]{2}-\d{4}$/.test(s))return NaN;
  const d=Date.parse(s+" 00:00:00 GMT");
  return Number.isFinite(d) && new Date(d).toLocaleDateString("en-GB",{day:"2-digit",month:"short",year:"numeric",timeZone:"UTC"}).replaceAll(" ","-")===s?d:NaN;
}

// The published organisation/department is provisional identity evidence. No
// contact names, addresses, phone numbers or emails leave the adapter.
export function parseWorldBank(payload:unknown,now:number):GlobalNotice[]{
  if(!payload || typeof payload!=="object" || !Array.isArray((payload as {procnotices?:unknown}).procnotices))
    throw Error("Invalid World Bank response.");
  const out:GlobalNotice[]=[];
  for(const raw of (payload as {procnotices:unknown[]}).procnotices.slice(0,500)){
    if(!raw || typeof raw!=="object")continue;
    const r=raw as Record<string,unknown>;
    if(!kinds.includes(r.notice_type as typeof kinds[number]) || r.notice_status!=="Published")continue;
    const id=clean(r.id,30),buyer=clean(r.contact_organization,200),title=clean(r.bid_description,400);
    const country=countries.get(clean(r.project_ctry_name,100).toLowerCase())??"ZZ";
    const published=publishedDate(r.noticedate), date=dateOnly(r.submission_deadline_date);
    const time=clean(r.submission_deadline_time,5);
    if(!/^OP\d{8}$/.test(id) || !buyer || !organization.test(buyer) || !title || country==="ZZ" ||
      !Number.isFinite(published) || published>now || !Number.isFinite(date))continue;
    // The API gives local time without a timezone. Use the earliest possible
    // UTC deadline across UTC+14 to avoid presenting a closed notice as open.
    const minutes=/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)?Number(time.slice(0,2))*60+Number(time.slice(3)):0;
    const deadline=date+minutes*60000-14*3600000;
    if(deadline<=now)continue;
    const identity=JSON.stringify([country,buyer.normalize("NFKC").toLowerCase()]);
    out.push({id:"wb:"+id,buyerId:"wb-org:"+createHash("sha256").update(identity).digest("hex"),
      buyer,country,title,url:"https://projects.worldbank.org/en/projects-operations/procurement-detail/"+id,
      published,deadline});
  }
  return out;
}

async function readResponse(response:Response):Promise<unknown>{
  if(!response.ok)throw Error("World Bank feed HTTP "+response.status);
  const max=8*1024*1024;
  if(Number(response.headers.get("content-length")??0)>max){await response.body?.cancel();throw Error("World Bank response too large.");}
  const reader=response.body?.getReader();
  if(!reader)throw Error("Empty World Bank response.");
  const chunks:Uint8Array[]=[];let bytes=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.length;
      if(bytes>max)throw Error("World Bank response too large.");
      chunks.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function fetchWorldBank(signal:AbortSignal):Promise<GlobalNotice[]>{
  const results:GlobalNotice[]=[];
  for(const kind of kinds){
    signal.throwIfAborted();
    // Two bounded pages per category. Request only research metadata and omit
    // personal contact fields and notice HTML at the source.
    for(const offset of [0,500]){
      signal.throwIfAborted();
      const url=new URL(endpoint);
      for(const [k,v] of Object.entries({format:"json",rows:"500",os:String(offset),srt:"noticedate desc,id asc",
        notice_type_exact:kind,notice_status:"Published",
        fl:"id,notice_type,notice_status,noticedate,project_ctry_name,contact_organization,bid_description,submission_deadline_date,submission_deadline_time"}))
        url.searchParams.set(k,v);
      const response=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error",headers:{accept:"application/json"}});
      const payload=await readResponse(response);
      results.push(...parseWorldBank(payload,Date.now()));
      const page=payload as {procnotices:unknown[];total?:string|number};
      if(page.procnotices.length<500 || (Number.isFinite(Number(page.total)) && offset+500>=Number(page.total)))break;
    }
  }
  return [...new Map(results.map(n=>[n.id,n])).values()];
}
