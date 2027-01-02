import type {CloneRequest} from "./clone-requests.js";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-store.js";

// The caller verifies Team membership before requesting a scoped notice.
export function recordedCloneNotices(actor:string,manager:string,business:string){
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='clone_request_events'").get())return [];
    const events=db.prepare<[string],{body:string}>(`SELECT e.body FROM clone_request_events e
      JOIN clone_requests r ON r.id=e.request WHERE r.business=?
      AND e.seq=(SELECT MAX(latest.seq) FROM clone_request_events latest WHERE latest.request=e.request)
      ORDER BY e.seq`).all(business);
    const seen=new Set<string>();
    return events.map(e=>JSON.parse(e.body) as CloneRequest).filter(r=>{
      if(r.managerId!==manager || (actor!==manager&&!r.contributors.includes(actor))||seen.has(r.id))return false;
      seen.add(r.id);return true;
    }).map(r=>({id:"clone-notice-"+r.id,requestId:r.id,businessId:r.businessId,revision:r.revision,state:r.state,
      reason:r.reason,alternative:r.alternative,reconsiderWhen:r.reconsiderWhen,decision:r.decision,
      workload:{recommendation:r.evidence.recommendation,reason:r.evidence.reason,independent:r.evidence.independent,
        blockers:r.evidence.blockers,windows:r.evidence.windows,commitments:r.evidence.commitments,
        missing:r.evidence.missing,confidence:r.evidence.confidence}}));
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
