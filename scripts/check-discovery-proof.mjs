import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../src/fleet-paths.ts";
import {operationStore} from "../src/commerce/commercial-store.ts";
import {finderAssignmentsBatch} from "../src/commerce/customer-finder.ts";
import {discoveryProof} from "../src/commerce/discovery-proof.ts";

function check(){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return {met:false,reason:"No operation ledger"};
  const ids=operationStore(false,db=>db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_finders'").get()
    ?db.prepare("SELECT businessId FROM customer_finders").pluck().all():[]);
  const assignments=finderAssignmentsBatch(ids);
  if(assignments.size!==ids.length)return {met:false,reason:"Unable to verify all assignments"};
  const active=ids.filter(id=>assignments.get(id)?.status==="active");
  if(!active.length)return {met:false,activeBusinesses:0,reason:"No active Finders"};
  return operationStore(false,db=>db.transaction(()=>discoveryProof(db,active,Number(process.argv[2]??7),Date.now(),process.argv.includes("--per-business")))());
}
const result=check();
console.log(JSON.stringify(result,null,2));
if(!result.met)process.exitCode=2;
