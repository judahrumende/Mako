import { fleetPaused } from "../state/fleet-state.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import { audCents, withFinance, readFinanceProjection, readFinanceProjectionEvidence,
  markExistingFinanceCardPayment, settleExistingFinanceCardBatch } from "../manual-finance.js";
import { withFleetLock } from "../dispatch-lock.js";
import { bankPayment, orderOperations } from "../order-operations.js";
import type { ReportOrder } from "../orders.js";
import type { CardAllocation, CardAdjustment } from "../card-settlement.js";
import { hostEffectDigest, runRuntimeHostEffect } from "../continuity/host-coordinator.js";

type Mode = "test" | "live";
type Credentials = { mode: Mode; userId: string; apiKey: string; entityId: string; contractId: string; threeDsId: string };
type Invoice = {
  reference: string; mode: Mode; entityId: string; contractId: string; threeDsId: string;
  description: string; amountCents: number;
  checkoutId: string | null; url: string | null; transactionId: string | null;
  orderReference: string | null; orderId: string | null;
  createdAt: number; verifiedAt: number;
  state: "creating" | "awaiting" | "captured" | "review" | "held" | "failed"; checkedAt: number; message: string;
};

const endpoints = {
  test: "https://cst.test-gsc.vfims.com/oidc",
  live: "https://au.gsc.verifone.cloud/oidc",
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const referencePattern = /^AP-[a-f0-9-]{36}$/;
const interval = 30_000;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an OnlinePay response or form object.");
  return Object.fromEntries(Object.entries(value));
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) throw new Error("Enter the ID exactly as shown in OnlinePay.");
  return value.toLowerCase();
}

function modeOf(value: unknown): Mode {
  if (value === "test" || value === "live") return value;
  throw new Error("Choose a payment environment.");
}

function liveEnabled() {
  return process.env.ARCHIPELAGO_ONLINEPAY_LIVE === "1";
}

function privateFile(name: string) {
  const directory = fleetDirectory();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, name);
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) throw new Error("OnlinePay storage must be a private local file.");
  } finally {
    fs.closeSync(fd);
  }
  return file;
}

function privateDatabase() {
  const db = new Database(privateFile("onlinepay.db"));
  try {
    db.prepare("ATTACH DATABASE ? AS credentials").run(privateFile("onlinepay-credentials.db"));
    db.exec(`
      CREATE TABLE IF NOT EXISTS credentials.merchant_connections (
        mode TEXT PRIMARY KEY, userId TEXT NOT NULL, apiKey TEXT NOT NULL,
        entityId TEXT NOT NULL, contractId TEXT NOT NULL, threeDsId TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS merchant_invoices (
        reference TEXT PRIMARY KEY, mode TEXT NOT NULL, entityId TEXT NOT NULL,
        contractId TEXT NOT NULL, threeDsId TEXT NOT NULL,
        description TEXT NOT NULL, amountCents INTEGER NOT NULL,
        checkoutId TEXT, url TEXT, transactionId TEXT,
        state TEXT NOT NULL, checkedAt INTEGER NOT NULL, message TEXT NOT NULL,
        UNIQUE(mode, checkoutId), UNIQUE(mode, transactionId)
      );
    `);
    const columns = db.prepare<[], { name: string }>("PRAGMA table_info(merchant_invoices)").all();
    if (!columns.some(column => column.name === "orderReference")) db.exec("ALTER TABLE merchant_invoices ADD COLUMN orderReference TEXT");
    if (!columns.some(column => column.name === "orderId")) db.exec("ALTER TABLE merchant_invoices ADD COLUMN orderId TEXT");
    if (!columns.some(column => column.name === "createdAt")) db.exec("ALTER TABLE merchant_invoices ADD COLUMN createdAt INTEGER NOT NULL DEFAULT 0");
    if (!columns.some(column => column.name === "verifiedAt")) db.exec("ALTER TABLE merchant_invoices ADD COLUMN verifiedAt INTEGER NOT NULL DEFAULT 0");
    db.exec("DROP INDEX IF EXISTS merchant_order_reference; CREATE UNIQUE INDEX IF NOT EXISTS merchant_active_order_reference ON merchant_invoices(orderReference) WHERE orderReference IS NOT NULL AND state <> 'failed'");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const invoiceColumns = ["reference", "mode", "entityId", "contractId", "threeDsId", "description", "amountCents",
  "checkoutId", "url", "transactionId", "state", "checkedAt", "message", "orderReference", "orderId", "createdAt", "verifiedAt"];
const connectionColumns = ["mode", "userId", "apiKey", "entityId", "contractId", "threeDsId"];

function existingPrivateFile(name: string): string | undefined {
  const file = path.join(fleetDirectory(), name);
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("OnlinePay evidence is unavailable or incomplete.");
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) {
      throw new Error("OnlinePay evidence is unavailable or incomplete.");
    }
  } finally { fs.closeSync(fd); }
  return file;
}

