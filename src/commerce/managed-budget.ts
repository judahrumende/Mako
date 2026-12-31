import {existsSync} from "node:fs";
import {join} from "node:path";
import Database from "better-sqlite3";
import {agentDirectory,fleetDirectory,isAgentId} from "../fleet-paths.js";
import {operationStore} from "./commercial-store.js";
import {readFinanceProjection,withFinanceDatabase} from "../manual-finance.js";

export class ManagedSpendReviewRequired extends Error {
  constructor(){
    super("Managed spending requires reconciliation before another paid request.");
    this.name="ManagedSpendReviewRequired";
  }
}

function fundedManager(capital:ReturnType<Parameters<Parameters<typeof withFinanceDatabase>[0]>[1]["cashCapital"]>["capital"],
  manager:string,ceiling:number){
  const rate=capital.review?.usdRateCents;
  const backing=capital.workers.find(w=>w.agentId===manager);
  return capital.reconciled&&capital.reserveShortfallCents===0&&!!rate&&!!backing&&backing.closedAt===null&&
    backing.amountCents>=Math.ceil(ceiling*rate/1_000_000_000);
}

export function managedFundingAvailable(manager:string,ceiling:number,now:number){
  return readFinanceProjection((_,finance)=>fundedManager(finance.cashCapital(undefined,now).capital,manager,ceiling));
}

export function withManagedFunding<T>(manager:string,ceiling:number,now:number,action:()=>T){
  return withFinanceDatabase((db,finance)=>db.transaction(()=>{
    if(!fundedManager(finance.cashCapital(undefined,now).capital,manager,ceiling))
      throw Error("Reconcile the Manager's funded allowance and protected reserve in Finance.");
    return action();
  }).immediate());
}

function schema(db:Database.Database){
  db.transaction(()=>{
    const legacySpend=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='managed_inflight'").get()===undefined;
    db.exec(`CREATE TABLE IF NOT EXISTS managed_budgets(
      manager TEXT PRIMARY KEY, ceiling INTEGER NOT NULL, baseline INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS managed_allocations(
      agent TEXT PRIMARY KEY, manager TEXT NOT NULL, ceiling INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS managed_spend(
      attempt TEXT PRIMARY KEY, agent TEXT NOT NULL, manager TEXT NOT NULL, amount INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS managed_inflight(
      attempt TEXT PRIMARY KEY, manager TEXT NOT NULL, agent TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS managed_no_charge_releases(
      attempt TEXT PRIMARY KEY, manager TEXT NOT NULL, agent TEXT NOT NULL, released_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS managed_inflight_manager ON managed_inflight(manager);`);
    if(legacySpend){
      const existing=db.prepare("SELECT attempt,agent,manager,amount FROM managed_spend").all() as
        Array<{attempt:string;agent:string;manager:string;amount:number}>;
      const gate=db.prepare("INSERT INTO managed_inflight VALUES(?,?,?)");
      for(const spend of existing){
        const state=legacyProviderAttempt(spend.agent,spend.attempt);
        if(state?.status==="actual"&&state.provider==="openai"&&state.cost===spend.amount)continue;
        if(state?.status==="rejected"&&state.provider==="openai"){
          db.prepare("DELETE FROM managed_spend WHERE attempt=?").run(spend.attempt);
          continue;
        }
        gate.run(spend.attempt,spend.manager,spend.agent);
      }
    }
  })();
}
function legacyProviderAttempt(agent:string,attempt:string):{provider:string;status:string;cost:number|null}|undefined{
  if(!isAgentId(agent))return;
  const file=join(agentDirectory(agent),"state.db");
  if(!existsSync(file))return;
  let db:Database.Database|undefined;
  try{
    db=new Database(file,{readonly:true,timeout:100});
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='provider_usage'").get())return;
    return db.prepare("SELECT provider,status,cost_nanos AS cost FROM provider_usage WHERE attempt_id=?").get(attempt) as
      {provider:string;status:string;cost:number|null}|undefined;
  }catch{return;}finally{db?.close();}
}
function positive(n:number){return Number.isSafeInteger(n)&&n>0;}
function write<T>(fn:(db:Database.Database)=>T){
  return operationStore(true,db=>{schema(db);return db.transaction(()=>fn(db)).immediate();});
}
function total(db:Database.Database,sql:string,id:string){
  return (db.prepare(sql).pluck().get(id) as number|null)??0;
}
const allocated=(db:Database.Database,id:string)=>total(db,"SELECT SUM(ceiling) FROM managed_allocations WHERE manager=?",id);
const spent=(db:Database.Database,id:string)=>total(db,"SELECT SUM(amount) FROM managed_spend WHERE agent=?",id);
const overrun=(db:Database.Database,id:string)=>(db.prepare(`SELECT COALESCE(SUM(
  CASE WHEN COALESCE(s.amount,0)>a.ceiling THEN COALESCE(s.amount,0)-a.ceiling ELSE 0 END),0)
  FROM managed_allocations a LEFT JOIN (
    SELECT agent,SUM(amount) AS amount FROM managed_spend WHERE manager=? GROUP BY agent
  ) s ON s.agent=a.agent WHERE a.manager=?`).pluck().get(id,id) as number|null)??0;

