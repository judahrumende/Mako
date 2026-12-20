import Database from "better-sqlite3";
import {expect,it} from "vitest";
import {hasSqliteTable} from "../commerce/sqlite-table.js";

it("recognizes tables without treating an index as a table",()=>{
  const db=new Database(":memory:");
  try{
    db.exec("CREATE TABLE records(id INTEGER); CREATE INDEX missing ON records(id)");
    expect(hasSqliteTable(db,"records")).toBe(true);
    expect(hasSqliteTable(db,"missing")).toBe(false);
  }finally{db.close();}
});
