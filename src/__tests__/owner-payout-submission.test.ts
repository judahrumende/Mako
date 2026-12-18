import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { confirmOperatingMandate } from "../operating-mandate.js";
import { financePosition } from "../finance-position.js";
import { operatingExpensePosition, prepareOwnerPayout, submitSimulatedOwnerPayout, reconcileOwnerPayout } from "../operating-expense-service.js";

let home: string;
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllEnvs();
  if (home) fs.rmSync(home, { recursive: true, force: true });
});
function setup() {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "payout-submit-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = Date.parse("2028-01-31T12:00:00Z");
  vi.setSystemTime(now);
  confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion: 3, terms: {
    research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
    openAi: true, tavily: false, agentMail: false, inboundOnly: true,
    monthlyAudCents: 5000, monthlyUsdCents: 0, reserveAudCents: 1000, growthPercent: 30,
  } });
  withFinanceDatabase((db, finance) => {
    finance.saveBudget({ seedCents: 1000, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 });
    finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
    finance.confirm({ reference: "sale", agent: "chief-of-staff", statementId: "sale-statement", amountCents: 2_000_000, receivedAt: now });
    const growth = growthAccounting(db);
    growth.accept({ reference: "sale", customerId: "buyer", kind: "audit", period: null, evidence: "accepted", acceptedAt: now, deliveryCostCents: 0, gstCents: 0 });
    growth.reconcile({ evidence: "reconciled", cashExpensesCents: 0, laborCents: 0, holdsCents: 0,
      otherCommitmentsCents: 0, reconciledAt: now, sourceFingerprint: growthCostFingerprint()!, usdRateCents: 150 });
  });
  const bank = { mode: "simulation" as const, verifiedDestination: "123456:123456789",
    perTransferLimitCents: 200_000, dailyRemainingCents: 200_000, availableCents: 2_000_000 };
  return { bank };
}

it("prepares a unique authorised simulated payout, preserves pending status on replay and never records a receipt", () => {
  const { bank } = setup();
  const request = { id: "payout-1", amountCents: 100_000, confirm: true };
  expect(prepareOwnerPayout(request, bank)).toMatchObject({ id: "payout-1", status: "prepared", amountCents: 100_000 });
  expect(submitSimulatedOwnerPayout(request.id, bank)).toMatchObject({ id: request.id, status: "pending", mode: "simulation" });
  expect(submitSimulatedOwnerPayout(request.id, bank)).toMatchObject({ id: request.id, status: "pending" });
  expect(operatingExpensePosition()?.verifiedPayoutCents).toBe(0);
});

it("blocks missing authority, unverified or changed destinations and insufficient cash or bank limits", () => {
  const { bank } = setup();
  const request = { id: "blocked", amountCents: 100_000, confirm: true };
  expect(() => prepareOwnerPayout({ ...request, confirm: false }, bank)).toThrow(/authority/);
  expect(() => prepareOwnerPayout(request, { ...bank, verifiedDestination: null })).toThrow(/destination/);
  expect(() => prepareOwnerPayout(request, { ...bank, verifiedDestination: "other" })).toThrow(/destination/);
  expect(() => prepareOwnerPayout(request, { ...bank, availableCents: 99_999 })).toThrow(/cash/);
  expect(() => prepareOwnerPayout(request, { ...bank, perTransferLimitCents: 99_999 })).toThrow(/limits/);
  expect(() => prepareOwnerPayout(request, { ...bank, dailyRemainingCents: 99_999 })).toThrow(/limits/);
  prepareOwnerPayout(request, bank);
  expect(() => submitSimulatedOwnerPayout(request.id, { ...bank, verifiedDestination: "other" })).toThrow(/destination/);
  expect(() => submitSimulatedOwnerPayout(request.id, { ...bank, availableCents: 1 })).toThrow(/cash/);
  expect(() => submitSimulatedOwnerPayout(request.id, { ...bank, dailyRemainingCents: 1 })).toThrow(/limits/);
  expect(operatingExpensePosition()?.simulatedPayouts).toMatchObject([{ id: "blocked", status: "prepared", mode: "simulation" }]);
  expect(operatingExpensePosition()?.verifiedPayoutCents).toBe(0);
});

it("prevents identity reuse and reserves simulated cash and daily limits across distinct submissions", () => {
  const { bank } = setup();
  const request = { id: "first", amountCents: 100_000, confirm: true };
  const limited = { ...bank, dailyRemainingCents: 150_000 };
  prepareOwnerPayout(request, limited);
  expect(() => prepareOwnerPayout({ ...request, amountCents: 100_001 }, limited)).toThrow(/identity/);
  submitSimulatedOwnerPayout("first", limited);
  prepareOwnerPayout({ ...request, id: "second" }, bank);
  expect(() => submitSimulatedOwnerPayout("second", limited)).toThrow(/limits/);
  expect(() => prepareOwnerPayout({ ...request, id: "third" }, { ...bank, availableCents: 199_999 })).toThrow(/cash/);
  expect(operatingExpensePosition()?.verifiedPayoutCents).toBe(0);
});

