import { seedPaymentReference } from "./helpers/business-work-payment-reference.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { operationStore } from "../commerce/commercial-store.js";

import { withSales } from "../sales-store.js";
import { readBusinessWorkAcceptanceEvidence } from "../commerce/business-work-acceptance-evidence.js";
import type { BusinessWorkEvidenceReference } from "../commerce/business-work-evidence-binding.js";

let home: string;
const now = Date.now();
const reference = "receipt-12";
const operationId = "pi_fixture";
const account = "acct_fixture";
const provider = "stripe";
const output = JSON.stringify({ deliverable: "fixture-report", version: 1 });
const checksum = createHash("sha256").update(output).digest("hex");
const correctedOutput = JSON.stringify({ deliverable: "fixture-report", version: 2 });
const correctedChecksum = createHash("sha256").update(correctedOutput).digest("hex");
const transmittedAt = now - 5_000;
const acceptedAt = now - 1_000;

const evidenceReference: BusinessWorkEvidenceReference = {
  version: 1, status: "unverified-evidence-reference", outcomeId: "effect-1:1", effectId: "effect-1", generation: 1,
  jobId: "job-1", workKey: "work-1", businessId: "store-1", reference, operationId, reservationId: null, provider, account,
  executorId: "mira", intentHash: "a".repeat(64), scopeDigest: "b".repeat(64), qualityDigest: checksum,
  evidenceDigest: "d".repeat(64),
};
const operation = { type: "customer-payment-settlement" as const, operationId, provider, account };
const pin = { version: 1, sha256: checksum };
const binding = { reference, business: "Store", experimentId: 1, seller: { abn: "51824753556" },
  amountCents: 4900, currency: "AUD", acceptedAt: now - 10_000 };
const bindingJson = JSON.stringify(binding);
const bindingHash = createHash("sha256").update(bindingJson).digest("hex");

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "business-work-acceptance-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  seedPaymentReference(evidenceReference, bindingHash);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

type Payment = "settled" | "reversed" | "refunded" | "disputed";

function seedCheckout(state: Payment = "settled") {
  withSales(db => {
    db.exec("DROP TABLE IF EXISTS customer_checkout_observations; DROP TABLE IF EXISTS customer_checkouts;");
    db.exec(`CREATE TABLE customer_checkouts(reference TEXT PRIMARY KEY,binding TEXT NOT NULL,bindingHash TEXT NOT NULL,
      provider TEXT NOT NULL,mode TEXT NOT NULL,sellerAccount TEXT NOT NULL,state TEXT NOT NULL,hostedUrl TEXT,sessionId TEXT,
      paymentId TEXT,verifiedAt INTEGER,createdAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL,balanceId TEXT);
      CREATE TABLE customer_checkout_observations(id INTEGER PRIMARY KEY,reference TEXT NOT NULL,at INTEGER NOT NULL,
        state TEXT NOT NULL,evidence TEXT NOT NULL);`);
    db.prepare("INSERT INTO customer_checkouts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(reference, bindingJson, bindingHash,
      provider, "live", account, state, "https://checkout.example.invalid", "cs_fixture", operationId, now - 100,
      now - 20_000, now + 100_000, "balance-1");
    db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)").run(reference, now - 50,
      state, JSON.stringify({ requestStartedAt: now - 60, sessionId: "cs_fixture", balanceId: "balance-1", paymentId: operationId,
        payment: { chargeId: "ch_fixture", paidAt: now - 8_000, refundedCents: state === "refunded" ? 700 : 0,
          feeCents: 100, settlementAvailable: true } }));
  });
}

type Order = { output?: string | null; checksum?: string | null; review?: number; transmittedAt?: number | null;
  downloadedAt?: number | null; downloadAttempts?: number };

