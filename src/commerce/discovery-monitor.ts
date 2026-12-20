import type Database from "better-sqlite3";
import {commercialEnabled,operationStore} from "./commercial-mandate.js";
import {finderAssignmentsBatch} from "./customer-finder.js";
import {inboundSource} from "./discovery-inbound.js";
import {analyticsReadiness} from "./authorized-analytics-scheduler.js";

const interval=300000,day=86400000;
const has=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);

// Operational telemetry records the cohort at sample time. The proof checker
// independently re-reads the canonical ledger to reflect later identity review.
export function sampleDiscovery(db:Database.Database,active:readonly string[],now:number){
  const end=Math.floor(now/interval)*interval,start=end-interval;
  const ids=[...new Set(active)];
  if(!ids.length||!has(db,"acquisition_first")||!has(db,"portfolio_buyers"))return 0;
  return db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS discovery_windows(
      windowEnd INTEGER NOT NULL,business TEXT NOT NULL,n INTEGER NOT NULL,
      PRIMARY KEY(windowEnd,business)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS discovery_series ON discovery_windows(business,windowEnd);`);
    if(db.prepare("SELECT 1 FROM discovery_windows WHERE windowEnd=?").get(end))return 0;
    const result=db.prepare(`WITH cohort AS (SELECT value business FROM json_each(@ids)),
      counts AS (SELECT f.business,count(*) n FROM acquisition_first f
        JOIN portfolio_buyers b ON b.id=f.buyer AND b.review=0
        WHERE f.at>=@start AND f.at<@end GROUP BY f.business)
      INSERT INTO discovery_windows SELECT @end,c.business,coalesce(n,0)
      FROM cohort c LEFT JOIN counts USING(business)`).run({start,end,ids:JSON.stringify(ids)});
    db.prepare("DELETE FROM discovery_windows WHERE windowEnd<=?").run(end-8*day);
    return result.changes;
  }).immediate();
}
export function monitorDiscovery(now=Date.now()){
  if(!commercialEnabled())return;
  const ids=operationStore(false,db=>has(db,"customer_finders")?
    db.prepare("SELECT businessId FROM customer_finders").pluck().all() as string[]:[]);
  if(!ids.length)return;
  const assignments=finderAssignmentsBatch(ids);
  if(assignments.size!==ids.length)throw Error("Incomplete Finder roster.");
  const active=ids.filter(id=>assignments.get(id)?.status==="active");
  if(active.length)operationStore(true,db=>sampleDiscovery(db,active,now));
}
export function discoverySeries(db:Database.Database,id:string,now:number){
  const end=Math.floor(now/interval)*interval;
  const rows=has(db,"discovery_windows")?db.prepare<[string,number,number],{windowEnd:number;n:number}>(
    "SELECT windowEnd,n FROM discovery_windows WHERE business=? AND windowEnd>? AND windowEnd<=? ORDER BY windowEnd"
  ).all(id,end-day,end):[];
  return {intervalMs:interval,through:end,missingWindows:day/interval-rows.length,
    sampledFirstRelevant:rows.reduce((n,r)=>n+r.n,0),target:100000,rows};
}
export function discoveryPerformance(id:string,now=Date.now()){
  return {observations:operationStore(false,db=>discoverySeries(db,id,now)),
    configuredAnalytics:analyticsReadiness(id,now),inboxScopeEnabled:!!inboundSource.inventory(id,now)};
}
