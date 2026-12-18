import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile, agentDirectory } from "../local-config.js";
import { growthService, growthSnapshot, recordGrowthReview } from "../commerce/growth-service.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { addSalesLead, recordDemandEvidence, restartSalesDemandTest } from "../sales.js";

it("reviews the current constraint on weekly and monthly boundaries without repeating the same decision", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-strategy-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review strategy.", openRouterKey: "fixture-key" });
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    const snapshot = growthSnapshot();
    expect(snapshot.strategy).toMatchObject({
      constraint: "evidence",
      action: expect.stringContaining("Reconcile"),
      costRangeCents: [0, 0],
      stopRule: expect.any(String),
      deadline: expect.any(String),
      evidence: expect.any(Array),
    });
    recordGrowthReview(snapshot);
    recordGrowthReview();
    const db = new Database(stateFile(agentDirectory("chief-of-staff")), { readonly: true });
    try {
      const reviews = () => db.prepare("SELECT id FROM agent_jobs WHERE prompt = 'Review commercial strategy'").all();
      expect(reviews()).toHaveLength(2);
      vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
      recordGrowthReview();
      expect(reviews()).toHaveLength(3);
      vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
      recordGrowthReview();
      expect(reviews()).toHaveLength(5);
    } finally { db.close(); }
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("withdraws a demand recommendation when its verified receipt is reversed", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-strategy-reversal-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review strategy.", openRouterKey: "fixture-key" });
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    withFinanceDatabase((db, finance) => {
      finance.confirm({ reference: "fixture-sale", agent: "chief-of-staff", statementId: "fixture-bank", amountCents: 29900, receivedAt: Date.now() });
      growthAccounting(db).accept({ reference: "fixture-sale", customerId: "independent-buyer", kind: "audit", period: null,
        evidence: "Verified fixture delivery acceptance", acceptedAt: Date.now(), deliveryCostCents: 0, gstCents: 0 });
    });
    const reconcile = () => growthService({ action: "reconcile", approved: true, evidence: "Verified fixture costs",
      cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
    reconcile();
    expect(growthSnapshot().strategy.constraint).toBe("demand");
    recordGrowthReview();
    withFinance(finance => finance.reverse("fixture-sale", "chief-of-staff", "Verified fixture refund"));
    reconcile();
    const reversed = growthSnapshot();
    expect(reversed.strategy).toMatchObject({ constraint: "settlement", action: expect.stringContaining("reversed") });
    recordGrowthReview(reversed);
    recordGrowthReview();
    const db = new Database(stateFile(agentDirectory("chief-of-staff")), { readonly: true });
    try {
      expect(db.prepare("SELECT id FROM agent_jobs WHERE prompt='Review commercial strategy'").all()).toHaveLength(4);
    } finally { db.close(); }
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("uses recorded lost-sale reasons and stops an expired test without buying or contacting anyone", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-strategy-demand-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review strategy.", openRouterKey: "fixture-key" });
    withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    restartSalesDemandTest({ hypothesis: "Check distributor interest", channel: "introductions", freeOnly: true, approved: true });
    const reconcile = () => growthService({ action: "reconcile", approved: true, evidence: "Verified fixture costs",
      cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
    reconcile();
    expect(growthSnapshot().strategy.constraint).toBe("demand");
    const { lead } = addSalesLead({ organization: "Fixture distributor", sourceUrl: "https://distributor.example",
      evidence: "Fixture organisation" });
    recordDemandEvidence({ action: "record-demand-evidence", kind: "loss", leadId: lead.id,
      evidence: "Buyer said the existing spreadsheet meets the need.", approved: true });
    const lost = growthSnapshot().strategy;
    expect(lost).toMatchObject({ constraint: "fit", action: expect.stringContaining("lost-sale") });
    expect(lost.evidence.join(" ")).toContain("existing spreadsheet");
    vi.setSystemTime(new Date("2027-01-02T12:00:00Z"));
    expect(growthSnapshot().strategy).toMatchObject({ constraint: "demand", action: expect.stringContaining("ended") });
    recordGrowthReview();
    recordGrowthReview();
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("blocks exhausted funds and recommends a price review for verified loss-making work", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-strategy-cost-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review strategy.", openRouterKey: "fixture-key" });
    const budget = (seedCents: number) => withFinance(finance => finance.saveBudget({
      seedCents, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200,
    }));
    const reconcile = () => growthService({ action: "reconcile", approved: true, evidence: "Verified fixture costs",
      cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
    budget(1000);
    reconcile();
    expect(growthSnapshot().strategy).toMatchObject({ constraint: "capital", action: expect.stringContaining("available funds") });
    budget(100000);
    withFinanceDatabase((db, finance) => {
      finance.confirm({ reference: "loss-sale", agent: "chief-of-staff", statementId: "loss-bank", amountCents: 29900, receivedAt: Date.now() });
      growthAccounting(db).accept({ reference: "loss-sale", customerId: "loss-buyer", kind: "audit", period: null,
        evidence: "Verified fixture acceptance", acceptedAt: Date.now(), deliveryCostCents: 40000, gstCents: 0 });
    });
    reconcile();
    expect(growthSnapshot().strategy).toMatchObject({ constraint: "pricing", action: expect.stringContaining("price") });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
