import {currentFinderGrant,issueFinderGrant,finderContributions,finderGrantSchema} from "./finder-grants.js";
import {preferredDiscoverySources} from "./discovery-selection.js";
import {sourceInventory, sourceInventoryBatch} from "./discovery-scope.js";
export {readDiscoveryAccess} from "./discovery-access.js";
import { randomUUID } from "node:crypto";
import { finderAssignment, finderAssignmentsBatch, handoffProspects, type ProspectHandoff } from "./customer-finder.js";
import { commercialEnabled, operationStore } from "./commercial-mandate.js";
import { discoverySources } from "./discovery-sources.js";
import type Database from "better-sqlite3";

export type DiscoveryKind = "requests"|"directory"|"tenders"|"marketplace"|"referrals"|"inbound"|"signals";
export type SourceScope = {
  key:string; permission:string; dailyPages:number; dailyCostCents:number;
  pageCostCents:number; intervalMs:number; fleetDailyPages?:number; fleetDailyCostCents?:number;
};
// Append-only local sources can finish the day while retaining a high-water mark.
export type SourcePage = {exhausted?:boolean; nextCursor:string|null; prospects:ProspectHandoff[]; costCents:number};
export type SourceRequest = {
  businessId:string; scope:SourceScope; cursor:string|null; requestId:string; signal:AbortSignal;
  finder?:{finderId:string;agentId:string;grantId:string};
};
export type DiscoverySource = {
  id:string; kind:DiscoveryKind;
  candidates?:()=>readonly string[];
  // Read models may also need previously configured sources whose authority
  // has been withdrawn. This never participates in scheduler eligibility.
  configuredCandidates?:()=>readonly string[];
  // Positive evidence of withdrawn authority, for read models only. An absent
  // scope or an adapter error cannot establish withdrawal.
  withdrawnCandidates?:(businessIds:readonly string[],now:number)=>ReadonlySet<string>;
  replacesLegacySearch?:boolean;
  // Only already-local, zero-cost pages may be drained without the provider interval.
  localBulk?:boolean;
  retainCursor?:(oldKey:string,newKey:string)=>boolean;
  inventory:(businessId:string,now:number)=>SourceScope|undefined;
  inventoryBatch?:(businessIds:readonly string[],now:number)=>Map<string,SourceScope>;
  // Remaining source rows, where the adapter can measure them without a paid read.
  remaining?:(businessId:string,cursor:string|null,now:number)=>number|null;
  read:(request:SourceRequest)=>Promise<SourcePage>;
  // `undefined` is conclusive evidence that the original request was not dispatched; inconclusive lookup must throw so its reservation stays held.
  reconcile?:(request:SourceRequest)=>Promise<SourcePage|undefined>;
};
type Job = {
  businessId:string; sourceId:string; scopeKey:string; cursor:string|null; nextRun:number;
  state:string; reason:string|null; requestId:string|null; leaseUntil:number|null;
  page:string|null; failures:number; finderId:string|null;
};
type Attempt = {id:string; day:string; reserved:number; cost:number|null; state:string; scope:string};
type Store = Database.Database;
const dayMs=86400000;
const maxConcurrent=4;
const leaseMs=60000;
const day=(now:number)=>new Date(now).toISOString().slice(0,10);
const nextDay=(now:number)=>(Math.floor(now/dayMs)+1)*dayMs;
const text=(s:unknown,max:number):s is string=>typeof s==="string" && s.length>0 && s.length<=max && !/[\x00-\x1f]/.test(s);
const integer=(n:unknown,min:number,max:number):n is number=>Number.isSafeInteger(n) && Number(n)>=min && Number(n)<=max;

