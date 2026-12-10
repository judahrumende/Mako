import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { financeStore } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";

let db: Database.Database;
let finance: ReturnType<typeof financeStore>;
let growth: ReturnType<typeof growthAccounting>;

beforeEach(() => {
  db = new Database(":memory:");
  finance = financeStore(db);
  growth = growthAccounting(db);
  configure(1000);
});

afterEach(() => db.close());

function configure(seedCents: number) {
  finance.saveBudget({ seedCents, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
}

function accept(reference: string, amountCents: number, deliveryCostCents = 0) {
  finance.confirm({
    reference, agent: "chief-of-staff", statementId: reference, amountCents, receivedAt: Date.now() - 1000,
  });
  growth.accept({
    reference, customerId: reference, kind: "audit", period: null,
    evidence: "Accepted report", acceptedAt: Date.now(), deliveryCostCents, gstCents: 0,
  });
}

function reconcile(cashExpensesCents = 0, laborCents = 0, holdsCents = 0) {
  growth.reconcile({
    evidence: "Verified bank statement and actual costs", cashExpensesCents, laborCents, holdsCents,
    otherCommitmentsCents: 0, reconciledAt: Date.now(), sourceFingerprint: "reviewed", usdRateCents: 160,
  });
}

function capital() {
  return growth.capital(finance.budget(), "reviewed");
}

it("does not reopen cumulative growth spending authority after an approved purchase is paid", () => {
  accept("audit", 10000);
  reconcile();
  expect(capital()).toMatchObject({ availableCents: 2500, growthAvailableCents: 2500 });

  finance.propose({
    id: "purchase", agent: "chief-of-staff", merchant: "Tools", checkout: "https://example.com/checkout",
    reason: "Approved growth experiment", amountCents: 2500, expectedRevenueCents: 5000,
  });
  finance.decide("purchase", "approved");
  expect(capital()).toMatchObject({ growthCommittedCents: 2500, availableCents: 0, growthAvailableCents: 0 });

  finance.decide("purchase", "paid", 2500);
  expect(capital()).toMatchObject({
    contributionCents: 7500, unrestrictedCashCents: 7500,
    growthCommittedCents: 2500, availableCents: 0, growthAvailableCents: 0,
  });
  accept("second-audit", 10000);
  reconcile();
  expect(capital()).toMatchObject({ availableCents: 1875, growthAvailableCents: 1875 });
});

it("counts actual worker costs after closure but releases unused reserved funds", () => {
  accept("audit", 10000);
  reconcile();
  growth.reserveWorker("job", "worker", "audit", 2500);
  expect(capital()).toMatchObject({ availableCents: 0, growthAvailableCents: 0 });

  growth.recordWorkerCost("worker", 1000, "Confirmed model charge");
  expect(capital()).toMatchObject({
    contributionCents: 9000, unrestrictedCashCents: 7500, availableCents: 0, growthAvailableCents: 0,
  });
  growth.closeWorker("worker");
  expect(capital()).toMatchObject({
    contributionCents: 9000, unrestrictedCashCents: 9000,
    growthCommittedCents: 1000, availableCents: 1250, growthAvailableCents: 1250,
  });
  growth.recordWorkerCost("worker", 2500, "Confirmed final charge");
  expect(capital()).toMatchObject({ availableCents: 0, growthAvailableCents: 0 });
});

it("keeps worker expenses and allocation consumption after a receipt reversal", () => {
  accept("audit", 10000, 100);
  reconcile();
  growth.reserveWorker("job", "worker", "audit", 2000);
  growth.recordWorkerCost("worker", 2000, "Confirmed charge");
  growth.closeWorker("worker");
  finance.reverse("audit", "chief-of-staff", "Actual bank reversal");
  expect(capital()).toMatchObject({
    acceptedCents: 0, contributionCents: -2000, unrestrictedCashCents: 0,
    growthCommittedCents: 2000, reserveShortfallCents: 2000, availableCents: 0, growthAvailableCents: 0,
  });
  accept("replacement", 10000);
  reconcile();
  expect(capital()).toMatchObject({ contributionCents: 8000, availableCents: 0, growthAvailableCents: 0 });
});

it("uses ordinary expenses against initial seed without charging them again as discretionary allocations", () => {
  configure(2000);
  reconcile(800);
  expect(capital()).toMatchObject({ acceptedCents: 0, unrestrictedCashCents: 200, growthAvailableCents: 0, availableCents: 200 });
  accept("audit", 29900, 1000);
  reconcile(1800, 3000, 5000);
  expect(capital()).toMatchObject({
    acceptedCents: 29900, contributionCents: 25100, unrestrictedCashCents: 24100,
    growthAllocationCents: 5025, growthCommittedCents: 0, growthAvailableCents: 5025, availableCents: 5025,
  });
});

it("uses only remaining seed exposure before consuming earned allocation", () => {
  configure(2000);
  accept("audit", 10000);
  reconcile(800);
  growth.reserveWorker("job", "worker", "audit", 1500);
  expect(capital()).toMatchObject({
    growthAllocationCents: 2300, growthCommittedCents: 1300, availableCents: 1000, growthAvailableCents: 1000,
  });
  growth.recordWorkerCost("worker", 1500, "Confirmed charge");
  growth.closeWorker("worker");
  expect(capital()).toMatchObject({
    growthAllocationCents: 1925, growthCommittedCents: 1300, availableCents: 625, growthAvailableCents: 625,
  });
});

it("preserves the free cash and legacy purchase headroom limits", () => {
  configure(0);
  accept("audit", 1100);
  reconcile();
  expect(capital()).toMatchObject({ unrestrictedCashCents: 100, growthAllocationCents: 275, growthAvailableCents: 100 });
  const budget = finance.budget();
  expect(growth.capital({ ...budget, availableCents: 30 }, "reviewed"))
    .toMatchObject({ availableCents: 30, growthAvailableCents: 30 });
  growth.reserveWorker("job", "worker", "audit", 100);
  growth.recordWorkerCost("worker", 200, "Confirmed charge exceeding reservation");
  expect(capital()).toMatchObject({ unrestrictedCashCents: 0, reserveShortfallCents: 100, availableCents: 0, growthAvailableCents: 0 });
});
