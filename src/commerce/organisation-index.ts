import Database from "better-sqlite3";
import {createHash} from "node:crypto";
import {existsSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {publicSource} from "../sales-store.js";
import {allServices} from "./service-catalog.js";
import {hasBuyingSignal,researchMatch} from "./research-match.js";

export type OrganisationRow={
  key:string;name:string;country:string;url:string;domain?:string;sector?:string;detail?:string;
  event?:"hiring"|"technology"|"website";published?:number
};
const day=86400000,offers=allServices.map(s=>s.id);
export const orgDigest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const file=()=>join(fleetDirectory(),"organisations.db");
export const hasOrganisations=()=>existsSync(file());

export function organisationStore<T>(write:boolean,fn:(db:Database.Database)=>T){
  if(write)mkdirSync(fleetDirectory(),{recursive:true,mode:0o700});
  const db=new Database(file(),{readonly:!write,timeout:3000});
  try{
    if(write)db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS organisations(
        scope TEXT NOT NULL,feed TEXT NOT NULL,externalKey TEXT NOT NULL,name TEXT NOT NULL,
        country TEXT NOT NULL,domain TEXT,sector TEXT,url TEXT NOT NULL,detail TEXT,
        firstSeen INTEGER NOT NULL,lastSeen INTEGER NOT NULL,changedAt INTEGER NOT NULL,
        permission TEXT NOT NULL,fingerprint TEXT NOT NULL,kind TEXT,published INTEGER,
        PRIMARY KEY(scope,feed,externalKey)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS org_market ON organisations(scope,country,sector);
      CREATE INDEX IF NOT EXISTS org_domain ON organisations(scope,domain) WHERE domain IS NOT NULL;
      CREATE TABLE IF NOT EXISTS org_events(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT NOT NULL,feed TEXT NOT NULL,
        externalKey TEXT NOT NULL,kind TEXT NOT NULL,observed INTEGER NOT NULL,expires INTEGER NOT NULL,
        offer TEXT,previous TEXT,current TEXT NOT NULL,active INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS org_before(
        seq INTEGER PRIMARY KEY REFERENCES org_events(seq) ON DELETE CASCADE, detail TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS org_current ON org_events(scope,feed,externalKey) WHERE active=1;
      CREATE INDEX IF NOT EXISTS org_routing ON org_events(scope,offer,seq) WHERE active=1 AND offer IS NOT NULL;
      CREATE TABLE IF NOT EXISTS org_refresh(feed TEXT PRIMARY KEY,nextAt INTEGER NOT NULL,lastSuccess INTEGER,failures INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS org_epoch(token TEXT PRIMARY KEY);
      INSERT INTO org_epoch SELECT lower(hex(randomblob(16))) WHERE NOT EXISTS(SELECT 1 FROM org_epoch);`);
    return fn(db);
  }finally{db.close();}
}
function clean(x:unknown,size:number){
  if(typeof x!=="string"||!x.trim()||x.length>size||/[\x00-\x1f\x7f]/.test(x))throw Error("Invalid organisation field.");
  return x.trim();
}
function parse(r:OrganisationRow,now:number){
  const url=publicSource(r.url);
  if(url.length>500 || !/^[A-Z]{2}$/.test(r.country) ||
    (r.event!==undefined && !["technology","hiring","website"].includes(r.event)) ||
    (r.published!==undefined && (!Number.isSafeInteger(r.published)||r.published<=0||r.published>now)))throw Error("Invalid organisation observation.");
  const domain=r.domain?clean(r.domain,253).toLowerCase():null;
  if(domain && !/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(domain))throw Error("Invalid organisation domain.");
  return {externalKey:clean(r.key,240),name:clean(r.name,300),country:r.country,url,domain,
    sector:r.sector?clean(r.sector,300):null,detail:r.detail?clean(r.detail,3000):null,kind:r.event??null,published:r.published??null};
}
export function upsertOrganisations(feed:string,rows:OrganisationRow[],businessId:string,permission:string){
  if(!/^[a-zA-Z0-9:._-]{1,120}$/.test(feed)||rows.length>5000)throw Error("Invalid organisation feed or page size.");
  const scope=businessId===""?"":clean(businessId,120),now=Date.now();
  const reason=clean(permission,500);
  const unique=new Map<string,ReturnType<typeof parse>>();
  for(const raw of rows){
    const row=parse(raw,now),previous=unique.get(row.externalKey);
    if(!previous || (row.published??0)>=(previous.published??0))unique.set(row.externalKey,row);
  }
  return organisationStore(true,db=>db.transaction(()=>{
    const prior=db.prepare<[string,string,string],{name:string;country:string;sector:string|null;fingerprint:string;detail:string|null;kind:string|null;published:number|null}>(
      "SELECT name,country,sector,fingerprint,detail,kind,published FROM organisations WHERE scope=? AND feed=? AND externalKey=?");
    const touch=db.prepare("UPDATE organisations SET lastSeen=?,permission=? WHERE scope=? AND feed=? AND externalKey=?");
    const save=db.prepare(`INSERT INTO organisations VALUES(@scope,@feed,@externalKey,@name,@country,@domain,@sector,@url,@detail,
      @now,@now,@now,@reason,@fingerprint,@kind,@published)
      ON CONFLICT(scope,feed,externalKey) DO UPDATE SET name=@name,country=@country,domain=@domain,sector=@sector,
      url=@url,detail=@detail,lastSeen=@now,changedAt=@now,permission=@reason,fingerprint=@fingerprint,kind=@kind,published=@published`);
    const retire=db.prepare("UPDATE org_events SET active=0 WHERE scope=? AND feed=? AND externalKey=? AND active=1");
    const insert=db.prepare("INSERT INTO org_events(scope,feed,externalKey,kind,observed,expires,offer,previous,current,active) VALUES(?,?,?,?,?,?,?,?,?,1)");
    const snapshot=db.prepare("INSERT INTO org_before(seq,detail) VALUES(?,?)");
    let changed=0;
    for(const row of unique.values()){
      const key=row.externalKey,old=prior.get(scope,feed,key),fingerprint=orgDigest(row);
      if(old?.published && (!row.published||row.published<old.published))continue;
      if(old?.fingerprint===fingerprint){touch.run(now,reason,scope,feed,key);continue;}
      save.run({...row,scope,feed,now,reason,fingerprint});
      changed++;
      retire.run(scope,feed,key);
      if(old && old.detail===row.detail && old.kind===row.kind && old.published===row.published)continue;
      if(!row.kind||!row.detail)continue;
      const observed=row.published??now;
      const expires=Math.min(observed+30*day,now+7*day);
      if(expires<=now)continue;
      // A technology present on the first crawl is a baseline, not a change.
      const evidence=row.kind==="website"?hasBuyingSignal(row.detail):
        row.kind==="hiring"?!!row.published||!!old:old?.kind==="technology";
      let delta=row.detail;
      if(row.kind==="hiring" && !row.published && old?.kind==="hiring"){
        const titles=(text:string)=>text.replace(/^Public job titles: /,"").split(" | ");
        const before=new Set(titles(old.detail??""));
        delta=titles(row.detail).filter(title=>!before.has(title)).join(" | ");
      }
      const offer=evidence&&delta?researchMatch(delta,offers):undefined;
      const event=insert.run(scope,feed,key,row.kind,observed,expires,offer??null,old?.fingerprint??null,fingerprint);
      if(old?.detail && old.country===row.country && old.name===row.name && old.sector===row.sector)
        snapshot.run(event.lastInsertRowid,old.detail);
    }
    db.prepare("DELETE FROM org_events WHERE scope=? AND feed=? AND expires<?").run(scope,feed,now-30*day);
    return {accepted:unique.size,changed};
  }).immediate());
}
export function withdrawOrganisations(feed:string,businessId:string){
  const scope=clean(businessId,120);
  return organisationStore(true,db=>db.transaction(()=>{
    db.prepare("DELETE FROM org_events WHERE feed=? AND scope=?").run(feed,scope);
    return db.prepare("DELETE FROM organisations WHERE feed=? AND scope=?").run(feed,scope).changes;
  }).immediate());
}

export function indexPublicBuyers(feed:string,rows:readonly {buyerId:string;buyer:string;country:string;url:string;published:number}[]){
  const latest=new Map<string,typeof rows[number]>();
  for(const r of rows){
    if(!r.buyerId||!r.buyer||r.url.length>500||r.published>Date.now()||r.published<Date.now()-30*day)continue;
    const old=latest.get(r.buyerId);
    if(!old||old.published<r.published||(r.published===old.published&&r.url<old.url))latest.set(r.buyerId,r);
  }
  const data=[...latest.values()].map(r=>({key:r.buyerId,name:r.buyer,country:r.country,url:r.url,published:r.published}));
  for(let i=0;i<data.length;i+=5000)upsertOrganisations(feed,data.slice(i,i+5000),"","Public buyer metadata only. Verify identity before use.");
}