function requireCurrentTable(db: Database.Database, table: string, expectedColumns: string[], schema = "main") {
  const exists = db.prepare<[string], { name: string }>(
    `SELECT name FROM ${schema}.sqlite_schema WHERE type='table' AND name=?`).get(table);
  const columns = exists ? db.prepare<[], { name: string }>(`PRAGMA ${schema}.table_info(${table})`).all().map(row => row.name).sort() : [];
  const version = db.prepare<[], { user_version: number }>(`PRAGMA ${schema}.user_version`).get()?.user_version;
  if (version !== 0 ||
      JSON.stringify(columns) !== JSON.stringify([...expectedColumns].sort())) {
    throw new Error("OnlinePay evidence is unavailable or incomplete.");
  }
}

function readConnectionRows(db: Database.Database, schema = "main"): Credentials[] {
  requireCurrentTable(db, "merchant_connections", connectionColumns, schema);
  const rows = db.prepare<[], Credentials>(`SELECT mode,userId,apiKey,entityId,contractId,threeDsId FROM ${schema}.merchant_connections ORDER BY mode`).all();
  if (rows.some(row => !["test", "live"].includes(row.mode) || !uuid.test(row.userId) ||
      !/^[\x21-\x7e]{1,4096}$/.test(row.apiKey) || !uuid.test(row.entityId) || !uuid.test(row.contractId) || !uuid.test(row.threeDsId))) {
    throw new Error("OnlinePay evidence is unavailable or incomplete.");
  }
  return rows;
}

function readSavedConnectionSnapshot(file: string | undefined): { present: boolean; rows: Credentials[] } {
  if (!file) return { present: false, rows: [] };
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    db.exec("BEGIN");
    const rows = readConnectionRows(db);
    db.exec("COMMIT");
    return { present: true, rows };
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  } finally { db.close(); }
}

class OnlinePayHttpError extends Error {
  constructor(readonly status: number) {
    super(`OnlinePay returned HTTP ${status}. Check your merchant access and contracts.`);
  }
}

async function request(credentials: Credentials, endpoint: string, body?: object): Promise<unknown> {
  const perform = async () => {
    const response = await fetch(endpoints[credentials.mode] + endpoint, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${credentials.userId}:${credentials.apiKey}`).toString("base64")}`,
        Accept: "application/json", "Content-Type": "application/json",
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new OnlinePayHttpError(response.status);
    }
    return response.json();
  };
  if (!body) return perform();
  const digest = hostEffectDigest({ mode: credentials.mode, endpoint, body });
  return runRuntimeHostEffect(`onlinepay:${digest}`, digest, perform);
}

function lookupPath(entityId: string, reference: string) {
  const query = new URLSearchParams({ search: `entity_id==${entityId};merchant_reference==${reference}`, page_size: "2" });
  return `/checkout-service/v2/checkout?${query}`;
}

function checkoutUrl(value: unknown, id: string) {
  if (typeof value !== "string") throw new Error("OnlinePay did not provide a checkout link.");
  const url = new URL(value);
  const host = url.hostname;
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !["verifone.cloud", "vfims.com", "vficloud.net"].some(domain => host.endsWith(`.${domain}`)) ||
      url.pathname !== `/v2/checkout/${id}/view`) throw new Error("OnlinePay returned an unexpected checkout link.");
  return url.href;
}

function connection(db: Database.Database, mode: Mode) {
  return db.prepare<[Mode], Credentials>(
    "SELECT mode,userId,apiKey,entityId,contractId,threeDsId FROM credentials.merchant_connections WHERE mode = ?").get(mode);
}

function invoiceFor(db: Database.Database, reference: string) {
  const row = db.prepare<[string], Invoice>(`SELECT ${invoiceColumns.join(", ")} FROM merchant_invoices WHERE reference = ?`).get(reference);
  if (!row) throw new Error("OnlinePay invoice not found.");
  return row;
}

// Customer checkout uses the same private merchant connections. The owner must
// explicitly bind the merchant entity to the saved seller before it is offered.
export function customerOnlinePayConfig(sellerAbn: string) {
  const mode = process.env.ARCHIPELAGO_CUSTOMER_ONLINEPAY_MODE;
  if ((mode !== "test" && mode !== "live") ||
      (mode === "live" && !liveEnabled()) ||
      process.env.ARCHIPELAGO_CUSTOMER_ONLINEPAY_ABN !== sellerAbn ||
      !readFinanceProjection((_db, finance) => finance.businessIdentity()?.abn === sellerAbn) ||
      !fs.existsSync(path.join(fleetDirectory(), "onlinepay.db")))
    throw new Error("OnlinePay is unavailable for this seller.");
  const db = privateDatabase();
  try {
    const c = connection(db, mode);
    if (!c || c.entityId !== process.env.ARCHIPELAGO_CUSTOMER_ONLINEPAY_ENTITY?.toLowerCase())
      throw new Error("OnlinePay merchant does not match the approved seller.");
    return { mode: mode as Mode, entityId: c.entityId, contractId: c.contractId, threeDsId: c.threeDsId };
  } finally { db.close(); }
}

