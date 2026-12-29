import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readOwnerReceiptEvidence } from "../commerce/owner-receipt-evidence.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { withFinanceDatabase } from "../manual-finance.js";

let dir: string;
let now: number;
let launch: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owner-receipt-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", dir);
  now = Date.now() + 60_000;
  launch = now - 5 * 86_400_000;
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function settled(reference: string, statement: string, receivedAt: number, acceptedAt: number, cents = 29_900) {
  withFinanceDatabase((db, finance) => {
    finance.saveBudget({ seedCents: 2_000, reserveCents: 1_000, reinvestPercent: 25, minimumReturnPercent: 200 });
    finance.confirm({ reference, agent: "chief-of-staff", statementId: statement, amountCents: cents, receivedAt });
    growthAccounting(db).accept({ reference, customerId: "customer", kind: "audit", period: null,
      evidence: "Accepted", acceptedAt, deliveryCostCents: 500, gstCents: 0 });
  });
}

function reconciled() {
  withFinanceDatabase(db => {
    const growth = growthAccounting(db);
    growth.reconcile({ evidence: "Actual costs", cashExpensesCents: 900, laborCents: 1_000,
      holdsCents: 4_000, otherCommitmentsCents: 1_000, reconciledAt: now,
      sourceFingerprint: growthCostFingerprint()!, usdRateCents: 160 });
    growth.allocateCost({ sourceId: "delivery-receipt", target: "INV", category: "cash", purpose: "delivery",
      amountCents: 500, evidence: "Delivery included in reconciled cash expenses" });
  });
}

