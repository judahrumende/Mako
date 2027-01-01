import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-mandate.js";

function has(db:import("better-sqlite3").Database,name:string){
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);
}

function recordValue(value:unknown):Record<string,unknown>|null{
  return typeof value==="object" && value!==null && !Array.isArray(value)?value as Record<string,unknown>:null;
}

// Managers consume the durable review record for their own Business. This
// deliberately does not rerun the policy against a newer live projection.
export function managerCommercialDecisionContext(businessId:string){
  if(!businessId.trim() || !existsSync(join(fleetDirectory(),"commercial-operation.db")))return "";
  try{return operationStore(false,db=>{
    if(!has(db,"commercial_decisions"))return "";
    const row=db.prepare<[],{report:string}>("SELECT report FROM commercial_decisions ORDER BY rowid DESC LIMIT 1").get();
    if(!row)return "";
    const report=JSON.parse(row.report) as {at?:number;deadline?:number;pivots?:Array<Record<string,unknown>&{businessId?:string}>;
      experiments?:Array<Record<string,unknown>&{businessId?:string}>};
    const pivots=(report.pivots??[]).filter(p=>p.businessId===businessId);
    const experiments=(report.experiments??[]).filter(e=>e.businessId===businessId);
    if(!pivots.length && !experiments.length)return "";
    return JSON.stringify({at:report.at??null,deadline:report.deadline??null,
      pivots,experiments:experiments.map(e=>{
        const corrective=recordValue(e.corrective);
        return {businessId:e.businessId,test:e.test,variable:e.variable,costCents:e.costCents,costCurrency:e.costCurrency,
          corrective:corrective?{id:corrective.id,status:corrective.status,result:corrective.result}:null};
      }),
      authorizesSpending:false});
  });}catch{return "";}
}
