import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-mandate.js";

const has=(db:import("better-sqlite3").Database,name:string)=>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);

// A channel experiment uses an alternative already permitted by the source
// registry. If that source is unavailable the normal schedule continues.
export function preferredDiscoverySources(now:number,available:Map<string,string[]>){
  const result=new Map<string,string>();
  if(!available.size || !existsSync(join(fleetDirectory(),"commercial-operation.db")))return result;
  return operationStore(true,db=>{
    if(!has(db,"commercial_experiments") || !has(db,"commercial_channel_trials"))return result;
    const day=new Date(now).toISOString().slice(0,10);
    return db.transaction(()=>{
      const stopped=db.prepare<[string,string]>(
        "SELECT 1 FROM commercial_experiment_stops WHERE businessId=? AND day=?");
      const rows=db.prepare<[string],{businessId:string;body:string}>(
        "SELECT businessId,body FROM commercial_experiments WHERE day=?").all(day);
      const get=db.prepare<[string,string],{sourceId:string}>(
        "SELECT sourceId FROM commercial_channel_trials WHERE businessId=? AND day=?");
      const insert=db.prepare("INSERT INTO commercial_channel_trials VALUES(?,?,?,?)");
      for(const row of rows){
        const sources=available.get(row.businessId);
        if(!sources || stopped.get(row.businessId,day))continue;
        const e=JSON.parse(row.body) as {variable:string;source:string|null};
        if(e.variable!=="channel" || !e.source)continue;
        const existing=get.get(row.businessId,day);
        if(existing){
          if(sources.includes(existing.sourceId))result.set(row.businessId,existing.sourceId);
          continue;
        }
        const alternate=sources.find(s=>s!==e.source);
        if(!alternate)continue;
        insert.run(row.businessId,day,alternate,now);
        result.set(row.businessId,alternate);
      }
      return result;
    }).immediate();
  });
}
export function preferredDiscoverySource(businessId:string,now:number,available:string[]){
  return preferredDiscoverySources(now,new Map([[businessId,available]])).get(businessId)??null;
}