function ownerReceipt(statementId: string, reference = "INV", cents = 10_000, confirmedAt = now) {
  withFinanceDatabase(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS owner_earnings (
      statementId TEXT PRIMARY KEY, reference TEXT NOT NULL REFERENCES bank_receipts(reference),
      deposit TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents>0), at INTEGER NOT NULL)`);
    db.prepare("INSERT INTO owner_earnings VALUES(?,?,?,?,?)").run(statementId.toUpperCase(), reference,
      ("Deposit-" + reference).toUpperCase(), cents, confirmedAt);
  });
}

it("does not treat a customer bank deposit or an empty Owner ledger as a complete zero", () => {
  expect(readOwnerReceiptEvidence({ launchAt: launch, now })).toMatchObject({
    state: "unavailable", complete: false, totalCents: null, verifiedSubsetCents: null,
  });
  settled("INV", "Deposit-INV", launch + 1_000, launch + 2_000);
  reconciled();
  withFinanceDatabase(db => db.exec(`CREATE TABLE owner_earnings (
    statementId TEXT PRIMARY KEY, reference TEXT NOT NULL REFERENCES bank_receipts(reference),
    deposit TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents>0), at INTEGER NOT NULL)`));
  expect(readOwnerReceiptEvidence({ launchAt: launch, now })).toMatchObject({
    state: "partial", complete: false, totalCents: null, verifiedSubsetCents: 0, receipts: [],
  });
});

it("exposes only explicit Owner-confirmed cents and opaque source refs with incomplete coverage", () => {
  settled("INV", "Deposit-INV", launch + 1_000, launch + 2_000);
  reconciled();
  ownerReceipt("Owner-entry-1");
  const evidence = readOwnerReceiptEvidence({ launchAt: launch, now });
  expect(evidence).toMatchObject({ state: "partial", complete: false, totalCents: null, verifiedSubsetCents: 10_000,
    reasons: expect.arrayContaining(["complete-owner-payout-coverage-not-attested", "card-owner-payout-source-unavailable",
      "owner-payout-effective-time-not-separate-from-confirmation",
      "bank-reversal-effective-and-recorded-time-not-separated"]) });
  expect(evidence).not.toHaveProperty("todayMovementCents");
  expect(evidence.receipts).toHaveLength(1);
  expect(evidence.receipts[0]).toMatchObject({ cents: 10_000, status: "verified",
    ownerConfirmedAt: new Date(now).toISOString(), bankDepositAt: new Date(launch + 1_000).toISOString() });
  expect(JSON.stringify(evidence)).not.toContain("Owner-entry-1");
  expect(JSON.stringify(evidence)).not.toContain("Deposit-INV");
  expect(readOwnerReceiptEvidence({ launchAt: launch, now, receiptRef: evidence.receipts[0].receiptRef,
    selectionRevision: evidence.revision }).selected).toMatchObject({ cents: 10_000 });
  expect(readOwnerReceiptEvidence({ launchAt: launch, now, receiptRef: evidence.receipts[0].receiptRef,
    selectionRevision: "stale" })).toMatchObject({ state: "unavailable", selected: null,
      reasons: ["receipt-selection-expired-refresh-required"] });
});

it("preserves a verified owner confirmation when its linked deposit is reversed", () => {
  settled("INV", "Deposit-INV", launch + 1_000, launch + 2_000);
  reconciled();
  ownerReceipt("Owner-entry-1", "INV", 10_000, now - 1_000);
  withFinanceDatabase((db, finance) => {
    finance.reverse("INV", "chief-of-staff", "Reversal");
    db.prepare("UPDATE bank_reversals SET reversedAt=? WHERE reference='INV'").run(now);
  });
  const evidence = readOwnerReceiptEvidence({ launchAt: launch, now });
  expect(evidence).toMatchObject({ totalCents: null, verifiedSubsetCents: 0 });
  expect(evidence.receipts[0]).toMatchObject({ cents: 10_000, status: "linked-deposit-reversed",
    bankReversalAt: expect.any(String) });
});

it("holds every Owner confirmation when their combined amount exceeds one linked deposit", () => {
  settled("INV", "Deposit-INV", launch + 1_000, launch + 2_000);
  reconciled();
  ownerReceipt("Owner-entry-1", "INV", 20_000);
  ownerReceipt("Owner-entry-2", "INV", 15_000);
  const evidence = readOwnerReceiptEvidence({ launchAt: launch, now });
  expect(evidence).toMatchObject({ state: "partial", totalCents: null, verifiedSubsetCents: 0,
    heldCount: 2, heldReasons: ["owner-confirmations-exceed-linked-deposit"], receipts: [] });
});

it("holds the whole deposit group when one associated Owner record is invalid", () => {
  settled("INV", "Deposit-INV", launch + 1_000, launch + 2_000);
  reconciled();
  ownerReceipt("Owner-entry-1", "INV", 10_000);
  ownerReceipt("Owner-entry-2", "INV", 5_000);
  withFinanceDatabase(db => db.prepare("UPDATE owner_earnings SET deposit='wrong-deposit' WHERE statementId='OWNER-ENTRY-2'").run());
  expect(readOwnerReceiptEvidence({ launchAt: launch, now })).toMatchObject({ receipts: [], heldCount: 2,
    heldReasons: expect.arrayContaining(["linked-bank-deposit-does-not-match-owner-record",
      "linked-deposit-has-held-owner-confirmation"]) });
});

it("holds contradictions between bank receipt, confirmation and reversal times", () => {
  settled("INV", "Deposit-INV", launch + 1_000, launch + 2_000);
  reconciled();
  ownerReceipt("Owner-entry-1");
  withFinanceDatabase(db => db.prepare(`UPDATE owner_earnings SET at=(
    SELECT confirmedAt-1 FROM bank_receipts WHERE reference='INV')`).run());
  let evidence = readOwnerReceiptEvidence({ launchAt: launch, now });
  expect(evidence).toMatchObject({ receipts: [], heldCount: 1,
    heldReasons: ["owner-confirmation-predates-linked-bank-confirmation"] });

  withFinanceDatabase(db => {
    db.prepare("UPDATE owner_earnings SET at=?").run(now);
    db.prepare("INSERT INTO bank_reversals VALUES('INV','Fixture reversal',?)").run(now - 1);
  });
  evidence = readOwnerReceiptEvidence({ launchAt: launch, now });
  expect(evidence).toMatchObject({ receipts: [], heldCount: 1,
    heldReasons: ["linked-bank-reversal-time-unverifiable"] });
  withFinanceDatabase(db => db.prepare("UPDATE bank_reversals SET reversedAt=? WHERE reference='INV'").run(now));
  evidence = readOwnerReceiptEvidence({ launchAt: launch, now });
  expect(evidence).toMatchObject({ receipts: [], heldCount: 1,
    heldReasons: ["linked-bank-reversal-time-unverifiable"] });
});

it("binds pagination to the source revision and rejects a stale cursor", () => {
  settled("INV", "Deposit-INV", launch + 1_000, launch + 2_000);
  settled("INV2", "Deposit-INV2", launch + 3_000, launch + 4_000);
  reconciled();
  ownerReceipt("Owner-entry-1", "INV");
  ownerReceipt("Owner-entry-2", "INV2", 5_000);
  const first = readOwnerReceiptEvidence({ launchAt: launch, now, limit: 1 });
  expect(first.receipts).toHaveLength(1);
  expect(first.nextCursor).toBeTruthy();
  const second = readOwnerReceiptEvidence({ launchAt: launch, now, limit: 1, cursor: first.nextCursor });
  expect(second.receipts).toHaveLength(1);
  expect(second.receipts[0].receiptRef).not.toBe(first.receipts[0].receiptRef);
  ownerReceipt("Owner-entry-3", "INV2", 6_000);
  const stale = readOwnerReceiptEvidence({ launchAt: launch, now, limit: 1, cursor: first.nextCursor });
  expect(stale).toMatchObject({ state: "unavailable", totalCents: null,
    reasons: ["receipt-page-expired-refresh-required"], receipts: [] });
});
