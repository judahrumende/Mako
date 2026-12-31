import {it,expect,vi} from "vitest";
import {mkdirSync,mkdtempSync,rmSync} from "node:fs";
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
    settleManagedSpend("a",40);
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
    settleManagedSpend("remaining",20);
    expect(()=>reserveManagedSpend("other","past-remaining",1)).toThrow("Shared Manager allowance exhausted.");
    expect(()=>reserveManagedSpend("manager","no-headroom",1)).toThrow("Shared Manager allowance exhausted.");
  }finally{source.close();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("blocks sibling spend when known actual settlement temporarily cannot update the Manager ledger",()=>{
  const home=mkdtempSync(join(tmpdir(),"managed-budget-locked-settlement-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const source=new Database(":memory:");
  source.exec("CREATE TABLE provider_usage(attempt_id TEXT,provider TEXT,status TEXT,cost_nanos INTEGER,reserved_cost_nanos INTEGER)");
  const attempt="known-overrun";
  const reserved=1_029_000;
  const actual=1_505_000;
  try{
    enrollManagedBudget("manager","worker",2_500_000,reserved,source);
    reserveManagedSpend("worker",attempt,reserved);

    const lock=new Database(join(home,"commercial-operation.db"));
    try{
      lock.exec("BEGIN IMMEDIATE");
      expect(()=>settleManagedSpend(attempt,actual)).toThrow(/locked/i);
    }finally{
      lock.exec("ROLLBACK");
      lock.close();
    }

    // Once SQLite is available again, another process must not spend against
    // the smaller reservation while the known overrun remains unresolved.
    expect(()=>reserveManagedSpend("manager","sibling",1_471_000))
      .toThrow("Managed spending requires reconciliation before another paid request.");
  }finally{source.close();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("migrates ambiguous legacy Manager reservations into durable in-flight gates",()=>{
  const home=mkdtempSync(join(tmpdir(),"managed-budget-legacy-migration-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const agent="legacy-worker",agentHome=join(home,"agents",agent);
  mkdirSync(agentHome,{recursive:true});
  const provider=new Database(join(agentHome,"state.db"));
  provider.exec("CREATE TABLE provider_usage(attempt_id TEXT PRIMARY KEY,provider TEXT,status TEXT,cost_nanos INTEGER)");
  provider.prepare("INSERT INTO provider_usage VALUES(?,?,?,?)").run("legacy-actual","openai","actual",20);
  provider.prepare("INSERT INTO provider_usage VALUES(?,?,?,?)").run("legacy-pending","openai","pending",null);
  provider.prepare("INSERT INTO provider_usage VALUES(?,?,?,?)").run("legacy-mismatch","openai","actual",21);
  provider.prepare("INSERT INTO provider_usage VALUES(?,?,?,?)").run("legacy-rejected","openai","rejected",null);
  provider.close();
  const operation=new Database(join(home,"commercial-operation.db"));
  operation.exec(`CREATE TABLE managed_budgets(manager TEXT PRIMARY KEY,ceiling INTEGER,baseline INTEGER);
    CREATE TABLE managed_allocations(agent TEXT PRIMARY KEY,manager TEXT,ceiling INTEGER);
    CREATE TABLE managed_spend(attempt TEXT PRIMARY KEY,agent TEXT,manager TEXT,amount INTEGER);
    INSERT INTO managed_budgets VALUES('manager',200,0);
    INSERT INTO managed_spend VALUES('legacy-actual','legacy-worker','manager',20);
    INSERT INTO managed_spend VALUES('legacy-pending','legacy-worker','manager',30);
    INSERT INTO managed_spend VALUES('legacy-mismatch','legacy-worker','manager',22);
    INSERT INTO managed_spend VALUES('legacy-missing','legacy-worker','manager',15);
    INSERT INTO managed_spend VALUES('legacy-rejected','legacy-worker','manager',25);`);
  operation.close();
  try{
    expect(()=>reserveManagedSpend("manager","new-attempt",150))
      .toThrow("Managed spending requires reconciliation before another paid request.");
    const gates=new Database(join(home,"commercial-operation.db"),{readonly:true});
    try{
      expect(gates.prepare("SELECT attempt,manager,agent FROM managed_inflight ORDER BY attempt").all()).toEqual([
        {attempt:"legacy-mismatch",manager:"manager",agent:"legacy-worker"},
        {attempt:"legacy-missing",manager:"manager",agent:"legacy-worker"},
        {attempt:"legacy-pending",manager:"manager",agent:"legacy-worker"},
      ]);
      expect(gates.prepare("SELECT attempt,amount FROM managed_spend ORDER BY attempt").all()).toEqual([
        {attempt:"legacy-actual",amount:20},
        {attempt:"legacy-mismatch",amount:22},
        {attempt:"legacy-missing",amount:15},
        {attempt:"legacy-pending",amount:30},
      ]);
    }finally{gates.close();}
    settleManagedSpend("legacy-pending",30);
    expect(()=>reserveManagedSpend("manager","new-attempt",114))
      .toThrow("Managed spending requires reconciliation before another paid request.");
    settleManagedSpend("legacy-mismatch",21);
    expect(()=>reserveManagedSpend("manager","new-attempt",114))
      .toThrow("Managed spending requires reconciliation before another paid request.");
    settleManagedSpend("legacy-missing",15);
    reserveManagedSpend("manager","new-attempt",114);
    const after=new Database(join(home,"commercial-operation.db"),{readonly:true});
    try{
      expect(after.prepare("SELECT attempt FROM managed_inflight").pluck().all()).toEqual(["new-attempt"]);
    }finally{after.close();}
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
