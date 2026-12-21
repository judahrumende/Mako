import Database from "better-sqlite3";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {fleetDirectory} from "../fleet-paths.js";
import {approvedServiceIds} from "./service-mandate.js";
import {matchService} from "./service-discovery.js";
import {fetchPublicNotices,type ProcurementSource,type PublicNotice} from "./open-procurement.js";
import type {DiscoverySource} from "./discovery-scheduler.js";

const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Binding={asic?:string;uk?:string[]};
// Explicit per-Business source scope. No public network reads by default.
let cached:{raw:string;bindings:Map<string,Binding>}|undefined;
function settings(){
  const raw=process.env.ARCHIPELAGO_OPEN_DISCOVERY??"{}";
  if(cached?.raw!==raw)cached={raw,bindings:parseSettings(raw)};
  return cached.bindings;
}
function parseSettings(raw:string):Map<string,Binding>{
  try{
    const value=JSON.parse(raw);
    if(!value || typeof value!=="object" || Array.isArray(value))return new Map();
    const out=new Map<string,Binding>();
    for(const [id,b] of Object.entries(value) as [string,Binding][]){
      if(!b || typeof b!=="object")continue;
      const asic=typeof b.asic==="string" && /^(?:\*|[a-zA-Z0-9 &.-]{3,80})$/.test(b.asic.trim())?b.asic.trim().toUpperCase():undefined;
      const uk=Array.isArray(b.uk)?b.uk.filter(x=>typeof x==="string" && /^[a-z0-9-]{1,80}$/.test(x)):undefined;
      if(asic || uk?.length)out.set(id,{asic,uk});
    }
    return out;
  }catch{return new Map();}
}
type Snapshot={revision:string;published:number;url:string;rows:number};
function register<T>(fn:(db:Database.Database,s:Snapshot)=>T){
  const db=new Database(join(fleetDirectory(),"asic-research.db"),{readonly:true,fileMustExist:true});
  try{
    const s=db.prepare<[],Snapshot>("SELECT * FROM snapshot").get();
    if(!s || !Number.isSafeInteger(s.published) || s.published>Date.now() || Date.now()-s.published>30*86400000)throw Error("ASIC data expired.");
    return fn(db,s);
  }finally{db.close();}
}
const asicScope=(id:string,filter:string,s:Snapshot)=>({
  key:digest([id,filter,s.revision,s.published]),permission:"ASIC register research, CC BY 3.0 AU",
  dailyPages:1000,dailyCostCents:0,pageCostCents:0,intervalMs:1000
});
export const asicSource:DiscoverySource={
  id:"asic-companies",kind:"directory",localBulk:true,
  candidates:()=>[...settings()].filter(([,b])=>b.asic).map(([id])=>id),
  inventoryBatch(ids){
    const bindings=settings();
    if(!ids.length)return new Map();
    return register((_,snapshot)=>new Map(ids.flatMap(id=>{
      const filter=bindings.get(id)?.asic;
      return filter?[[id,asicScope(id,filter,snapshot)] as const]:[];
    })));
  },
  inventory(id){
    const filter=settings().get(id)?.asic;
    if(!filter)return;
    try{return register((_,s)=>asicScope(id,filter,s));}catch{return;}
  },
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    const filter=settings().get(businessId)?.asic;
    if(!filter || (cursor!==null && !/^\d{1,7}$/.test(cursor)))throw Error("Invalid ASIC scope.");
    return register((db,s)=>{
      if(scope.key!==asicScope(businessId,filter,s).key)throw Error("ASIC scope changed.");
      const rows=db.prepare<[number,string,string],{seq:number;acn:string;name:string}>(
        "SELECT rowid seq,acn,name FROM companies WHERE rowid>? AND (?='*' OR instr(upper(name),?)>0) ORDER BY rowid LIMIT 501")
        .all(Number(cursor??0),filter,filter);
      const page=rows.slice(0,500);
      return {nextCursor:page.length?String(page[page.length-1].seq):cursor,exhausted:rows.length<=500,costCents:0,
        prospects:page.map(r=>({identity:"au-acn:"+r.acn,source:s.url+"#acn="+r.acn,observedAt:s.published,
          sourceKind:"directory" as const,fitEvidence:"unverified" as const,contact:"unknown" as const,
          fit:r.name,need:"Registry entry only. No buying need established.",permission:scope.permission}))};
    });
  }
};

const cache=new Map<ProcurementSource,{until:number;result:Promise<PublicNotice[]>}>();
function notices(source:ProcurementSource){
  const saved=cache.get(source);
  if(saved && saved.until>Date.now())return saved.result;
  const entry={until:Date.now()+3600000,result:fetchPublicNotices(source,AbortSignal.timeout(16000))};
  cache.set(source,entry);
  entry.result.catch(()=>{entry.until=Date.now()+60000;});
  return entry.result;
}
export function procurementSource(source:ProcurementSource):DiscoverySource{
  const offers=(id:string,approved?:string[])=>{
    const selected=settings().get(id)?.uk;
    return selected?.length?(approved??approvedServiceIds()).filter(x=>selected.includes(x)):[];
  };
  const scopeFor=(id:string,approved?:string[])=>{
    const ids=offers(id,approved);
    if(!ids.length)return;
    return {key:digest([id,source,ids]),permission:"UK procurement title research only, OGL v3",
      dailyPages:3,dailyCostCents:0,pageCostCents:0,intervalMs:3600000};
  };
  const inventory=(id:string)=>scopeFor(id);
  return {id:"uk-"+source,kind:"tenders",inventory,
    inventoryBatch(ids){
      if(!ids.length)return new Map();
      const approved=approvedServiceIds();
      return new Map(ids.flatMap(id=>{
        const scope=scopeFor(id,approved);
        return scope?[[id,scope] as const]:[];
      }));
    },
    candidates:()=>[...settings()].filter(([,b])=>b.uk?.length).map(([id])=>id),
    async read({businessId,scope,signal}){
      signal.throwIfAborted();
      if(inventory(businessId)?.key!==scope.key)throw Error("UK scope changed.");
      const rows=await notices(source);
      signal.throwIfAborted();
      const ids=offers(businessId);
      return {nextCursor:null,costCents:0,prospects:rows.slice(0,500).flatMap(n=>{
        const offerId=matchService(n.title,ids);
        if(!offerId || n.deadline<=Date.now())return [];
        return [{identity:"uk-procurement:"+digest([n.buyerId,n.buyer.toLowerCase()]),source:n.url,
          observedAt:n.observedAt,deadline:n.deadline,sourceKind:"signal" as const,
          fitEvidence:"unverified" as const,offerId,fit:n.buyer,need:n.title,
          contact:"unknown" as const,permission:scope.permission}];
      })};
    }};
}