export async function customerOnlinePayRequest(sellerAbn: string, entityId: string, mode: Mode, endpoint: string, body?: object) {
  const config = customerOnlinePayConfig(sellerAbn);
  if (config.mode !== mode || config.entityId !== entityId) throw new Error("OnlinePay merchant changed.");
  const db = privateDatabase();
  try {
    const c = connection(db, mode);
    if (!c || c.entityId !== entityId) throw new Error("Reconnect the original merchant.");
    return await request(c, endpoint, body);
  } finally { db.close(); }
}
export { lookupPath as onlinePayLookupPath, checkoutUrl as onlinePayCheckoutUrl };

export function linkedCheckoutStatus(reference: string) {
  const file = existingPrivateFile("onlinepay.db");
  if (!file) return null;
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    db.exec("BEGIN");
    requireCurrentTable(db, "merchant_invoices", invoiceColumns);
    const result = db.prepare<[string], Pick<Invoice, "reference" | "state" | "url">>(
      "SELECT reference,state,url FROM merchant_invoices WHERE reference=? AND orderReference IS NOT NULL").get(reference) ?? null;
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  } finally { db.close(); }
}

function overview(db: Database.Database, connections: Array<Pick<Credentials, "mode">>) {
  const invoices = db.prepare<[], Invoice>(`SELECT ${invoiceColumns.join(", ")} FROM merchant_invoices ORDER BY rowid DESC`).all();
  const projectFinance = (_financeDb: Database.Database, projection: ReturnType<typeof import("../manual-finance.js").financeProjection>) => ({
    businessIdentity: projection.businessIdentity() ?? null,
    adjustments: projection.onlinePayAdjustmentHistory(),
    linkedRoutes: new Set(invoices.filter(invoice => invoice.orderReference).filter(invoice => {
      const route = projection.cardRoute(invoice.orderReference!);
      return route?.merchantReference === invoice.reference && route.agent === "chief-of-staff" &&
        route.amountCents === invoice.amountCents;
    }).map(invoice => invoice.reference)),
    settled: invoices.some(invoice => invoice.orderReference)
      ? new Set(projection.orderPayments("chief-of-staff").filter(row => row.rail === "card").map(row => row.reference)) : new Set<string>(),
  });
  const linkedInvoice = invoices.some(invoice => invoice.orderReference);
  const financeEvidence = linkedInvoice
    ? readFinanceProjectionEvidence(projectFinance)
    : { available: true as const, value: readFinanceProjection(projectFinance), paymentEvidenceAvailable: true };
  const finance = financeEvidence.available && financeEvidence.paymentEvidenceAvailable ? financeEvidence.value : undefined;
  const visible = invoices.filter(invoice => !invoice.orderReference || finance?.linkedRoutes.has(invoice.reference));
  // A rejected checkout can be retried with a new merchant reference. Keep the
  // failed attempt in storage, but only retire it behind a verified replacement.
  const current = new Map(visible.filter(row => row.orderReference).map(row => [row.orderReference, row]));
  const incomplete = invoices.some(invoice => {
    if (!invoice.orderReference || finance?.linkedRoutes.has(invoice.reference)) return false;
    const replacement = current.get(invoice.orderReference);
    return !(replacement && invoice.state === "failed" && invoice.checkoutId === null &&
      invoice.url === null && invoice.transactionId === null && invoice.verifiedAt === 0 &&
      invoice.mode === "live" && replacement.mode === invoice.mode && invoice.orderId &&
      replacement.orderId === invoice.orderId && replacement.amountCents === invoice.amountCents);
  });
  return {
    liveEnabled: liveEnabled(),
    businessIdentity: finance?.businessIdentity ?? null,
    adjustments: finance?.adjustments ?? [],
    connections,
    invoices: visible.map(invoice => ({
      ...invoice,
      settled: Boolean(invoice.state === "captured" && invoice.orderReference && finance?.settled.has(invoice.orderReference)),
    })),
    evidenceStatus: incomplete ? "incomplete" as const : "available" as const,
    evidenceReason: !incomplete ? null : !financeEvidence.available && financeEvidence.reason === "missing"
      ? "finance-source-missing" as const : "finance-source-unavailable" as const,
  };
}

function readOverview() {
  const file = existingPrivateFile("onlinepay.db");
  if (!file) {
    const credentials = readSavedConnectionSnapshot(existingPrivateFile("onlinepay-credentials.db"));
    const finance = readFinanceProjection((_db, projection) => ({
      businessIdentity: projection.businessIdentity() ?? null,
      adjustments: projection.onlinePayAdjustmentHistory(),
      cardEvidence: projection.hasOnlinePayCardEvidence(),
    }));
    const evidenceReason = credentials.present ? "saved-credentials" as const
      : finance.cardEvidence ? "finance-card-records" as const : null;
    return {
      liveEnabled: liveEnabled(),
      businessIdentity: finance.businessIdentity,
      adjustments: finance.adjustments,
      connections: credentials.rows.map(({ mode }) => ({ mode })),
      invoices: [],
      evidenceStatus: evidenceReason ? "incomplete" as const : "not-configured" as const,
      evidenceReason,
    };
  }
  const credentials = readSavedConnectionSnapshot(existingPrivateFile("onlinepay-credentials.db"));
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    db.pragma("query_only = ON");
    db.exec("BEGIN");
    requireCurrentTable(db, "merchant_invoices", invoiceColumns);
    const result = overview(db, credentials.rows.map(({ mode }) => ({ mode })));
    const output = {
      ...result,
      invoices: result.invoices.map(({ entityId: _entityId, contractId: _contractId, threeDsId: _threeDsId, ...invoice }) => invoice),
    };
    db.exec("COMMIT");
    return output;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  } finally { db.close(); }
}

