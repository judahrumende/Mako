import {createReadStream} from "node:fs";
import {finderAssignment} from "./customer-finder.js";
import {commercialEnabled} from "./commercial-mandate.js";
import {publicResearchActive} from "./global-refresh.js";
import {upsertOrganisations,type OrganisationRow} from "./organisation-index.js";

type ImportKind="companies-house"|"association"|"marketplace"|"government"|"technology"|"register";
type Mapping={
  kind:ImportKind; businessId:string; permission:string; confirmed:boolean; feed?:string; sharedPublic?:boolean;
  columns?:{key:string;name:string;country?:string;url:string;domain?:string;sector?:string;detail?:string;status?:string;published?:string};
  country?:string; allowedHost?:string; event?:"technology"|"website"|"hiring";
};
export const companiesHousePublicFeed="companies-house:free";
const kinds:ImportKind[]=["companies-house","association","marketplace","government","technology","register"];
const clean=(v:string,max:number)=>v.trim().replace(/[\x00-\x1f\x7f]/g," ").slice(0,max);
const hashlessUrl=(value:string)=>{
  const url=new URL(value);
  if(url.protocol!=="https:" || url.username || url.password || url.port || url.search || url.hash)throw Error("Use a public HTTPS evidence URL without credentials or query parameters.");
  return url;
};

// RFC 4180 fields can contain commas, escaped quotes and line breaks. Keep only
// one row in memory, and reject malformed or oversized records.
export async function* organisationCsvRows(input:AsyncIterable<string|Buffer>){
  let field="",row:string[]=[],quoted=false,afterQuote=false,started=false,skipLF=false,bytes=0,first=true;
  const decoder=new TextDecoder();
  function finishField(){row.push(field);field="";afterQuote=false;started=false;if(row.length>128)throw Error("Too many CSV columns.");}
  function finishRow(){finishField();const out=row;row=[];bytes=0;return out;}
  function* consume(s:string){
    for(const c of s){
      if(first){first=false;if(c==="\uFEFF")continue;}
      if(skipLF){skipLF=false;if(c==="\n")continue;}
      bytes+=Buffer.byteLength(c);
      if(bytes>65536)throw Error("CSV record exceeds 64 KiB.");
      if(quoted){
        if(c==='"'){quoted=false;afterQuote=true;}else field+=c;
        continue;
      }
      if(afterQuote && c==='"'){field+='"';quoted=true;afterQuote=false;continue;}
      if(c===","){finishField();continue;}
      if(c==="\r" || c==="\n"){skipLF=c==="\r";yield finishRow();continue;}
      if(afterQuote)throw Error("Unexpected text after CSV quote.");
      if(c==='"'){if(started)throw Error("Unexpected CSV quote.");quoted=true;started=true;continue;}
      field+=c;started=true;
    }
  }
  for await(const chunk of input)yield* consume(typeof chunk==="string"?chunk:decoder.decode(chunk,{stream:true}));
  yield* consume(decoder.decode());
  if(quoted)throw Error("Unterminated CSV quote.");
  if(row.length || field || started || afterQuote)yield finishRow();
}

export function validateOrganisationMapping(raw:unknown):Mapping{
  if(!raw || typeof raw!=="object")throw Error("A mapping is required.");
  const m=raw as Mapping;
  if(!kinds.includes(m.kind) || m.confirmed!==true || typeof m.businessId!=="string" || !m.businessId ||
    typeof m.permission!=="string" || !m.permission.trim() || m.permission.length>300)throw Error("Confirm the source permission and Business.");
  if(m.feed!==undefined && (typeof m.feed!=="string" || !/^[a-zA-Z0-9:._-]{1,120}$/.test(m.feed)))throw Error("Invalid feed identifier.");
  if(m.kind!=="companies-house" && !m.feed)throw Error("Specify a stable source feed identifier.");
  if(m.sharedPublic!==undefined && typeof m.sharedPublic!=="boolean")throw Error("Invalid shared scope.");
  if(m.sharedPublic && (m.kind!=="companies-house" || (m.feed!==undefined && m.feed!==companiesHousePublicFeed)))
    throw Error("Shared imports are restricted to the Companies House free product.");
  if(!m.sharedPublic && m.feed===companiesHousePublicFeed)throw Error("The shared feed identifier is reserved.");
  if(m.kind==="companies-house")return m;
  if(!m.columns || !["key","name","url"].every(k=>typeof m.columns![k as keyof typeof m.columns]==="string" && !!m.columns![k as keyof typeof m.columns]))throw Error("Map key, name and url columns.");
  if(m.country && !/^[A-Z]{2}$/.test(m.country))throw Error("Invalid country.");
  if(!m.country && !m.columns.country)throw Error("Map a country column or supply a country.");
  if(typeof m.allowedHost!=="string" || !/^[a-z0-9.-]+$/i.test(m.allowedHost) || !m.allowedHost.includes("."))throw Error("Specify the permitted evidence hostname.");
  if(m.event && !["technology","website","hiring"].includes(m.event))throw Error("Invalid event.");
  return m;
}

