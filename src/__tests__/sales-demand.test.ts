import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  addSalesLead, approvedSalesOrder, claimSalesMail, defaultSalesDraft, finishSalesMail,
  qualifySalesLead, recordDemandEvidence, recordSalesReply, restartSalesDemandTest,
  salesDemandHistory, salesOfferTerms, salesLead,
} from "../sales.js";
import { compareOrderExports } from "../skills/supplier-export.js";
import { createOrderStore } from "../orders.js";
import { markSalesInvoiced } from "../sales-orders.js";
import { readSales } from "../sales-store.js";
import { withFinance } from "../manual-finance.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-demand-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function buyer(index: number) {
  const email = `buyer@buyer${index}.example`;
  const { lead } = addSalesLead({ organization: `Buyer ${index}`, sourceUrl: `https://buyer${index}.example`, evidence: "Requested a review." });
  qualifySalesLead(lead.id, email, "Buyer requested this specific quote.");
  recordDemandEvidence({ action: "record-demand-evidence", kind: "conversation", leadId: lead.id,
    evidence: "An update is due this week and the buyer requested a priced review.", approved: true });
  return { id: lead.id, email };
}

function sendQuote(id: string, index: number) {
  const draft = defaultSalesDraft(id);
  claimSalesMail(draft.id, "fixture-mail@example.net", true, true);
  finishSalesMail(draft.id, { id: `sent-${index}`, threadId: `thread-${index}` });
}

it("stops a ten-quote experiment permanently and keeps a late acceptance in its original cohort", () => {
  restartSalesDemandTest({ hypothesis: "Test supplier review", approved: true });
  const buyers = Array.from({ length: 10 }, (_, index) => buyer(index));
  buyers.forEach((person, index) => sendQuote(person.id, index));
  expect(salesDemandHistory()[0]).toMatchObject({ offers: 10, accepted: 0, blocker: "Ten qualified offers received no acceptance." });
  const first = buyers[0];
  recordSalesReply(first.id, { id: "late-acceptance", from: first.email, text: "We accept AUD 299 and the scope.", receivedAt: Date.now() });
  approvedSalesOrder({ id: first.id, replyId: "late-acceptance", approved: true, terms: salesOfferTerms("audit", null),
    inputFingerprint: "fixture-fingerprint", priorFingerprints: new Map() });
  expect(salesDemandHistory()[0]).toMatchObject({ offers: 10, accepted: 1, blocker: "Ten qualified offers received no acceptance." });
  restartSalesDemandTest({ hypothesis: "Test partner introductions", channel: "partners", approved: true });
  expect(salesDemandHistory()).toMatchObject([{ offers: 0, accepted: 0 }, { offers: 10, accepted: 1 }]);
});

it("counts linked organizations once and retains suppression across their contacts", () => {
  restartSalesDemandTest({ hypothesis: "Test introductions", approved: true });
  const first = buyer(1), second = buyer(2);
  recordDemandEvidence({ action: "link-demand-organization", leadId: second.id, organizationId: first.id,
    evidence: "Owner verified the same buying organization.", approved: true });
  sendQuote(first.id, 1);
  sendQuote(second.id, 2);
  expect(salesDemandHistory()[0]).toMatchObject({ conversations: 1, offers: 1 });
  recordSalesReply(first.id, { id: "unsubscribe", from: first.email, text: "Unsubscribe", receivedAt: Date.now() });
  const third = buyer(3);
  recordDemandEvidence({ action: "link-demand-organization", leadId: third.id, organizationId: first.id,
    evidence: "Another contact at the same organization.", approved: true });
  const draft = defaultSalesDraft(third.id);
  expect(() => claimSalesMail(draft.id, "fixture-mail@example.net", true, true)).toThrow("opted out");
});

