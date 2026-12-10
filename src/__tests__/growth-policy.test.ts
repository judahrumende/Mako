import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { financeStore } from "../manual-finance.js";
import { growthAccounting, type GrowthAcceptance } from "../growth-accounting.js";
import { evaluateGrowth } from "../growth-policy.js";

it("reinvests accepted external contribution, excludes unfinished receipts, and reacts to reversals and changed costs", () => {
  const db = new Database(":memory:");
  try {
    const finance = financeStore(db);
    const growth = growthAccounting(db);
    finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
    const capital = (fingerprint = "reviewed") => growth.capital(finance.budget(), fingerprint);
    expect(capital()).toMatchObject({ acceptedCents: 0, growthAvailableCents: 0, availableCents: 1000 });
    const settle = (reference: string, amountCents: number) => finance.confirm({
      reference, agent: "chief-of-staff", statementId: reference, amountCents, receivedAt: Date.now() - 1000,
    });
    settle("audit", 29900);
    settle("refundable-preorder", 3900);
    expect(capital()).toMatchObject({ acceptedCents: 0, growthAvailableCents: 0 });
    growth.accept({ reference: "audit", customerId: "buyer-a", kind: "audit", period: null,
      evidence: "Accepted report", acceptedAt: Date.now(), deliveryCostCents: 1000, gstCents: 0 });
    growth.reconcile({ evidence: "Verified bank statement and actual costs", cashExpensesCents: 1800, laborCents: 3000,
      holdsCents: 5000, otherCommitmentsCents: 0, reconciledAt: Date.now(), sourceFingerprint: "reviewed", usdRateCents: 160 });
    expect(capital()).toMatchObject({ acceptedCents: 29900, contributionCents: 25100,
      unrestrictedCashCents: 24100, growthAllocationCents: 5025, growthAvailableCents: 5025, reconciled: true });
    expect(capital("new-charge")).toMatchObject({ growthAvailableCents: 0, reconciled: false });
    finance.reverse("audit", "chief-of-staff", "Confirmed bank reversal");
    expect(capital()).toMatchObject({ acceptedCents: 0, growthAvailableCents: 0, availableCents: 0 });
  } finally {
    db.close();
  }
});

it("requires independent buyers, paid preorders and profitable completed recurring periods", () => {
  const sale = (customerId: string, period: string | null, reference: string): GrowthAcceptance & { amountCents: number } => ({
    customerId, period, reference, kind: period ? "monitoring" : "audit", evidence: "Accepted",
    amountCents: 29900, deliveryCostCents: 1000, acceptedAt: Date.now(),
  });
  const inputs = { configured: true, reconciled: true, growthAvailableCents: 10000, availableCents: 10000,
    contributionCents: 70000, acceptedCents: 89700, paidPreorderCustomers: 0, fundedOrders: 0 };
  const repeated = [sale("x", null, "1"), sale("x", null, "2"), sale("x", null, "3")];
  expect(evaluateGrowth({ ...inputs, sales: repeated })).toMatchObject({ customers: 1, stage: 2, productPreorderReady: false });
  const sales = [sale("x", null, "1"), sale("y", null, "2"), sale("z", null, "3")];
  const product = evaluateGrowth({ ...inputs, sales, paidPreorderCustomers: 2 });
  expect(product.stage).toBe(3);
  expect(new Set(product.methods.map(method => method.method)).size).toBe(17);
  const recurring = [...sales, sale("x", "2025-01", "4"), sale("x", "2025-02", "5"),
    sale("y", "2025-01", "6"), sale("y", "2025-02", "7")];
  const recurringInput = { ...inputs, sales: recurring, acceptedCents: 209300, contributionCents: 140000 };
  const march = Date.UTC(2025, 2, 1);
  expect(evaluateGrowth(recurringInput, march)).toMatchObject({
    stage: 4, softwareReady: true, repeatCustomers: 2,
  });
  expect(evaluateGrowth({ ...recurringInput, contributionCents: 60000 }, march).softwareReady).toBe(false);
  expect(evaluateGrowth(recurringInput, Date.UTC(2025, 3, 1)).softwareReady).toBe(false);
  expect(evaluateGrowth({ ...recurringInput, configured: false }, march)).toMatchObject({
    stage: 0, softwareReady: false, productPreorderReady: false,
  });
  expect(evaluateGrowth({ ...recurringInput, activeMonitoringPeriods: 1 }, march).nextAction).toContain("Complete the paid monitoring periods");
  expect(evaluateGrowth({ ...inputs, sales, paidPreorderCustomers: 2, unreleasedProducts: 1 }).nextAction).toContain("Release the verified kit");
  expect(evaluateGrowth({ ...inputs, sales, paidPreorderCustomers: 2 }).nextAction).not.toContain("Release");
  expect(evaluateGrowth({ ...inputs, sales, pendingAcceptance: 1 }).nextAction).toContain("Record the customer's acceptance");
});
