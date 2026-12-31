import Database from "better-sqlite3";
import {existsSync,lstatSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";

const file = () => join(fleetDirectory(),"commercial-operation.db");
function migrateOperationStore(db:Database.Database):void {
  db.exec(`CREATE TABLE IF NOT EXISTS operation_schema_version (
    version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);`);
  if(!db.prepare("SELECT 1 FROM operation_schema_version WHERE version=1").get()) db.transaction(()=>{
    const table=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='business_work_effect_bindings'").get();
    if(table){
      const columns=new Set((db.pragma("table_info(business_work_effect_bindings)") as {name:string}[]).map(column=>column.name));
      if(!columns.has("executorId"))db.exec("ALTER TABLE business_work_effect_bindings ADD COLUMN executorId TEXT");
      if(!columns.has("intentHash"))db.exec("ALTER TABLE business_work_effect_bindings ADD COLUMN intentHash TEXT");
    }
    db.prepare("INSERT INTO operation_schema_version(version,applied_at) VALUES(1,?)").run(Date.now());
  }).immediate();
  if(!db.prepare("SELECT 1 FROM operation_schema_version WHERE version=2").get()) db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS business_performance(
      businessId TEXT NOT NULL, day TEXT NOT NULL, revision INTEGER NOT NULL,
      reviewedAt INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(businessId,day,revision));
      CREATE TABLE IF NOT EXISTS business_performance_clock(
      id INTEGER PRIMARY KEY CHECK(id=1), reviewedAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS business_performance_closures(
      businessId TEXT PRIMARY KEY, day TEXT NOT NULL, recordedAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS business_performance_availability(
      businessId TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(businessId,id,version));`);
    db.prepare("INSERT INTO operation_schema_version(version,applied_at) VALUES(2,?)").run(Date.now());
  }).immediate();
}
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
      revision INTEGER NOT NULL, binding TEXT NOT NULL, lastCheck INTEGER, report TEXT);
      CREATE TABLE IF NOT EXISTS decisions(revision INTEGER PRIMARY KEY, at INTEGER, enabled INTEGER, binding TEXT);`);
    if(write)migrateOperationStore(db);
    return action(db);
  }finally{db.close();}
}