it("deduplicates a fresh buyer reply by semantic comparison while raw hashes remain distinct", () => {
  restartSalesDemandTest({ hypothesis: "Test supplier review", approved: true });
  const person = buyer(1);
  sendQuote(person.id, 1);
  const originalFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const equivalentFiles = { ...originalFiles, before: "sku,unit_price\nSKU-1,1.00\n\n" };
  const original = compareOrderExports(originalFiles, "USD");
  const equivalent = compareOrderExports(equivalentFiles, "USD");
  expect(equivalent.fingerprint).toBe(original.fingerprint);
  expect(equivalent.acceptedInputHash).not.toBe(original.acceptedInputHash);

  recordSalesReply(person.id, { id: "first-acceptance", from: person.email, text: "Accept the audit.", receivedAt: Date.now() });
  const first = approvedSalesOrder({ id: person.id, replyId: "first-acceptance", approved: true,
    terms: salesOfferTerms("audit", null), inputFingerprint: original.fingerprint, priorFingerprints: new Map() }).acceptance;
  const db = new Database(path.join(home, "sales.db"));
  try { db.prepare("UPDATE sales_orders SET issuedAt=? WHERE orderId=?").run(Date.now(), first.orderId); }
  finally { db.close(); }
  recordSalesReply(person.id, { id: "second-acceptance", from: person.email, text: "Accept the audit again.", receivedAt: Date.now() + 1_000 });
  expect(() => approvedSalesOrder({ id: person.id, replyId: "second-acceptance", approved: true,
    terms: salesOfferTerms("audit", null), inputFingerprint: equivalent.fingerprint, priorFingerprints: new Map() }))
    .toThrow("fresh comparison");
});

it("recovers an accepted report after a crash gap and rejects changed files before order creation", async () => {
  restartSalesDemandTest({ hypothesis: "Test supplier report recovery", approved: true });
  const person = buyer(1);
  sendQuote(person.id, 1);
  const acceptedFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const compared = compareOrderExports(acceptedFiles, "USD");
  recordSalesReply(person.id, { id: "accepted-report", from: person.email, text: "Accept the audit.", receivedAt: Date.now() });
  // Persist acceptance in a child process, then terminate before report creation.
  const fixture = path.join(process.cwd(), "src/__tests__/fixtures/sales-acceptance-crash-child.ts");
  const crash = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", fixture, person.id, "accepted-report", compared.fingerprint,
      compared.acceptedInputHash], { env: process.env, stdio: "ignore" });
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  expect(crash).toEqual({ code: 86, signal: null });
  const firstAcceptance = salesLead(person.id).orderHistory[0];
  expect(salesLead(person.id).orderHistory).toMatchObject([{ orderId: firstAcceptance.orderId,
    inputFingerprint: compared.fingerprint, acceptedInputHash: compared.acceptedInputHash, issuedAt: null }]);
  expect(JSON.stringify(salesLead(person.id).orderHistory)).not.toContain(acceptedFiles.before);
  expect(fs.existsSync(path.join(home, "report-orders.db"))).toBe(false);

  const changedFiles = { ...acceptedFiles, before: "sku,unit_price\nSKU-1,1.00\n\n" };
  const changed = compareOrderExports(changedFiles, "USD");
  expect(changed.fingerprint).toBe(compared.fingerprint);
  expect(changed.acceptedInputHash).not.toBe(compared.acceptedInputHash);
  const retry = { id: person.id, replyId: "accepted-report", approved: true, terms: salesOfferTerms("audit", null),
    inputFingerprint: compared.fingerprint, priorFingerprints: new Map<string, string>(), currency: "USD" as const };
  expect(() => approvedSalesOrder({ ...retry, acceptedInputHash: changed.acceptedInputHash }))
    .toThrow("different terms or files");
  expect(salesLead(person.id).orderHistory).toHaveLength(1);

  // A retry from the same accepted bytes reuses the persisted acceptance and creates one invoice.
  const retriedAcceptance = approvedSalesOrder({ ...retry, acceptedInputHash: compared.acceptedInputHash }).acceptance;
  expect(retriedAcceptance.orderId).toBe(firstAcceptance.orderId);
  withFinance(finance => finance.saveBank({ name: "Fixture Owner", bsb: "032001", accountNumber: "123456" }));
  const db = new Database(path.join(home, "report-orders.db"));
  try {
    const reports = createOrderStore(db, "fixture-sales", { enqueue: key => key, get: () => undefined });
    const reportInput = { id: retriedAcceptance.orderId, optedIn: true, recipient: person.email, amountAud: "299.00",
      prompt: "Prepare the verified fixture report.", catalog: { before: compared.before, after: compared.after,
        maxDirectCostAud: "10.00", currency: "USD" as const, acceptedInputs: acceptedFiles } };
    const report = reports.create(reportInput);
    expect(reports.create(reportInput)).toEqual(report);
    const mismatched = { ...report, catalog: { ...report.catalog!, acceptedInputHash: changed.acceptedInputHash } };
    expect(() => markSalesInvoiced(retriedAcceptance, mismatched)).toThrow("invoice does not match");
    const forgedAcceptance = { ...retriedAcceptance, acceptedInputHash: changed.acceptedInputHash };
    expect(() => markSalesInvoiced(forgedAcceptance, mismatched)).toThrow("invoice does not match");
    markSalesInvoiced(forgedAcceptance, report);
    markSalesInvoiced(retriedAcceptance, report);
    markSalesInvoiced(salesLead(person.id).orderHistory[0], report);
    expect(db.prepare("SELECT COUNT(*) FROM bank_report_orders WHERE id=?").pluck().get(report.id)).toBe(1);
    const salesDb = new Database(path.join(home, "sales.db"));
    try { expect(salesDb.prepare("SELECT COUNT(*) FROM sales_messages WHERE orderId=? AND kind='invoice'").pluck().get(report.id)).toBe(1); }
    finally { salesDb.close(); }
  } finally { db.close(); }
});