// The original approved lifetime allowance funds every peer. Existing usage is
// included before any allocation can be made.
export function enrollManagedBudget(manager:string,agent:string,ceiling:number,amount:number,source:Database.Database){
  return write(db=>enrollManagedBudgetInTransaction(db,manager,agent,ceiling,amount,source));
}
export function enrollManagedBudgetInTransaction(db:Database.Database,manager:string,agent:string,
  ceiling:number,amount:number,source:Database.Database){
  if(!db.inTransaction||!positive(ceiling)||!positive(amount)||manager===agent)throw Error("Invalid funding allocation.");
  schema(db);
  const baseline=source.prepare(`SELECT COALESCE(SUM(COALESCE(cost_nanos,reserved_cost_nanos,?)),0)
    FROM provider_usage WHERE provider='openai' AND status<>'rejected'`).pluck().get(ceiling) as number;
  const prior=db.prepare("SELECT manager,ceiling FROM managed_allocations WHERE agent=?").get(agent) as
    {manager:string;ceiling:number}|undefined;
  if(prior){
    if(prior.manager!==manager||prior.ceiling!==amount)throw Error("Allocation identity changed.");
    return;
  }
  const existing=db.prepare("SELECT ceiling,baseline FROM managed_budgets WHERE manager=?").get(manager) as
    {ceiling:number;baseline:number}|undefined;
  if(existing && existing.ceiling!==ceiling)throw Error("Manager allowance changed. Review funding.");
  const initial=existing?.baseline??baseline;
  const available=Math.max(0,ceiling-initial-spent(db,manager)-allocated(db,manager)-overrun(db,manager));
  if(amount>available)throw Error("Insufficient approved Manager allowance. Required "+amount+
    " nanos; available "+available+" nanos; remaining need "+(amount-available)+" nanos.");
  db.prepare("INSERT OR IGNORE INTO managed_budgets VALUES(?,?,?)").run(manager,ceiling,initial);
  db.prepare("INSERT INTO managed_allocations VALUES(?,?,?)").run(agent,manager,amount);
}

// A pending publication has no execution authority. Move its unused allocation
// only inside the same transaction that records the new reporting Manager.
export function releaseUnusedManagedAllocationInTransaction(db:Database.Database,agent:string,manager:string){
  if(!db.inTransaction)throw Error("Funding transaction required.");
  schema(db);
  const prior=db.prepare("SELECT manager FROM managed_allocations WHERE agent=?").pluck().get(agent);
  if(prior===undefined)return;
  if(prior!==manager||spent(db,agent)!==0||db.prepare("SELECT 1 FROM managed_inflight WHERE agent=?").get(agent))
    throw Error("Allocation requires reconciliation.");
  db.prepare("DELETE FROM managed_allocations WHERE agent=?").run(agent);
}

// Retirement keeps confirmed cost charged to the original allowance. The
// caller must first reconcile the peer's provider ledger and stop execution.
export function settleRetiredManagedAllocationInTransaction(db:Database.Database,agent:string,confirmedSpend:number){
  if(!db.inTransaction||!Number.isSafeInteger(confirmedSpend)||confirmedSpend<0)throw Error("Invalid retirement funding.");
  schema(db);
  const prior=db.prepare("SELECT ceiling FROM managed_allocations WHERE agent=?").pluck().get(agent) as number|undefined;
  if(prior===undefined||confirmedSpend>prior||spent(db,agent)>confirmedSpend||
    db.prepare("SELECT 1 FROM managed_inflight WHERE agent=?").get(agent))
    throw Error("Allocation requires reconciliation.");
  db.prepare("UPDATE managed_allocations SET ceiling=? WHERE agent=?").run(confirmedSpend,agent);
}

