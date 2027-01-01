import { readOrderCostEvidence, type OrderCostEvidence } from "./business-work-order-costs.js";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { readSales } from "../sales-store.js";
import { operationStore } from "./commercial-store.js";
import { readStoredBusinessWorkReference, type BusinessWorkEvidenceReference } from "./business-work-evidence-binding.js";
import {
  readBusinessWorkPaymentEvidence,
  type BusinessWorkPaymentEvidence,
  type BusinessWorkPaymentOperation,
} from "./business-work-payment-evidence.js";

export type BusinessWorkArtifactPin = { version: number; sha256: string };

export type BusinessWorkAcceptanceRejection =
  | "mismatch" | "inaccessible" | "test" | "partial" | "ambiguous"
  | "reversed" | "refunded" | "disputed"
  | "missing-order" | "review" | "not-delivered" | "artifact-mismatch"
  | "not-accepted" | "unversioned-acceptance";

// The proof is identity evidence for one delivered artifact. It does not
// qualify a VerifiedCapabilityOutcome, record revenue, or authorize release.
export type BusinessWorkAcceptanceEvidence =
  | {
      status: "accepted";
      outcomeQualified: false;
      orderCosts: OrderCostEvidence;
      outcomeId: string;
      effectId: string;
      generation: number;
      reference: string;
      operationId: string;
      provider: string;
      account: string;
      deliveredVersion: number;
      artifactSha256: string;
      deliveredAt: number;
      acceptedAt: number;
      evidenceDigest: string;
    }
  | { status: "rejected"; reason: BusinessWorkAcceptanceRejection };

const sha256Hex = /^[a-f0-9]{64}$/;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const isTime = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const reject = (reason: BusinessWorkAcceptanceRejection): BusinessWorkAcceptanceEvidence => ({ status: "rejected", reason });

type OrderRow = { priceCents: number; output: unknown; checksum: unknown; review: unknown; transmittedAt?: unknown };
type CorrectionRow = { id: string; requestKey: string; message: string; releasedAt: unknown; requestedAt: unknown; version: unknown; state: unknown; input: unknown; output: unknown; checksum: unknown; transmittedAt: unknown };

