import type Database from "better-sqlite3";

export function hasSqliteTable(db:Database.Database,name:string){
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
}