async function connect(db: Database.Database, fields: Record<string, unknown>, mode: Mode) {
  if (mode === "live" && !liveEnabled()) throw new Error("Live merchant setup is disabled.");
  const apiKey = fields.apiKey;
  if (typeof apiKey !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(apiKey)) throw new Error("Enter your OnlinePay API key.");
  const credentials: Credentials = {
    mode, apiKey, userId: identifier(fields.userId), entityId: identifier(fields.entityId),
    contractId: identifier(fields.contractId), threeDsId: identifier(fields.threeDsId),
  };
  const result = await request(credentials, lookupPath(credentials.entityId, `AP-${randomUUID()}`));
  if (!Array.isArray(result)) throw new Error("OnlinePay did not return a checkout list.");
  db.transaction(() => {
    const existing = connection(db, mode);
    const hasInvoices = db.prepare("SELECT 1 FROM merchant_invoices WHERE mode = ? LIMIT 1").get(mode);
    const otherMerchant = db.prepare(`SELECT 1 FROM merchant_invoices WHERE mode = ?
      AND (entityId <> ? OR contractId <> ? OR threeDsId <> ?) LIMIT 1`)
      .get(mode, credentials.entityId, credentials.contractId, credentials.threeDsId);
    if (otherMerchant || (hasInvoices && existing && (existing.entityId !== credentials.entityId ||
        existing.contractId !== credentials.contractId || existing.threeDsId !== credentials.threeDsId))) {
      throw new Error("Keep the original merchant and contracts for existing invoices. You can rotate the API credentials.");
    }
    db.prepare(`INSERT OR REPLACE INTO credentials.merchant_connections VALUES
      (@mode, @userId, @apiKey, @entityId, @contractId, @threeDsId)`).run(credentials);
  }).immediate();
}

function matchesCheckout(checkout: Record<string, unknown>, invoice: Invoice) {
  return checkout.entity_id === invoice.entityId && checkout.merchant_reference === invoice.reference &&
    checkout.currency_code === "AUD" && checkout.amount === invoice.amountCents &&
    checkout.interaction_type === "PAYMENT_LINK";
}

function mark(db: Database.Database, invoice: Invoice, state: Invoice["state"], message: string, transactionId?: string) {
  const now = Date.now();
  function markFinance() {
    if (!invoice.orderReference || markExistingFinanceCardPayment(
      invoice.orderReference, invoice.reference, "chief-of-staff", invoice.amountCents, state === "captured", transactionId, now)) return true;
    if (financeEvidenceCurrent(invoice)) {
      db.prepare("UPDATE merchant_invoices SET state='review',message=?,checkedAt=? WHERE reference=?")
        .run("Finance could not confirm the payment update. Check again before settlement.", Date.now(), invoice.reference);
    }
    return false;
  }
  // Payment eligibility is read from Finance. Withdraw it before a downgrade,
  // and restore it only after the merchant capture is durably confirmed.
  if (state !== "captured" && !markFinance()) return false;
  const update = db.prepare(`UPDATE merchant_invoices SET state = ?, message = ?, checkedAt = ?,
      verifiedAt=CASE WHEN ?='captured' THEN ? ELSE verifiedAt END, transactionId=COALESCE(?,transactionId)
    WHERE reference = ?`)
    .run(state, message, now, state, now, transactionId ?? null, invoice.reference);
  const persisted = invoiceFor(db, invoice.reference);
  return update.changes === 1 && persisted.state === state && persisted.checkedAt === now &&
    (state !== "captured" || (persisted.verifiedAt === now && persisted.orderReference === invoice.orderReference &&
      persisted.orderId === invoice.orderId && persisted.amountCents === invoice.amountCents)) &&
    (!transactionId || persisted.transactionId === transactionId) &&
    (state !== "captured" || markFinance());
}

function financeEvidenceCurrent(invoice: Invoice) {
  return hasFinanceSettlementEvidence(invoice);
}

