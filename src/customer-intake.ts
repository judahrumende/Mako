import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { orderOperations } from "./order-operations.js";
import { customerRecords } from "./customer-records.js";
import { fleetDirectory } from "./fleet-paths.js";
import { readSales } from "./sales-store.js";
import { deliveredCorrections } from "./sales-orders.js";
import { compareOrderExports, validateExport } from "./skills/supplier-export.js";
import type { CatalogCurrency, SupplierContract } from "./skills/catalog-report.js";

export type IntakeDelivery = { deliver(email: string, invitation: { link: string; code: string }): void | Promise<void> };
type Grant = { id: string; leadId: string; orderId: string; email: string; quoteDigest: string; expires: number; revoked: number; attempts: number; used: number };
type Session = { grantId: string; expires: number };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
function unavailable(): never { throw new IntakeError(404, "Record unavailable."); }
export class IntakeError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function database<T>(fn: (db: Database.Database) => T): T {
  const root = fleetDirectory();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = path.join(root, "customer-intake.db");
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error("Invalid intake store.");
    fs.fchmodSync(fd, 0o600);
  } finally { fs.closeSync(fd); }
  const db = new Database(file);
  try {
    db.pragma("foreign_keys = ON");
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS grants (
        id TEXT PRIMARY KEY, leadId TEXT NOT NULL, orderId TEXT NOT NULL, email TEXT NOT NULL,
        quoteDigest TEXT NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0,
        tokenHash TEXT UNIQUE NOT NULL, codeHash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        tokenHash TEXT PRIMARY KEY, grantId TEXT NOT NULL REFERENCES grants(id), expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS uploads (
        grantId TEXT NOT NULL REFERENCES grants(id), requestId TEXT NOT NULL, side TEXT NOT NULL,
        name TEXT NOT NULL, content TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(grantId,requestId),
        UNIQUE(grantId,side)
      );
      CREATE TABLE IF NOT EXISTS portal_acceptances (
        leadId TEXT NOT NULL, orderId TEXT NOT NULL, revision TEXT NOT NULL,
        requestId TEXT NOT NULL, acceptedAt INTEGER NOT NULL,
        PRIMARY KEY(leadId,orderId,revision), UNIQUE(leadId,orderId,requestId)
      );
      CREATE TABLE IF NOT EXISTS requests (
        grantId TEXT NOT NULL REFERENCES grants(id), requestId TEXT NOT NULL, kind TEXT NOT NULL,
        body TEXT NOT NULL, digest TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(grantId,requestId)
      );
    `);
    return fn(db);
  } finally { db.close(); }
}
function quoteHash(order: Awaited<ReturnType<ReturnType<typeof customerRecords>["order"]>>) {
  return hash(JSON.stringify([order.leadId, order.orderId, order.invoiceId, order.scope, order.amountCents,
    order.inputFingerprint, order.agreement, order.contract, order.currency]));
}
async function verifiedOrder(grant: Pick<Grant, "leadId" | "orderId" | "email" | "quoteDigest">) {
  try {
    const records = customerRecords({ kind: "customer", leadId: grant.leadId, email: grant.email });
    const order = await records.order(grant);
    if (quoteHash(order) !== grant.quoteDigest) unavailable();
    return { order, records };
  } catch { return unavailable(); }
}
function active(db: Database.Database, grantId: string) {
  const grant = db.prepare<[string], Grant>("SELECT * FROM grants WHERE id=?").get(grantId);
  if (!grant || grant.revoked || grant.expires <= Date.now()) unavailable();
  return grant;
}
function sessionGrant(token: string | undefined) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return unavailable();
  return database(db => {
    const session = db.prepare<[string], Session>("SELECT * FROM sessions WHERE tokenHash=?").get(hash(token));
    if (!session || session.expires <= Date.now()) return unavailable();
    return active(db, session.grantId);
  });
}
export async function inviteIntake(key: { leadId: string; orderId: string }, origin: string, delivery: IntakeDelivery) {
  const email = readSales(db => db.prepare<[string, string], { email: string }>(`
    SELECT l.email FROM sales_orders o JOIN sales_leads l ON l.id=o.leadId
    JOIN sales_replies r ON r.id=o.replyId AND r.leadId=l.id AND lower(r."from")=l.email
    WHERE o.leadId=? AND o.orderId=? AND o.issuedAt IS NOT NULL AND l.email IS NOT NULL
  `).get(key.leadId, key.orderId)?.email) ?? unavailable();
  const records = customerRecords({ kind: "customer", leadId: key.leadId, email });
  const order = await records.order(key).catch(unavailable);
  const id = secret(), token = secret(), code = String(randomInt(10000000, 100000000));
  const expires = Date.now() + 15 * 60_000;
  database(db => db.transaction(() => {
    db.prepare("UPDATE grants SET revoked=1 WHERE leadId=? AND orderId=?").run(key.leadId, key.orderId);
    db.prepare(`INSERT INTO grants(id,leadId,orderId,email,quoteDigest,expires,tokenHash,codeHash)
      VALUES (?,?,?,?,?,?,?,?)`).run(id, key.leadId, key.orderId, email, quoteHash(order), expires, hash(token), hash(token + code));
  }).immediate());
  try { await delivery.deliver(email, { link: origin + "/customer-intake#" + token, code }); }
  catch {
    database(db => db.prepare("UPDATE grants SET revoked=1 WHERE id=?").run(id));
    throw new IntakeError(503, "The fixture inbox could not receive the invitation.");
  }
  return { id, expires };
}
export function revokeIntake(id: string) {
  database(db => db.prepare("UPDATE grants SET revoked=1 WHERE id=?").run(id));
  return { revoked: true };
}
export async function openIntake(token: unknown, code: unknown) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token) || typeof code !== "string" || !/^\d{8}$/.test(code)) unavailable();
  const grant = database(db => db.transaction(() => {
    const row = db.prepare<[string], Grant & { codeHash: string }>("SELECT * FROM grants WHERE tokenHash=?").get(hash(token));
    if (!row || row.revoked || row.used || row.expires <= Date.now() || row.attempts >= 5) return null;
    const valid = timingSafeEqual(Buffer.from(row.codeHash, "hex"), Buffer.from(hash(token + code), "hex"));
    db.prepare("UPDATE grants SET attempts=attempts+1,used=? WHERE id=?").run(valid ? 1 : 0, row.id);
    return valid ? row : null;
  }).immediate());
  if (!grant) return unavailable();
  await verifiedOrder(grant);
  const session = secret();
  database(db => db.transaction(() => {
    active(db, grant.id);
    db.prepare("INSERT INTO sessions VALUES (?,?,?)").run(hash(session), grant.id, Date.now() + 30 * 60_000);
  }).immediate());
  return session;
}
function safeId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(value)) throw new IntakeError(400, "Use a valid request ID.");
  return value;
}
async function deliveredReports(grant: Grant) {
  const { order, records } = await verifiedOrder(grant);
  if (order.state !== "delivered" || !order.deliveryEvidence) return [];
  try {
    await records.exportReport({ leadId: grant.leadId, orderId: grant.orderId, inputFingerprint: order.inputFingerprint }, "json");
  } catch { return []; }
  const original = { revision: hash(JSON.stringify([grant.orderId, order.inputFingerprint, order.deliveryEvidence])), kind: "original" };
  const corrections = deliveredCorrections(grant, grant.email, order.contract, order.currency);
  return [original, ...corrections.map(({ revision, kind }) => ({ revision, kind }))];
}

export async function acceptIntakeReport(token: string | undefined, input: Record<string, unknown>) {
  const grant = sessionGrant(token);
  const requestId = safeId(input.requestId);
  const reports = await deliveredReports(grant);
  if (typeof input.revision !== "string" || reports.at(-1)?.revision !== input.revision) unavailable();
  const revision = input.revision;
  return database(db => db.transaction(() => {
    active(db, grant.id);
    const previous = db.prepare<[string, string, string], { revision: string }>(
      "SELECT revision FROM portal_acceptances WHERE leadId=? AND orderId=? AND requestId=?").get(grant.leadId, grant.orderId, requestId);
    if (previous && previous.revision !== revision) throw new IntakeError(409, "This request already accepts a different revision.");
    const result = db.prepare("INSERT OR IGNORE INTO portal_acceptances VALUES (?,?,?,?,?)")
      .run(grant.leadId, grant.orderId, revision, requestId, Date.now());
    return { accepted: true, replay: result.changes === 0 };
  }).immediate());
}

export async function intakeView(token: string | undefined) {
  const grant = sessionGrant(token);
  const { order } = await verifiedOrder(grant);
  const reports = await deliveredReports(grant);
  return database(db => {
    active(db, grant.id);
    const uploads = db.prepare<[string], { side: string; name: string }>("SELECT side,name FROM uploads WHERE grantId=?").all(grant.id);
    const requests = db.prepare<[string, string], { kind: string; created: number }>(
      `SELECT r.kind,r.created FROM requests r JOIN grants g ON g.id=r.grantId
       WHERE g.leadId=? AND g.orderId=? ORDER BY r.created,r.rowid`).all(grant.leadId, grant.orderId);
    return { orderId: order.orderId, scope: order.scope, amountCents: order.amountCents, state: order.state,
      currency: order.currency, contract: order.contract, agreement: order.agreement.text, quoteDigest: grant.quoteDigest, uploads, requests,
      invoiceId: order.invoiceId, canDownload: reports.length > 0,
      reports: reports.map(report => ({ ...report, current: report === reports.at(-1), accepted: Boolean(db.prepare(
        "SELECT 1 FROM portal_acceptances WHERE leadId=? AND orderId=? AND revision=?"
      ).get(grant.leadId, grant.orderId, report.revision)) })) };
  });
}
export async function uploadIntake(token: string | undefined, input: Record<string, unknown>) {
  const grant = sessionGrant(token);
  const { order } = await verifiedOrder(grant);
  const requestId = safeId(input.requestId);
  const { side, name, content } = input;
  if ((side !== "before" && side !== "after") || typeof name !== "string" ||
      !/^[a-z0-9][a-z0-9 _()-]{0,123}\.csv$/i.test(name) || typeof content !== "string" ||
      Buffer.byteLength(content) > 256 * 1024 || content.includes("\uFFFD") || /[\uD800-\uDFFF]/u.test(content)) {
    throw new IntakeError(400, "Choose a UTF-8 CSV with a safe name, up to 256 KB.");
  }
  try { validateExport(content, side, order.currency, order.contract); }
  catch (error) { throw new IntakeError(400, error instanceof Error ? error.message : "Invalid CSV."); }
  const digest = hash(JSON.stringify([side, name, content]));
  return database(db => db.transaction(() => {
    active(db, grant.id);
    const existing = db.prepare<[string, string], { digest: string }>("SELECT digest FROM uploads WHERE grantId=? AND requestId=?").get(grant.id, requestId);
    if (existing) {
      if (existing.digest !== digest) throw new IntakeError(409, "This request ID already contains a different file.");
      return { saved: true, replay: true };
    }
    if (db.prepare("SELECT 1 FROM uploads WHERE grantId=? AND side=?").get(grant.id, side)) {
      throw new IntakeError(409, "This file is already saved. Ask for a correction to replace it.");
    }
    db.prepare("INSERT INTO uploads VALUES (?,?,?,?,?,?)").run(grant.id, requestId, side, name, content, digest);
    return { saved: true, replay: false };
  }).immediate());
}

export async function intakeValidation(token: string | undefined) {
  const grant = sessionGrant(token);
  const { order } = await verifiedOrder(grant);
  return database(db => {
    active(db, grant.id);
    const files = db.prepare<[string], { side: "before" | "after"; content: string }>("SELECT side,content FROM uploads WHERE grantId=?").all(grant.id);
    const before = files.find(file => file.side === "before"), after = files.find(file => file.side === "after");
    if (!before || !after) return { state: "waiting_for_files" };
    try {
      const result = compareOrderExports({ before: before.content, after: after.content }, order.currency, order.contract);
      return { state: result.fingerprint === order.inputFingerprint ? "matches_approved" : "review_required" };
    } catch { return { state: "invalid_comparison" }; }
  });
}

export async function intakeAction(token: string | undefined, input: Record<string, unknown>) {
  const grant = sessionGrant(token);
  await verifiedOrder(grant);
  const requestId = safeId(input.requestId);
  const kind = input.kind;
  if (kind !== "quote_acknowledgement" && kind !== "correction" && kind !== "support" &&
      kind !== "repeat_order" && kind !== "privacy") throw new IntakeError(400, "Choose a supported request.");
  if (kind === "quote_acknowledgement" && input.quoteDigest !== grant.quoteDigest) unavailable();
  const body = input.body;
  if (typeof body !== "string" || body.length > 2000 || (kind !== "quote_acknowledgement" && !body.trim()) ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body)) {
    throw new IntakeError(400, "Enter a request of up to 2,000 characters.");
  }
  const digest = hash(JSON.stringify([kind, body, kind === "quote_acknowledgement" ? grant.quoteDigest : null]));
  return database(db => db.transaction(() => {
    active(db, grant.id);
    const saved = db.prepare<[string, string], { digest: string }>("SELECT digest FROM requests WHERE grantId=? AND requestId=?").get(grant.id, requestId);
    if (saved && saved.digest !== digest) throw new IntakeError(409, "This request ID already has different details.");
    if (!saved) db.prepare("INSERT INTO requests VALUES (?,?,?,?,?,?)").run(grant.id, requestId, kind, body, digest, Date.now());
    return { saved: true, replay: Boolean(saved) };
  }).immediate());
}

export async function intakeInvoice(token: string | undefined) {
  const grant = sessionGrant(token);
  await verifiedOrder(grant);
  const invoice = await orderOperations("chief-of-staff").invoice(grant.orderId);
  database(db => active(db, grant.id));
  return invoice;
}

export async function intakeDownload(token: string | undefined, format: unknown, revision?: string | null) {
  if (format !== "csv" && format !== "json" && format !== "printable") unavailable();
  const grant = sessionGrant(token);
  const { order, records } = await verifiedOrder(grant);
  try {
    const reports = await deliveredReports(grant);
    if (!reports.length || (revision && !reports.some(report => report.revision === revision))) return unavailable();
    const correction = revision && reports.find(report => report.revision === revision)?.kind === "correction"
      ? deliveredCorrections(grant, grant.email, order.contract, order.currency).find(report => report.revision === revision) : undefined;
    const result = correction ? correction.formats[format] : await records.exportReport({ leadId: grant.leadId, orderId: grant.orderId,
      inputFingerprint: order.inputFingerprint }, format);
    database(db => active(db, grant.id));
    return result;
  } catch { return unavailable(); }
}

// Keep the original accepted order authoritative. Intake files and acknowledgements
// are evidence for review and never create an invoice, payment or dispatch.

export function intakePort() {
  return database(db => {
    const value = db.prepare<[], { value: string }>("SELECT value FROM settings WHERE key='port'").get()?.value;
    const port = Number(value);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0;
  });
}
export function saveIntakePort(port: number) {
  database(db => db.prepare("INSERT OR REPLACE INTO settings VALUES ('port',?)").run(String(port)));
}
export function reviewIntake(id: string) {
  return database(db => {
    const grant = db.prepare<[string], Grant>("SELECT * FROM grants WHERE id=?").get(id);
    if (!grant) return unavailable();
    return {
      id, leadId: grant.leadId, orderId: grant.orderId, expires: grant.expires, revoked: Boolean(grant.revoked),
      uploads: db.prepare("SELECT requestId,side,name,content,digest FROM uploads WHERE grantId=?").all(id),
      requests: db.prepare("SELECT requestId,kind,body,created FROM requests WHERE grantId=? ORDER BY created").all(id),
      acceptances: db.prepare("SELECT revision,acceptedAt FROM portal_acceptances WHERE leadId=? AND orderId=? ORDER BY acceptedAt")
        .all(grant.leadId, grant.orderId),
    };
  });
}
