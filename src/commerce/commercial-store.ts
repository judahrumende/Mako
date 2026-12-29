import Database from "better-sqlite3";
import {existsSync,lstatSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";

const file = () => join(fleetDirectory(),"commercial-operation.db");
// Synchronous, read-only projections may reuse a single connection for nested
// readers. Writes always use their own connection and never join this scope.
let readSnapshot:Database.Database|undefined;
export function withOperationReadSnapshot<T>(action:()=>T):T{
  if(readSnapshot)return action();
  return operationStore(false,db=>db.transaction(()=>{
    readSnapshot=db;
    try{return action();}finally{readSnapshot=undefined;}
  })());
}
export function operationStore<T>(write:boolean, action:(db:Database.Database)=>T) {
  if(!write && readSnapshot)return action(readSnapshot);
  if (existsSync(file()) && !lstatSync(file()).isFile()) throw Error("Check the operation store.");
  if(write) mkdirSync(fleetDirectory(),{recursive:true,mode:0o700});
  const db=new Database(file(),{readonly:!write});
  try{
    if(write) db.exec(`CREATE TABLE IF NOT EXISTS operation (
      id INTEGER PRIMARY KEY CHECK(id=1), launch INTEGER NOT NULL, enabled INTEGER NOT NULL,
      revision INTEGER NOT NULL, binding TEXT NOT NULL, lastCheck INTEGER, report TEXT,
      term_run_id TEXT, term_version INTEGER, term_started_at INTEGER, expires_at INTEGER);
      CREATE TABLE IF NOT EXISTS decisions(revision INTEGER PRIMARY KEY, at INTEGER, enabled INTEGER, binding TEXT);`);
    if(write){
      const columns=new Set((db.pragma("table_info(operation)") as {name:string}[]).map(column=>column.name));
      if(!columns.has("term_run_id"))db.exec("ALTER TABLE operation ADD COLUMN term_run_id TEXT");
      if(!columns.has("term_version"))db.exec("ALTER TABLE operation ADD COLUMN term_version INTEGER");
      if(!columns.has("term_started_at"))db.exec("ALTER TABLE operation ADD COLUMN term_started_at INTEGER");
      if(!columns.has("expires_at"))db.exec("ALTER TABLE operation ADD COLUMN expires_at INTEGER");
    }
    return action(db);
  }finally{db.close();}
}