async function reconcile(db: Database.Database, invoice: Invoice, savedCredentials?: Credentials) {
  if (invoice.state === "held" || invoice.state === "failed") return;
  const credentials = savedCredentials ?? connection(db, invoice.mode);
  function current() {
    if (!credentials || fleetPaused() || !financeEvidenceCurrent(invoice)) return false;
    try {
      const saved = readSavedConnectionSnapshot(existingPrivateFile("onlinepay-credentials.db")).rows
        .find(row => row.mode === invoice.mode);
      const persisted = invoiceFor(db, invoice.reference);
      return persisted.state === invoice.state && persisted.checkedAt === invoice.checkedAt &&
        persisted.orderReference === invoice.orderReference && persisted.orderId === invoice.orderId &&
        persisted.amountCents === invoice.amountCents && persisted.transactionId === invoice.transactionId &&
        saved && connectionMatchesInvoice(persisted, saved) && connectionMatchesInvoice(invoice, saved) &&
        saved.userId === credentials.userId && saved.apiKey === credentials.apiKey;
    } catch { return false; }
  }
  if (!credentials || !current()) return false;
  try {
    let checkout: Record<string, unknown>;
    if (invoice.checkoutId) {
      checkout = record(await request(credentials, `/checkout-service/v2/checkout/${invoice.checkoutId}`));
      if (!current()) return false;
    } else {
      const found = await request(credentials, lookupPath(invoice.entityId, invoice.reference));
      if (!current()) return false;
      if (!Array.isArray(found) || found.length !== 1) {
        mark(db, invoice, "creating", "Checkout creation is unconfirmed. Check again before issuing another invoice.");
        return;
      }
      checkout = record(found[0]);
    }
    if (!matchesCheckout(checkout, invoice) || (invoice.checkoutId && checkout.id !== invoice.checkoutId)) {
      mark(db, invoice, "review", "The returned checkout does not match this invoice.");
      return;
    }
    const id = identifier(checkout.id);
    if (!invoice.checkoutId) {
      const url = checkoutUrl(checkout.url, id);
      if (!current()) return false;
      db.prepare("UPDATE merchant_invoices SET checkoutId = ?, url = ? WHERE reference = ?").run(id, url, invoice.reference);
    }
    if (!checkout.transaction_id) {
      const expired = typeof checkout.expiry_time === "string" && Date.parse(checkout.expiry_time) <= Date.now();
      const stopped = ["EXPIRED", "CANCELLED", "FAILED"].includes(String(checkout.status).toUpperCase());
      mark(db, invoice, invoice.transactionId || expired || stopped ? "review" : "awaiting",
        invoice.transactionId ? "The previously observed transaction is no longer linked."
          : expired || stopped ? "This payment link has expired or closed. Check its status before replacing it." : "Waiting for a customer payment.");
      return;
    }
    const transactionId = identifier(checkout.transaction_id);
    const transaction = record(await request(credentials, `/api/v2/transaction/${transactionId}`));
    if (!current()) return false;
    if (transaction.id !== transactionId || transaction.entity_id !== invoice.entityId ||
        transaction.merchant_reference !== invoice.reference || transaction.currency_code !== "AUD" ||
        (invoice.transactionId && invoice.transactionId !== transactionId)) {
      mark(db, invoice, "review", "The payment identity or currency does not match this invoice.");
      return;
    }
    const summary = transaction.payment_summary;
    const captured = summary && typeof summary === "object" && "captured_amount" in summary ? summary.captured_amount : null;
    const exact = typeof transaction.amount === "string" && /^\d+(\.\d{1,2})?$/.test(transaction.amount) &&
      audCents(transaction.amount) === invoice.amountCents;
    const exactCapture = typeof captured === "string" && /^\d+(\.\d{1,2})?$/.test(captured) &&
      audCents(captured, 0) === invoice.amountCents;
    const successful = ["APPROVED", "AUTHORISED", "COMPLETED", "SETTLED", "RECONCILED"].includes(String(transaction.transaction_status));
    if (transaction.transaction_type === "SALE" && exact && exactCapture && successful) {
      const end = Date.now(), window = 29 * 86_400_000;
      const start = (invoice.verifiedAt || invoice.createdAt || end - window) - 60_000;
      if (end - start > 6 * window) throw new Error("Older transaction history requires merchant review.");
      let changed = false;
      for (let since = start; since < end; since += window) {
        const query = new URLSearchParams({ merchant_reference: invoice.reference, _limit: "100",
          created_start: new Date(since).toISOString(), created_end: new Date(Math.min(end, since + window)).toISOString() });
        const related = await request(credentials, `/api/v2/transactions?${query}`);
        if (!current()) return false;
        if (!Array.isArray(related) || related.length >= 100) throw new Error("Related transaction history could not be checked.");
        changed ||= related.some(value => {
          const item = record(value);
          return item.id !== transactionId && (item.parent_id === transactionId || item.merchant_reference === invoice.reference) &&
            ["REFUND", "VOID", "CANCEL", "SALE", "CHARGEBACK"].includes(String(item.transaction_type)) &&
            !["DECLINED", "FAILED", "REJECTED", "CANCELLED"].includes(String(item.transaction_status));
        });
      }
      if (changed) {
        mark(db, invoice, "held", "OnlinePay reports another payment, refund or reversal for this invoice. Review it in OnlinePay.", transactionId);
        return;
      }
      return mark(db, invoice, "captured", "Exact AUD card payment verified. Bank settlement is separate.", transactionId);
    } else {
      const reversed = ["REFUNDED", "PARTIALLY_REFUNDED", "REVERSED", "DISPUTED"].includes(String(transaction.transaction_status));
      mark(db, invoice, reversed ? "held" : "review", reversed ? "OnlinePay reports a refund, reversal or dispute."
        : "OnlinePay has not verified an exact, captured sale. Review the transaction in the merchant dashboard.", transactionId);
    }
  } catch {
    if (!current()) return false;
    mark(db, invoice, "review", "Could not verify the current payment. Check OnlinePay and try again.");
  }
}

