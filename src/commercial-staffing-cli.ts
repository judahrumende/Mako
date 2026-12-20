import {readFileSync} from "node:fs";
import {readAuthorizedStaffingEvidence,recordAuthorizedStaffingEvidence} from "./commerce/authorized-staffing-evidence.js";
import type {BusinessOperatingEvidence} from "./commerce/team-staffing-assessment.js";

const [command,business,manager,revision,confirmation,...extra]=process.argv.slice(2);
try{
  if(!business||!manager||extra.length)throw Error("Supply read BUSINESS MANAGER or record BUSINESS MANAGER REVISION --confirm-observed.");
  if(command==="read" && revision===undefined && confirmation===undefined){
    console.log(JSON.stringify(readAuthorizedStaffingEvidence(business,manager),null,2));
  }else if(command==="record" && revision!==undefined && /^\d+$/.test(revision) && confirmation==="--confirm-observed"){
    const raw=readFileSync(0,"utf8");
    if(raw.length>100_000)throw Error("Evidence exceeds the input limit.");
    const evidence=JSON.parse(raw) as BusinessOperatingEvidence;
    console.log(JSON.stringify({revision:recordAuthorizedStaffingEvidence(business,manager,Number(revision),evidence)}));
  }else throw Error("Supply read BUSINESS MANAGER or record BUSINESS MANAGER REVISION --confirm-observed with evidence JSON on stdin.");
}catch(error){
  console.error(error instanceof Error?error.message:"Staffing evidence unavailable.");
  process.exitCode=1;
}
