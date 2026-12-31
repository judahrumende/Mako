import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { financeStore } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";

it("reserves approvals across agents, keeps operating cash, and applies the reinvestment cap", () => {
  const db = new Database(":memory:");
  try {
    const finance = financeStore(db);
    finance.saveBudget({ seedCents: 10_000, reserveCents: 4_000, reinvestPercent: 25, minimumReturnPercent: 200 });
    const propose = (id: string, amountCents: number, expectedRevenueCents = amountCents * 2) =>
      finance.propose({ id, agent: id, merchant: "Data shop", checkout: "https://example.com/checkout",
        reason: "Needed to deliver a paid report.", amountCents, expectedRevenueCents });
    propose("alpha", 5_000);
    propose("beta", 2_000);
    propose("weak", 100, 199);
    expect(() => finance.decide("weak", "approved")).toThrow("estimated return");
    expect(() => finance.decide("alpha", "paid", 5_000)).toThrow("cannot move");
    finance.decide("alpha", "approved");
    expect(finance.decide("alpha", "approved").status).toBe("approved");
    expect(() => finance.decide("beta", "approved")).toThrow("available budget");
    finance.decide("alpha", "paid", 5_001);
    expect(() => finance.decide("alpha", "paid", 5_000)).toThrow("different recorded amount");
    expect(finance.budget()).toMatchObject({ availableCents: 999, spentCents: 5_001 });
    const receipt = { reference: "AP001", agent: "alpha", statementId: "transfer-1",
      amountCents: 20_000, receivedAt: Date.now() };
    finance.confirm(receipt);
    finance.confirm(receipt);
    expect(finance.budget()).toMatchObject({ availableCents: 9_999, revenueCents: 20_000 });
    finance.decide("beta", "approved");
    expect(finance.budget().availableCents).toBe(7_999);
    finance.decide("beta", "declined");
    expect(finance.budget().availableCents).toBe(9_999);
    finance.reverse(receipt.reference, receipt.agent, "Full refund sent");
    expect(finance.budget()).toMatchObject({ availableCents: 999, revenueCents: 0 });
    expect(finance.receipts(receipt.agent)).toEqual([]);
    expect(() => finance.confirm(receipt)).toThrow("reversed");
  } finally {
    db.close();
  }
});

it("[AQ-06] records one net merchant deposit for two exact allocations and retains actual debit evidence", () => {
  const db = new Database(":memory:");
  try {
    const finance = financeStore(db);
    const agent = "chief-of-staff";
    const first = { reference: "APFIRST", merchantReference: "merchant-first", transactionId: "tx-first", grossCents: 29900, feeCents: 419, verifiedAt: Date.now() };
    const second = { reference: "APSECOND", merchantReference: "merchant-second", transactionId: "tx-second", grossCents: 24900, feeCents: 349, verifiedAt: Date.now() };
    for (const row of [first, second]) finance.bindCardRoute({ reference: row.reference, agent,
      merchantReference: row.merchantReference, amountCents: row.grossCents });
    const batch = { batchId: "fixture-batch", statementId: "fixture-bank", amountCents: 54032,
      receivedAt: Date.now() - 1000, rows: [first, second] };
    expect(() => finance.settleCardBatch({ ...batch, amountCents: 54031 })).toThrow("actual net bank deposit");
    expect(finance.receipts(agent)).toEqual([]);
    finance.settleCardBatch(batch);
    finance.settleCardBatch(batch);
    expect(finance.receipts(agent)).toMatchObject([{ amountCents: 54032 }]);
    expect(finance.orderPayments(agent)).toMatchObject([{ reference: first.reference, amountCents: 29900 },
      { reference: second.reference, amountCents: 24900 }]);
    expect(() => finance.settleCardBatch({ ...batch, batchId: "other-batch", statementId: "other-bank" })).toThrow("different settlement");
    expect(finance.receipts(agent)).toHaveLength(1);
    db.prepare("UPDATE bank_card_allocations SET verifiedAt=0 WHERE reference=?").run(first.reference);
    expect(finance.orderPayments(agent)).toMatchObject([{ reference: second.reference }]);
    finance.markCardPayment(first.merchantReference, true);
    expect(finance.orderPayments(agent)).toHaveLength(2);
    const debit = { reference: first.reference, statementId: "actual-debit", refundCents: 29900, feeCents: 500,
      receivedAt: Date.now() - 1000, evidence: "Confirmed bank statement." };
    finance.recordCardAdjustment(debit);
    finance.recordCardAdjustment(debit);
    finance.markCardPayment(first.merchantReference, true);
    expect(finance.orderPayments(agent)).toMatchObject([{ reference: second.reference }]);
    expect(finance.budget()).toMatchObject({ revenueCents: 23632, cardDebitsCents: 30400 });
    expect(finance.cardAdjustmentHistory()).toHaveLength(1);
    const third = { reference: "APTHIRD", merchantReference: "merchant-third", transactionId: "tx-third",
      grossCents: 10000, feeCents: 140, verifiedAt: Date.now() };
    finance.bindCardRoute({ reference: third.reference, agent, merchantReference: third.merchantReference, amountCents: third.grossCents });
    const netted = { batchId: "netted-batch", statementId: "netted-bank", amountCents: 8810, receivedAt: Date.now() - 1000,
      rows: [third], adjustments: [{ reference: second.reference, statementId: "merchant-adjustment", refundCents: 1000,
        feeCents: 50, evidence: "Verified merchant batch statement." }] };
    expect(() => finance.settleCardBatch({ ...netted, amountCents: 9860 })).toThrow("actual net bank deposit");
    expect(finance.orderPayments(agent)).toMatchObject([{ reference: second.reference }]);
    finance.settleCardBatch(netted);
    finance.settleCardBatch(netted);
    expect(finance.orderPayments(agent)).toMatchObject([{ reference: third.reference }]);
    expect(finance.budget()).toMatchObject({ revenueCents: 32442, cardDebitsCents: 30400 });
    expect(finance.receipts(agent)).toHaveLength(2);
  } finally { db.close(); }
});