it("holds a legacy pending acceptance when its original comparison cannot be established", () => {
  restartSalesDemandTest({ hypothesis: "Test pending legacy report", approved: true });
  const person = buyer(1);
  sendQuote(person.id, 1);
  const originalFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const original = compareOrderExports(originalFiles, "USD");
  recordSalesReply(person.id, { id: "legacy-pending", from: person.email, text: "Accept the audit.", receivedAt: Date.now() });
  const accepted = approvedSalesOrder({ id: person.id, replyId: "legacy-pending", approved: true,
    terms: salesOfferTerms("audit", null), inputFingerprint: original.fingerprint, acceptedInputHash: original.acceptedInputHash,
    priorFingerprints: new Map<string, string>(), currency: "USD" }).acceptance;
  const db = new Database(path.join(home, "sales.db"));
  try { db.prepare("UPDATE sales_orders SET inputFingerprint=NULL,acceptedInputHash=NULL WHERE orderId=?").run(accepted.orderId); }
  finally { db.close(); }

  const replacement = compareOrderExports({ before: originalFiles.before, after: "sku,unit_price\nSKU-1,1.30\n" }, "USD");
  expect(() => approvedSalesOrder({ id: person.id, replyId: "legacy-pending", approved: true,
    terms: salesOfferTerms("audit", null), inputFingerprint: replacement.fingerprint,
    acceptedInputHash: replacement.acceptedInputHash, priorFingerprints: new Map<string, string>(), currency: "USD" }))
    .toThrow("original accepted files");
  expect(salesLead(person.id).orderHistory).toMatchObject([{ orderId: accepted.orderId, inputFingerprint: null,
    acceptedInputHash: null, issuedAt: null }]);
});