function tableExists(db: Database.Database, name: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function validPin(pin: BusinessWorkArtifactPin) {
  return Number.isSafeInteger(pin.version) && pin.version >= 1 && sha256Hex.test(pin.sha256);
}

/**
 * Pure read of saved service records. The store must be opened read-only, and
 * the payment evidence must already be the matched checkout ledger result.
 * Downloads never count: only a buyer acceptance row for the exact delivered
 * version, recorded after transmission, can accept an artifact.
 */
function proveBusinessWorkAcceptance(
  db: Database.Database,
  now: number,
  reference: BusinessWorkEvidenceReference,
  payment: BusinessWorkPaymentEvidence,
  expected: BusinessWorkArtifactPin,
): BusinessWorkAcceptanceEvidence {
  if (!db.readonly) throw Error("Business work acceptance evidence must be read from a read-only store.");
  if (!isTime(now) || !validPin(expected)) return reject("mismatch");
  if (payment.status !== "ledger-record") return reject(payment.reason);

  const record = payment.payment;
  if (payment.operationId !== reference.operationId || payment.provider !== reference.provider ||
    payment.account !== reference.account || record.reference !== reference.reference ||
    record.paymentId !== reference.operationId || record.provider !== reference.provider || record.state !== payment.state)
    return reject("mismatch");
  if (payment.state !== "settled") return reject(payment.state);

  if (!tableExists(db, "service_orders")) return reject("missing-order");
  const order = db.prepare<[string], OrderRow>("SELECT * FROM service_orders WHERE reference=?").get(reference.reference);
  if (!order) return reject("missing-order");
  if (order.review !== 0) return reject("review");

  if (!Number.isSafeInteger(order.priceCents) || order.priceCents <= 0 || order.priceCents !== record.amountCents ||
    record.netCents !== order.priceCents || record.reversedCents !== 0 || record.refundedCents !== 0)
    return reject("mismatch");
  if (!isTime(record.paidAt) || !isTime(order.transmittedAt) || order.transmittedAt < record.paidAt ||
    order.transmittedAt > now) return reject("not-delivered");
  // Direct delivery only. A transformed report needs its own saved provenance.
  if (typeof order.output !== "string" || !order.output || hash(order.output) !== order.checksum ||
    order.checksum !== reference.qualityDigest) return reject("artifact-mismatch");

  const hasCorrections = tableExists(db, "buyer_corrections");
  const hasAcceptances = tableExists(db, "buyer_delivery_acceptance");
  // The portal creates both tables together. A missing history cannot prove version one is current.
  if (hasAcceptances && !hasCorrections) return reject("partial");
  const corrections = hasCorrections
    ? db.prepare<[string], CorrectionRow>("SELECT * FROM buyer_corrections WHERE reference=? ORDER BY version").all(reference.reference)
    : [];
  const reviewById = corrections.length && tableExists(db, "buyer_correction_reviews")
    ? db.prepare<[string], { evidence: unknown; at: unknown }>("SELECT evidence,at FROM buyer_correction_reviews WHERE id=?")
    : undefined;
  let chainDigest = hash(JSON.stringify(["delivery-v1", order.checksum, order.transmittedAt]));
  let delivered = { version: 1, checksum: order.checksum, transmittedAt: order.transmittedAt };
  for (const item of corrections) {
    if (item.state !== "released" || item.version !== delivered.version + 1) return reject("ambiguous");
    if (!isTime(item.requestedAt) || item.requestedAt < delivered.transmittedAt ||
      !isTime(item.releasedAt) || item.releasedAt < item.requestedAt ||
      !isTime(item.transmittedAt) || item.transmittedAt < item.releasedAt || item.transmittedAt > now)
      return reject("not-delivered");
    if (typeof item.input !== "string" || !item.input || typeof item.output !== "string" || !item.output ||
      typeof item.checksum !== "string" || hash(item.output) !== item.checksum) return reject("artifact-mismatch");
    const review = reviewById?.get(item.id);
    if (!review || typeof review.evidence !== "string" || !review.evidence.trim() ||
      !isTime(review.at) || review.at < item.releasedAt || review.at > item.transmittedAt) return reject("review");
    // Keep private request and review text out of the read model. Bind each step to its predecessor.
    chainDigest = hash(JSON.stringify([chainDigest, item.id, item.requestKey, item.version, item.requestedAt,
      item.message, item.input, item.checksum, item.releasedAt, review.evidence, review.at, item.transmittedAt]));
    delivered = { version: item.version, checksum: item.checksum, transmittedAt: item.transmittedAt };
  }
  if (delivered.version !== expected.version || delivered.checksum !== expected.sha256) return reject("artifact-mismatch");

  if (hasAcceptances && db.prepare("SELECT 1 FROM buyer_delivery_acceptance WHERE reference=? AND version>?")
    .get(reference.reference, delivered.version)) return reject("ambiguous");
  const acceptance = hasAcceptances
    ? db.prepare<[string, number], { at: unknown }>("SELECT at FROM buyer_delivery_acceptance WHERE reference=? AND version=?")
        .get(reference.reference, delivered.version)
    : undefined;
  if (!acceptance) {
    const ownerOnly = tableExists(db, "service_delivery_acceptances") &&
      !!db.prepare("SELECT 1 FROM service_delivery_acceptances WHERE reference=?").get(reference.reference);
    return reject(ownerOnly ? "unversioned-acceptance" : "not-accepted");
  }
  if (!isTime(acceptance.at) || acceptance.at < delivered.transmittedAt || acceptance.at > now) return reject("not-accepted");

  const deliveredVersion = delivered.version;
  const artifactSha256 = delivered.checksum;
  const deliveredAt = delivered.transmittedAt;
  const acceptedAt = acceptance.at;
  const milestone = tableExists(db, "service_milestones") && !!db.prepare(
    "SELECT 1 FROM service_milestones WHERE reference=? OR orderRef=?").get(reference.reference, reference.reference);
  const orderCosts = readOrderCostEvidence(reference.reference, record.currency, milestone, now);
  const evidenceDigest = hash(JSON.stringify({
    orderCosts,
    chainDigest, referenceEvidenceDigest: reference.evidenceDigest, originalOutputDigest: reference.qualityDigest,
    outcomeId: reference.outcomeId,
    reference: reference.reference,
    operationId: reference.operationId,
    provider: reference.provider,
    account: reference.account,
    payment: { state: payment.state, amountCents: record.amountCents, currency: record.currency, processingFee: payment.processingFee },
    deliveredVersion, artifactSha256, deliveredAt, acceptedAt,
  }));
  return {
    status: "accepted",
    outcomeQualified: false,
    orderCosts,
    outcomeId: reference.outcomeId,
    effectId: reference.effectId,
    generation: reference.generation,
    reference: reference.reference,
    operationId: reference.operationId,
    provider: reference.provider,
    account: reference.account,
    deliveredVersion,
    artifactSha256,
    deliveredAt,
    acceptedAt,
    evidenceDigest,
  };
}

/**
 * Reads the checkout ledger and the saved service records without writing.
 * The caller pins the exact delivered artifact version and hash it expects.
 */
export function readBusinessWorkAcceptanceEvidence(
  now: number,
  outcomeId: string,
  operation: BusinessWorkPaymentOperation,
  expected: BusinessWorkArtifactPin,
): BusinessWorkAcceptanceEvidence {
  try {
    const reference = operationStore(false, db => readStoredBusinessWorkReference(db, outcomeId));
    if (!reference) return reject("inaccessible");
    const payment = readBusinessWorkPaymentEvidence(now, reference, operation);
    return readSales(db => proveBusinessWorkAcceptance(db, now, reference, payment, expected)) ?? reject("inaccessible");
  } catch {
    return reject("inaccessible");
  }
}
