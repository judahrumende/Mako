import { expect, it } from "vitest";
import { payoutAllocation } from "../operating-expenses.js";

it("uses launch-relative calendar months with inclusive deadlines and carries verified overpayments forward", () => {
  const startedAt = Date.parse("2028-01-31T12:00:00Z");
  const month = Date.parse("2028-02-29T12:00:00Z");
  const input = { startedAt, eligibleCents: 2_000_000, verifiedPayoutCents: 1_200_000, growthPercent: 30 };
  expect(payoutAllocation({ ...input, now: month })).toMatchObject({
    minimumCents: 1_000_000, deadline: month, outstandingCents: 0,
  });
  expect(payoutAllocation({ ...input, now: month + 1 })).toMatchObject({
    minimumCents: 10_000_000, deadline: Date.parse("2028-07-31T12:00:00Z"),
    outstandingCents: 8_800_000, discretionaryCents: 0,
  });
});

it("protects every cumulative milestone through its exact deadline and retains the final floor", () => {
  const startedAt = Date.parse("2028-01-31T12:00:00Z");
  const deadlines = [
    ["2028-02-07T12:00:00Z", 100_000],
    ["2028-02-29T12:00:00Z", 1_000_000],
    ["2028-07-31T12:00:00Z", 10_000_000],
    ["2029-01-31T12:00:00Z", 100_000_000],
  ] as const;
  for (const [date, minimumCents] of deadlines) {
    const deadline = Date.parse(date);
    expect(payoutAllocation({ startedAt, now: deadline, eligibleCents: 0, verifiedPayoutCents: 0, growthPercent: 30 }))
      .toMatchObject({ minimumCents, deadline, outstandingCents: minimumCents, discretionaryCents: 0 });
  }
  expect(payoutAllocation({ startedAt, now: Date.parse("2030-01-01T00:00:00Z"),
    eligibleCents: 0, verifiedPayoutCents: 0, growthPercent: 30 }).minimumCents).toBe(100_000_000);
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";
import { withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { confirmOperatingMandate } from "../operating-mandate.js";
import { operatingExpensePosition, reconcileOwnerPayout } from "../operating-expense-service.js";
import { growthProposalAuthority } from "../commerce/growth-service.js";
import type { PayoutStatement, PayoutStatements } from "../owner-payout-evidence.js";

it("requires matching independent credits, carries overpayments and freezes growth after returns", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "payout-calendar-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.useFakeTimers({ toFake: ["Date"] });
  const launch = Date.parse("2028-01-31T12:00:00Z");
  const week = Date.parse("2028-02-07T12:00:00Z");
  vi.setSystemTime(launch);
  try {
    confirmOperatingMandate({ confirm: true, expectedRevision: 0, policyVersion: 3, terms: {
      research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
      openAi: true, tavily: false, agentMail: false, inboundOnly: true,
      monthlyAudCents: 5000, monthlyUsdCents: 0, reserveAudCents: 1000, growthPercent: 30,
    } });
    withFinanceDatabase((db, finance) => {
      finance.saveBudget({ seedCents: 1000, reserveCents: 1000, reinvestPercent: 30, minimumReturnPercent: 200 });
      finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
      finance.confirm({ reference: "sale", agent: "chief-of-staff", statementId: "sale-statement",
        amountCents: 2_000_000, receivedAt: launch });
      const growth = growthAccounting(db);
      growth.accept({ reference: "sale", customerId: "buyer", kind: "audit", period: null,
        evidence: "accepted", acceptedAt: launch, deliveryCostCents: 0, gstCents: 0 });
      growth.reconcile({ evidence: "reconciled", cashExpensesCents: 0, laborCents: 0, holdsCents: 0,
        otherCommitmentsCents: 0, reconciledAt: launch, sourceFingerprint: growthCostFingerprint()!, usdRateCents: 150 });
    });
    const base = { transferId: "transfer", destination: "123456:123456789", currency: "AUD", amountCents: 120_000, at: week };
    const debit: PayoutStatement = { ...base, statementId: "out", kind: "debit" };
    const credit: PayoutStatement = { ...base, statementId: "in", kind: "credit" };
    const provider = (row: PayoutStatement): PayoutStatements => ({
      verifiedOwnerDestination: () => base.destination,
      businessStatement: () => row.kind === "debit" || row.kind === "recovered" ? row : null,
      ownerStatement: () => row.kind === "credit" || row.kind === "return" ? row : null,
    });
    const record = (row: PayoutStatement, source: "business" | "owner") =>
      reconcileOwnerPayout(provider(row), source, row.statementId);
    expect(() => record(debit, "business")).toThrow(/verified/);
    vi.setSystemTime(week);
    record(debit, "business");
    record(debit, "business");
    expect(operatingExpensePosition()).toMatchObject({ verifiedPayoutCents: 0, pendingPayoutCents: 120_000 });
    expect(growthProposalAuthority().growthAllocationCents).toBe(0);
    expect(() => record({ ...credit, currency: "USD" }, "owner")).toThrow();
    expect(() => record({ ...credit, destination: "wrong" }, "owner")).toThrow();
    expect(() => record({ ...credit, amountCents: 120_001 }, "owner")).toThrow();
    record(credit, "owner");
    record(credit, "owner");
    expect(operatingExpensePosition()).toMatchObject({ verifiedPayoutCents: 120_000, pendingPayoutCents: 0,
      calendar: [expect.objectContaining({ status: "met", receivedCents: 120_000, shortfallCents: 0 }),
        expect.objectContaining({ status: "pending", shortfallCents: 880_000 }),
        expect.anything(), expect.anything()] });
    expect(growthProposalAuthority().growthAllocationCents).toBeGreaterThan(0);
    const returned = { ...credit, kind: "return", statementId: "return", amountCents: 30_000 };
    record(returned, "owner");
    record(returned, "owner");
    expect(operatingExpensePosition()).toMatchObject({ verifiedPayoutCents: 90_000, restorationCents: 30_000,
      calendar: [expect.objectContaining({ shortfallCents: 10_000 }), expect.anything(), expect.anything(), expect.anything()] });
    expect(growthProposalAuthority().growthAllocationCents).toBe(0);
    record({ ...returned, kind: "recovered", statementId: "recovered" }, "business");
    expect(operatingExpensePosition()).toMatchObject({ pendingPayoutCents: 0, restorationCents: 30_000 });
    expect(growthProposalAuthority().growthAllocationCents).toBe(0);
    vi.setSystemTime(week + 1);
    expect(operatingExpensePosition()?.allocation).toMatchObject({ minimumCents: 1_000_000, outstandingCents: 910_000 });
    vi.setSystemTime(Date.parse("2028-03-01T12:00:00Z"));
    expect(operatingExpensePosition()?.calendar[1]).toMatchObject({ status: "missed", shortfallCents: 910_000 });
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
