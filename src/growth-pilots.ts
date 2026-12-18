import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { financeStore } from "./manual-finance.js";
import { compareSupplierExports } from "./skills/supplier-export.js";

const agent = "chief-of-staff";
const productPriceCents = 3_900;
const monitoringPriceCents = 24_900;
const monitoringLimit = 4;
const kit = {
  version: "supplier-csv-kit-v1",
  license: "Permission to use, copy, and adapt these original synthetic examples and instructions. No customer records are included. Supplied as-is.",
  guide: "Use CSV headers sku,unit_price and USD prices with at most two decimal places. Compare before.csv and after.csv by SKU. Report added, removed, and changed prices in integer USD cents; no change means no report entry.",
  beforeCsv: "sku,unit_price\nDEMO-01,12.00\nDEMO-02,5.00\n",
  afterCsv: "sku,unit_price\nDEMO-01,13.00\nDEMO-03,7.50\n",
  expected: [
    { sku: "DEMO-01", beforeCents: 1200, afterCents: 1300 },
    { sku: "DEMO-02", beforeCents: 500, afterCents: null },
    { sku: "DEMO-03", beforeCents: null, afterCents: 750 },
  ],
};
const artifactSha256 = "cb9d69822e3e050b306555bb84616a54adb70c55b7bd871acba881ed7b667fac";
const artifact = JSON.stringify(kit);
const refundTerms = "Refundable before fulfillment; statutory refund rights are unaffected.";
export const growthPilotCatalog = {
  product: { amountCents: productPriceCents, artifactVersion: kit.version, artifactSha256, refundTerms },
  monitoring: { amountCents: monitoringPriceCents, maxComparisons: monitoringLimit },
};

export type GrowthPilotEligibility = { productPreorderReady: boolean; softwareReady: boolean };
type Customer = { id: string; customerId: string; buyerEmail: string; customerEvidence: string };
type PilotTerms = Customer & (
  | { kind: "product"; amountCents: number; artifactVersion: string; artifactSha256: string; refundTerms: string }
  | { kind: "monitoring"; amountCents: number; period: string; scope: string; designPartnerEvidence: string }
);
type PilotOrder = Customer & {
  kind: PilotTerms["kind"];
  reference: string;
  amountCents: number;
  artifactVersion: string | null;
  artifactSha256: string | null;
  refundTerms: string | null;
  period: string | null;
  scope: string | null;
  designPartnerEvidence: string | null;
  createdAt: number;
  fulfilledAt: number | null;
  cancelledAt: number | null;
};
type PilotRow = PilotOrder & {
  receiptAgent: string | null;
  receiptAmount: number | null;
  reversedAt: number | null;
  usageCount: number;
};
type Payment = { statementId: string; amountCents: number; receivedAt: number };
type MonitoringResult = ReturnType<typeof compareSupplierExports>;
type UsageRow = { fingerprint: string; inputEvidence: string; resultJson: string };

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Send a pilot action object.");
  return Object.fromEntries(Object.entries(value));
}

function text(value: unknown, label: string, max = 500) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error(`Enter a valid ${label}.`);
  }
  return value.trim();
}

function identifier(value: unknown, label: string) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value)) {
    throw new Error(`Enter a stable ${label}, using letters, digits, dots, underscores or hyphens.`);
  }
  return value;
}

function month(value: unknown) {
  if (typeof value !== "string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value)) {
    throw new Error("Choose a UTC calendar month (YYYY-MM).");
  }
  return value;
}

function currentMonth(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 7);
}

function approved(value: unknown) {
  if (value !== true) throw new Error("Explicit owner approval is required.");
}

function verifiedArtifact() {
  if (hash(artifact) !== artifactSha256 ||
      JSON.stringify(compareSupplierExports(kit.beforeCsv, kit.afterCsv).changes) !== JSON.stringify(kit.expected)) {
    throw new Error("The pinned synthetic kit failed artifact verification.");
  }
  return artifact;
}

