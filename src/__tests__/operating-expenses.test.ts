import { expect, it } from "vitest";
import { payoutAllocation } from "../operating-expenses.js";

const day = 86_400_000;
const start = Date.UTC(2026, 0, 1);
it("protects cumulative payouts before allocating eligible surplus", () => {
  const result = payoutAllocation({ startedAt: start, now: start + 30 * day, eligibleCents: 2_000_000,
    verifiedPayoutCents: 0, growthPercent: 30 });
  expect(result).toMatchObject({ minimumCents: 1_000_000, outstandingCents: 1_000_000,
    ownerCents: 1_500_000, growthCents: 300_000, reserveCents: 200_000, discretionaryCents: 0 });
  expect(payoutAllocation({ startedAt: start, now: start + 30 * day, eligibleCents: 2_000_000,
    verifiedPayoutCents: 1_000_000, growthPercent: 30, growthSpentCents: 30_000 }))
    .toMatchObject({ ownerCents: 1_500_000, growthCents: 300_000, discretionaryCents: 270_000 });
});
it("counts prior verified payouts once and respects lower growth caps and missed targets", () => {
  expect(payoutAllocation({ startedAt: start, now: start + 30 * day, eligibleCents: 500_000,
    verifiedPayoutCents: 100_000, growthPercent: 10 }))
    .toMatchObject({ minimumCents: 1_000_000, outstandingCents: 900_000, ownerCents: 500_000,
      growthCents: 0, discretionaryCents: 0, shortfallCents: 500_000 });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";
import { withFinance } from "../manual-finance.js";
import { confirmOperatingMandate } from "../operating-mandate.js";
import { requestOperatingExpense, decideOperatingExpense, operatingExpensePosition, settleOperatingExpense, cancelExpenseReservation } from "../operating-expense-service.js";

it("holds a shortfall once and prevents two requests from reserving the same funds", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "expense-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion: 3, terms: {
      research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
      openAi: true, tavily: false, agentMail: false, inboundOnly: true,
      monthlyAudCents: 5000, monthlyUsdCents: 0, reserveAudCents: 1000, growthPercent: 30,
    } });
    withFinance(finance => finance.saveBudget({ seedCents: 2200, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 }));
    withFinanceDatabase(db => growthAccounting(db).reconcile({ evidence: "fixture reconciliation",
      cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0,
      reconciledAt: Date.now(), sourceFingerprint: growthCostFingerprint()!, usdRateCents: 150 }));
    const request = { id: "hosting-1", service: "Hosting", purpose: "Keep service running", scope: "fleet",
      agent: "chief-of-staff", currency: "AUD", amountCents: 1200, capCents: 1200 };
    requestOperatingExpense({ ...request, id: "other", amountCents: 500 });
    expect(decideOperatingExpense("other", "approved")).toMatchObject({ status: "reserved" });
    requestOperatingExpense(request);
    requestOperatingExpense(request);
    expect(decideOperatingExpense(request.id, "approved")).toMatchObject({ status: "requested", gapCents: 500 });
    expect(operatingExpensePosition()?.expenses).toHaveLength(2);
    cancelExpenseReservation("other", true);
    expect(decideOperatingExpense(request.id, "approved")).toMatchObject({ status: "reserved" });
    requestOperatingExpense({ ...request, id: "hosting-2" });
    expect(decideOperatingExpense("hosting-2", "approved")).toMatchObject({ status: "requested", gapCents: 1200 });
    settleOperatingExpense(request.id, "bank-statement-1");
    settleOperatingExpense(request.id, "bank-statement-1");
    expect(operatingExpensePosition()?.spentCents).toBe(1200);
  } finally { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); }
});

import { withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { growthProposalAuthority } from "../commerce/growth-service.js";
import { recordFixtureOwnerPayout as recordOwnerPayout, reverseFixtureOwnerPayout as reverseOwnerPayout } from "./fixtures/owner-payout.js";

it("protects the Owner allocation when a funded expense settles, and restores the gate after a reversal", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "payout-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  try {
    confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion: 3, terms: {
      research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
      openAi: true, tavily: false, agentMail: false, inboundOnly: true,
      monthlyAudCents: 5000, monthlyUsdCents: 0, reserveAudCents: 1000, growthPercent: 30,
    } });
    withFinance(finance => {
      finance.saveBudget({ seedCents: 100000, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 });
      finance.saveBank({ name: "Fixture owner", bsb: "123456", accountNumber: "123456" });
    });
    vi.setSystemTime(new Date("2026-01-10T00:00:00Z"));
    withFinanceDatabase((db, finance) => {
      finance.confirm({ reference: "fixture-sale", agent: "chief-of-staff", statementId: "fixture-sale",
        amountCents: 2_000_000, receivedAt: Date.now() });
      const growth = growthAccounting(db);
      growth.accept({ reference: "fixture-sale", customerId: "fixture-buyer", kind: "audit", period: null,
        evidence: "fixture acceptance", acceptedAt: Date.now(), deliveryCostCents: 0, gstCents: 0 });
      growth.reconcile({ evidence: "fixture reconciliation", cashExpensesCents: 0, laborCents: 0,
        holdsCents: 0, otherCommitmentsCents: 0, reconciledAt: Date.now(), sourceFingerprint: growthCostFingerprint()!,
        usdRateCents: 150 });
    });
    expect(operatingExpensePosition()?.allocation).toMatchObject({ ownerCents: 1_500_000, growthCents: 300_000, reserveCents: 200_000 });
    expect(operatingExpensePosition()?.availableCents).toBe(99000);
    expect(growthProposalAuthority().growthAllocationCents).toBe(0);
    recordOwnerPayout({ id: "fixture-payout", amountCents: 1_000_000, at: Date.now(), evidence: "fixture bank receipt", verified: true });
    expect(growthProposalAuthority().growthAllocationCents).toBe(300_000);
    const request = { id: "fixture-expense", service: "Hosting", purpose: "Hosting", scope: "fleet",
      agent: "chief-of-staff", currency: "AUD", amountCents: 30_000, capCents: 30_000 };
    // A tighter monthly ceiling prevents an over-budget expense.
    expect(() => { requestOperatingExpense(request); decideOperatingExpense(request.id, "approved"); }).toThrow(/ceiling/i);
    confirmOperatingMandate({ confirm: true, expectedRevision: 1, policyVersion: 3, terms: {
      research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
      openAi: true, tavily: false, agentMail: false, inboundOnly: true,
      monthlyAudCents: 30_000, monthlyUsdCents: 0, reserveAudCents: 1000, growthPercent: 30,
    } });
    expect(decideOperatingExpense(request.id, "approved")).toMatchObject({ status: "reserved", funding: "growth" });
    settleOperatingExpense(request.id, "fixture hosting statement");
    expect(operatingExpensePosition()?.allocation.ownerCents).toBe(1_500_000);
    expect(operatingExpensePosition()?.availableCents).toBe(270_000);
    reverseOwnerPayout("fixture-payout", "fixture bank reversal");
    expect(growthProposalAuthority().growthAllocationCents).toBe(0);
    expect(operatingExpensePosition()?.availableCents).toBe(0);
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); }
});