function schema(db:Store){
  db.exec(`CREATE TABLE IF NOT EXISTS discovery_jobs(
    businessId TEXT NOT NULL, sourceId TEXT NOT NULL, scopeKey TEXT NOT NULL,
    cursor TEXT, nextRun INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT,
    requestId TEXT, leaseUntil INTEGER, page TEXT, failures INTEGER NOT NULL DEFAULT 0,
    finderId TEXT, lastClaim INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(businessId,sourceId));
    CREATE TABLE IF NOT EXISTS discovery_attempts(
      id TEXT PRIMARY KEY,businessId TEXT NOT NULL,sourceId TEXT NOT NULL,scopeKey TEXT NOT NULL,
      day TEXT NOT NULL,reserved INTEGER NOT NULL,cost INTEGER,state TEXT NOT NULL,createdAt INTEGER NOT NULL,
      scope TEXT NOT NULL,cursor TEXT,resultCursor TEXT,observations INTEGER);
    CREATE INDEX IF NOT EXISTS discovery_active_leases ON discovery_jobs(leaseUntil) WHERE state IN ('running','review');
    CREATE INDEX IF NOT EXISTS discovery_usage ON discovery_attempts(businessId,sourceId,day);`);
}
function validPage(page:SourcePage,scope:SourceScope){
  return !!page && (page.exhausted===undefined || typeof page.exhausted==="boolean") && (page.nextCursor===null || text(page.nextCursor,2000)) &&
    integer(page.costCents,0,scope.pageCostCents) && Array.isArray(page.prospects) &&
    page.prospects.length<=500 && page.prospects.every(p=>p && text(p.identity,160) &&
      text(p.source,500) && text(p.fit,1000) && text(p.need,1000) &&
      integer(p.observedAt,1,Date.now()) && ["unknown","allowed","denied"].includes(p.contact));
}
function sameScope(current:SourceScope|undefined,expected:SourceScope){
  return !!current && current.key===expected.key && current.permission===expected.permission &&
    current.dailyPages===expected.dailyPages && current.dailyCostCents===expected.dailyCostCents &&
    current.pageCostCents===expected.pageCostCents && current.intervalMs===expected.intervalMs &&
    current.fleetDailyPages===expected.fleetDailyPages && current.fleetDailyCostCents===expected.fleetDailyCostCents;
}
function scopeFromReceipt(raw:string|undefined):SourceScope|undefined{
  if(!raw)return;
  try{
    const value=JSON.parse(raw) as SourceScope;
    return value && typeof value==="object"?value:undefined;
  }catch{return;}
}
function usage(db:Store,businessId:string,sourceId:string,now:number){
  return db.prepare<[string,string,string],{pages:number;cost:number}>(`
    SELECT count(*) pages,coalesce(sum(coalesce(cost,reserved)),0) cost FROM discovery_attempts
    WHERE businessId=? AND sourceId=? AND day=? AND state!='not-dispatched'`).get(businessId,sourceId,day(now))!;
}
function getJob(db:Store,b:string,s:string){
  return db.prepare<[string,string],Job>("SELECT * FROM discovery_jobs WHERE businessId=? AND sourceId=?").get(b,s);
}
function candidates(){
  return operationStore(true,db=>{
    schema(db);
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get()) return [];
    return db.prepare<[],{businessId:string}>("SELECT businessId FROM customer_finders ORDER BY businessId").all();
  });
}
const inventory=sourceInventory;
async function withDeadline<T>(read:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  const controller=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const timeout=new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>{controller.abort();reject(Error("Source timeout."));},20000);
  });
  try{return await Promise.race([read(controller.signal),timeout]);}
  finally{if(timer)clearTimeout(timer);}
}
function recordFailure(b:string,s:string,id:string,now:number,paid:boolean){
  operationStore(true,db=>{
    schema(db);
    db.transaction(()=>{
      const job=getJob(db,b,s);
      if(!job || job.requestId!==id || job.state!=="running")return;
      const failures=job.failures+1;
      db.prepare(`UPDATE discovery_jobs SET state=?,reason=?,nextRun=?,leaseUntil=NULL,failures=?
        WHERE businessId=? AND sourceId=? AND requestId=?`).run(
          paid?"review":"ready",paid?"Paid request outcome needs reconciliation.":"Source unavailable. Retrying with backoff.",
          now+Math.min(300000,1000*2**Math.min(failures,8)),failures,b,s,id);
      if(!paid)db.prepare("UPDATE discovery_jobs SET requestId=NULL WHERE businessId=? AND sourceId=?").run(b,s);
      db.prepare("UPDATE discovery_attempts SET state=? WHERE id=?").run(paid?"uncertain":"failed",id);
    }).immediate();
  });
}
function storePage(b:string,s:string,id:string,scope:SourceScope,page:SourcePage){
  if(!validPage(page,scope))throw Error("Invalid source response.");
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const job=getJob(db,b,s);
      if(!job || job.requestId!==id || !["running","review"].includes(job.state)) return false;
      db.prepare("UPDATE discovery_attempts SET cost=?,state='received',resultCursor=?,observations=? WHERE id=?")
        .run(page.costCents,page.nextCursor,page.prospects.length,id);
      db.prepare(`UPDATE discovery_jobs SET state='received',page=?,reason=NULL,leaseUntil=NULL
        WHERE businessId=? AND sourceId=?`).run(JSON.stringify(page),b,s);
      return true;
    }).immediate();
  });
}
// The page is saved before handoff. Repeating the handoff after a crash uses
// the same evidence identities and observation times.
function deliver(b:string,source:DiscoverySource,scope:SourceScope,now:number,expectedGrant?:string){
  const s=source.id;
  if(!sameScope(inventory(source,b,Date.now()),scope))return;
  const finder=finderAssignment(b);
  if(!finder || finder.status!=="active" || !commercialEnabled())return;
  const {job,storedScope}=operationStore(false,db=>{
    const current=getJob(db,b,s);
    const stored=current?.requestId?db.prepare<[string],{scope:string}>(
      "SELECT scope FROM discovery_attempts WHERE id=?").get(current.requestId)?.scope:undefined;
    return {job:current,storedScope:scopeFromReceipt(stored)};
  });
  if(!job || job.state!=="received" || !job.page || job.scopeKey!==scope.key || !sameScope(storedScope,scope))return;
  const page=JSON.parse(job.page) as SourcePage;
  // A page returned under an obsolete grant is retained for reconciliation.
  // Only a later scheduling pass may authorize its admission under current scope.
  const grantId=operationStore(true,db=>db.transaction(()=>{
    const current=getJob(db,b,s);
    if(!current || current.requestId!==job.requestId || current.state!=="received" || !current.requestId)return;
    finderGrantSchema(db);
    if(expectedGrant)return currentFinderGrant(db,expectedGrant,b,finder.id)?.id;
    const existing=db.prepare<[string],{id:string}>(`
      SELECT id FROM finder_peer_grants WHERE requestId=? AND active=1`).get(current.requestId);
    if(existing && currentFinderGrant(db,existing.id,b,finder.id))return existing.id;
    const row=db.prepare<[string],{id:string;paused:number}>(
      "SELECT id,paused FROM customer_finders WHERE businessId=?").get(b);
    if(!row || row.paused || row.id!==finder.id)return;
    db.prepare("UPDATE discovery_jobs SET finderId=? WHERE businessId=? AND sourceId=?").run(finder.id,b,s);
    return issueFinderGrant(db,{businessId:b,finderId:finder.id,sourceId:s,scopeKey:scope.key,
      cursor:current.cursor,requestId:current.requestId,at:now}).id;
  }).immediate());
  if(!grantId)return;
  handoffProspects(b,finder.id,page.prospects,{sourceId:source.id,grantId});
  operationStore(true,db=>{
    schema(db);
    db.transaction(()=>{
      const current=getJob(db,b,s);
      if(!current || current.requestId!==job.requestId || current.state!=="received")return;
      db.prepare(`UPDATE discovery_jobs SET cursor=?,nextRun=?,state='ready',reason=NULL,requestId=NULL,
        page=NULL,failures=0,leaseUntil=NULL WHERE businessId=? AND sourceId=?`).run(
          page.nextCursor,page.nextCursor===null || page.exhausted?nextDay(now):source.localBulk && scope.pageCostCents===0 && scope.dailyCostCents===0?now:now+scope.intervalMs,b,s);
      db.prepare("UPDATE discovery_attempts SET state='complete' WHERE id=?").run(job.requestId);
    }).immediate();
  });
}
async function runOne(b:string,source:DiscoverySource,scope:SourceScope,now:number){
  // Inventory is only a scheduling snapshot. Another source in an earlier
  // wave may have withdrawn this Business/source before this turn starts.
  if(!sameScope(inventory(source,b,Date.now()),scope))return;
  const finder=finderAssignment(b);
  if(!finder || finder.status!=="active" || !commercialEnabled())return;
  const s=source.id;
  let job=operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      db.prepare(`INSERT OR IGNORE INTO discovery_jobs
        (businessId,sourceId,scopeKey,nextRun,state) VALUES(?,?,?,?,'ready')`).run(b,s,scope.key,now);
      let j=getJob(db,b,s)!;
      let scopeChanged=j.scopeKey!==scope.key;
      if(j.requestId){
        const currentAttempt=db.prepare<[string],Attempt>("SELECT * FROM discovery_attempts WHERE id=?").get(j.requestId);
        if(currentAttempt && !sameScope(scopeFromReceipt(currentAttempt.scope),scope))scopeChanged=true;
      }
      // A superseded local/free read can be abandoned safely. Its request ID
      // is invalidated before the new scope is claimed, so a late result cannot
      // be stored. Paid or uncertain effects retain their original checkpoint.
      if(scopeChanged && j.requestId && ["running","received"].includes(j.state)){
        const attempt=db.prepare<[string],Attempt>("SELECT * FROM discovery_attempts WHERE id=?").get(j.requestId);
        if(attempt && attempt.reserved===0){
          db.prepare("UPDATE discovery_attempts SET state='superseded' WHERE id=?").run(j.requestId);
          db.prepare(`UPDATE discovery_jobs SET state='ready',requestId=NULL,leaseUntil=NULL,
            page=NULL,reason='Source permission changed.',nextRun=? WHERE businessId=? AND sourceId=?`)
            .run(now,b,s);
          j=getJob(db,b,s)!;
        }
      }
      // A changed authorization cannot discard an outstanding effect.
      if(scopeChanged && j.state==="ready" && !j.requestId){
        db.prepare(`UPDATE discovery_jobs SET scopeKey=?,cursor=?,nextRun=?,reason=NULL,failures=0
          WHERE businessId=? AND sourceId=?`).run(scope.key,source.retainCursor?.(j.scopeKey,scope.key)?j.cursor:null,now,b,s);
        j=getJob(db,b,s)!;
      }
      if(j.state==="running" && (j.leaseUntil??0)<=now){
        const a=db.prepare<[string],Attempt>("SELECT * FROM discovery_attempts WHERE id=?").get(j.requestId!);
        const paid=!!a?.reserved;
        db.prepare("UPDATE discovery_jobs SET state=?,reason=?,leaseUntil=NULL WHERE businessId=? AND sourceId=?")
          .run(paid?"review":"ready",paid?"Paid request outcome needs reconciliation.":"Interrupted source read.",b,s);
        if(!paid)db.prepare("UPDATE discovery_jobs SET requestId=NULL WHERE businessId=? AND sourceId=?").run(b,s);
        db.prepare("UPDATE discovery_attempts SET state=? WHERE id=?").run(paid?"uncertain":"failed",j.requestId);
        j=getJob(db,b,s)!;
      }
      return j;
    }).immediate();
  });
  if(job.scopeKey!==scope.key)return;
  // A paid or uncertain request remains bound to the complete scope that was
  // persisted at dispatch. Do not reconcile or admit it under a same-key
  // scope whose permission or limits have changed.
  if(job.requestId){
    const savedScope=operationStore(false,db=>scopeFromReceipt(
      db.prepare<[string],{scope:string}>("SELECT scope FROM discovery_attempts WHERE id=?").get(job.requestId!)?.scope));
    if(!sameScope(savedScope,scope))return;
  }
  if(job.state==="received"){deliver(b,source,scope,now);return;}
  if(job.state==="review"){
    if(!source.reconcile || !job.requestId || job.nextRun>now)return;
    const id=job.requestId;
    const acquired=operationStore(true,db=>db.transaction(()=>{
      const current=getJob(db,b,s);
      if(!current || current.state!=="review" || current.requestId!==id || (current.leaseUntil??0)>now)return false;
      const active=db.prepare<[number],{n:number}>(
        "SELECT count(*) n FROM discovery_jobs WHERE state IN ('running','review') AND leaseUntil>?").get(now)!.n;
      if(active>=maxConcurrent)return false;
      db.prepare("UPDATE discovery_jobs SET leaseUntil=? WHERE businessId=? AND sourceId=?").run(now+leaseMs,b,s);
      return true;
    }).immediate());
    if(!acquired)return;
    try{
      const page=await withDeadline(signal=>source.reconcile!({businessId:b,scope,cursor:job.cursor,requestId:id,signal}));
      if(page!==undefined){if(storePage(b,s,id,scope,page))deliver(b,source,scope,now);}
      else operationStore(true,db=>{
        schema(db);
        db.transaction(()=>{
          const current=getJob(db,b,s);
          if(!current || current.state!=="review" || current.requestId!==id)return;
          db.prepare("UPDATE discovery_attempts SET state='not-dispatched',cost=0 WHERE id=?").run(id);
          db.prepare(`UPDATE discovery_jobs SET state='ready',requestId=NULL,reason=NULL,leaseUntil=NULL,nextRun=?
            WHERE businessId=? AND sourceId=? AND requestId=? AND state='review'`).run(now,b,s,id);
        }).immediate();
      });
    }catch{
      operationStore(true,db=>db.prepare(`UPDATE discovery_jobs SET leaseUntil=NULL,nextRun=?,reason=?
        WHERE businessId=? AND sourceId=? AND requestId=? AND state='review'`)
        .run(now+30000,"Paid request outcome needs reconciliation.",b,s,id));
    }
    return;
  }
  const claim=operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const j=getJob(db,b,s)!;
      if(j.state!=="ready" || j.nextRun>now || j.scopeKey!==scope.key)return;
      const active=db.prepare<[number],{n:number}>("SELECT count(*) n FROM discovery_jobs WHERE state IN ('running','review') AND leaseUntil>?").get(now)!.n;
      if(active>=maxConcurrent)return;
      const u=usage(db,b,s,now);
      // Failed and uncertain attempts consume allowance conservatively.
      const fleet=scope.fleetDailyPages===undefined && scope.fleetDailyCostCents===undefined?{pages:0,cost:0}:db.prepare<[string,string],{pages:number;cost:number}>(`
        SELECT count(*) pages,coalesce(sum(coalesce(cost,reserved)),0) cost FROM discovery_attempts
        WHERE sourceId=? AND day=? AND state!='not-dispatched'`).get(s,day(now))!;
      if(u.pages>=scope.dailyPages || u.cost+scope.pageCostCents>scope.dailyCostCents ||
        (scope.fleetDailyPages!==undefined && fleet.pages>=scope.fleetDailyPages) ||
        (scope.fleetDailyCostCents!==undefined && fleet.cost+scope.pageCostCents>scope.fleetDailyCostCents)){
        db.prepare("UPDATE discovery_jobs SET reason=?,nextRun=? WHERE businessId=? AND sourceId=?")
          .run("Daily source or fleet allowance exhausted.",nextDay(now),b,s);
        return;
      }
      const currentFinder=db.prepare<[string],{id:string;paused:number}>(
        "SELECT id,paused FROM customer_finders WHERE businessId=?").get(b);
      if(!currentFinder || currentFinder.id!==finder.id || currentFinder.paused)return;
      const id=randomUUID();
      const grant=issueFinderGrant(db,{businessId:b,finderId:finder.id,sourceId:s,scopeKey:scope.key,
        cursor:j.cursor,requestId:id,at:now});
      db.prepare(`INSERT INTO discovery_attempts
        (id,businessId,sourceId,scopeKey,day,reserved,state,createdAt,scope,cursor)
        VALUES(?,?,?,?,?,?,'running',?,?,?)`)
        .run(id,b,s,scope.key,day(now),scope.pageCostCents,now,JSON.stringify(scope),j.cursor);
      db.prepare(`UPDATE discovery_jobs SET state='running',reason=NULL,requestId=?,leaseUntil=?,finderId=?,lastClaim=?
        WHERE businessId=? AND sourceId=?`).run(id,now+leaseMs,finder.id,now,b,s);
      return {id,cursor:j.cursor,grantId:grant.id,agentId:grant.agentId};
    }).immediate();
  });
  if(!claim)return;
  // Recheck after reserving the local claim and before making the source call.
  // If scope changed during that interval, release the reservation as an
  // undispatched attempt so it consumes no source allowance.
  const currentScope=sameScope(inventory(source,b,Date.now()),scope);
  const currentFinder=finderAssignment(b);
  const activeClaim=operationStore(false,db=>{
    const row=db.prepare<[string],{id:string;paused:number}>(
      "SELECT id,paused FROM customer_finders WHERE businessId=?").get(b);
    const grant=currentFinderGrant(db,claim.grantId,b,finder.id,"running");
    return !!row && row.id===finder.id && !row.paused && !!grant && grant.sourceId===s && grant.scopeKey===scope.key;
  });
  if(!currentScope || !commercialEnabled() ||
    currentFinder?.status!=="active" || currentFinder.id!==finder.id || !activeClaim){
    operationStore(true,db=>{
      schema(db);
      db.transaction(()=>{
        const current=getJob(db,b,s);
        if(!current || current.requestId!==claim.id || current.state!=="running")return;
        db.prepare("UPDATE discovery_attempts SET state='not-dispatched',cost=0 WHERE id=?").run(claim.id);
        db.prepare(`UPDATE discovery_jobs SET state='ready',reason='Source permission changed.',
          requestId=NULL,leaseUntil=NULL WHERE businessId=? AND sourceId=? AND requestId=? AND state='running'`)
          .run(b,s,claim.id);
        if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='finder_peer_grants'").get())
          db.prepare("UPDATE finder_peer_grants SET active=0 WHERE requestId=?").run(claim.id);
      }).immediate();
    });
    return;
  }
  try{
    const page=await withDeadline(signal=>source.read({businessId:b,scope,cursor:claim.cursor,requestId:claim.id,signal,
      finder:{finderId:finder.id,agentId:claim.agentId,grantId:claim.grantId}}));
    if(storePage(b,s,claim.id,scope,page))deliver(b,source,scope,now,claim.grantId);
  }catch{recordFailure(b,s,claim.id,now,scope.pageCostCents>0);}
}