it("does not rebind a pending legacy acceptance to semantically equivalent changed bytes", () => {
  restartSalesDemandTest({ hypothesis: "Test pending legacy raw input identity", approved: true });
  const person = buyer(1);
  sendQuote(person.id, 1);
  const acceptedFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const original = compareOrderExports(acceptedFiles, "USD");
  const changedFiles = { ...acceptedFiles, before: acceptedFiles.before + "\n" };
  const changed = compareOrderExports(changedFiles, "USD");
  expect(changed.fingerprint).toBe(original.fingerprint);
  expect(changed.acceptedInputHash).not.toBe(original.acceptedInputHash);
  recordSalesReply(person.id, { id: "legacy-raw-identity", from: person.email, text: "Accept the audit.", receivedAt: Date.now() });
  const acceptance = approvedSalesOrder({ id: person.id, replyId: "legacy-raw-identity", approved: true,
    terms: salesOfferTerms("audit", null), inputFingerprint: original.fingerprint, priorFingerprints: new Map<string, string>(),
    currency: "USD" }).acceptance;
  const db = new Database(path.join(home, "sales.db"));
  try { db.prepare("UPDATE sales_orders SET acceptedInputHash=NULL WHERE orderId=?").run(acceptance.orderId); }
  finally { db.close(); }

  expect(() => approvedSalesOrder({ id: person.id, replyId: "legacy-raw-identity", approved: true,
    terms: salesOfferTerms("audit", null), inputFingerprint: changed.fingerprint, acceptedInputHash: changed.acceptedInputHash,
    priorFingerprints: new Map<string, string>(), currency: "USD" })).toThrow("original accepted files");
  expect(salesLead(person.id).orderHistory).toMatchObject([{ orderId: acceptance.orderId,
    inputFingerprint: original.fingerprint, acceptedInputHash: null, issuedAt: null }]);

  withFinance(finance => finance.saveBank({ name: "Fixture Owner", bsb: "032001", accountNumber: "123456" }));
  const reportDb = new Database(path.join(home, "report-orders.db"));
  try {
    const reports = createOrderStore(reportDb, "fixture-sales", { enqueue: key => key, get: () => undefined });
    const report = reports.create({ id: acceptance.orderId, optedIn: true, recipient: person.email, amountAud: "299.00",
      prompt: "Prepare the verified fixture report.", catalog: { before: changed.before, after: changed.after,
        maxDirectCostAud: "10.00", currency: "USD", acceptedInputs: changedFiles } });
    expect(() => markSalesInvoiced(acceptance, report)).toThrow("original accepted files");
    expect(salesLead(person.id).orderHistory[0].issuedAt).toBeNull();
  } finally { reportDb.close(); }
});

it("does not backfill or rebind an unavailable legacy acceptance hash", () => {
  restartSalesDemandTest({ hypothesis: "Test legacy accepted report", approved: true });
  const person = buyer(1);
  sendQuote(person.id, 1);
  const acceptedFiles = { before: "sku,unit_price\nSKU-1,1.00\n", after: "sku,unit_price\nSKU-1,1.25\n" };
  const compared = compareOrderExports(acceptedFiles, "USD");
  recordSalesReply(person.id, { id: "legacy-report", from: person.email, text: "Accept the audit.", receivedAt: Date.now() });
  const input = { id: person.id, replyId: "legacy-report", approved: true, terms: salesOfferTerms("audit", null),
    inputFingerprint: compared.fingerprint, acceptedInputHash: compared.acceptedInputHash,
    priorFingerprints: new Map<string, string>(), currency: "USD" as const };
  const initial = approvedSalesOrder(input).acceptance;
  const db = new Database(path.join(home, "sales.db"));
  try { db.exec("ALTER TABLE sales_orders DROP COLUMN acceptedInputHash"); }
  finally { db.close(); }

  const projected = readSales(db => db.prepare("SELECT * FROM sales_orders WHERE orderId=?").get(initial.orderId), { projectLegacy: true });
  expect(projected).toMatchObject({ orderId: initial.orderId, acceptedInputHash: null });
  const readonlyDb = new Database(path.join(home, "sales.db"), { readonly: true });
  try {
    expect(readonlyDb.prepare<[], { name: string }>("PRAGMA table_info(sales_orders)").all().some(column => column.name === "acceptedInputHash")).toBe(false);
  } finally { readonlyDb.close(); }

  const changed = compareOrderExports({ ...acceptedFiles, before: acceptedFiles.before + "\n" }, "USD");
  expect(() => approvedSalesOrder({ ...input, acceptedInputHash: changed.acceptedInputHash }))
    .toThrow("original accepted files");
  const replay = approvedSalesOrder({ ...input, acceptedInputHash: undefined }).acceptance;
  expect(replay.orderId).toBe(initial.orderId);
  expect(replay.inputFingerprint).toBe(compared.fingerprint);
  expect(replay.acceptedInputHash).toBeNull();
});