function seedOrder(order: Order = {}) {
  withSales(db => {
    db.exec(`DROP TABLE IF EXISTS service_orders; DROP TABLE IF EXISTS buyer_corrections;
      DROP TABLE IF EXISTS buyer_delivery_acceptance; DROP TABLE IF EXISTS service_delivery_acceptances;
      CREATE TABLE service_orders(reference TEXT PRIMARY KEY, priceCents INTEGER NOT NULL DEFAULT 4900, output TEXT, checksum TEXT,
        review INTEGER NOT NULL DEFAULT 0, downloadedAt INTEGER, downloadAttempts INTEGER NOT NULL DEFAULT 0,
        transmittedAt INTEGER);
      CREATE TABLE buyer_corrections(id TEXT PRIMARY KEY, reference TEXT NOT NULL, requestKey TEXT NOT NULL,
        version INTEGER NOT NULL, message TEXT NOT NULL, requestedAt INTEGER NOT NULL, state TEXT NOT NULL,
        input TEXT, output TEXT, checksum TEXT, releasedAt INTEGER, transmittedAt INTEGER);
      CREATE TABLE buyer_correction_reviews(id TEXT PRIMARY KEY, evidence TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE buyer_delivery_acceptance(reference TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY(reference,version));
      CREATE TABLE service_delivery_acceptances(reference TEXT PRIMARY KEY, evidence TEXT NOT NULL, acceptedAt INTEGER NOT NULL);`);
    db.prepare("INSERT INTO service_orders(reference,output,checksum,review,downloadedAt,downloadAttempts,transmittedAt) VALUES(?,?,?,?,?,?,?)")
      .run(reference,
        order.output === undefined ? output : order.output,
        order.checksum === undefined ? checksum : order.checksum,
        order.review ?? 0,
        order.downloadedAt ?? null,
        order.downloadAttempts ?? 0,
        order.transmittedAt === undefined ? transmittedAt : order.transmittedAt);
  });
}

function acceptVersion(version: number, at: number) {
  withSales(db => db.prepare("INSERT INTO buyer_delivery_acceptance VALUES(?,?,?)").run(reference, version, at));
}

function release(version: number, sent: number) {
  withSales(db => db.prepare(`INSERT INTO buyer_corrections(id,reference,requestKey,version,message,requestedAt,state,input,output,checksum,releasedAt,transmittedAt)
    VALUES(?,?,?,?,?,?,'released',?,?,?,?,?)`).run(`c-${version}`, reference, `key-${version}-aaaaaaaa`, version, "change it",
    sent - 1_000, "request", correctedOutput, correctedChecksum, sent - 500, sent));
  withSales(db => db.prepare("INSERT INTO buyer_correction_reviews VALUES(?,?,?)")
    .run(`c-${version}`, "private review evidence", sent - 499));
}