it("[AQ-10] uses the same active card evidence for exact order matching and growth acceptance", () => {
  const db = new Database(":memory:");
  try {
    const finance = financeStore(db);
    const growth = growthAccounting(db);
    const agent = "chief-of-staff";
    const reference = "APROUTE";
    const now = Date.now();
    finance.bindCardRoute({ reference, agent, merchantReference: "merchant-route", amountCents: 29900 });
    const batch = finance.settleCardBatch({
      batchId: "net-route", statementId: "net-statement", amountCents: 29481, receivedAt: now - 1000,
      rows: [{ reference, merchantReference: "merchant-route", transactionId: "route-transaction",
        grossCents: 29900, feeCents: 419, verifiedAt: now }],
    });
    const invoice = { reference, agent, amountCents: 29900 };
    expect(finance.exactPayment(invoice, now)).toMatchObject({ rail: "card", feeCents: 419 });
    expect(finance.exactPayment({ ...invoice, rail: "bank" }, now)).toBeUndefined();
    expect(finance.exactPayment({ reference: batch, agent, amountCents: 29481 }, now)).toBeUndefined();
    const accepted = { reference, customerId: "fixture", kind: "audit" as const, period: null,
      evidence: "Verified customer acceptance", acceptedAt: now, deliveryCostCents: 100, gstCents: 0 };
    growth.accept(accepted, now);
    expect(growth.accepted(now)).toMatchObject([{ reference, amountCents: 29900 }]);
    expect(growth.accepted(now + 300_001)).toEqual([]);
    expect(finance.exactPayment(invoice, now + 300_001)).toBeUndefined();
    db.prepare("UPDATE bank_card_routes SET amountCents=29899 WHERE reference=?").run(reference);
    expect(finance.exactPayment(invoice, now)).toBeUndefined();
    expect(growth.accepted(now)).toEqual([]);
    expect(() => growth.accept(accepted, now)).toThrow("active paid delivery");
    expect(growth.acceptanceHistory()).toMatchObject([{ reference, deliveryCostCents: 100 }]);
    expect(finance.receipts(agent)).toMatchObject([{ reference: batch, amountCents: 29481 }]);
    expect(finance.cardFeeHistory()).toMatchObject([{ reference, feeCents: 419 }]);
  } finally { db.close(); }
});