// Source pages with an explicit localBulk contract can drain immediately. All
// other sources keep the normal four-job cadence and their saved intervals.
export async function runDiscoverySchedules(now=Date.now(),sources:readonly DiscoverySource[]=discoverySources(),
  mode:"all"|"bulk"|"standard"="all"){
  const started=performance.now();
  if(!integer(now,1,8640000000000000) || !sources.length || !commercialEnabled())return;
  if(new Set(sources.map(s=>s.id)).size!==sources.length || sources.some(s=>!text(s.id,100)))throw Error("Invalid source registry.");
  const businesses=new Set(candidates().map(b=>b.businessId));
  const list=sources.flatMap(source=>{
    const ids=[...new Set(source.candidates?.()??[...businesses])].filter(id=>businesses.has(id));
    return [...sourceInventoryBatch(source,ids,now)].flatMap(([businessId,scope])=>{
      const bulk=!!source.localBulk && scope.pageCostCents===0 && scope.dailyCostCents===0;
      return [{businessId,source,scope,bulk}];
    });
  });
  const available=new Map<string,string[]>();
  for(const item of list){
    const ids=available.get(item.businessId)??[];
    ids.push(item.source.id);
    available.set(item.businessId,ids);
  }
  const preferences=preferredDiscoverySources(now,available);
  const last=operationStore(false,db=>new Map(db.prepare<[],Job & {lastClaim:number}>(
    "SELECT businessId,sourceId,scopeKey,cursor,nextRun,state,requestId,leaseUntil,lastClaim FROM discovery_jobs").all().map(r=>[JSON.stringify([r.businessId,r.sourceId]),r])));
  const key=(b:string,s:string)=>JSON.stringify([b,s]);
  const queue=list.filter(x=>(mode!=="bulk" || x.bulk) && (mode!=="standard" || !x.bulk))
    .filter(x=>!preferences.has(x.businessId) || preferences.get(x.businessId)===x.source.id)
    .filter(x=>{
      const j=last.get(key(x.businessId,x.source.id));
      return !j || j.scopeKey!==x.scope.key || j.state!=="ready" || j.nextRun<=now;
    }).sort((a,b)=>(last.get(key(a.businessId,a.source.id))?.lastClaim??0)-
      (last.get(key(b.businessId,b.source.id))?.lastClaim??0) ||
      a.businessId.localeCompare(b.businessId)||a.source.id.localeCompare(b.source.id));
  // Skip blocked jobs before allocating a slot. Check the authority again in
  // runOne and handoff; the batch is only a scheduling hint.
  const active=finderAssignmentsBatch([...new Set(queue.map(x=>x.businessId))]);
  const due=queue.filter(x=>{
    if(active.get(x.businessId)?.status!=="active")return false;
    const j=last.get(key(x.businessId,x.source.id));
    const supersededFree=!!j && j.scopeKey!==x.scope.key && !!j.requestId &&
      ["running","received"].includes(j.state) && operationStore(false,db=>
        db.prepare<[string],Attempt>("SELECT * FROM discovery_attempts WHERE id=?").get(j.requestId!)?.reserved===0);
    return !j || supersededFree || !((j.scopeKey!==x.scope.key && j.state!=="ready") ||
      (j.state==="review" && (!x.source.reconcile || j.nextRun>now || (j.leaseUntil??0)>now)) ||
      (j.state==="running" && (j.leaseUntil??0)>now));
  });
  const limit=due.some(x=>x.bulk)?4096:maxConcurrent;
  let dispatched=0,offset=0;
  while(offset<due.length && dispatched<limit && commercialEnabled()){
    if(dispatched && performance.now()-started>=12000)break;
    const wave=due.slice(offset,offset+Math.min(maxConcurrent,limit-dispatched));
    offset+=wave.length;
    await Promise.all(wave.map(x=>runOne(x.businessId,x.source,x.scope,now)));
    dispatched+=wave.length;
    // One turn per Business/source before revisiting it. Requeue only a
    // successfully advanced local cursor. Failures and exhausted allowances
    // are left for the next invocation.
    if(wave.some(x=>x.bulk)){
      const jobs=operationStore(false,db=>wave.map(x=>getJob(db,x.businessId,x.source.id)));
      for(const [i,x] of wave.entries()){
        const j=jobs[i];
        if(x.bulk && j?.state==="ready" && j.scopeKey===x.scope.key && j.nextRun<=now && j.cursor!==null){
          const previous=last.get(key(x.businessId,x.source.id));
          if(j.cursor!==previous?.cursor){
            last.set(key(x.businessId,x.source.id),{...j,lastClaim:now} as Job & {lastClaim:number});
            due.push(x);
          }
        }
      }
    }
    // Let the dashboard handle pause requests between synchronous SQLite batches.
    if(offset<due.length && wave.some(x=>x.bulk))await new Promise<void>(resolve=>setImmediate(resolve));
    // Standard sources receive at most four turns per invocation.
    if(dispatched>=maxConcurrent && mode!=="bulk" && dispatched-wave.length<maxConcurrent){
      for(let i=due.length-1;i>=offset;i--)if(!due[i].bulk)due.splice(i,1);
    }
  }
}
export function discoveryScheduleStatus(businessId:string,managerId:string,now=Date.now(),sources:readonly DiscoverySource[]=discoverySources()){
  const finder=finderAssignment(businessId);
  if(!finder || finder.managerId!==managerId)throw Error("Manager scope denied.");
  return operationStore(true,db=>{
    schema(db);
    return {contributions:finderContributions(db,businessId),sources:sources.map(source=>{
      const scope=inventory(source,businessId,now);
      const j=getJob(db,businessId,source.id);
      const u=usage(db,businessId,source.id,now);
      return {id:source.id,kind:source.kind,cursor:j?.cursor??null,pagesToday:u.pages,costTodayCents:u.cost,
        allowance:scope?.dailyPages??null,costLimitCents:scope?.dailyCostCents??null,
        permission:scope?.permission??null,completedPages:db.prepare<[string,string],{n:number}>(
          "SELECT count(*) n FROM discovery_attempts WHERE businessId=? AND sourceId=? AND state='complete'").get(businessId,source.id)!.n,
        nextRun:j?.nextRun??null,state:finder.status!=="active" || !scope || (j && j.scopeKey!==scope.key && j.state!=="ready")?"blocked":j?.state??"ready",
        reason:finder.status!=="active"?"Finder is "+finder.status+".":!scope?"Source permission or allowance unavailable.":
          j && j.scopeKey!==scope.key && j.state!=="ready"?"Previous source authority changed. Reconcile the outstanding request.":j?.reason??null};
    })};
  });
}