describe("readBusinessWorkAcceptanceEvidence", () => {
  it("accepts the exact delivered version after explicit buyer acceptance on a settled checkout", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin)).toMatchObject({
      status: "accepted", outcomeQualified: false, outcomeId: "effect-1:1", reference, operationId, provider, account,
      deliveredVersion: 1, artifactSha256: checksum, deliveredAt: transmittedAt, acceptedAt,
    });
  });

  it("produces a stable evidence digest for the same saved records", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    const first = readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin);
    const second = readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin);
    expect(first.status).toBe("accepted");
    expect(second).toEqual(first);
  });

  it("updates the evidence digest when the same payment gains a fee correction", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    const read = () => readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin);
    const original = read();
    withSales(db => db.prepare(`INSERT INTO customer_checkout_observations(reference,at,state,evidence)
      SELECT reference,?,state,json_set(evidence,'$.payment.feeCents',120,'$.requestStartedAt',?)
      FROM customer_checkout_observations`).run(now, now - 1));
    const corrected = read();
    if (original.status !== "accepted" || corrected.status !== "accepted") throw Error("Expected accepted delivery");
    expect(corrected.evidenceDigest).not.toBe(original.evidenceDigest);
    expect(corrected.outcomeQualified).toBe(false);
    expect(read()).toEqual(corrected);
  });

  it("never counts downloads without an explicit acceptance", () => {
    seedCheckout();
    seedOrder({ downloadedAt: now - 3_000, downloadAttempts: 4 });
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "not-accepted" });
  });

  it("rejects an acceptance recorded before the artifact was transmitted", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, transmittedAt - 1);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "not-accepted" });
  });

  it("rejects an acceptance recorded in the future", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, now + 60_000);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "not-accepted" });
  });

  it("does not carry an earlier version's acceptance onto a released correction", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    release(2, now - 2_000);
    const correctedPin = { version: 2, sha256: correctedChecksum };
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, correctedPin))
      .toEqual({ status: "rejected", reason: "not-accepted" });
    acceptVersion(2, now - 500);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, correctedPin)).toMatchObject({
      status: "accepted", deliveredVersion: 2, artifactSha256: correctedChecksum, deliveredAt: now - 2_000,
    });
  });

  it("rejects a different Job output even when the supplied file pin matches", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    operationStore(true, db => db.prepare("UPDATE business_work_evidence_references SET quality_digest=?").run(correctedChecksum));
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "artifact-mismatch" });
  });

  it("rejects delivery before payment", () => {
    seedCheckout();
    seedOrder({ transmittedAt: now - 9_000 });
    acceptVersion(1, acceptedAt);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "not-delivered" });
  });

  it("rejects a settlement for a different invoice amount", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    withSales(db => db.prepare("UPDATE service_orders SET priceCents=5000").run());
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "mismatch" });
  });

  it("rejects a missing correction even when the final version was accepted", () => {
    seedCheckout();
    seedOrder();
    release(3, now - 2_000);
    acceptVersion(3, acceptedAt);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, { version: 3, sha256: correctedChecksum }))
      .toEqual({ status: "rejected", reason: "ambiguous" });
  });

  it("rejects when the pinned version or hash is not the delivered artifact", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, { version: 2, sha256: checksum }))
      .toEqual({ status: "rejected", reason: "artifact-mismatch" });
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, { version: 1, sha256: correctedChecksum }))
      .toEqual({ status: "rejected", reason: "artifact-mismatch" });
  });

  it("rejects delivered output that no longer matches its recorded checksum", () => {
    seedCheckout();
    seedOrder({ output: JSON.stringify({ deliverable: "altered" }) });
    acceptVersion(1, acceptedAt);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "artifact-mismatch" });
  });

  it("rejects an order that was never transmitted", () => {
    seedCheckout();
    seedOrder({ transmittedAt: null });
    acceptVersion(1, acceptedAt);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "not-delivered" });
  });

  it("rejects an order under review", () => {
    seedCheckout();
    seedOrder({ review: 1 });
    acceptVersion(1, acceptedAt);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "review" });
  });

  it("rejects while a buyer correction request is still open", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    withSales(db => db.prepare(`INSERT INTO buyer_corrections(id,reference,requestKey,version,message,requestedAt,state)
      VALUES('c-2',?,'key-2-aaaaaaaa',2,'change it',?,'requested')`).run(reference, now - 100));
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "ambiguous" });
  });

  it("does not accept an owner-recorded delivery acceptance that carries no version or hash", () => {
    seedCheckout();
    seedOrder();
    withSales(db => db.prepare("INSERT INTO service_delivery_acceptances VALUES(?,?,?)").run(reference, "owner note", acceptedAt));
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "unversioned-acceptance" });
  });

  it("rejects when the saved service order is missing", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    withSales(db => db.prepare("DELETE FROM service_orders").run());
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "missing-order" });
  });

  it.each(["reversed", "refunded", "disputed"] as const)("rejects a %s settlement even with explicit acceptance", state => {
    seedCheckout(state);
    seedOrder();
    acceptVersion(1, acceptedAt);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: state });
  });

  it("rejects a checkout payment that does not match the operation", () => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, { ...operation, operationId: "operation-12" }, pin))
      .toEqual({ status: "rejected", reason: "mismatch" });
  });

  it("rejects when no sales store exists", () => {
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason: "inaccessible" });
  });
});

