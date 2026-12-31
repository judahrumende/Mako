import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ownerProgress, recordOwnerReceipt } from "../commerce/owner-progress.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { withFinanceDatabase } from "../manual-finance.js";

let dir:string;
let launch:number;
const claim = { reference:"INV",statementId:"Owner-entry-1",cents:10000,confirmed:true };
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),"progress-"));
  vi.stubEnv("ARCHIPELAGO_HOME",dir);
  launch=Date.now()-2000;
});
afterEach(()=>{
  vi.unstubAllEnvs();
  rmSync(dir,{recursive:true,force:true});
});
function settle(){
  withFinanceDatabase((db,finance)=>{
    finance.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:25,minimumReturnPercent:200});
    finance.confirm({reference:"INV",agent:"chief-of-staff",statementId:"Deposit",amountCents:29900,receivedAt:Date.now()-1000});
    growthAccounting(db).accept({reference:"INV",customerId:"customer",kind:"audit",period:null,evidence:"Accepted",
      acceptedAt:Date.now(),deliveryCostCents:500,gstCents:0});
  });
}
function reconcile(){
  withFinanceDatabase(db=>{
    const growth=growthAccounting(db);
    growth.reconcile({evidence:"Actual costs",cashExpensesCents:900,laborCents:1000,
      holdsCents:4000,otherCommitmentsCents:1000,reconciledAt:Date.now(),sourceFingerprint:growthCostFingerprint()!,usdRateCents:160});
    growth.allocateCost({sourceId:"delivery-receipt",target:"INV",category:"cash",purpose:"delivery",
      amountCents:500,evidence:"Delivery included in reconciled cash expenses"});
  });
}
it("reads without creating a ledger and excludes unverified earnings, seed and holds",()=>{
  expect(ownerProgress(null)).toMatchObject({available:false,revenueCents:null,paidCents:0,profitCents:null});
  expect(readdirSync(dir)).toEqual([]);
  settle();
  expect(ownerProgress(launch)).toMatchObject({available:true,revenueCents:29900,paidCents:0,profitCents:null});
  expect(()=>recordOwnerReceipt(launch,claim)).toThrow();
  reconcile();
  expect(ownerProgress(launch)).toMatchObject({profitCents:28000,payableCents:23000,paidCents:0});
  for(const fields of [{confirmed:false},{statementId:"deposit"},{statementId:"inv"},{cents:23001},{reference:"OTHER"}]){
    expect(()=>recordOwnerReceipt(launch,{...claim,...fields})).toThrow();
  }
  withFinanceDatabase(db=>db.prepare("UPDATE growth_reconciliation SET sourceFingerprint='old'").run());
  expect(ownerProgress(launch).profitCents).toBeNull();
  expect(()=>recordOwnerReceipt(launch,claim)).toThrow();
});
it("matches Owner evidence once, rejects conflicting replay, handles later reversals without rewriting the original miss",()=>{
  settle();
  reconcile();
  const before=withFinanceDatabase((_,finance)=>finance.budget());
  expect(recordOwnerReceipt(launch,claim).paidCents).toBe(10000);
  expect(recordOwnerReceipt(launch,claim).paidCents).toBe(10000);
  expect(()=>recordOwnerReceipt(launch,{...claim,cents:6000})).toThrow();
  expect(withFinanceDatabase((_,finance)=>finance.budget())).toEqual(before);
  const later=launch+8*86400000;
  expect(ownerProgress(launch,later).recovery).toBe(true);
  withFinanceDatabase((db,finance)=>{
    finance.reverse("INV","chief-of-staff","Refund");
    db.prepare("UPDATE bank_reversals SET reversedAt=?").run(later);
  });
  const progress=ownerProgress(launch,later+1);
  expect(progress).toMatchObject({revenueCents:0,paidCents:0,recovery:true});
  expect(progress.clock.milestones[0].gapAtDeadlineCents).toBe(90000);
});