import { approveRecurringExpense, cancelExpenseRenewal, processExpenseRenewals } from "../operating-expense-service.js";

it("reserves an approved renewal once, stops future requests and never invents settlement", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "renewal-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  try {
    confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion: 3, terms: {
      research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
      openAi: true, tavily: false, agentMail: false, inboundOnly: true,
      monthlyAudCents: 5000, monthlyUsdCents: 0, reserveAudCents: 1000, growthPercent: 30,
    } });
    withFinance(finance => finance.saveBudget({ seedCents: 10000, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 }));
    const dueAt = Date.UTC(2026, 0, 2);
    requestOperatingExpense({ id: "hosting", service: "Hosting", purpose: "Host", scope: "fleet", agent: "chief-of-staff",
      currency: "AUD", amountCents: 100, capCents: 100, dueAt });
    expect(approveRecurringExpense("hosting", "monthly")).toMatchObject({ status: "reserved" });
    settleOperatingExpense("hosting", "first-statement");
    vi.setSystemTime(dueAt);
    processExpenseRenewals();
    processExpenseRenewals();
    const position = operatingExpensePosition();
    expect(position?.expenses).toHaveLength(2);
    expect(position?.expenses[1]).toMatchObject({ status: "reserved", funding: "seed" });
    expect(position?.spentCents).toBe(100);
    settleOperatingExpense(position!.expenses[1].id, "second-statement");
    cancelExpenseRenewal("hosting");
    vi.setSystemTime(Date.UTC(2026, 1, 2));
    processExpenseRenewals();
    expect(operatingExpensePosition()?.expenses).toHaveLength(2);
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); }
});

import { reverseOperatingExpense } from "../operating-expense-service.js";

it("records a full verified expense refund once in the month received and restores only its funding", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "expense-refund-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  try {
    confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion: 3, terms: {
      research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
      openAi: true, tavily: false, agentMail: false, inboundOnly: true,
      monthlyAudCents: 5000, monthlyUsdCents: 0, reserveAudCents: 1000, growthPercent: 30,
    } });
    withFinance(finance => finance.saveBudget({ seedCents: 2200, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 }));
    withFinanceDatabase(db => growthAccounting(db).reconcile({ evidence: "fixture reconciliation",
      cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0,
      reconciledAt: Date.now(), sourceFingerprint: growthCostFingerprint()!, usdRateCents: 150 }));
    const request = { id: "hosting", service: "Hosting", purpose: "Host", scope: "fleet", agent: "chief-of-staff",
      currency: "AUD", amountCents: 1200, capCents: 1200 };
    requestOperatingExpense(request);
    decideOperatingExpense("hosting", "approved");
    settleOperatingExpense("hosting", "payment-1");
    vi.setSystemTime(new Date("2026-02-02T00:00:00Z"));
    const refund = { id: "hosting", amountCents: 1200, currency: "AUD" as const, at: Date.now(), evidence: "refund-1", verified: true };
    expect(() => reverseOperatingExpense({ ...refund, amountCents: 1199 })).toThrow();
    expect(() => reverseOperatingExpense({ ...refund, verified: false })).toThrow();
    reverseOperatingExpense(refund);
    reverseOperatingExpense(refund);
    expect(() => reverseOperatingExpense({ ...refund, evidence: "other-refund" })).toThrow();
    expect(operatingExpensePosition()).toMatchObject({ spentCents: 0, availableCents: 1200 });
    expect(operatingExpensePosition()?.monthly).toEqual(expect.arrayContaining([
      expect.objectContaining({ month: "2026-01", expensesCents: 1200 }),
      expect.objectContaining({ month: "2026-02", expensesCents: -1200 }),
    ]));
    requestOperatingExpense({ ...request, id: "hosting-2" });
    decideOperatingExpense("hosting-2", "approved");
    expect(() => settleOperatingExpense("hosting-2", "refund-1")).toThrow(/evidence/i);
    expect(() => settleOperatingExpense("hosting-2", "payment-1")).toThrow(/evidence/i);
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); }
});