// Legacy shared discovery remains available when no scoped source is eligible.
export function hasEligibleDiscoverySources(now=Date.now(),sources:readonly DiscoverySource[]=discoverySources()){
  if(!sources.length || !commercialEnabled())return false;
  const replacements=sources.filter(s=>s.replacesLegacySearch);
  if(!replacements.length)return false;
  const businesses=new Set(candidates().map(b=>b.businessId));
  return replacements.some(source=>(source.candidates?.()??[...businesses]).some(businessId=>
    businesses.has(businessId) && finderAssignment(businessId)?.status==="active" && !!inventory(source,businessId,now)));
}

// Only the Manager assigned to this Business receives its source status.
// This context is informational and never grants permission to act.
export function managerDiscoveryContext(managerId:string){
  try{
    const businessId=operationStore(false,db=>{
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get())return;
      return db.prepare<[string],{businessId:string}>("SELECT businessId FROM customer_finders WHERE managerId=?").get(managerId)?.businessId;
    });
    if(!businessId)return "";
    const status=discoveryScheduleStatus(businessId,managerId);
    return status.sources.length?JSON.stringify(status):"";
  }catch{return "";}
}

// Read-only capacity evidence. Unknown inventory stays unknown. This query
// does not create schedules or reserve future allowance.
export function discoveryCapacity(businessId:string,managerId:string,now=Date.now(),sources:readonly DiscoverySource[]=discoverySources()){
  const finder=finderAssignment(businessId);
  if(!finder || finder.managerId!==managerId)throw Error("Manager scope denied.");
  return operationStore(false,db=>{
    const has=!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='discovery_jobs'").get();
    return sources.map(source=>{
      const scope=inventory(source,businessId,now);
      const job=has?getJob(db,businessId,source.id):undefined;
      const u=has?usage(db,businessId,source.id,now):{pages:0,cost:0};
      const fleet=has && scope && (scope.fleetDailyPages!==undefined || scope.fleetDailyCostCents!==undefined)?db.prepare<[string,string],{pages:number;cost:number}>(`
        SELECT count(*) pages,coalesce(sum(coalesce(cost,reserved)),0) cost FROM discovery_attempts
        WHERE sourceId=? AND day=? AND state!='not-dispatched'`).get(source.id,day(now))!:{pages:0,cost:0};
      const completed=has?db.prepare<[string,string,string],{pages:number;rows:number}>(`
        SELECT count(*) pages,coalesce(sum(observations),0) [rows] FROM discovery_attempts
        WHERE businessId=? AND sourceId=? AND day=? AND state='complete'`).get(businessId,source.id,day(now))!:{pages:0,rows:0};
      let remaining:number|null=null;
      try{remaining=source.remaining?.(businessId,job?.cursor??null,now)??null;}catch{}
      if(remaining!==null && (!Number.isSafeInteger(remaining)||remaining<0))remaining=null;
      const pages=scope?Math.max(0,Math.min(scope.dailyPages-u.pages,
        scope.fleetDailyPages===undefined?Infinity:scope.fleetDailyPages-fleet.pages,
        scope.pageCostCents?Math.floor((scope.dailyCostCents-u.cost)/scope.pageCostCents):Infinity,
        scope.pageCostCents && scope.fleetDailyCostCents!==undefined?Math.floor((scope.fleetDailyCostCents-fleet.cost)/scope.pageCostCents):Infinity)):0;
      const hours=Math.max(0,(nextDay(now)-now)/3600000);
      const startAt=Math.max(now,job?.nextRun??now);
      const timePages=scope?Math.max(0,Math.ceil((nextDay(now)-startAt)/scope.intervalMs)):0;
      if(job && job.nextRun>=nextDay(now) && job.state==="ready")remaining=0;
      return {id:source.id,kind:source.kind,remaining,remainingPages:pages,usablePages:finder.status==="active" && remaining!==0?Math.min(pages,timePages):0,
        costTodayCents:u.cost,limitCents:scope?.dailyCostCents??null,pageCostCents:scope?.pageCostCents??null,
        completedPages:completed.pages,rows:completed.rows,reason:!scope?"Source permission or allowance unavailable":
          finder.status!=="active"?"Finder "+finder.status:pages===0?"Daily source or fleet allowance exhausted":
          remaining===0?"Source inventory exhausted":job?.reason??null};
    });
  });
}