type LinkedOrder = Pick<ReportOrder, "id" | "invoiceId" | "amountCents">;
async function createInvoice(db: Database.Database, fields: Record<string, unknown>, mode: Mode, order?: LinkedOrder) {
  if (mode === "live" && (!liveEnabled() || fields.approved !== true)) throw new Error("Live invoices require explicit owner approval.");
  const credentials = connection(db, mode);
  if (!credentials) throw new Error("Connect OnlinePay first.");
  const reference = `AP-${identifier(fields.id)}`;
  const description = fields.description;
  if (typeof description !== "string" || !description.trim() || description.length > 120) throw new Error("Enter an invoice description.");
  const amountCents = audCents(fields.amountAud);
  const unresolved = db.prepare("SELECT 1 FROM merchant_invoices WHERE mode = ? AND checkoutId IS NULL AND state <> 'failed' AND reference <> ? LIMIT 1")
    .get(mode, reference);
  if (unresolved) throw new Error("Check the unconfirmed checkout before creating another invoice.");
  if (order) withFinance(finance => finance.bindCardRoute({ reference: order.invoiceId, agent: "chief-of-staff", merchantReference: reference, amountCents }));
  const inserted = db.prepare(`INSERT INTO merchant_invoices (reference, mode, entityId, contractId, threeDsId, description, amountCents, state, checkedAt, message,orderReference,orderId,createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'creating', ?, 'Creating payment link…',?,?,?) ON CONFLICT(reference) DO NOTHING`)
    .run(reference, mode, credentials.entityId, credentials.contractId, credentials.threeDsId, description.trim(), amountCents, Date.now(),
      order?.invoiceId ?? null, order?.id ?? null, Date.now());
  const invoice = invoiceFor(db, reference);
  if (invoice.mode !== mode || invoice.entityId !== credentials.entityId ||
      invoice.description !== description.trim() || invoice.amountCents !== amountCents ||
      invoice.orderReference !== (order?.invoiceId ?? null)) throw new Error("This invoice reference already has different terms.");
  if (!inserted.changes) {
    await reconcile(db, invoice);
    return;
  }
  try {
    const checkout = record(await request(credentials, "/checkout-service/v2/checkout", {
      entity_id: credentials.entityId, currency_code: "AUD", amount: amountCents,
      merchant_reference: reference, interaction_type: "PAYMENT_LINK", receipt_type: "FULL_RECEIPT",
      allow_customer_inputs: true,
      sales_description: description.trim(),
      line_items: [{ name: description.trim(), quantity: 1, unit_price: amountCents, total_amount: amountCents }],
      expiry_time: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
      configurations: {
        card: {
          mode: "3DS_PAYMENT", payment_contract_id: credentials.contractId, capture_now: true,
          shopper_interaction: "ECOMMERCE", threed_secure: { enabled: true, threeds_contract_id: credentials.threeDsId },
        },
        apple_pay: {
          capture_now: true,
          card: { payment_contract_id: credentials.contractId, sca_compliance_level: "NONE" },
        },
        google_pay: {
          capture_now: true,
          card: {
            payment_contract_id: credentials.contractId, sca_compliance_level: "WALLET",
            threed_secure: { threeds_contract_id: credentials.threeDsId },
          },
        },
      },
    }));
    const id = identifier(checkout.id);
    const url = checkoutUrl(checkout.url, id);
    db.prepare("UPDATE merchant_invoices SET checkoutId = ?, url = ? WHERE reference = ?").run(id, url, reference);
    mark(db, invoice, "awaiting", "Waiting for a customer payment.");
  } catch (error) {
    if (error instanceof OnlinePayHttpError && [400, 401, 403, 404].includes(error.status)) {
      mark(db, invoice, "failed", "OnlinePay rejected the payment link request. Check your credentials and contracts, then create a new invoice.");
    } else {
      mark(db, invoice, "creating", "Checkout creation is unconfirmed. Check again before issuing another invoice.");
    }
  }
}

export async function createLinkedCheckout(order: LinkedOrder, approved: unknown) {
  if (approved !== true || !liveEnabled()) {
    throw new Error("Approve live card checkout for an unpaid verified report order.");
  }
  if (!withFinance(finance => finance.businessIdentity())) throw new Error("Confirm your business identity in Billing settings first.");
  const db = privateDatabase();
  try {
    const result = await withFleetLock(fleetDirectory(), "onlinepay", async () => {
      const prior = withFinance(finance => finance.cardRoute(order.invoiceId));
      if (prior) {
        const failed = db.prepare<[string], Invoice>("SELECT * FROM merchant_invoices WHERE reference=? AND state='failed' AND checkoutId IS NULL").get(prior.merchantReference);
        if (failed) withFinance(finance => finance.releaseFailedCardRoute(order.invoiceId, prior.merchantReference));
      }
      const route = withFinance(finance => finance.cardRoute(order.invoiceId));
      const id = route ? route.merchantReference.slice(3) : randomUUID();
      await createInvoice(db, { id, approved, description: `Supplier comparison ${order.invoiceId}`,
        amountAud: (order.amountCents / 100).toFixed(2) }, "live", order);
      return invoiceFor(db, `AP-${id}`);
    });
    if (!result) throw new Error("OnlinePay is checking another invoice.");
    return result;
  } finally { db.close(); }
}

