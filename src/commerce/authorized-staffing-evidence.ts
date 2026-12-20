import {commercialEnabled} from "./commercial-mandate.js";
import {businessWorkMember} from "./team-dispatch.js";
import {operationStore} from "./commercial-store.js";
import {recordBusinessOperatingEvidence,type BusinessOperatingEvidence} from "./team-staffing-assessment.js";

export function readAuthorizedStaffingEvidence(business:string,manager:string){
  if(!commercialEnabled()||!businessWorkMember(business,manager,true))throw Error("Current funded Manager required.");
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='business_operating_evidence'").get())return {revision:0,evidence:null};
    const row=db.prepare<[string,string],{revision:number;body:string}>(
      "SELECT revision,body FROM business_operating_evidence WHERE business=? AND manager=? ORDER BY revision DESC LIMIT 1")
      .get(business,manager);
    return {revision:row?.revision??0,evidence:row?JSON.parse(row.body) as BusinessOperatingEvidence:null};
  });
}

// The local operator supplies observed facts. Recording them grants no access,
// spending authority or permission to publish a recommendation.
export function recordAuthorizedStaffingEvidence(business:string,manager:string,revision:number,
  evidence:BusinessOperatingEvidence,now=Date.now()){
  if(!commercialEnabled()||!businessWorkMember(business,manager,true))throw Error("Current funded Manager required.");
  return recordBusinessOperatingEvidence(business,manager,revision,evidence,now);
}
