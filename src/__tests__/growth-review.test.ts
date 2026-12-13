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
import { recordDemandEvidence, restartSalesDemandTest } from "../sales.js";
import * as businessSales from "../integrations/business-sales.js";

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
    expect(growthSnapshot().reconciled).toBe(true);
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
    expect(growthSnapshot()).toMatchObject({ reconciled: false, growthAvailableCents: 0, availableCents: 0 });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("reports an expired experiment as stopped without inventing complete costs or contribution", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-experiment-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  try {
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    restartSalesDemandTest({ hypothesis: "Try a bounded distributor audit", channel: "buyer-requests", approved: true });
    vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));

    const snapshot = growthService();
    expect(snapshot.experimentEconomics[0]).toMatchObject({
      id: 1,
      hypothesis: "Try a bounded distributor audit",
      channel: "buyer-requests",
      metrics: {
        research: 0,
        buyerRequests: 0,
        discoveredOrganizations: 0,
        permissionedOrganizations: 0,
        respondedOrganizations: 0,
        conversations: 0,
        offers: 0,
        acceptedQuotes: 0,
        acceptedSales: 0,
        refundedOrders: 0,
        refundsCents: 0,
        repeatBuyers: 0,
      },
      costs: { complete: false, acquisitionCents: null, contributionBeforeSharedCostsCents: null },
      recommendation: { action: "stop", reason: "The 14-day discovery test ended." },
    });
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("keeps a zero-tool pilot distinct from an exhausted paid allowance", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-growth-funding-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const initialTools = businessSales.businessSalesStatus();
    const tools = vi.spyOn(businessSales, "businessSalesStatus").mockReturnValue({
      ...initialTools, connected: true, enabled: true, allowanceMills: 1000, reservedMills: 1000,
      pending: null, costs: { ...initialTools.costs, search: 8 },
    });
    restartSalesDemandTest({ hypothesis: "Use the approved paid search allowance", channel: "introductions", approved: true });
    growthService({ action: "reconcile", approved: true, evidence: "Verified test expenses", cashExpensesCents: 0,
      laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
    const paid = growthService().experimentEconomics[0];
    expect(paid.limits.businessCeilingMills).toBe(1000);
    expect(paid).toMatchObject({
      costs: { complete: true },
      limits: { businessToolFunding: "exhausted" },
      recommendation: { action: "blocked", reason: "The approved business-tool ceiling is exhausted." },
    });

    recordDemandEvidence({ action: "close-demand-test", approved: true, evidence: "Owner closes the paid test before starting a distinct pilot." });
    restartSalesDemandTest({ hypothesis: "Try a free, zero-tool pilot", channel: "introductions", freeOnly: true, approved: true });
    growthService({ action: "reconcile", approved: true, evidence: "Verified zero-tool pilot costs", cashExpensesCents: 0,
      laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
    const free = growthService().experimentEconomics[0];
    expect(free).toMatchObject({
      costs: { complete: true },
      limits: { businessCeilingMills: 1000, businessToolFunding: "free" },
      recommendation: { action: "continue", reason: "Continue the free pilot without paid business-tool spend." },
    });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