export function organisationFromCsv(header:string[],row:string[],m:Mapping):OrganisationRow|undefined{
  const get=(name:string|undefined)=>name?row[header.indexOf(name)]?.trim()??"":"";
  if(m.kind==="companies-house"){
    const key=get("CompanyNumber").toUpperCase(),name=get("CompanyName");
    if(!/^(?:\d{8}|[A-Z]{2}\d{6})$/.test(key) || !name || get("CompanyStatus").toLowerCase()!=="active")return;
    return {key,name:clean(name,240),country:"GB",url:"https://find-and-update.company-information.service.gov.uk/company/"+key,
      sector:clean((get("SICCode1")||get("SICCode.SicText_1")),180)||undefined};
  }
  const c=m.columns!,key=clean(get(c.key),160),name=clean(get(c.name),240),country=(m.country||get(c.country)).toUpperCase();
  if(!key || !name || !/^[A-Z]{2}$/.test(country) || (c.status && !["active","live","open"].includes(get(c.status).toLowerCase())))return;
  let url:URL;
  try{url=hashlessUrl(get(c.url));}catch{return;}
  if(url.hostname.toLowerCase()!==m.allowedHost!.toLowerCase())return;
  const domain=get(c.domain).toLowerCase();
  if(domain && !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(domain))return;
  const dateText=get(c.published);
  let published:number|undefined;
  if(c.published){
    if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(dateText))return;
    published=Date.parse(dateText);
    if(!Number.isSafeInteger(published) || published<=0 || published>Date.now() ||
      new Date(published).toISOString().slice(0,19)!==dateText.slice(0,19))return;
  }
  return {key,name,country,url:url.href,...(domain?{domain}:{}),...(published?{published}:{}),
    ...(c.sector?{sector:clean(get(c.sector),180)||undefined}:{}),
    ...(c.detail?{detail:clean(get(c.detail),400)||undefined}:{}),...(m.event?{event:m.event}:{})};
}

export async function importOrganisationCsv(path:string,raw:unknown,options:{skip?:number;limit?:number}={}){
  const m=validateOrganisationMapping(raw);
  const skip=options.skip??0,limit=options.limit??1000000;
  if(!Number.isSafeInteger(skip)||skip<0||!Number.isSafeInteger(limit)||limit<1||limit>10000000)throw Error("Invalid import bounds.");
  const check=()=>{
    if(!commercialEnabled() || finderAssignment(m.businessId)?.status!=="active")throw Error("An active funded Finder is required.");
    if(m.sharedPublic && !publicResearchActive())throw Error("Shared public research is not active.");
  };
  check();
  let header:string[]|undefined,seen=0,accepted=0,changed=0,skipped=0,batch:OrganisationRow[]=[];
  const flush=()=>{
    if(!batch.length)return;
    check();
    const result=upsertOrganisations(m.sharedPublic?companiesHousePublicFeed:m.feed??m.kind,batch,m.sharedPublic?"":m.businessId,m.permission);
    accepted+=result.accepted;changed+=result.changed;batch=[];
  };
  for await(const row of organisationCsvRows(createReadStream(path,{highWaterMark:65536}))){
    if(!header){
      header=row.map(s=>s.trim());
      if(new Set(header).size!==header.length)throw Error("Duplicate CSV headers.");
      const required=m.kind==="companies-house"?["CompanyNumber","CompanyName","CompanyStatus"]:
        [m.columns!.key,m.columns!.name,m.columns!.url,...(!m.country?[m.columns!.country!]:[]),
          ...[m.columns!.domain,m.columns!.sector,m.columns!.detail,m.columns!.status,m.columns!.published].filter((x):x is string=>!!x)];
      if(required.some(name=>!header!.includes(name)))throw Error("CSV is missing required columns.");
      continue;
    }
    if(seen++<skip)continue;
    if(seen-skip>limit){seen--;break;}
    const record=organisationFromCsv(header,row,m);
    if(!record){skipped++;continue;}
    batch.push(record);
    if(batch.length===500)flush();
  }
  flush();
  return {read:seen,accepted,changed,skipped,nextOffset:seen};
}