it("rejects a missing stored Business work reference even with an accepted order", () => {
  seedCheckout();
  seedOrder();
  acceptVersion(1, acceptedAt);
  expect(readBusinessWorkAcceptanceEvidence(now, "missing:1", operation, pin))
    .toEqual({ status: "rejected", reason: "inaccessible" });
});

it("rejects an invalid artifact pin", () => {
  seedCheckout();
  seedOrder();
  expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, { version: 0, sha256: "bad" }))
    .toEqual({ status: "rejected", reason: "mismatch" });
});

describe("correction provenance", () => {
  const read = (version = 2) => readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation,
    { version, sha256: correctedChecksum });
  beforeEach(() => {
    seedCheckout();
    seedOrder();
    release(2, now - 3000);
    acceptVersion(2, now - 2500);
  });

  it.each([
    ["missing review", "DELETE FROM buyer_correction_reviews", "review"],
    ["absent review store", "DROP TABLE buyer_correction_reviews", "review"],
    ["empty review", "UPDATE buyer_correction_reviews SET evidence=' '", "review"],
    ["review before release", "UPDATE buyer_correction_reviews SET at=at-100", "review"],
    ["review after transmission", "UPDATE buyer_correction_reviews SET at=at+1000", "review"],
    ["premature request", "UPDATE buyer_corrections SET requestedAt=requestedAt-2000", "not-delivered"],
    ["future release", "UPDATE buyer_corrections SET releasedAt=releasedAt+5000", "not-delivered"],
    ["missing transmission", "UPDATE buyer_corrections SET transmittedAt=NULL", "not-delivered"],
    ["changed output", "UPDATE buyer_corrections SET output='different'", "artifact-mismatch"],
    ["early acceptance", "UPDATE buyer_delivery_acceptance SET at=at-1000", "not-accepted"],
  ])("rejects %s on a fresh read", (_label, sql, reason) => {
    expect(read()).toMatchObject({ status: "accepted", outcomeQualified: false });
    withSales(db => db.exec(sql));
    expect(read()).toEqual({ status: "rejected", reason });
  });

  it.each([
    ["DROP TABLE buyer_corrections", "partial"],
    ["DELETE FROM buyer_corrections", "ambiguous"],
  ])("never falls back to an older acceptance after %s", (sql, reason) => {
    acceptVersion(1, now - 4500);
    expect(read().status).toBe("accepted");
    withSales(db => db.exec(sql));
    expect(readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin))
      .toEqual({ status: "rejected", reason });
  });

  it("suspends an accepted correction when a subsequent request opens", () => {
    expect(read().status).toBe("accepted");
    withSales(db => db.prepare(`INSERT INTO buyer_corrections(id,reference,requestKey,version,message,requestedAt,state)
      VALUES('c-3',?,'key-3-aaaaaaaa',3,'change again',?,'requested')`).run(reference, acceptedAt));
    expect(read()).toEqual({ status: "rejected", reason: "ambiguous" });
  });

  it("binds earlier review and correction inputs without exposing either in the proof", () => {
    release(3, now - 1200);
    acceptVersion(3, acceptedAt);
    const digest = () => {
      const result = read(3);
      if (result.status !== "accepted") throw Error(result.reason);
      expect(result.outcomeQualified).toBe(false);
      expect(JSON.stringify(result)).not.toContain("private");
      return result.evidenceDigest;
    };
    const initial = digest();
    expect(digest()).toBe(initial);
    withSales(db => db.exec("UPDATE buyer_correction_reviews SET evidence='private revision' WHERE id='c-2'"));
    const revised = digest();
    expect(revised).not.toBe(initial);
    withSales(db => db.exec("UPDATE buyer_corrections SET input='private input' WHERE version=2"));
    expect(digest()).not.toBe(revised);
  });

  it("rejects a later reversal even when the correction remains accepted", () => {
    expect(read().status).toBe("accepted");
    withSales(db => {
      db.prepare("UPDATE customer_checkouts SET state='reversed',verifiedAt=?").run(now);
      db.prepare(`INSERT INTO customer_checkout_observations(reference,at,state,evidence)
        SELECT reference,?,'reversed',json_set(evidence,'$.requestStartedAt',?) FROM customer_checkout_observations`)
        .run(now, now - 1);
    });
    expect(read()).toEqual({ status: "rejected", reason: "reversed" });
  });
});