export function reserveManagedSpend(agent:string,attempt:string,amount:number){
  if(!positive(amount))throw Error("Invalid managed reservation.");
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  return operationStore(true,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_budgets'").get())return;
    schema(db);
    return db.transaction(()=>{
      const child=db.prepare("SELECT manager,ceiling FROM managed_allocations WHERE agent=?").get(agent) as
        {manager:string;ceiling:number}|undefined;
      const manager=child?.manager??agent;
      const budget=db.prepare("SELECT ceiling,baseline FROM managed_budgets WHERE manager=?").get(manager) as
        {ceiling:number;baseline:number}|undefined;
      if(!budget)return;
      // Deliberately serialize paid requests per Manager: this trades throughput
      // for preventing siblings from spending headroom understated by an
      // unresolved response while its actual charge is reviewed.
      if(db.prepare("SELECT 1 FROM managed_inflight WHERE manager=?").get(manager))
        throw new ManagedSpendReviewRequired();
      const limit=child?.ceiling??budget.ceiling-budget.baseline-allocated(db,manager)-overrun(db,manager);
      if(spent(db,agent)+amount>limit)throw Error("Shared Manager allowance exhausted.");
      db.prepare("INSERT INTO managed_spend VALUES(?,?,?,?)").run(attempt,agent,manager,amount);
      db.prepare("INSERT INTO managed_inflight VALUES(?,?,?)").run(attempt,manager,agent);
    }).immediate();
  });
}
export function settleManagedSpend(attempt:string,actual:number){
  if(!Number.isSafeInteger(actual)||actual<0)return;
  change(attempt,(db,_amount)=>{
    db.prepare("UPDATE managed_spend SET amount=? WHERE attempt=?").run(actual,attempt);
  });
}
export function releaseManagedSpend(attempt:string){
  change(attempt,db=>{db.prepare("DELETE FROM managed_spend WHERE attempt=?").run(attempt);});
}
export function releaseUnrecordedManagedSpend(agent:string,attempt:string){
  if(!isAgentId(agent)||!existsSync(join(fleetDirectory(),"commercial-operation.db")))
    throw Error("No exact managed reservation is available for no-charge release.");
  return operationStore(true,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_spend'").get())
      throw Error("No exact managed reservation is available for no-charge release.");
    schema(db);
    return db.transaction(()=>{
      const spend=db.prepare("SELECT agent,manager FROM managed_spend WHERE attempt=?").get(attempt) as
        {agent:string;manager:string}|undefined;
      const gate=db.prepare("SELECT agent,manager FROM managed_inflight WHERE attempt=?").get(attempt) as
        {agent:string;manager:string}|undefined;
      if(!spend||!gate||spend.agent!==agent||gate.agent!==agent||spend.manager!==gate.manager)
        throw Error("No exact managed reservation is available for no-charge release.");
      db.prepare("INSERT INTO managed_no_charge_releases VALUES(?,?,?,?)")
        .run(attempt,spend.manager,agent,new Date().toISOString());
      db.prepare("DELETE FROM managed_spend WHERE attempt=?").run(attempt);
      db.prepare("DELETE FROM managed_inflight WHERE attempt=?").run(attempt);
    }).immediate();
  });
}
function change(attempt:string,fn:(db:Database.Database,amount:number)=>void){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  operationStore(true,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_spend'").get())return;
    schema(db);
    db.transaction(()=>{
      const row=db.prepare("SELECT amount FROM managed_spend WHERE attempt=?").get(attempt) as {amount:number}|undefined;
      if(row){
        fn(db,row.amount);
        db.prepare("DELETE FROM managed_inflight WHERE attempt=?").run(attempt);
      }
    }).immediate();
  });
}

export function managedBudgetMatches(manager:string,ceiling:number|undefined){
  if(ceiling===undefined||!existsSync(join(fleetDirectory(),"commercial-operation.db")))return false;
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_budgets'").get())return false;
    return db.prepare("SELECT ceiling FROM managed_budgets WHERE manager=?").pluck().get(manager)===ceiling;
  });
}

// Existing allocations already reserve their share of the Manager's
// allowance. A replay may use its own allocation without reserving it twice.
export function managedBudgetHeadroom(db:Database.Database,manager:string,origin:string){
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_budgets'").get())return undefined;
  const budget=db.prepare("SELECT ceiling,baseline FROM managed_budgets WHERE manager=?").get(manager) as
    {ceiling:number;baseline:number}|undefined;
  if(!budget)return undefined;
  const own=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_agents'").get()
    ? db.prepare(`SELECT a.ceiling FROM managed_allocations a JOIN managed_agents m ON m.id=a.agent
      WHERE a.manager=? AND m.origin=?`).pluck().get(manager,origin) as number|undefined : undefined;
  return Math.max(0,budget.ceiling-budget.baseline-spent(db,manager)-allocated(db,manager)-overrun(db,manager)+(own??0));
}

export function managedOriginAllocated(db:Database.Database,origin:string){
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_agents'").get())return false;
  return !!db.prepare(`SELECT 1 FROM managed_allocations a JOIN managed_agents m ON m.id=a.agent
    WHERE m.origin=?`).get(origin);
}

export function releaseUnusedManagedAllocation(db:Database.Database,agent:string){
  if(!db.inTransaction)throw Error("A funding transaction is required.");
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='managed_allocations'").get())return;
  if(db.prepare("SELECT 1 FROM managed_spend WHERE agent=?").get(agent))
    throw Error("Managed spending requires review.");
  db.prepare("DELETE FROM managed_allocations WHERE agent=?").run(agent);
}