it("requires explicit buyer acceptance before it admits an order contract", () => {
  expect(() => approvedSalesOrder({ id: "unapproved-buyer", replyId: "unknown", approved: false,
    terms: salesOfferTerms("audit", null), inputFingerprint: "fixture", priorFingerprints: new Map<string, string>() }))
    .toThrow("Confirm that the customer accepted the exact scope and AUD $299.00 price.");
});

it("pins a reduced paid scope only after a changed, approved experiment", () => {
  restartSalesDemandTest({ hypothesis: "Smaller scope for a price objection", offerVersion: "small", approved: true });
  const person = buyer(1);
  const draft = defaultSalesDraft(person.id, "AUD");
  expect(draft.body).toContain("AUD $99.00");
  expect(draft.body).toContain("up to 100 rows");
  claimSalesMail(draft.id, "fixture-mail@example.net", true, true, "AUD");
  finishSalesMail(draft.id, { id: "small-quote", threadId: "small-thread" });
  recordSalesReply(person.id, { id: "small-acceptance", from: person.email, text: "Accept AUD 99 for matching AUD files.", receivedAt: Date.now() });
  const terms = { id: person.id, replyId: "small-acceptance", approved: true, terms: salesOfferTerms("audit", null),
    inputFingerprint: "small-fingerprint", priorFingerprints: new Map<string, string>(), currency: "AUD" as const };
  expect(() => approvedSalesOrder(terms)).toThrow("match the attributed quote");
  expect(approvedSalesOrder({ ...terms, version: "small" }).acceptance).toMatchObject({ amountCents: 9900 });
});

it("recovers recognizable legacy terms without rewriting the sent quote or admitting an unknown scope", () => {
  restartSalesDemandTest({ hypothesis: "Small AUD scope", offerVersion: "small", approved: true });
  const person = buyer(1);
  const draft = defaultSalesDraft(person.id, "AUD");
  claimSalesMail(draft.id, "fixture-mail@example.net", true, true, "AUD");
  finishSalesMail(draft.id, { id: "legacy-receipt", threadId: "legacy-thread" });
  recordSalesReply(person.id, { id: "legacy-acceptance", from: person.email, text: "We accept the AUD scope.", receivedAt: Date.now() });
  const terms = { id: person.id, replyId: "legacy-acceptance", approved: true, terms: salesOfferTerms("audit", null),
    inputFingerprint: "legacy-fingerprint", priorFingerprints: new Map<string, string>(), currency: "AUD" as const, version: "small" as const };
  const original = approvedSalesOrder(terms).acceptance;
  const db = new Database(path.join(home, "sales.db"));
  try {
    db.exec("ALTER TABLE sales_orders DROP COLUMN currency; ALTER TABLE sales_orders DROP COLUMN version;" +
      "ALTER TABLE sales_messages DROP COLUMN kind; ALTER TABLE sales_messages DROP COLUMN quoteCurrency;" +
      "ALTER TABLE sales_messages DROP COLUMN quoteVersion; ALTER TABLE sales_messages DROP COLUMN quoteExpiresAt;");
  } finally { db.close(); }
  const legacyFile = path.join(home, "sales.db");
  const legacyBytes = fs.readFileSync(legacyFile);
  const migrated = salesLead(person.id);
  expect(migrated.messages[0]).toMatchObject({ kind: "quote", state: "sent", body: draft.body, subject: draft.subject,
    providerId: "legacy-receipt", threadId: "legacy-thread" });
  expect(migrated.orderHistory[0]).toMatchObject({ orderId: original.orderId, currency: "AUD", version: "small", scope: original.scope });
  expect(fs.readFileSync(legacyFile)).toEqual(legacyBytes);
  expect(approvedSalesOrder(terms).acceptance.orderId).toBe(original.orderId);
  const malformed = new Database(path.join(home, "sales.db"));
  try { malformed.prepare("UPDATE sales_orders SET scope='Unknown historical scope',currency=NULL,version=NULL WHERE orderId=?").run(original.orderId); }
  finally { malformed.close(); }
  expect(salesLead(person.id).orderHistory[0]).toMatchObject({ currency: null, version: null, scope: "Unknown historical scope" });
  expect(() => approvedSalesOrder(terms)).toThrow("different terms");
});