function parseTerms(input: unknown): PilotTerms {
  const value = object(input);
  approved(value.ownerConfirmed);
  const buyerEmail = text(value.buyerEmail, "buyer email", 254).toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(buyerEmail)) throw new Error("Enter the confirmed buyer email.");
  const customer = {
    id: identifier(value.id, "order ID"),
    customerId: identifier(value.customerId, "organization identifier").toLowerCase(),
    buyerEmail,
    customerEvidence: text(value.customerEvidence, "owner-confirmed organization evidence"),
  };
  if (value.kind === "product") {
    if (value.rightsConfirmed !== true || value.refundableTermsAgreed !== true) {
      throw new Error("Confirm redistribution rights and agreed refundable preorder terms.");
    }
    if ((value.amountCents !== undefined && value.amountCents !== productPriceCents) ||
        (value.artifactVersion !== undefined && value.artifactVersion !== kit.version) ||
        (value.artifactSha256 !== undefined && value.artifactSha256 !== artifactSha256)) {
      throw new Error("Use the fixed AUD 39 product and current kit version.");
    }
    verifiedArtifact();
    return { ...customer, kind: "product", amountCents: productPriceCents, artifactVersion: kit.version,
      artifactSha256, refundTerms };
  }
  if (value.kind === "monitoring") {
    if (value.amountCents !== undefined && value.amountCents !== monitoringPriceCents) {
      throw new Error("Use the fixed AUD 249 monitoring period price.");
    }
    return { ...customer, kind: "monitoring", amountCents: monitoringPriceCents,
      period: month(value.period), scope: text(value.scope, "agreed customer supplier scope"),
      designPartnerEvidence: text(value.designPartnerEvidence, "funded design-partner evidence") };
  }
  throw new Error("Choose product or monitoring.");
}

function toOrder(terms: PilotTerms): PilotOrder {
  return {
    id: terms.id, customerId: terms.customerId, buyerEmail: terms.buyerEmail, customerEvidence: terms.customerEvidence,
    kind: terms.kind, reference: `GP${hash(terms.id).slice(0, 14).toUpperCase()}`, amountCents: terms.amountCents,
    artifactVersion: terms.kind === "product" ? terms.artifactVersion : null,
    artifactSha256: terms.kind === "product" ? terms.artifactSha256 : null,
    refundTerms: terms.kind === "product" ? terms.refundTerms : null,
    period: terms.kind === "monitoring" ? terms.period : null,
    scope: terms.kind === "monitoring" ? terms.scope : null,
    designPartnerEvidence: terms.kind === "monitoring" ? terms.designPartnerEvidence : null,
    createdAt: Date.now(), fulfilledAt: null, cancelledAt: null,
  };
}

function activePaid(row: PilotRow) {
  return row.receiptAgent === agent && row.receiptAmount === row.amountCents && row.reversedAt === null;
}

function orderView(row: PilotRow, now = Date.now()) {
  const { receiptAgent, receiptAmount, reversedAt, ...order } = row;
  const paid = activePaid(row);
  const state = reversedAt !== null ? "reversed" :
    order.cancelledAt !== null ? "cancelled" :
      receiptAgent !== null && !paid ? "payment-mismatch" :
        order.fulfilledAt !== null ? "fulfilled" :
          order.period !== null && order.period < currentMonth(now) ? "expired" :
            paid ? "paid" : "pending";
  return { ...order, activePaid: paid, fulfilled: order.fulfilledAt !== null, state };
}

// Observation never installs the pilot schema on an older ledger.
export function readGrowthPilots(db: Database.Database, now = Date.now()) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='growth_pilot_orders'").get()) return [];
  return db.prepare<[], PilotRow>(`
    SELECT p.*, r.agent AS receiptAgent, r.amountCents AS receiptAmount, b.reversedAt,
      (SELECT COUNT(*) FROM growth_pilot_usage u WHERE u.orderId=p.id) AS usageCount
    FROM growth_pilot_orders p
    LEFT JOIN bank_receipts r ON r.reference=p.reference
    LEFT JOIN bank_reversals b ON b.reference=p.reference
    ORDER BY p.createdAt,p.id`).all().map(row=>orderView(row,now));
}

function csv(value: unknown, name: string) {
  if (typeof value !== "string" || Buffer.byteLength(value) > 256 * 1024) {
    throw new Error(`${name} must be a CSV of at most 256 KB.`);
  }
  const rows = value.trimEnd().split(/\r?\n/).length - 1;
  if (rows < 1 || rows > 1000) throw new Error(`${name} must contain 1 to 1,000 item rows.`);
  return value;
}

