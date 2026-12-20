import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { growthService, growthSnapshot } from "../commerce/growth-service.js";
import { growthAccounting } from "../growth-accounting.js";
import { readFinanceDatabase, withFinanceDatabase } from "../manual-finance.js";
import { demandStore } from "../sales-demand.js";
import { withSales } from "../sales-store.js";
import { ownerProgress } from "../commerce/owner-progress.js";

it("attributes distinct costs once and preserves unknown legacy purposes", () => {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"growth-costs-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try {
    withFinanceDatabase((db,finance)=>{
      finance.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:25,minimumReturnPercent:200});
      finance.confirm({reference:"order",agent:"chief-of-staff",statementId:"bank",amountCents:10000,receivedAt:Date.now()-1000});
      growthAccounting(db).accept({reference:"order",customerId:"buyer",kind:"audit",period:null,
        evidence:"Accepted",acceptedAt:Date.now(),deliveryCostCents:1000,gstCents:0});
    });
    withSales(db=>{
      demandStore(db);
      db.prepare(`INSERT INTO demand_experiments
        (id,hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES (1,'Failed trial','market','introductions',?,60)`).run(Date.now()-1000);
    });
    growthService({action:"reconcile",approved:true,evidence:"Verified statement",cashExpensesCents:600,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    const allocate=(sourceId:string,target:string,purpose:string,amountCents:number)=>growthService({
      action:"allocate-cost",approved:true,sourceId,target,purpose,category:"cash",amountCents,evidence:"Verified receipt"
    });
    allocate("acq","test:1","acquisition",300);
    allocate("support","order","support",200);
    allocate("shared","shared","shared",100);
    allocate("acq","test:1","acquisition",300);
    expect(()=>allocate("acq","test:1","shared",300)).toThrow();
    expect(()=>allocate("invalid","test:1","delivery",0)).toThrow();
    expect(()=>allocate("invalid","missing","support",0)).toThrow();
    expect(growthSnapshot()).toMatchObject({financial:{verifiedProfitCents:8400,
      acquisitionAllocationsCents:300,deliveryAllocationsCents:0,supportAllocationsCents:200,sharedOrUnallocatedCents:100}});
    expect(ownerProgress(null).profitCents).toBe(8400);
    growthService({action:"reconcile",approved:true,evidence:"Unallocated cash may include delivery",cashExpensesCents:700,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    expect(growthSnapshot().financial.verifiedProfitCents).toBeNull();
    expect(ownerProgress(null).profitCents).toBeNull();
    expect(growthSnapshot().experimentEconomics).toMatchObject([{id:1,acquisitionCents:300,
      contributionBeforeSharedCostsCents:-300}]);
    growthService({action:"reconcile",approved:true,evidence:"Verified statement including delivery",cashExpensesCents:1600,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    allocate("delivery","order","delivery",1000);
    allocate("delivery","order","delivery",1000);
    expect(growthSnapshot().financial.verifiedProfitCents).toBe(8400);
    expect(()=>allocate("delivery","order","support",1000)).toThrow();
    expect(()=>allocate("unknown","order","",0)).toThrow();
    growthService({action:"reconcile",approved:true,evidence:"One further expense",cashExpensesCents:1601,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    const unclassified={action:"allocate-cost",approved:true,sourceId:"unclassified",target:"order",
      category:"cash",amountCents:1,evidence:"Verified receipt"};
    growthService(unclassified);
    growthService(unclassified);
    expect(growthSnapshot().financial.verifiedProfitCents).toBeNull();
    expect(()=>growthService({...unclassified,purpose:"support",evidence:"Different receipt"})).toThrow();
    growthService({...unclassified,purpose:"support"});
    expect(growthSnapshot().financial.verifiedProfitCents).toBe(8399);
    expect(()=>growthService({...unclassified,purpose:"delivery"})).toThrow();
    withFinanceDatabase(db=>db.exec("ALTER TABLE growth_cost_allocations DROP COLUMN purpose"));
    expect(growthSnapshot().financial.verifiedProfitCents).toBeNull();
    expect(readFinanceDatabase(db=>db.prepare("PRAGMA table_info(growth_cost_allocations)").all()
      .some(row=>(row as {name:string}).name==="purpose"))).toBe(false);
  } finally {vi.unstubAllEnvs();fs.rmSync(home,{recursive:true,force:true});}
});
