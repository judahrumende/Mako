import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-store.js";

export function hasBusinessPartition(reference:string){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return false;
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='business_partitions'").get())return false;
    return !!db.prepare("SELECT 1 FROM business_partitions WHERE reference=? AND state!='superseded'").get(reference);
  });
}
