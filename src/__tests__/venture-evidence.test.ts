import { createConfiguredAgent } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { reconcileVentures } from "../commerce/ventures.js";
import { ventureEvidence } from "../commerce/venture-evidence.js";
import { growthService, growthSnapshot } from "../commerce/growth-service.js";
import { withFinance } from "../manual-finance.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";

it("checks all approved trials, holds uncertain quotes and omits private content", () => {
  const home = mkdtempSync(join(tmpdir(), "venture-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    expect(ventureEvidence(Date.now())).toEqual([]);
    const now = Date.now();
    withSales(db => db.transaction(() => {
      demandStore(db);
      const insert = db.prepare(`INSERT INTO demand_experiments
        (hypothesis,market,channel,startedAt,closedAt,timeLimitMinutes) VALUES ('private','private','inbound',?,?,60)`);
      for (let i=0;i<3000;i++) insert.run(now - 4*86400000, now);
      db.prepare("INSERT INTO demand_time VALUES ('time',1,20,'private')").run();
      for (let i=0;i<10;i++) {
        db.prepare(`INSERT INTO sales_leads (id,organization,sourceUrl,evidence,discoveredAt,stage)
          VALUES (?,'private',?,'private',?,'qualified')`).run(String(i),"https://example.invalid/"+i,now-2000);
        db.prepare(`INSERT INTO sales_messages (id,leadId,subject,body,state,createdAt,sentAt)
          VALUES (?,?,'private','private','sent',?,?)`).run(String(i),String(i),now-2000,now-1000);
        db.prepare("INSERT INTO demand_quotes VALUES (?,1,?,29900,'private',?)").run(String(i),String(i),now-10);
      }
    })());
    expect(ventureEvidence(now)).toEqual([]);
    withSales(db => db.prepare("UPDATE demand_experiments SET closedAt=NULL WHERE id=1").run());
    withSales(db => db.prepare("UPDATE sales_messages SET state='unconfirmed' WHERE id='1'").run());
    const uncertain = ventureEvidence(now);
    expect(uncertain).toHaveLength(1);
    reconcileVentures(uncertain,now);
    withSales(db => db.prepare("UPDATE sales_messages SET state='sent' WHERE id='1'").run());
    expect(ventureEvidence(now)[0].netCents).toBeNull();
    withSales(db => db.prepare("UPDATE demand_experiments SET closedAt=? WHERE id=1").run(now));
    withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
    growthService({action:"reconcile",approved:true,evidence:"Confirmed fixture costs",cashExpensesCents:0,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    const growth = growthSnapshot();
    const results = ventureEvidence(Date.now(), growth);
    expect(results).toHaveLength(1);
    expect(JSON.stringify(results)).not.toContain("private");
    expect(results[0]).toMatchObject({key:"demand:1",exposure:10,netCents:0,pending:false,completed:true});
    expect(results[0].stopped).toBe(true);
    expect(ventureEvidence(Date.now(), {...growth,unallocatedLabor:1})[0].netCents).toBeNull();
    growthService({action:"reconcile",approved:true,evidence:"Confirmed expense",cashExpensesCents:5,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    const allocate = {action:"allocate-cost",approved:true,target:"test:1",category:"cash",
      sourceId:"fixture",amountCents:5,evidence:"Confirmed acquisition cost"};
    expect(() => growthService({...allocate,target:"test:3001"})).toThrow("existing order or experiment");
    growthService(allocate);
    expect(ventureEvidence(Date.now())[0].netCents).toBe(-5);
    withSales(db => db.prepare("UPDATE sales_messages SET state='unconfirmed' WHERE id='1'").run());
    expect(ventureEvidence(Date.now(),growth)[0]).toMatchObject({exposure:9,pending:true,netCents:null,completed:false});
  } finally {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});

it("requires closed funding and verified fulfillment to archive a funded team", async () => {
  const home = mkdtempSync(join(tmpdir(), "venture-team-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const id="mira", jobId="approved-mira", instructions="Check approved inputs.";
    const assignment={method:9,plan:1,revision:"v1",procedure:"Check exceptions",lessons:[],workerCapUsdCents:100};
    await createConfiguredAgent({id,name:id,instructions,openRouterKey:"fixture",
      businessAssignment:assignment,proposalJobId:jobId});
    withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
    growthService({action:"reconcile",approved:true,evidence:"Fixture reconciliation",cashExpensesCents:0,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    withFinanceDatabase(db=>{
      db.exec("CREATE TABLE worker_approvals(jobId TEXT PRIMARY KEY,agentId TEXT,request TEXT,assignment TEXT,reference TEXT,reserved INTEGER,confirmedAt INTEGER,retiredAt INTEGER)");
      const request={id,name:id,instructions,provider:"openai",approval:{jobId,fingerprint:"abc",lessonIds:[],method:9,plan:1}};
      db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,?,NULL)").run(jobId,id,JSON.stringify(request),JSON.stringify(assignment),id,1);
      db.prepare("INSERT INTO growth_worker_commitments VALUES(?,?,?,100,0,NULL,NULL)").run(jobId,id,id);
    });
    const initial = ventureEvidence(Date.now());
    expect(initial[0]).toMatchObject({key:"method-9-plan-1-v1",managerId:id,pending:true,netCents:null});
    reconcileVentures(initial,Date.now());
    withFinanceDatabase(db=>db.prepare("UPDATE growth_worker_commitments SET closedAt=?").run(Date.now()));
    const snapshot = growthSnapshot();
    expect(ventureEvidence(Date.now(),snapshot)).toEqual([]);
    const fulfilled = {...snapshot,orders:[{id:"order",leadId:"lead",orderId:"order",replyId:"reply",
      kind:"audit" as const,period:null,invoiceId:id,amountCents:29900,deliveryReceipt:"receipt",
      paid:true,accepted:true,gstCents:0}]};
    const resolved = ventureEvidence(Date.now(),fulfilled);
    expect(resolved[0]).toMatchObject({managerId:id,pending:false,resolved:true,netCents:null});
    expect(reconcileVentures(resolved,Date.now())).toMatchObject({retired:1,profitable:0});
  } finally {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
