import {readFileSync,statSync} from "node:fs";
import type {OrganisationRow} from "./organisation-index.js";

const record=(v:unknown):Record<string,unknown>=>v!==null && typeof v==="object" && !Array.isArray(v)?v as Record<string,unknown>:{};
const clean=(v:unknown,n:number)=>typeof v==="string" && !/[\x00-\x1f\x7f]/.test(v)?v.trim().slice(0,n):"";
const country=(v:unknown)=>typeof v==="string" && /^[A-Z]{2}(?:-[A-Z0-9]+)?$/.test(v)?v.slice(0,2):"ZZ";

async function json(url:URL,signal:AbortSignal){
  const response=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error",
    headers:{accept:"application/json","user-agent":"Mako-OrganisationResearch/1.0 (public registry research)"}});
  if(!response.ok)throw Error("Registry returned HTTP "+response.status);
  const max=8*1024*1024;
  if(Number(response.headers.get("content-length")??0)>max){await response.body?.cancel();throw Error("Registry response exceeds limit.");}
  if(!response.body)throw Error("Empty registry response.");
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let bytes=0;
  try{
    for(;;){
      const part=await reader.read();if(part.done)break;
      bytes+=part.value.length;if(bytes>max)throw Error("Registry response exceeds limit.");
      chunks.push(part.value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export function parseGleif(payload:unknown):OrganisationRow[]{
  const data=record(payload).data;
  if(!Array.isArray(data))throw Error("Invalid GLEIF response.");
  return data.slice(0,100).flatMap(raw=>{
    const row=record(raw),a=record(row.attributes),e=record(a.entity),reg=record(a.registration);
    const key=clean(a.lei,20),name=clean(record(e.legalName).name,200);
    if(!/^[A-Z0-9]{20}$/.test(key) || row.id!==key || !name || e.status!=="ACTIVE" ||
      e.category!=="GENERAL" || !["ISSUED","LAPSED"].includes(String(reg.status)))return [];
    return [{key:"lei:"+key,name,country:country(e.jurisdiction),
      url:"https://api.gleif.org/api/v1/lei-records/"+key,sector:"legal entity"}];
  });
}
// GLEIF restricts page-number pagination to the first 10,000 results.
// Rotate jurisdictions to broaden coverage, then advance the page for each.
const jurisdictions=[
  "US CA BR MX AR CL CO PE",
  "GB DE FR IT ES NL CH BE SE NO DK FI IE AT PT PL CZ GR RO HU BG HR SI SK EE LV LT LU IS MT CY UA RS",
  "IN AU JP NZ SG HK KR ID MY TH PH VN IL AE SA TR EG ZA NG KE GH MA TN DZ"
].map(group=>group.split(" "));
async function gleif(signal:AbortSignal){
  const rows:OrganisationRow[]=[];
  const day=Math.floor(Date.now()/86400000);
  for(const group of jurisdictions){
    const jurisdiction=group[day%group.length],page=1+Math.floor(day/group.length)%100;
    const url=new URL("https://api.gleif.org/api/v1/lei-records");
    url.search=new URLSearchParams({"filter[entity.status]":"ACTIVE","filter[entity.jurisdiction]":jurisdiction,
      "page[size]":"100","page[number]":String(page)}).toString();
    rows.push(...parseGleif(await json(url,signal)));
  }
  return [...new Map(rows.map(r=>[r.key,r])).values()];
}
export function parseFranceRegistry(payload:unknown):OrganisationRow[]{
  const results=record(payload).results;
  if(!Array.isArray(results))throw Error("Invalid French registry response.");
  return results.slice(0,25).flatMap(raw=>{
    const r=record(raw),key=clean(r.siren,9),name=clean(r.nom_raison_sociale,200);
    if(!/^\d{9}$/.test(key) || !name || r.etat_administratif!=="A" || r.statut_diffusion!=="O" ||
      !/^5\d{3}$/.test(clean(r.nature_juridique,4)))return [];
    const sector=clean(r.activite_principale,20);
    return [{key:"siren:"+key,name,country:"FR",url:"https://annuaire-entreprises.data.gouv.fr/entreprise/"+key,
      ...(sector?{sector:"NAF "+sector}:{})}];
  });
}
async function france(signal:AbortSignal){
  const rows:OrganisationRow[]=[];
  const sections=["A","B","C","D","E","F","G","H","I","J","K","L","M","N","P","Q","R","S"];
  const section=sections[Math.floor(Date.now()/86400000)%sections.length];
  for(let page=1;page<=3;page++){
    const url=new URL("https://recherche-entreprises.api.gouv.fr/search");
    url.search=new URLSearchParams({per_page:"25",page:String(page),etat_administratif:"A",
      section_activite_principale:section}).toString();
    rows.push(...parseFranceRegistry(await json(url,signal)));
  }
  return [...new Map(rows.map(r=>[r.key,r])).values()];
}

// OSM extracts remain separate from other registry data to preserve attribution.
async function osm(signal:AbortSignal):Promise<OrganisationRow[]>{
  signal.throwIfAborted();
  const file=process.env.MAKO_OSM_EXTRACT;
  if(!file)throw Error("Configure MAKO_OSM_EXTRACT with a licensed local OSM export.");
  const stat=statSync(file);
  if(!stat.isFile() || stat.size>32*1024*1024)throw Error("OSM export exceeds 32 MiB.");
  const input:unknown=JSON.parse(readFileSync(file,"utf8"));
  if(!Array.isArray(input) || input.length>50000)throw Error("Invalid OSM export.");
  const rows=input.flatMap(raw=>{
    const r=record(raw),key=clean(r.key,40),name=clean(r.name,200),cc=country(r.country);
    const m=/^(node|way|relation):(\d+)$/.exec(key);
    if(!m || !name || cc==="ZZ")return [];
    return [{key:"osm:"+key,name,country:cc,url:"https://www.openstreetmap.org/"+m[1]+"/"+m[2],
      sector:clean(r.sector,80)||"mapped organisation",detail:"OpenStreetMap contributors, ODbL"}];
  });
  return [...new Map(rows.map(r=>[r.key,r])).values()];
}

export const registryFeeds:Record<string,(signal:AbortSignal)=>Promise<OrganisationRow[]>>={
  gleif,franceRegistry:france,osmExtract:osm
};
