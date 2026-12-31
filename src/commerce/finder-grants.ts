import {hasSqliteTable as has} from "./sqlite-table.js";
import {randomUUID} from "node:crypto";
import type Database from "better-sqlite3";
import {managedAgents,managedReportingCurrent,type ManagedAgent} from "./managed-agent.js";
import {managedCapacityAllowsAdmission} from "./managed-retirement.js";
import {businessWorkMember} from "./team-dispatch.js";
import {businessStackAssignment} from "../skills/business-stack.js";

type Store=Database.Database;
type Grant={id:string;businessId:string;finderId:string;agentId:string;sourceId:string;
  scopeKey:string;cursor:string|null;requestId:string;active:number;at:number};

export function finderGrantSchema(db:Store){
  db.exec(`CREATE TABLE IF NOT EXISTS finder_peer_grants(
    id TEXT PRIMARY KEY,businessId TEXT NOT NULL,finderId TEXT NOT NULL,agentId TEXT NOT NULL,
    sourceId TEXT NOT NULL,scopeKey TEXT NOT NULL,cursor TEXT,requestId TEXT NOT NULL,
    active INTEGER NOT NULL,at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS finder_grant_request ON finder_peer_grants(requestId,active);
    CREATE INDEX IF NOT EXISTS finder_grant_business ON finder_peer_grants(businessId,at);
    CREATE TABLE IF NOT EXISTS finder_peer_contributions(
      grantId TEXT PRIMARY KEY,requestId TEXT NOT NULL UNIQUE,businessId TEXT NOT NULL,
      finderId TEXT NOT NULL,agentId TEXT NOT NULL,sourceId TEXT NOT NULL,observations INTEGER NOT NULL,
      admittedAt INTEGER NOT NULL);`);
}

export function revokeFinderGrants(db:Store,businessId:string){
  if(has(db,"finder_peer_grants"))db.prepare("UPDATE finder_peer_grants SET active=0 WHERE businessId=?").run(businessId);
}
function peerAllowed(businessId:string,peer:ManagedAgent|undefined){
  try{
    if(!peer || peer.businessId!==businessId || peer.role!=="customer-finder" || peer.state!=="active")return false;
    const binding=businessStackAssignment(peer.id);
    return managedReportingCurrent(peer) && !!binding && binding.business===businessId &&
      binding.role==="customer-finder" && businessWorkMember(businessId,peer.id);
  }catch{return false;}
}
// Called in the source claim transaction. A source has one cursor and one
// outstanding request, regardless of how many peers are available.
export function issueFinderGrant(db:Store,input:Omit<Grant,"id"|"agentId"|"active">){
  finderGrantSchema(db);
  const peers=managedAgents().filter(a=>a.businessId===input.businessId && a.role==="customer-finder" &&
    a.state==="active" && managedCapacityAllowsAdmission(input.businessId,a.id) && peerAllowed(input.businessId,a)).map(a=>a.id).sort();
  const busy=new Set(db.prepare<[string,string],{agentId:string}>(`
    SELECT DISTINCT g.agentId FROM finder_peer_grants g JOIN discovery_jobs j
      ON j.businessId=g.businessId AND j.sourceId=g.sourceId AND j.requestId=g.requestId
    WHERE g.businessId=? AND g.requestId!=? AND g.active=1 AND j.state IN ('running','received','review')`)
    .all(input.businessId,input.requestId).map(r=>r.agentId));
  const candidates=[input.finderId,...peers.filter(id=>!busy.has(id))];
  const counts=new Map(db.prepare<[string],{agentId:string;n:number}>(`
    SELECT agentId,count(*) n FROM finder_peer_grants WHERE businessId=? GROUP BY agentId`)
    .all(input.businessId).map(r=>[r.agentId,r.n]));
  candidates.sort((a,b)=>(counts.get(a)??0)-(counts.get(b)??0));
  const grant:Grant={...input,id:randomUUID(),agentId:candidates[0],active:1};
  db.prepare("UPDATE finder_peer_grants SET active=0 WHERE requestId=?").run(input.requestId);
  db.prepare(`INSERT INTO finder_peer_grants
    (id,businessId,finderId,agentId,sourceId,scopeKey,cursor,requestId,active,at)
    VALUES(@id,@businessId,@finderId,@agentId,@sourceId,@scopeKey,@cursor,@requestId,@active,@at)`).run(grant);
  return grant;
}
export function currentFinderGrant(db:Store,id:string,businessId:string,finderId:string,state:"running"|"received"="received"){
  if(!has(db,"finder_peer_grants"))return;
  const g=db.prepare<[string,string,string,string],Grant>(`SELECT g.* FROM finder_peer_grants g
    JOIN discovery_jobs j ON j.businessId=g.businessId AND j.sourceId=g.sourceId
      AND j.requestId=g.requestId AND j.scopeKey=g.scopeKey AND j.cursor IS g.cursor
    WHERE g.id=? AND g.businessId=? AND g.finderId=? AND g.active=1
      AND j.state=?`).get(id,businessId,finderId,state);
  if(!g || g.agentId!==finderId && !peerAllowed(businessId,managedAgents().find(a=>a.id===g.agentId)))return;
  return g;
}
export function recordFinderContribution(db:Store,g:NonNullable<ReturnType<typeof currentFinderGrant>>,observations:number,at:number){
  db.prepare(`INSERT OR IGNORE INTO finder_peer_contributions
    (grantId,requestId,businessId,finderId,agentId,sourceId,observations,admittedAt) VALUES(?,?,?,?,?,?,?,?)`)
    .run(g.id,g.requestId,g.businessId,g.finderId,g.agentId,g.sourceId,observations,at);
}
export function finderContributions(db:Store,businessId:string){
  if(!has(db,"finder_peer_contributions"))return [];
  return db.prepare<[string],{agentId:string;finderId:string;sourceId:string;observations:number;admittedAt:number}>(`
    SELECT agentId,finderId,sourceId,observations,admittedAt FROM finder_peer_contributions
    WHERE businessId=? ORDER BY admittedAt,requestId`).all(businessId);
}