it("requires current authority and rechecks saved destination and verification freshness before submission", () => {
  const { bank } = setup();
  prepareOwnerPayout({ id: "prepared", amountCents: 100_000, confirm: true }, bank);
  withFinanceDatabase((_db, finance) => finance.saveBank({ name: "Changed", bsb: "654321", accountNumber: "987654321" }));
  expect(() => submitSimulatedOwnerPayout("prepared", bank)).toThrow(/destination/);
  const changed = { ...bank, verifiedDestination: "654321:987654321" };
  expect(() => submitSimulatedOwnerPayout("prepared", changed)).toThrow(/authority or destination changed/);
  vi.setSystemTime(Date.now() + 91 * 86_400_000);
  expect(() => submitSimulatedOwnerPayout("prepared", changed)).toThrow(/destination/);
  fs.rmSync(path.join(home, "operating-mandate.db"));
  expect(() => submitSimulatedOwnerPayout("prepared", changed)).toThrow(/mandate/);
});

it("matches independent credit to a submitted transfer and releases its hold once", () => {
  const { bank } = setup();
  const request = { id: "submitted", amountCents: 100_000, confirm: true };
  prepareOwnerPayout(request, bank);
  const statement = { statementId: "debit-1", transferId: request.id, destination: bank.verifiedDestination!,
    currency: "AUD", kind: "debit", at: Date.now(), amountCents: request.amountCents };
  const record = (row: typeof statement, source: "business" | "owner") =>
    reconcileOwnerPayout({ verifiedOwnerDestination: () => bank.verifiedDestination,
      businessStatement: () => source === "business" ? row : null,
      ownerStatement: () => source === "owner" ? row : null }, source, row.statementId);
  expect(() => record(statement, "business")).toThrow(/submitted/);
  submitSimulatedOwnerPayout(request.id, bank);
  expect(() => record({ ...statement, amountCents: 99_999 }, "business")).toThrow(/submitted/);
  record(statement, "business");
  expect(operatingExpensePosition()).toMatchObject({ verifiedPayoutCents: 0, pendingPayoutCents: 100_000 });
  const credit = { ...statement, statementId: "credit-1", kind: "credit" };
  record(credit, "owner");
  record(credit, "owner");
  expect(operatingExpensePosition()).toMatchObject({ verifiedPayoutCents: 100_000, pendingPayoutCents: 0 });
  expect(() => prepareOwnerPayout({ ...request, id: "next" }, bank)).not.toThrow();
});

it("records verified transfer fees and returns once without treating them as Owner receipts", () => {
  const { bank } = setup();
  const id = "fee-transfer";
  prepareOwnerPayout({ id, amountCents: 100_000, confirm: true }, bank);
  submitSimulatedOwnerPayout(id, bank);
  const base = { transferId: id, destination: bank.verifiedDestination!, currency: "AUD", at: Date.now() };
  const record = (kind: string, statementId: string, amountCents: number, source: "business" | "owner") => {
    const row = { ...base, kind, statementId, amountCents };
    return reconcileOwnerPayout({ verifiedOwnerDestination: () => base.destination,
      businessStatement: () => source === "business" ? row : null,
      ownerStatement: () => source === "owner" ? row : null }, source, statementId);
  };
  record("debit", "debit", 100_000, "business");
  record("credit", "credit", 100_000, "owner");
  const beforeFee = financePosition();
  record("fee", "fee", 250, "business");
  record("fee", "fee", 250, "business");
  const afterFee = financePosition();
  expect(beforeFee.status).toBe("ready");
  expect(afterFee.status).toBe("ready");
  if (beforeFee.status === "ready" && afterFee.status === "ready") {
    expect(afterFee.cashCents).toBe(beforeFee.cashCents - 250);
    expect(afterFee.expensesCents).toBe(beforeFee.expensesCents + 250);
  }
  expect(operatingExpensePosition()).toMatchObject({ verifiedPayoutCents: 100_000, payoutFeeCents: 250 });
  record("return", "return", 30_000, "owner");
  record("return", "return", 30_000, "owner");
  expect(operatingExpensePosition()).toMatchObject({ verifiedPayoutCents: 70_000, restorationCents: 30_000, payoutFeeCents: 250 });
  expect(operatingExpensePosition()?.simulatedPayouts).toMatchObject([{ id, status: "partially returned" }]);
  expect(() => record("fee", "unmatched", 100, "owner")).toThrow();
});

it("prevents case variants from creating ambiguous transfer identities", () => {
  const { bank } = setup();
  prepareOwnerPayout({ id: "Transfer-A", amountCents: 100_000, confirm: true }, bank);
  expect(() => prepareOwnerPayout({ id: "transfer-a", amountCents: 100_000, confirm: true }, bank)).toThrow(/identity/);
});

it("does not prepare a new transfer using an already evidenced identity", () => {
  const { bank } = setup();
  const row = { statementId: "prior-debit", transferId: "already-used", destination: bank.verifiedDestination!,
    currency: "AUD", kind: "debit", at: Date.now(), amountCents: 100_000 };
  reconcileOwnerPayout({ verifiedOwnerDestination: () => row.destination, businessStatement: () => row,
    ownerStatement: () => null }, "business", row.statementId);
  expect(() => prepareOwnerPayout({ id: row.transferId, amountCents: 100_000, confirm: true }, bank)).toThrow(/identity/);
});