async function settleBatch(db: Database.Database, fields: Record<string, unknown>) {
  if (fields.approved !== true || !liveEnabled()) throw new Error("Confirm the actual live merchant statement and bank deposit.");
  if (typeof fields.csv !== "string" || fields.csv.length > 64_000) throw new Error("Enter a bounded settlement CSV.");
  const [header, ...lines] = fields.csv.trim().split(/\r?\n/);
  if (header !== "reference,transactionId,grossAud,feeAud" || !lines.length || lines.length > 100) {
    throw new Error("Use reference,transactionId,grossAud,feeAud with up to 100 transactions.");
  }
  const rows: CardAllocation[] = [];
  const routeBindings: Array<{ reference:string; merchantReference:string; agent:string; amountCents:number }> = [];
  const orderIds: string[] = [];
  for (const line of lines) {
    const [reference, transactionId, grossAud, feeAud, extra] = line.split(",");
    if (extra !== undefined || !referencePattern.test(reference)) throw new Error("Invalid merchant settlement row.");
    const invoice = invoiceFor(db, reference);
    if (invoice.mode !== "live" || !invoice.orderReference || !invoice.orderId) throw new Error("Choose a live order-linked checkout.");
    const captured = await reconcile(db, invoice);
    if (!hasFinanceSettlementEvidence(invoice)) throw new Error("Finance card route changed during settlement verification.");
    const checked = invoiceFor(db, reference);
    const grossCents = audCents(grossAud), feeCents = audCents(feeAud, 0);
    if (captured !== true || checked.state !== "captured" || checked.transactionId !== identifier(transactionId) || checked.amountCents !== grossCents) {
      throw new Error("Settlement row does not match an exact captured card payment.");
    }
    rows.push({ reference: invoice.orderReference, merchantReference: reference, transactionId: identifier(transactionId), grossCents, feeCents,
      verifiedAt: checked.verifiedAt });
    routeBindings.push({ reference: invoice.orderReference, merchantReference: reference, agent: "chief-of-staff", amountCents: invoice.amountCents });
    orderIds.push(invoice.orderId);
  }
  if (typeof fields.batchId !== "string" || typeof fields.statementId !== "string") throw new Error("Enter merchant batch and bank statement IDs.");
  const { batchId, statementId } = fields;
  const payment = bankPayment(statementId, fields.amountAud, fields.date);
  const adjustments: Omit<CardAdjustment, "batchReference" | "receivedAt">[] = [];
  const adjustedInvoices: Invoice[] = [];
  if (typeof fields.adjustmentsCsv === "string" && fields.adjustmentsCsv.trim()) {
    const [adjustmentHeader, ...entries] = fields.adjustmentsCsv.trim().split(/\r?\n/);
    if (fields.adjustmentsCsv.length > 64_000 || adjustmentHeader !== "reference,adjustmentId,refundAud,feeAud" ||
        entries.length > 100 || typeof fields.adjustmentEvidence !== "string" || !fields.adjustmentEvidence.trim()) {
      throw new Error("Enter the verified netted merchant adjustments and statement evidence.");
    }
    for (const entry of entries) {
      const [reference, adjustmentId, refundAud, feeAud, extra] = entry.split(",");
      if (extra !== undefined || !referencePattern.test(reference)) throw new Error("Invalid merchant adjustment row.");
      const invoice = invoiceFor(db, reference);
      if (invoice.mode !== "live" || !invoice.orderReference || rows.some(row => row.reference === invoice.orderReference)) {
        throw new Error("Adjustments must refer to a previously settled live order.");
      }
      if (!hasFinanceSettlementEvidence(invoice)) throw new Error("Finance card route changed before settlement adjustment.");
      adjustments.push({ statementId: `MERCHANT:${identifier(adjustmentId)}`, reference: invoice.orderReference,
        refundCents: audCents(refundAud, 0), feeCents: audCents(feeAud, 0), evidence: fields.adjustmentEvidence });
      routeBindings.push({ reference: invoice.orderReference, merchantReference: reference, agent: "chief-of-staff", amountCents: invoice.amountCents });
      adjustedInvoices.push(invoice);
    }
  }
  const settled = settleExistingFinanceCardBatch({ batchId, ...payment, rows, adjustments, routeBindings });
  if (!settled) throw new Error("Finance settlement evidence is unavailable or incomplete.");
  for (const invoice of adjustedInvoices) mark(db, invoice, "held", "Actual adjustment included in a later bank settlement.");
  for (const id of orderIds) await orderOperations("chief-of-staff").retry(id);
}

function recordAdjustment(db: Database.Database, fields: Record<string, unknown>) {
  if (!liveEnabled() || fields.approved !== true || typeof fields.reference !== "string" || typeof fields.statementId !== "string" ||
      typeof fields.evidence !== "string") throw new Error("Confirm the actual merchant debit and bank statement.");
  const invoice = invoiceFor(db, fields.reference);
  if (invoice.mode !== "live" || !invoice.orderReference) throw new Error("Choose an order-linked live card payment.");
  const refundCents = audCents(fields.refundAud, 0), feeCents = audCents(fields.feeAud, 0);
  const payment = bankPayment(fields.statementId, ((refundCents + feeCents) / 100).toFixed(2), fields.date);
  const evidence = fields.evidence;
  const reference = invoice.orderReference;
  withFinance(finance => finance.recordCardAdjustment({ reference, statementId: payment.statementId, receivedAt: payment.receivedAt,
    refundCents, feeCents, evidence }));
  mark(db, invoice, "held", "Actual bank debit recorded. Review the merchant payment.");
}

