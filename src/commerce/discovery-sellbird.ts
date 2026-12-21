// Read-only Sellbird company snapshots. A local binding grants research access only.
import { createHash } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { fleetDirectory } from "../fleet-paths.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { finderAssignment } from "./customer-finder.js";
import { approvedServiceIds } from "./service-mandate.js";
import type { DiscoverySource, SourceRequest, SourcePage } from "./discovery-scheduler.js";

type Binding = { businessId:string; executable:string; home:string; requestedHome:string;
  homeDevice:number; homeInode:number; offerId:string; revision:string; approvedAt:number };
type Company = Record<string,unknown>;
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const record=(value:unknown):value is Company=>!!value && typeof value==="object" && !Array.isArray(value);
const plain=(value:unknown,max:number)=>typeof value==="string"?value.replace(/[\x00-\x1f\x7f]+/g," ").trim().slice(0,max):"";
function absolute(raw:unknown){
  if(typeof raw!=="string" || !path.isAbsolute(raw) || /[\x00-\x1f]/.test(raw))throw Error("Expected an absolute local path.");
  return path.normalize(raw);
}
// Cache the index by the private file identity and modification time. The
// per-Business lookup revalidates the original path against the stored inode.
type Index={signature:string; byId:Map<string,Binding>};
let cachedIndex:Index|undefined;
const maxConfigBytes=16*1024*1024;
function signature(s:fs.Stats){
  return [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(":");
}
function privateStat(s:fs.Stats){
  return s.isFile() && s.nlink===1 && s.uid===process.getuid?.() &&
    !(s.mode & 0o077) && s.size<=maxConfigBytes;
}
function homeIdentity(home:string){
  const canonical=fs.realpathSync(home);
  const stat=fs.statSync(canonical);
  if(!stat.isDirectory())throw Error("Invalid Sellbird home.");
  return {home:canonical,homeDevice:stat.dev,homeInode:stat.ino};
}
function index():Map<string,Binding>{
  try{
    const file=path.join(fleetDirectory(),"sellbird-discovery.json");
    const stat=fs.lstatSync(file);
    if(!privateStat(stat)){cachedIndex=undefined;return new Map();}
    const sig=file+":"+signature(stat);
    if(cachedIndex?.signature===sig)return cachedIndex.byId;
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    let value:unknown;
    try{
      const opened=fs.fstatSync(fd);
      if(!privateStat(opened) || signature(opened)!==signature(stat))throw Error("Changed binding file.");
      value=JSON.parse(fs.readFileSync(fd,"utf8"));
    }finally{fs.closeSync(fd);}
    if(!Array.isArray(value)){cachedIndex=undefined;return new Map();}
    const rows:Binding[]=[], ids=new Map<string,number>(), homes=new Map<string,number>();
    for(const x of value){
      if(!record(x) || typeof x.businessId!=="string" || !x.businessId || x.businessId.length>160 ||
        typeof x.offerId!=="string" || !x.offerId || x.offerId.length>160 ||
        typeof x.revision!=="string" || !x.revision || x.revision.length>160 ||
        !Number.isSafeInteger(x.approvedAt) || Number(x.approvedAt)<=0 ||
        Number(x.approvedAt)>Date.now() || x.enabled!==true)continue;
      try{
        const requestedHome=absolute(x.home), home=homeIdentity(requestedHome);
        const executable=fs.realpathSync(absolute(x.executable));
        if(!fs.statSync(executable).isFile())continue;
        fs.accessSync(executable,fs.constants.X_OK);
        const row={businessId:x.businessId,offerId:x.offerId,revision:x.revision,
          approvedAt:Number(x.approvedAt),executable,requestedHome,...home};
        rows.push(row);
        const key=home.homeDevice+":"+home.homeInode;
        ids.set(row.businessId,(ids.get(row.businessId)??0)+1);
        homes.set(key,(homes.get(key)??0)+1);
      }catch{}
    }
    const byId=new Map(rows.filter(r=>ids.get(r.businessId)===1 &&
      homes.get(r.homeDevice+":"+r.homeInode)===1).map(r=>[r.businessId,r]));
    cachedIndex={signature:sig,byId};
    return byId;
  }catch{cachedIndex=undefined;return new Map();}
}
function validHome(b:Binding){
  try{
    const current=homeIdentity(b.requestedHome);
    return current.home===b.home && current.homeDevice===b.homeDevice && current.homeInode===b.homeInode;
  }catch{return false;}
}
function bindings():Binding[]{
  return [...index().values()].filter(validHome);
}
function binding(id:string){
  const b=index().get(id);
  return b && validHome(b) && approvedServiceIds().includes(b.offerId)?b:undefined;
}
function scope(b:Binding){
  return {key:hash(JSON.stringify(b)),permission:"Owner-bound local Sellbird company snapshot, research only",
    dailyPages:12,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
}
function domain(raw:unknown){
  if(typeof raw!=="string")return "";
  try{
    const u=new URL(raw.includes("://")?raw:"https://"+raw);
    const host=u.hostname.toLowerCase().replace(/^www\./,"");
    return ["http:","https:"].includes(u.protocol) && !u.username && !u.password &&
      host.length<=153 && host.split(".").every(label=>label.length>=1 && label.length<=63 &&
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) &&
      /\.[a-z]{2,}$/.test(host)?host:"";
  }catch{return "";}
}
function timestamp(raw:unknown){
  if(typeof raw!=="string")return 0;
  // Sellbird stores naive UTC timestamps.
  const normalized=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw)?raw+"Z":raw;
  const t=Date.parse(normalized);
  return Number.isFinite(t) && t>0 && t<=Date.now()?t:0;
}
export function sellbirdPage(companies:unknown[],b:Pick<Binding,"offerId">,cursor:string|null):SourcePage{
  const rows=companies.filter(record).flatMap(c=>{
    const host=domain(c.domain)||domain(c.website), at=timestamp(c.updated_at)||timestamp(c.created_at);
    if(!host || !at)return [];
    const name=plain(c.name,150);
    if(!name)return [];
    const description=[plain(c.description,400),plain(c.industry,80),plain(c.location,80),
      plain(c.company_size,40)].filter(Boolean).join(" · ") || "No company description recorded";
    return [{host,at,name,description,id:plain(c.id,120)||host,sourceUrl:plain(c.source_url,300)}];
  }).sort((a,b)=>a.host.localeCompare(b.host)||b.at-a.at);
  const unique=rows.filter((r,i)=>!i || r.host!==rows[i-1].host);
  const snapshot=hash(JSON.stringify(unique));
  const match=cursor?.match(/^([a-f0-9]{64}):(\d+)$/);
  if(cursor && !match)throw Error("Invalid Sellbird cursor.");
  const offset=match && match[1]===snapshot?Number(match[2]):0;
  if(!Number.isSafeInteger(offset) || offset<0 || offset>unique.length)throw Error("Invalid Sellbird offset.");
  const page=unique.slice(offset,offset+500);
  return {costCents:0,nextCursor:offset+500<unique.length?snapshot+":"+(offset+500):null,
    prospects:page.map(r=>({identity:"domain:"+r.host,source:"sellbird:company:"+hash(r.id).slice(0,32),
      observedAt:r.at,sourceKind:"signal",offerId:b.offerId,fitEvidence:"unverified",
      contact:"unknown",fit:("Sellbird company: "+r.name).slice(0,1000),
      need:("Unverified company description: "+r.description+(r.sourceUrl?" · Sellbird source: "+r.sourceUrl:"")).slice(0,1000),
      permission:"Owner-bound local Sellbird research snapshot; contact authority unknown"}))};
}
export async function readSellbirdCompanies(binding:Pick<Binding,"executable"|"home">,signal:AbortSignal):Promise<unknown[]>{
  const client=new Client({name:"Mako",version:"1.0.0"});
  // Sellbird's documented MCP server speaks stdio. No shell or user-supplied arguments.
  const transport=new StdioClientTransport({command:binding.executable,args:["mcp"],
    env:{...getDefaultEnvironment(),SELLBIRD_HOME:binding.home},stderr:"ignore"});
  try{
    await client.connect(transport,{timeout:15000,signal});
    const tools=await client.listTools(undefined,{timeout:15000,signal});
    const tool=tools.tools.find(t=>t.name==="companies_list");
    if(!tool || (tool.inputSchema.required?.length??0)>0 ||
      Object.keys(tool.inputSchema.properties??{}).length)throw Error("Unexpected Sellbird tool schema.");
    const result=await client.callTool({name:"companies_list",arguments:{}},undefined,{timeout:15000,signal});
    if(result.isError || !Array.isArray(result.content))throw Error("Sellbird read failed.");
    return decodeCompanies(result.content);
  }finally{await client.close();}
}
export function decodeCompanies(content:unknown[]):unknown[]{
  const texts=content.filter(record).filter(c=>c.type==="text" && typeof c.text==="string");
  if(!texts.length && !content.length)return [];
  if(!texts.length || texts.reduce((n,c)=>n+String(c.text).length,0)>20_000_000)throw Error("Invalid Sellbird result.");
  const items:unknown[]=[];
  for(const block of texts){
    const data:unknown=JSON.parse(String(block.text));
    if(Array.isArray(data))items.push(...data);
    else if(record(data) && Array.isArray(data.result))items.push(...data.result);
    else if(record(data) && typeof data.id==="string")items.push(data);
    else throw Error("Invalid Sellbird company list.");
  }
  return items;
}
// Reuse one bounded snapshot during pagination. Scope changes invalidate it.
const snapshots=new Map<string,{at:number;rows:unknown[]}>();
async function snapshot(b:Binding,signal:AbortSignal){
  if(!validHome(b))throw Error("Sellbird home changed.");
  const key=scope(b).key, cached=snapshots.get(key);
  if(cached && Date.now()-cached.at<60000)return cached.rows;
  const rows=await readSellbirdCompanies(b,signal);
  if(!validHome(b))throw Error("Sellbird home changed.");
  if(snapshots.size>=8)snapshots.delete(snapshots.keys().next().value!);
  snapshots.set(key,{at:Date.now(),rows});
  return rows;
}
export const sellbirdSource:DiscoverySource={
  id:"sellbird-companies",kind:"signals",
  candidates:()=>bindings().map(b=>b.businessId),
  inventory(id){
    if(!finderAssignment(id))return;
    const b=binding(id);
    return b?scope(b):undefined;
  },
  async read(request:SourceRequest){
    request.signal.throwIfAborted();
    const b=binding(request.businessId);
    if(!b || scope(b).key!==request.scope.key || !finderAssignment(request.businessId))
      throw Error("Sellbird binding changed.");
    const result=await snapshot(b,request.signal);
    const current=binding(request.businessId);
    if(!current || scope(current).key!==request.scope.key)throw Error("Sellbird binding changed.");
    return sellbirdPage(result,b,request.cursor);
  }
};