it("excludes pre-launch receipts and does not silently reset progress after an evidence read failure",()=>{
  settle();
  reconcile();
  const futureLaunch=Date.now()+1000;
  expect(ownerProgress(futureLaunch,futureLaunch+1000).payableCents).toBe(0);
  expect(()=>recordOwnerReceipt(futureLaunch,claim,futureLaunch+1000)).toThrow();
  recordOwnerReceipt(launch,claim);
  withFinanceDatabase(db=>db.exec("ALTER TABLE owner_earnings RENAME COLUMN deposit TO unavailable"));
  expect(ownerProgress(launch,launch+8*86400000)).toMatchObject({available:false,recovery:false,payableCents:0});
});

it("keeps dashboard progress usable when a persisted launch has no representable deadline",()=>{
  const progress=ownerProgress(8_640_000_000_000_000);
  expect(progress).toMatchObject({available:false,profitDeadline:null,recovery:false,payableCents:0});
  expect(progress.clock.status).toBe("setup");
  const nearEdge=8_640_000_000_000_000-120*86_400_000;
  const edgeProgress=ownerProgress(nearEdge,nearEdge);
  expect(edgeProgress).toMatchObject({available:false,profitDeadline:null,recovery:false,payableCents:0});
  expect(edgeProgress.clock.status).toBe("setup");
});

it("protects the verified payout minimum before exposing saved growth authority", async()=>{
  const { operationStore } = await import("../commerce/commercial-store.js");
  const { growthAccountingReads } = await import("../growth-accounting.js");
  settle();
  reconcile();
  operationStore(true,db=>db.prepare("INSERT INTO operation(id,launch,enabled,revision,binding,lastCheck,report) VALUES(1,?,1,1,'test',NULL,NULL)").run(launch));
  const growth=()=>withFinanceDatabase((db,finance)=>growthAccountingReads(db).capital(finance.budget(),growthCostFingerprint(),Date.now()));
  expect(growth().growthAvailableCents).toBe(0);
  recordOwnerReceipt(launch,claim);
  expect(growth().growthAvailableCents).toBe(0);
});

it("uses the saved share only after payout, protects zero, and closes growth on reversal", async()=>{
  const { operationStore } = await import("../commerce/commercial-store.js");
  const { growthAccountingReads } = await import("../growth-accounting.js");
  settle();
  withFinanceDatabase((db,finance)=>{
    finance.confirm({reference:"BIG",agent:"chief-of-staff",statementId:"BIG-DEPOSIT",amountCents:200000,receivedAt:Date.now()-1000});
    growthAccounting(db).accept({reference:"BIG",customerId:"other",kind:"audit",period:null,evidence:"Accepted",
      acceptedAt:Date.now(),deliveryCostCents:0,gstCents:0});
  });
  reconcile();
  operationStore(true,db=>db.prepare("INSERT INTO operation(id,launch,enabled,revision,binding,lastCheck,report) VALUES(1,?,1,1,'test',NULL,NULL)").run(launch));
  const growth=()=>withFinanceDatabase((db,finance)=>growthAccountingReads(db).capital(finance.budget(),growthCostFingerprint(),Date.now()));
  expect(growth().growthAllocationCents).toBe(0);
  recordOwnerReceipt(launch,{reference:"BIG",statementId:"PAYOUT-BIG",cents:100000,confirmed:true});
  expect(growth().growthAllocationCents).toBe(30750);
  expect(ownerProgress(launch).payableCents).toBe(0);
  withFinanceDatabase((_,finance)=>finance.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:0,minimumReturnPercent:200}));
  expect(growth().growthAllocationCents).toBe(0);
  withFinanceDatabase((_,finance)=>finance.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:75,minimumReturnPercent:200}));
  expect(growth().growthAllocationCents).toBe(92250);
  withFinanceDatabase((_,finance)=>finance.reverse("BIG","chief-of-staff","Refund"));
  expect(growth().growthAllocationCents).toBe(0);
  expect(ownerProgress(launch).paidCents).toBe(0);
});