export async function onlinePay(payload?: unknown) {
  if (payload === undefined) return readOverview();
  const result = await withFleetLock(fleetDirectory(), "onlinepay", async () => {
    const evidence = readOverview();
    if (evidence.evidenceStatus === "incomplete") {
      throw new Error("OnlinePay evidence is unavailable or incomplete.");
    }
    const db = privateDatabase();
    try {
      const fields = record(payload);
      if (fields.action === "connect") await connect(db, fields, modeOf(fields.mode));
      else if (fields.action === "save-business-identity") withFinance(finance => finance.saveBusinessIdentity(fields));
      else if (fields.action === "create") await createInvoice(db, fields, modeOf(fields.mode));
      else if (fields.action === "settle-batch") await settleBatch(db, fields);
      else if (fields.action === "record-adjustment") recordAdjustment(db, fields);
      else if (fields.action === "check" && typeof fields.reference === "string" && referencePattern.test(fields.reference)) {
        await reconcile(db, invoiceFor(db, fields.reference));
      } else throw new Error("Choose an OnlinePay action.");
      return readOverview();
    } finally { db.close(); }
  });
  if (!result) throw new Error("OnlinePay is checking another invoice. Try again shortly.");
  return result;
}

function connectionMatchesInvoice(invoice: Invoice, connection: Credentials | undefined) {
  return Boolean(connection && connection.mode === invoice.mode && connection.userId && connection.apiKey &&
    connection.entityId === invoice.entityId && connection.contractId === invoice.contractId &&
    connection.threeDsId === invoice.threeDsId);
}

function hasFinanceSettlementEvidence(invoice: Invoice) {
  if (!invoice.orderReference) return true;
  const evidence = readFinanceProjectionEvidence((_db, projection) => ({
    paymentCount: projection.orderPayments("chief-of-staff").length,
    route: projection.cardRoute(invoice.orderReference!),
  }));
  const route = evidence.available ? evidence.value.route : undefined;
  return evidence.available && evidence.paymentEvidenceAvailable && route?.merchantReference === invoice.reference &&
    route.agent === "chief-of-staff" && route.amountCents === invoice.amountCents;
}

function readDueReconciliationReferences() {
  const invoiceFile = existingPrivateFile("onlinepay.db");
  const credentials = readSavedConnectionSnapshot(existingPrivateFile("onlinepay-credentials.db"));
  if (!invoiceFile || !credentials.present || !credentials.rows.length) return [];
  const db = new Database(invoiceFile, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    db.pragma("query_only = ON");
    db.exec("BEGIN");
    requireCurrentTable(db, "merchant_invoices", invoiceColumns);
    const due = db.prepare<[number], Invoice>(`SELECT ${invoiceColumns.join(", ")} FROM merchant_invoices
      WHERE state NOT IN ('held','failed') AND checkedAt < ? ORDER BY checkedAt`).all(Date.now() - interval);
    const references = due.filter(invoice => hasFinanceSettlementEvidence(invoice) &&
      credentials.rows.some(connection => connectionMatchesInvoice(invoice, connection)))
      .slice(0, 5).map(invoice => invoice.reference);
    db.exec("COMMIT");
    return references;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  } finally { db.close(); }
}

function openExistingReconciliationDatabase() {
  const invoiceFile = existingPrivateFile("onlinepay.db");
  if (!invoiceFile) throw new Error("OnlinePay evidence is unavailable or incomplete.");
  const db = new Database(invoiceFile, { fileMustExist: true, timeout: 100 });
  try {
    requireCurrentTable(db, "merchant_invoices", invoiceColumns);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function checkOnlinePayInvoices() {
  if (fleetPaused()) return;
  await withFleetLock(fleetDirectory(), "onlinepay", async () => {
    const references = readDueReconciliationReferences();
    if (!references.length) return;
    const stillEligible = readDueReconciliationReferences();
    if (!stillEligible.length) return;
    const db = openExistingReconciliationDatabase();
    try {
      for (const reference of stillEligible) {
        const current = db.prepare<[string], Invoice>(`SELECT ${invoiceColumns.join(", ")} FROM merchant_invoices WHERE reference=?`).get(reference);
        if (!current || ["held", "failed"].includes(current.state) || current.checkedAt >= Date.now() - interval) continue;
        const credentials = readSavedConnectionSnapshot(existingPrivateFile("onlinepay-credentials.db"));
        const saved = credentials.rows.find(candidate => candidate.mode === current.mode);
        if (!connectionMatchesInvoice(current, saved)) continue;
        if (!hasFinanceSettlementEvidence(current)) continue;
        await reconcile(db, current, saved);
      }
    } finally { db.close(); }
  });
}
