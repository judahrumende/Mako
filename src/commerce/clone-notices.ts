import {randomUUID} from "node:crypto";
import type {CloneRequest} from "./clone-requests.js";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-store.js";

const unavailableReason="This request is unavailable in this Business.";

export function recordCloneDecisionDenial(business:string,at:number){
  operationStore(true,db=>{
    db.exec(`CREATE TABLE IF NOT EXISTS clone_decision_denials(
      seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,business TEXT NOT NULL,at INTEGER NOT NULL,reason TEXT NOT NULL);`);
    db.prepare("INSERT INTO clone_decision_denials(id,business,at,reason) VALUES(?,?,?,?)")
      .run(randomUUID(),business,at,unavailableReason);
  });
}

// The caller verifies Team membership before requesting a scoped notice.
export function recordedCloneNotices(actor:string,manager:string,business:string){
  return operationStore(false,db=>{
    const notices:Record<string,unknown>[]=[];
    if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='clone_request_events'").get()){
      const events=db.prepare<[string],{body:string}>(`SELECT e.body FROM clone_request_events e
        JOIN clone_requests r ON r.id=e.request WHERE r.business=?
        AND e.seq=(SELECT MAX(latest.seq) FROM clone_request_events latest WHERE latest.request=e.request)
        ORDER BY e.seq`).all(business);
      const seen=new Set<string>();
      notices.push(...events.map(e=>JSON.parse(e.body) as CloneRequest).filter(r=>{
        if((actor!==manager&&!r.contributors.includes(actor))||seen.has(r.id))return false;
        seen.add(r.id);return true;
      }).map(r=>({id:"clone-notice-"+r.id,requestId:r.id,revision:r.revision,state:r.state,
        reason:r.reason,alternative:r.alternative,reconsiderWhen:r.reconsiderWhen,decision:r.decision})));
    }
    if(actor===manager && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='clone_decision_denials'").get()){
      notices.push(...(db.prepare<[string],{id:string;at:number;reason:string}>(
        "SELECT id,at,reason FROM clone_decision_denials WHERE business=? ORDER BY seq").all(business))
        .map(d=>({id:"clone-denial-"+d.id,requestId:null,state:"unavailable",at:d.at,reason:d.reason})));
    }
    return notices;
  });
}
export function staffingContext(member:string,manager:string,key:string){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return "";
  const business=operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ventures'").get())return "";
    return db.prepare<[string,string],{id:string}>(`SELECT id FROM ventures WHERE key=? AND managerId=? AND state!='retired'`)
      .get(key,manager)?.id??"";
  });
  const notices=business?recordedCloneNotices(member,manager,business):[];
  return notices.length?JSON.stringify(notices.slice(-5)):"";
}