describe("bound order cost evidence", () => {
  const read = () => readBusinessWorkAcceptanceEvidence(now, evidenceReference.outcomeId, operation, pin);
  beforeEach(() => {
    seedCheckout();
    seedOrder();
    acceptVersion(1, acceptedAt);
  });
  function costs() {
    operationStore(true, db => {
      db.exec(`CREATE TABLE service_costs(id INTEGER PRIMARY KEY, reference TEXT, cents INTEGER, evidence TEXT, at INTEGER);
        CREATE TABLE service_cost_components(sourceId TEXT PRIMARY KEY,reference TEXT,category TEXT,cents INTEGER,evidence TEXT,at INTEGER);
        CREATE TABLE service_owner_labor(sourceId TEXT PRIMARY KEY,reference TEXT,minutes INTEGER,hourlyCents INTEGER,costCents INTEGER,evidence TEXT,at INTEGER);`);
      db.prepare("INSERT INTO service_costs VALUES(1,?,500,'private',1),(2,?,350,'private',2),(3,'other',999,'private',3)")
        .run(reference, reference);
      db.prepare("INSERT INTO service_cost_components VALUES('fee',?,'fee',100,'private',1),('acq',?,'acquisition',0,'private',1)")
        .run(reference, reference);
      db.prepare("INSERT INTO service_owner_labor VALUES('labor',?,15,2000,500,'private',1)").run(reference);
    });
  }
  it("keeps missing inputs distinct from explicit zeroes and reports each order category separately", () => {
    expect(read()).toMatchObject({ orderCosts: { deliveryCents: null, acquisitionCents: null, ownerFeeCents: null, ownerLaborCents: null } });
    costs();
    const result = read();
    expect(result).toMatchObject({ outcomeQualified: false, orderCosts: { status: "order-records", currency: "AUD",
      deliveryCents: 350, acquisitionCents: 0, ownerFeeCents: 100, ownerLaborCents: 500 } });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(read()).toEqual(result);
    operationStore(true, db => db.exec("UPDATE service_costs SET evidence='corrected' WHERE id=2"));
    if (result.status !== "accepted") throw Error(result.reason);
    expect(read()).not.toMatchObject({ evidenceDigest: result.evidenceDigest });
  });
  it.each(["UPDATE service_owner_labor SET costCents=0", "UPDATE service_costs SET cents=-1",
    "UPDATE service_owner_labor SET sourceId='fee'", "UPDATE service_cost_components SET evidence=''"])(
    "withholds inconsistent cost evidence after %s", sql => {
      costs();
      operationStore(true, db => db.exec(sql));
      expect(read()).toMatchObject({ status: "accepted", outcomeQualified: false, orderCosts: { status: "unavailable", reason: "invalid" } });
    });
  it("does not allocate whole-order costs to milestones", () => {
    costs();
    withSales(db => {
      db.exec("CREATE TABLE service_milestones(reference TEXT,orderRef TEXT)");
      db.prepare("INSERT INTO service_milestones VALUES('stage',?)").run(reference);
    });
    expect(read()).toMatchObject({ orderCosts: { status: "unavailable", reason: "milestone" } });
  });
  it("withholds unlabelled costs for USD checkouts", () => {
    costs();
    const json = JSON.stringify({ ...binding, currency: "USD" });
    const digest = createHash("sha256").update(json).digest("hex");
    withSales(db => db.prepare("UPDATE customer_checkouts SET binding=?,bindingHash=?").run(json, digest));
    operationStore(true, db => db.exec("DELETE FROM business_work_payment_links; DELETE FROM business_work_evidence_references"));
    seedPaymentReference(evidenceReference, digest);
    expect(read()).toMatchObject({ orderCosts: { status: "unavailable", reason: "currency" } });
  });
});
