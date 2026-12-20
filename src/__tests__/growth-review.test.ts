import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { agentDirectory } from "../fleet-paths.js";
import { JobStore } from "../state/jobs.js";
import { work } from "../agent/worker.js";
import { growthReviewPrompt, growthService, growthSnapshot, recordGrowthReview } from "../commerce/growth-service.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";

it("records growth decisions without spending on inference or invalidating a fresh cost review", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-review-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review growth.", openRouterKey: "fixture-key" });
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    const reconciliation = { action: "reconcile", approved: true, evidence: "Verified fixture costs",
      cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 };
    growthService(reconciliation);
    growthService(reconciliation);
    recordGrowthReview();
    const file = stateFile(agentDirectory("chief-of-staff"));
    let db = new Database(file);
    try {
      const jobs = new JobStore(db);
      const rows = db.prepare<[], { state: string; output: string }>("SELECT state,output FROM agent_jobs WHERE prompt=?").all(growthReviewPrompt);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ state: "succeeded", output: expect.stringContaining("No model inference was needed") });
      jobs.enqueueOnce("sales-legacy-growth-review", growthReviewPrompt);
    } finally {
      db.close();
    }
    expect(await work("chief-of-staff")).toMatchObject({ state: "succeeded", jobId: "sales-legacy-growth-review" });
    db = new Database(file);
    try {
      expect(db.prepare("SELECT COUNT(*) AS count FROM provider_usage").get()).toMatchObject({ count: 0 });
      const jobs = new JobStore(db);
      jobs.enqueueOnce("sales-previously-rejected-review", growthReviewPrompt);
      db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,job_id,purpose,model,status)
        VALUES (?,?,?,'agent_turn','fixture','rejected')`).run("prior-rejection", new Date().toISOString(), "sales-previously-rejected-review");
    } finally {
      db.close();
    }
    expect(await work("chief-of-staff")).toMatchObject({ state: "succeeded", jobId: "sales-previously-rejected-review" });
    db = new Database(file);
    try {
      expect(db.prepare("SELECT attempt_id,status FROM provider_usage ORDER BY started_at").all())
        .toEqual([{ attempt_id: "prior-rejection", status: "rejected" }]);
    } finally {
      db.close();
    }
    expect(growthSnapshot()).toMatchObject({reconciled:true,financial:{currency:"AUD",verifiedProfitCents:0,
      sharedOrUnallocatedCents:0}});
    withFinanceDatabase((db, finance) => {
      growthAccounting(db).reserveWorker("fixture-reservation", "reserved-worker", "fixture-order", 500);
      expect(() => finance.saveBudget({ seedCents: 1200, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }))
        .toThrow("existing growth commitments");
      expect(finance.budget()).toMatchObject({ seedCents: 2000, reserveShortfallCents: 0 });
    });
    await createConfiguredAgent({ id: "idle-worker", name: "Idle worker", instructions: "Wait.", openRouterKey: "fixture-worker" });
    expect(growthSnapshot().reconciled).toBe(true);
    db = new Database(file);
    try {
      db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos)
        VALUES (?,?,'agent_turn','fixture','actual',?)`).run("new-charge", new Date().toISOString(), 1000000);
    } finally {
      db.close();
    }
    expect(growthSnapshot()).toMatchObject({ reconciled: false, growthAvailableCents: 0, availableCents: 0,
      financial:{verifiedProfitCents:null} });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