export function createGrowthPilotStore(db: Database.Database, finance: ReturnType<typeof financeStore>) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS growth_pilot_orders (
      id TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
      customerId TEXT NOT NULL, buyerEmail TEXT NOT NULL, customerEvidence TEXT NOT NULL,
      amountCents INTEGER NOT NULL, artifactVersion TEXT, artifactSha256 TEXT, refundTerms TEXT,
      period TEXT, scope TEXT, designPartnerEvidence TEXT,
      createdAt INTEGER NOT NULL, fulfilledAt INTEGER, cancelledAt INTEGER,
      CHECK (
        (kind = 'product' AND amountCents = 3900 AND artifactVersion IS NOT NULL AND artifactSha256 IS NOT NULL
          AND refundTerms IS NOT NULL AND period IS NULL AND scope IS NULL AND designPartnerEvidence IS NULL)
        OR
        (kind = 'monitoring' AND amountCents = 24900 AND artifactVersion IS NULL AND artifactSha256 IS NULL
          AND refundTerms IS NULL AND period IS NOT NULL AND scope IS NOT NULL AND designPartnerEvidence IS NOT NULL
          AND fulfilledAt IS NULL)
      )
    );
    CREATE UNIQUE INDEX IF NOT EXISTS growth_monitoring_period ON growth_pilot_orders(customerId, period)
      WHERE kind = 'monitoring';
    CREATE TABLE IF NOT EXISTS growth_pilot_usage (
      orderId TEXT NOT NULL REFERENCES growth_pilot_orders(id), fingerprint TEXT NOT NULL,
      resultJson TEXT NOT NULL, PRIMARY KEY (orderId, fingerprint)
    );
    CREATE TABLE IF NOT EXISTS growth_pilot_usage_requests (
      orderId TEXT NOT NULL, requestId TEXT NOT NULL, fingerprint TEXT NOT NULL, inputEvidence TEXT NOT NULL,
      PRIMARY KEY (orderId, requestId),
      FOREIGN KEY (orderId, fingerprint) REFERENCES growth_pilot_usage(orderId, fingerprint)
    );
  `);
  const select = `
    SELECT p.*, r.agent AS receiptAgent, r.amountCents AS receiptAmount, b.reversedAt,
      (SELECT COUNT(*) FROM growth_pilot_usage u WHERE u.orderId = p.id) AS usageCount
    FROM growth_pilot_orders p
    LEFT JOIN bank_receipts r ON r.reference = p.reference
    LEFT JOIN bank_reversals b ON b.reference = p.reference`;
  const all = db.prepare<[], PilotRow>(`${select} ORDER BY p.createdAt, p.id`);
  const find = db.prepare<[string], PilotRow>(`${select} WHERE p.id = ?`);
  const byReference = db.prepare<[string], PilotRow>(`${select} WHERE p.reference = ?`);
  const findUsage = db.prepare<[string, string], UsageRow>(
    `SELECT fingerprint, inputEvidence, resultJson
      FROM growth_pilot_usage_requests JOIN growth_pilot_usage USING (orderId, fingerprint)
      WHERE orderId = ? AND requestId = ?`);
  const findFingerprint = db.prepare<[string, string], { resultJson: string }>(
    "SELECT resultJson FROM growth_pilot_usage WHERE orderId = ? AND fingerprint = ?");

  function get(id: string) {
    const row = find.get(id);
    if (!row) throw new Error("Pilot order not found.");
    return row;
  }

  function requirePaid(row: PilotRow) {
    if (row.cancelledAt !== null || !activePaid(row)) throw new Error("This pilot has no active exact payment or has been cancelled.");
  }

  return {
    list: (now = Date.now()) => all.all().map(row => orderView(row, now)),
    find: (id: string, now = Date.now()) => {
      const row = find.get(id);
      return row && orderView(row, now);
    },
    byReference: (reference: string, now = Date.now()) => {
      const row = byReference.get(reference);
      return row && orderView(row, now);
    },
    issue: db.transaction((input: unknown, eligibility: GrowthPilotEligibility) => {
      const terms = parseTerms(input);
      const order = toOrder(terms);
      const existing = find.get(order.id);
      if (existing) {
        const { createdAt, fulfilledAt, cancelledAt, ...agreed } = order;
        if (Object.entries(agreed).some(([key, value]) => Object.entries(existing).find(([name]) => name === key)?.[1] !== value)) {
          throw new Error("This pilot ID already has different agreed terms.");
        }
        return orderView(existing);
      }
      if (terms.kind === "product" && eligibility.productPreorderReady !== true) {
        throw new Error("The product preorder gate is not ready.");
      }
      if (terms.kind === "monitoring" && (eligibility.softwareReady !== true || terms.period < currentMonth())) {
        throw new Error("The software gate is not ready or the proposed monitoring period has expired.");
      }
      if (db.prepare("SELECT 1 FROM bank_receipts WHERE reference = ?").get(order.reference)) {
        throw new Error("This pilot reference already has unassigned payment evidence.");
      }
      db.prepare(`INSERT INTO growth_pilot_orders (id, reference, kind, customerId, buyerEmail, customerEvidence,
        amountCents, artifactVersion, artifactSha256, refundTerms, period, scope, designPartnerEvidence, createdAt)
        VALUES (@id, @reference, @kind, @customerId, @buyerEmail, @customerEvidence,
        @amountCents, @artifactVersion, @artifactSha256, @refundTerms, @period, @scope, @designPartnerEvidence, @createdAt)`).run(order);
      return orderView(get(order.id));
    }).immediate,
    settle: db.transaction((id: string, payment: Payment) => {
      const row = get(id);
      if (row.cancelledAt !== null || row.reversedAt !== null ||
          (row.receiptAgent !== null && !activePaid(row)) ||
          (!activePaid(row) && row.period !== null && row.period < currentMonth())) {
        throw new Error("This pilot is cancelled, reversed, expired or has conflicting payment evidence.");
      }
      if (payment.amountCents !== row.amountCents) throw new Error("Confirm the exact invoiced amount in AUD cents.");
      finance.confirm({ statementId: payment.statementId, amountCents: payment.amountCents, receivedAt: payment.receivedAt,
        reference: row.reference, agent });
      return orderView(get(id));
    }).immediate,
    reverse: db.transaction((id: string, reason: string) => {
      const row = get(id);
      if (row.receiptAgent !== agent || row.receiptAmount !== row.amountCents) {
        throw new Error("This pilot has no exact confirmed receipt to reverse.");
      }
      finance.reverse(row.reference, agent, reason);
      return orderView(get(id));
    }).immediate,
    fulfillProduct: db.transaction((id: string, approval: boolean) => {
      approved(approval);
      const row = get(id);
      requirePaid(row);
      if (row.kind !== "product" || row.artifactVersion !== kit.version || row.artifactSha256 !== artifactSha256 ||
          row.refundTerms !== refundTerms) {
        throw new Error("This order does not authorize the pinned product.");
      }
      const independentBuyer = all.all().some(other => other.kind === "product" && other.artifactVersion === row.artifactVersion &&
        other.artifactSha256 === row.artifactSha256 && other.refundTerms === row.refundTerms &&
        other.customerId !== row.customerId && other.buyerEmail !== row.buyerEmail &&
        other.cancelledAt === null && activePaid(other));
      if (!independentBuyer) throw new Error("Two independently paid preorder organizations are required.");
      const content = verifiedArtifact();
      db.prepare("UPDATE growth_pilot_orders SET fulfilledAt = COALESCE(fulfilledAt, ?) WHERE id = ?").run(Date.now(), id);
      return { order: orderView(get(id)), artifact: content, artifactSha256 };
    }).immediate,
    useMonitoring: db.transaction((id: string, input: unknown) => {
      const row = get(id);
      requirePaid(row);
      if (row.kind !== "monitoring" || row.period !== currentMonth()) {
        throw new Error("This monitoring order is outside its agreed UTC calendar month.");
      }
      const value = object(input);
      if (identifier(value.customerId, "organization identifier").toLowerCase() !== row.customerId ||
          value.scope !== row.scope || (value.period !== undefined && value.period !== row.period) ||
          value.inputsAuthorized !== true) {
        throw new Error("Use the agreed customer scope and explicitly authorized input pair.");
      }
      const requestId = identifier(value.requestId, "request ID");
      const inputEvidence = text(value.inputEvidence, "customer input approval evidence");
      const result = compareSupplierExports(csv(value.before, "Old file"), csv(value.after, "New file"));
      const existing = findUsage.get(id, requestId);
      if (existing) {
        if (existing.fingerprint !== result.fingerprint || existing.inputEvidence !== inputEvidence ||
            existing.resultJson !== JSON.stringify(result)) throw new Error("This request ID already has different inputs or output.");
        return { order: orderView(row), requestId, result, duplicate: true };
      }
      const duplicate = findFingerprint.get(id, result.fingerprint);
      if (duplicate) {
        if (duplicate.resultJson !== JSON.stringify(result)) throw new Error("The deterministic output changed for these inputs.");
      } else {
        if (row.usageCount >= monitoringLimit) throw new Error("The four-comparison quota for this period is exhausted.");
        db.prepare("INSERT INTO growth_pilot_usage VALUES (?, ?, ?)").run(id, result.fingerprint, JSON.stringify(result));
      }
      db.prepare("INSERT INTO growth_pilot_usage_requests VALUES (?, ?, ?, ?)").run(id, requestId, result.fingerprint, inputEvidence);
      return { order: orderView(get(id)), requestId, result, duplicate: Boolean(duplicate) };
    }).immediate,
    cancel: db.transaction((id: string, approval: boolean) => {
      approved(approval);
      const row = get(id);
      if (row.fulfilledAt !== null) throw new Error("This product was already fulfilled; record an actual reversal if refunded.");
      db.prepare("UPDATE growth_pilot_orders SET cancelledAt = COALESCE(cancelledAt, ?) WHERE id = ?").run(Date.now(), id);
      return orderView(get(id));
    }).immediate,
  };
}
