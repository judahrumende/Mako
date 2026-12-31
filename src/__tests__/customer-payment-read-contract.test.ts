import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSales } from "../sales-store.js";
import {
  customerReceiptsAt, readCustomerPaymentLedger, recordVerifiedCustomerPayment,
  type VerifiedCustomerObservation,
} from "../commerce/customer-payment-ledger.js";

const terms = {
  reference: "SYNTH-ORDER-411", business: "Synthetic seller", cohort: "fixture-only",
  sellerAbn: "51824753556", currency: "AUD" as const, amountCents: 4900,
};
const cutoff = Date.UTC(2025, 5, 10, 12);
const receipt: VerifiedCustomerObservation = {
  terms, source: { ...terms }, paymentId: "SYNTH-PAYMENT-411", eventId: "event-1",
  revision: 1, paidAt: cutoff - 1000, mode: "live", independent: true, state: "settled",
  capturedCents: 4900, refundedCents: 0, reversedCents: 0, feeCents: 100,
};

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "payment-proof-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.spyOn(Date, "now").mockReturnValue(cutoff);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function record(change: Partial<VerifiedCustomerObservation> = {}) {
  return recordVerifiedCustomerPayment({
    provider: "synthetic-fixture", verify: async () => ({ ...receipt, ...change }),
  }, terms.reference);
}

function events() {
  return readSales(db => db.prepare("SELECT * FROM customer_adapter_events ORDER BY revision").all());
}

it.each([
  { reference: "OTHER" }, { sellerAbn: "00000000000" }, { currency: "USD" as const }, { amountCents: 4899 },
])("rejects a source mismatch %j before creating a receipt", async change => {
  await expect(record({ source: { ...receipt.source, ...change } })).rejects.toThrow("does not match accepted terms");
  expect(readCustomerPaymentLedger().payments).toEqual([]);
  expect(events()).toBeUndefined();
});

it("retains the original receipt across duplicate delivery, refund, reversal and replay", async () => {
  expect(await record()).toBe("recorded");
  const original = events();
  expect(original).toHaveLength(1);
  expect(await record()).toBe("duplicate");
  expect(readCustomerPaymentLedger().payments).toMatchObject([{
    ...terms, paymentId: receipt.paymentId, bankStatementId: null, state: "settled",
    netCents: 4900, feeCents: 100, paidAt: receipt.paidAt, observedAt: cutoff,
  }]);
  expect(events()).toEqual(original);

  vi.mocked(Date.now).mockReturnValue(cutoff + 1);
  await record({ eventId: "event-2", revision: 2, state: "refunded", refundedCents: 900 });
  expect(readCustomerPaymentLedger().payments).toMatchObject([{ netCents: 4000, refundedCents: 900 }]);
  vi.mocked(Date.now).mockReturnValue(cutoff + 2);
  await record({ eventId: "event-3", revision: 3, state: "reversed", refundedCents: 900, reversedCents: 4000 });
  const corrected = events();
  expect(corrected).toHaveLength(3);
  expect(corrected?.slice(0, 1)).toEqual(original);
  expect(await record()).toBe("duplicate");
  expect(customerReceiptsAt(cutoff, cutoff).payments).toMatchObject([{ state: "settled", netCents: 4900 }]);
  expect(customerReceiptsAt(cutoff).payments).toMatchObject([{
    ...terms, state: "reversed", netCents: 0, refundedCents: 900, reversedCents: 4000, bankStatementId: null,
    history: [
      { observedAt: cutoff, state: "settled", netCents: 4900 },
      { observedAt: cutoff + 1, state: "refunded", netCents: 4000 },
      { observedAt: cutoff + 2, state: "reversed", netCents: 0 },
    ],
  }]);
  expect(events()).toEqual(corrected);
});

it("keeps after-cutoff exact-time and date-only observations out of historical receipts", async () => {
  const observedAt = cutoff + 1;
  vi.mocked(Date.now).mockReturnValue(observedAt);
  const exactTerms = { ...terms, reference: "SYNTH-EXACT-AFTER-CUTOFF-411" };
  const dateTerms = { ...terms, reference: "SYNTH-DATE-AFTER-CUTOFF-411" };

  await record({
    terms: exactTerms, source: { ...exactTerms }, paymentId: "SYNTH-EXACT-PAYMENT-411",
    eventId: "exact-after-cutoff", paidAt: cutoff - 1,
  });
  await record({
    terms: dateTerms, source: { ...dateTerms }, paymentId: "SYNTH-DATE-PAYMENT-411",
    eventId: "date-after-cutoff", paidAt: cutoff - 1, timePrecision: "date",
  });

  expect(readCustomerPaymentLedger(cutoff).payments).toEqual([]);
  expect(customerReceiptsAt(cutoff, cutoff).payments).toEqual([]);

  const corrected = readCustomerPaymentLedger(observedAt);
  expect(corrected.payments).toMatchObject([
    { reference: exactTerms.reference, paidAt: cutoff - 1, timePrecision: "instant", netCents: 4900 },
    { reference: dateTerms.reference, paidAt: cutoff - 1, timePrecision: "date", netCents: 4900 },
  ]);
  const receipts = customerReceiptsAt(cutoff, observedAt);
  expect(receipts.payments).toMatchObject([
    { reference: exactTerms.reference, timePrecision: "instant", netCents: 4900 },
  ]);
  expect(receipts.review).toContainEqual({
    reference: dateTerms.reference,
    reason: "Payment date spans the deadline.",
  });
});

it.each([
  { paymentId: "OTHER" }, { paidAt: cutoff - 500 }, { independent: false },
  { eventId: "other-event", revision: 1 },
])("suspends conflicting evidence %j without replacing the original", async change => {
  await record();
  const original = events();
  vi.mocked(Date.now).mockReturnValue(cutoff + 1);
  await expect(record(change)).rejects.toThrow("Conflicting payment evidence");
  expect(readCustomerPaymentLedger(cutoff).payments).toMatchObject([{ netCents: 4900 }]);
  const current = readCustomerPaymentLedger();
  expect(current.review).toContainEqual(expect.objectContaining({ reference: terms.reference }));
  expect(current.payments).toMatchObject([{ state: "unverified", independentAt: null, netCents: 0 }]);
  expect(events()).toEqual(original);
});
