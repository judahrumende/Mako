import Database from "better-sqlite3";
import {existsSync,lstatSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";

const file = () => join(fleetDirectory(),"commercial-operation.db");
function migrateOperationStore(db:Database.Database):void {
  db.exec(`CREATE TABLE IF NOT EXISTS operation_schema_version (
    version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);`);
  const current = db.prepare("SELECT 1 FROM operation_schema_version WHERE version=2");
  if (current.get()) return;
  db.transaction(() => {
    if (current.get()) return;
    // Version 1 could be recorded before an older worker created this table.
    db.exec(`CREATE TABLE IF NOT EXISTS business_work_effect_bindings (
      effectId TEXT PRIMARY KEY,provider TEXT NOT NULL,account TEXT NOT NULL,
      operationId TEXT NOT NULL,reservationId TEXT,executorId TEXT,intentHash TEXT);`);
    const columns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(business_work_effect_bindings)").all().map(column => column.name));
    if (!columns.has("executorId")) db.exec("ALTER TABLE business_work_effect_bindings ADD COLUMN executorId TEXT");
    if (!columns.has("intentHash")) db.exec("ALTER TABLE business_work_effect_bindings ADD COLUMN intentHash TEXT");
    const now = Date.now();
    db.prepare("INSERT OR IGNORE INTO operation_schema_version(version,applied_at) VALUES(1,?),(2,?)").run(now, now);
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
