import {createHash} from "node:crypto";
import {constants,closeSync,existsSync,fstatSync,openSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {withFleetLock} from "../dispatch-lock.js";
import {commercialEnabled,operationStore} from "./commercial-mandate.js";
import {finderAssignment,finderAssignmentsBatch} from "./customer-finder.js";
import {importChannelEvidence} from "./channel-evidence.js";
import {searchConsoleResearch,ebayTrafficResearch} from "./authorized-analytics.js";

type Connection={
  id:string;businessId:string;enabled:boolean;kind:"search-console"|"ebay-traffic";
  permission:string;expiresAt:number;token:string;property?:string;listings?:{id:string;title:string}[];
};
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const day=86400000;
function scopeKey({token,expiresAt,...scope}:Connection){
  return hash(scope);
}
function connections():Connection[]{
  let fd:number;
  try{fd=openSync(join(fleetDirectory(),"analytics-connections.json"),constants.O_RDONLY|constants.O_NOFOLLOW);}
  catch{return [];}
  try{
    const st=fstatSync(fd);
    if(!st.isFile() || (st.mode&0o077)!==0 || st.size>32*1024*1024)return [];
    const data:unknown=JSON.parse(readFileSync(fd,"utf8"));
    if(!Array.isArray(data)||data.length>6000)return [];
    const ids=new Set<string>();
    return data.filter((x):x is Connection=>{
      if(!x || typeof x!=="object" || typeof x.id!=="string" || !/^[a-z0-9-]{1,100}$/.test(x.id) ||
        ids.has(x.id) || typeof x.businessId!=="string" || x.businessId.length>100 ||
        typeof x.enabled!=="boolean" || !["search-console","ebay-traffic"].includes(x.kind) ||
        typeof x.permission!=="string" || !x.permission.trim() || x.permission.length>300 ||
        !Number.isSafeInteger(x.expiresAt) || typeof x.token!=="string" || !/^[\x21-\x7e]{1,4096}$/.test(x.token))return false;
      ids.add(x.id);return true;
    });
  }catch{return [];}finally{closeSync(fd);}
}
function state(){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return new Map<string,{id:string;fingerprint:string;nextAt:number}>();
  return operationStore(false,db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE name='analytics_refresh'").get()
    ?new Map(db.prepare<[],{id:string;fingerprint:string;nextAt:number}>("SELECT * FROM analytics_refresh").all().map(r=>[r.id,r]))
    :new Map<string,{id:string;fingerprint:string;nextAt:number}>());
}
function save(id:string,fingerprint:string,nextAt:number){
  operationStore(true,db=>{
    db.exec("CREATE TABLE IF NOT EXISTS analytics_refresh(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,nextAt INTEGER NOT NULL)");
    db.prepare("INSERT OR REPLACE INTO analytics_refresh VALUES(?,?,?)").run(id,fingerprint,nextAt);
  });
}
export async function refreshAuthorizedAnalytics(signal:AbortSignal,now=Date.now()){
  if(signal.aborted || !commercialEnabled())return;
  const initial=connections().filter(c=>c.enabled && c.expiresAt>now);
  if(!initial.length)return;
  await withFleetLock(fleetDirectory(),"authorized-analytics",async()=>{
    const previous=state();
    const due=initial.filter(c=>{
      const row=previous.get(c.id);
      return !row || row.fingerprint!==scopeKey(c) || row.nextAt<=now;
    }).sort((a,b)=>(previous.get(a.id)?.nextAt??0)-(previous.get(b.id)?.nextAt??0));
    if(!due.length)return;
    const active=finderAssignmentsBatch([...new Set(due.map(c=>c.businessId))]);
    const queue=due.values();
    let attempted=0;
    async function consume(){
      for(const c of queue){
        if(signal.aborted || attempted>=24 || !commercialEnabled())break;
        const fingerprint=hash(c);
        const current=()=>connections().some(x=>x.id===c.id && x.enabled && x.expiresAt>Date.now() && hash(x)===fingerprint);
        const assigned=active.get(c.businessId);
        const stillAssigned=()=>{
          const live=finderAssignment(c.businessId);
          return live?.status==="active" && assigned!==undefined && live.id===assigned.id && live.managerId===assigned.managerId;
        };
        if(assigned?.status!=="active" || !current() || !stillAssigned())continue;
        attempted++;
        const end=new Date(now-3*day).toISOString().slice(0,10),start=new Date(now-9*day).toISOString().slice(0,10);
        const fetchScoped:typeof fetch=(url,options)=>fetch(url,{...options,
          signal:AbortSignal.any([signal,...(options?.signal?[options.signal]:[])])});
        try{
          const rows=c.kind==="search-console"
            ?await searchConsoleResearch({property:c.property??"",start,end,token:c.token},fetchScoped,now)
            :await ebayTrafficResearch({listings:c.listings??[],start,end,token:c.token},fetchScoped,now);
          if(signal.aborted || !commercialEnabled() || !current() || !stillAssigned())continue;
          if(rows.length)importChannelEvidence({businessId:c.businessId,permission:c.permission,
            channel:c.kind==="search-console"?"search":"ecommerce",confirmed:true,records:rows});
          save(c.id,scopeKey(c),now+day);
        }catch{
          // Provider errors may contain credentials. Persist only the retry time.
          save(c.id,scopeKey(c),now+3600000);
        }
      }
    }
    await Promise.all([consume(),consume(),consume()]);
  });
}
