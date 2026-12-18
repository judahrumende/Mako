import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { withFinanceDatabase, withFinance } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { confirmOperatingMandate } from "../operating-mandate.js";
import { growthProposalAuthority } from "../commerce/growth-service.js";
import { decideOperatingExpense, operatingExpensePosition, requestOperatingExpense, settleOperatingExpense } from "../operating-expense-service.js";
import { recordFixtureOwnerPayout, reverseFixtureOwnerPayout } from "./fixtures/owner-payout.js";

it("releases only month-one earned surplus after verified receipt, without reusing it on replay or reversal", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "eligible-surplus-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers({ toFake: ["Date"] });
  const launch = Date.parse("2026-01-01T00:00:00Z");
  vi.setSystemTime(launch);
  const terms = { research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
    openAi: true, tavily: false, agentMail: false, inboundOnly: true, monthlyAudCents: 30_000,
    monthlyUsdCents: 0, reserveAudCents: 1000, growthPercent: 30 };
  const expense = { id: "hosting", service: "Hosting", purpose: "Hosting", scope: "fleet",
    agent: "chief-of-staff", currency: "AUD", amountCents: 30_000, capCents: 30_000 };
  function reconcile() {
    withFinanceDatabase(db => growthAccounting(db).reconcile({
      evidence: "Fixture reconciliation", cashExpensesCents: 0, laborCents: 0, holdsCents: 0,
      otherCommitmentsCents: 0, reconciledAt: Date.now(), sourceFingerprint: growthCostFingerprint()!, usdRateCents: 150,
    }));
  }
  function accept(reference: string, amountCents: number) {
    withFinanceDatabase((db, finance) => {
      finance.confirm({ reference, agent: "chief-of-staff", statementId: reference, amountCents, receivedAt: Date.now() });
      growthAccounting(db).accept({ reference, customerId: reference, kind: "audit", period: null,
        evidence: "Fixture acceptance", acceptedAt: Date.now(), deliveryCostCents: 0, gstCents: 0 });
    });
    reconcile();
  }
  try {
    confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion: 3, terms });
    withFinance(finance => {
      finance.saveBudget({ seedCents: 1000, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 });
      finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
      finance.confirm({ reference: "unaccepted", agent: "chief-of-staff", statementId: "unaccepted",
        amountCents: 2_000_000, receivedAt: Date.now() });
    });
    vi.setSystemTime(launch + 30 * 86_400_000);
    accept("first", 400_000);
    expect(operatingExpensePosition()?.allocation).toMatchObject({
      minimumCents: 1_000_000, ownerCents: 400_000, growthCents: 0, reserveCents: 0, shortfallCents: 600_000,
    });
    expect(growthProposalAuthority().growthAllocationCents).toBe(0);
    requestOperatingExpense(expense);
    expect(decideOperatingExpense(expense.id, "approved")).toMatchObject({ status: "requested", gapCents: 30_000 });

    accept("second", 1_600_000);
    expect(operatingExpensePosition()?.allocation).toMatchObject({
      ownerCents: 1_500_000, growthCents: 300_000, reserveCents: 200_000,
    });
    expect(growthProposalAuthority().growthAllocationCents).toBe(0);
    recordFixtureOwnerPayout({ id: "minimum", amountCents: 1_000_000, at: Date.now(), evidence: "fixture", verified: true });
    expect(growthProposalAuthority().growthAllocationCents).toBe(300_000);
    expect(decideOperatingExpense(expense.id, "approved")).toMatchObject({ status: "reserved", funding: "growth" });
    settleOperatingExpense(expense.id, "hosting-paid");
    settleOperatingExpense(expense.id, "hosting-paid");
    expect(operatingExpensePosition()?.allocation.ownerCents).toBe(1_500_000);
    expect(operatingExpensePosition()?.availableCents).toBe(270_000);
    expect(decideOperatingExpense(expense.id, "approved")).toMatchObject({ status: "settled" });
    accept("second", 1_600_000);
    expect(operatingExpensePosition()?.availableCents).toBe(270_000);
    confirmOperatingMandate({ confirm: true, expectedRevision: 1, policyVersion: 3,
      terms: { ...terms, growthPercent: 10 } });
    expect(growthProposalAuthority().growthAllocationCents).toBe(100_000);
    expect(operatingExpensePosition()?.availableCents).toBe(70_000);
    requestOperatingExpense({ ...expense, id: "too-large", amountCents: 70_001, capCents: 70_001 });
    expect(decideOperatingExpense("too-large", "approved")).toMatchObject({ status: "requested", gapCents: 1 });
    reverseFixtureOwnerPayout("minimum", "Fixture return");
    expect(growthProposalAuthority().growthAllocationCents).toBe(0);
    expect(operatingExpensePosition()?.availableCents).toBe(0);

    withFinance(finance => finance.reverse("second", "chief-of-staff", "Fixture refund"));
    expect(growthProposalAuthority().growthAllocationCents).toBe(0);
    expect(operatingExpensePosition()?.availableCents).toBe(0);
    requestOperatingExpense({ ...expense, id: "after-refund" });
    expect(decideOperatingExpense("after-refund", "approved")).toMatchObject({ status: "requested" });
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
