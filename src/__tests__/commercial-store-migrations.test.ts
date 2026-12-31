import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { operationStore } from "../commerce/commercial-store.js";

afterEach(()=>vi.unstubAllEnvs());

it("upgrades legacy Business effect bindings once through the operation-store migration",()=>{
  const home=mkdtempSync(join(tmpdir(),"operation-store-migration-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const file=join(home,"commercial-operation.db");
    const legacy=new Database(file);
    legacy.exec(`CREATE TABLE business_work_effect_bindings (
      effectId TEXT PRIMARY KEY,provider TEXT NOT NULL,account TEXT NOT NULL,operationId TEXT NOT NULL,reservationId TEXT);`);
    legacy.close();

    operationStore(true,db=>{
      const columns=(db.pragma("table_info(business_work_effect_bindings)") as {name:string}[]).map(column=>column.name);
      expect(columns).toContain("executorId");
      expect(columns).toContain("intentHash");
      expect(db.prepare("SELECT version FROM operation_schema_version").pluck().all()).toEqual([1,2]);
      expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='business_performance'").get()).toBeTruthy();
    });
    operationStore(true,db=>expect(db.prepare("SELECT version FROM operation_schema_version").pluck().all()).toEqual([1,2]));
  }finally{rmSync(home,{recursive:true,force:true});}
});
