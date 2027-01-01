import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync,existsSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {withFinanceDatabase} from "../manual-finance.js";
import {growthService} from "../commerce/growth-service.js";
import {operationStore} from "../commerce/commercial-store.js";
import {DAY,perthStart,runBusinessPerformanceReview,readBusinessPerformance,
  readBusinessPerformanceHistory} from "../commerce/business-performance.js";

it("reads a fresh fleet without creating finance evidence or treating missing books as a loss",()=>{
  const home=mkdtempSync(join(tmpdir(),"mako-empty-finance-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try {
    const now=Date.now(),start=perthStart(now)-15*DAY;
    expect(readBusinessPerformance(now)).toMatchObject({available:false,items:[],overdue:0});
    expect(existsSync(join(home,"commercial-operation.db"))).toBe(false);
    withSales(db=>{
      demandStore(db);
      db.prepare(`INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic)
        VALUES (12,'Pending','market','introductions',?,60,1)`).run(start);
    });
    operationStore(true,db=>{
      db.exec("CREATE TABLE ventures(id TEXT,key TEXT,state TEXT,startedAt INTEGER)");
      db.prepare("INSERT INTO ventures VALUES('legacy','demand:10','active',?)").run(start);
      db.prepare("INSERT INTO ventures VALUES('candidate','demand:12','active',?)").run(start);
    });
    expect(runBusinessPerformanceReview(now).items).toHaveLength(1);
    expect(readBusinessPerformanceHistory("candidate")).toHaveLength(0);
    expect(runBusinessPerformanceReview(now).items[0]).toMatchObject({
      state:"unresolved",weeklyNetCents:null,acceptsNewOrders:true
    });
    expect(readBusinessPerformanceHistory("legacy")).toHaveLength(15);
    expect(readBusinessPerformance(now).overdue).toBe(0);
    withFinanceDatabase((_db,f)=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:25,minimumReturnPercent:200}));
    growthService({action:"reconcile",approved:true,evidence:"Verified empty fixture books",cashExpensesCents:0,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    expect(runBusinessPerformanceReview(Date.now()).items[0]).toMatchObject({
      state:"closed",weeklyNetCents:0,acceptsNewOrders:false
    });
  } finally {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
