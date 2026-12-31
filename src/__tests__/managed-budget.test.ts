import {it,expect,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import {enrollManagedBudget,reserveManagedSpend,releaseManagedSpend,settleManagedSpend} from "../commerce/managed-budget.js";

it("shares the original Manager allowance and protects each peer allocation",()=>{
  const home=mkdtempSync(join(tmpdir(),"managed-budget-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const source=new Database(":memory:");
  source.exec("CREATE TABLE provider_usage(attempt_id TEXT,provider TEXT,status TEXT,cost_nanos INTEGER,reserved_cost_nanos INTEGER)");
  source.prepare("INSERT INTO provider_usage VALUES('old','openai','actual',20,NULL)").run();
  try{
    enrollManagedBudget("manager","peer",100,40,source);
    reserveManagedSpend("manager","a",40);
    expect(()=>reserveManagedSpend("manager","b",1)).toThrow();
    reserveManagedSpend("peer","c",40);
    expect(()=>reserveManagedSpend("peer","d",1)).toThrow();
    settleManagedSpend("c",15);
    reserveManagedSpend("peer","d",25);
    releaseManagedSpend("d");
    expect(()=>enrollManagedBudget("manager","other",100,1,source)).toThrow();
  }finally{source.close();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("charges actual peer overrun to Manager headroom and blocks the overdrawn peer",()=>{
  const home=mkdtempSync(join(tmpdir(),"managed-budget-overrun-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const source=new Database(":memory:");
  source.exec("CREATE TABLE provider_usage(attempt_id TEXT,provider TEXT,status TEXT,cost_nanos INTEGER,reserved_cost_nanos INTEGER)");
  source.prepare("INSERT INTO provider_usage VALUES('old','openai','actual',20,NULL)").run();
  try{
    enrollManagedBudget("manager","peer",100,40,source);
    reserveManagedSpend("peer","overrun",40);
    settleManagedSpend("overrun",60);

    expect(()=>reserveManagedSpend("peer","after-overrun",1)).toThrow("Shared Manager allowance exhausted.");
    expect(()=>enrollManagedBudget("manager","too-much",100,21,source)).toThrow("Insufficient approved Manager allowance.");
    enrollManagedBudget("manager","other",100,20,source);
    reserveManagedSpend("other","remaining",20);
    expect(()=>reserveManagedSpend("other","past-remaining",1)).toThrow("Shared Manager allowance exhausted.");
    expect(()=>reserveManagedSpend("manager","no-headroom",1)).toThrow("Shared Manager allowance exhausted.");
  }finally{source.close();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
