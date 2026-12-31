import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { fleetDirectory } from "./fleet-paths.js";
import type { BusinessInbound } from "./integrations/business-sales.js";
import { auditVersions, type AuditVersion } from "./sales-demand.js";
import type { CatalogCurrency } from "./skills/catalog-report.js";

export type LeadStage = "found" | "qualified" | "declined" | "invoiced";
export type SalesMessageState = "draft" | "sending" | "sent" | "unconfirmed";
export type Lead = {
  id: string; organization: string; sourceUrl: string; evidence: string; discoveredAt: number;
  stage: LeadStage; email: string | null; consent: string | null; consentAt: number | null;
  consentExpiresAt: number | null;
  orderId: string | null; acceptedReplyId: string | null;
};
type MessageFields = {
  id: string; leadId: string; subject: string; body: string; state: SalesMessageState;
  createdAt: number; sentAt: number | null; providerId: string | null; threadId: string | null;
  account: string | null; replyId: string | null;
  paymentRoute: "bank" | "card" | null;
  cardReference: string | null; checkoutUrl: string | null;
  quoteCurrency: CatalogCurrency | null; quoteVersion: AuditVersion | null; quoteExpiresAt: number | null;
};
type MessagePurpose =
  | { kind: "quote"; orderId: null; repeatOffer: null }
  | { kind: "repeat"; orderId: null; repeatOffer: string }
  | { kind: "invoice" | "delivery" | "correction"; orderId: string; repeatOffer: null }
  | { kind: "unknown"; orderId: string | null; repeatOffer: string | null };
export type Message = MessageFields & MessagePurpose;
type LegacyMessage = MessageFields & { kind: Message["kind"] | null; orderId: string | null; repeatOffer: string | null };
export type Reply = { id: string; leadId: string; from: string; text: string; receivedAt: number };
export type Inbound = BusinessInbound & { account: string };
export type SalesLead = Lead & { serviceId?: string | null; messages: Message[]; replies: Reply[]; enquiry: Inbound | null; orderHistory: SalesAcceptance[] };
export type SalesOutcome = {
  id: string; orderId: string; kind: "feedback" | "correction" | "resolved";
  evidence: string; minutes: number; nextUpdateOn: string | null; followUpPermission: string | null; recordedAt: number;
};

export const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);
export const salesOffer = {
  amountAud: "299.00",
  amountCents: 29_900,
  scope: "One supplier, two approved CSV exports with identical SKU identifiers, USD currency and unit sizes, up to 1,000 rows each. Report changed, added and missing prices. Delivery after confirmed payment and matching files.",
};
export const salesOffers = {
  audit: salesOffer,
  monitoring: {
    amountAud: "249.00", amountCents: 24_900,
    scope: `One prepaid calendar month with one fresh comparison. ${salesOffer.scope} No automatic renewal.`,
  },
};
export const auditOfferVersions = {
  standard: { amountCents: 29900, amountAud: "299.00", rowLimit: 1000 },
  small: { amountCents: 9900, amountAud: "99.00", rowLimit: 100 },
  focused: { amountCents: 14900, amountAud: "149.00", rowLimit: 300 },
};
export function auditVersion(value: unknown): AuditVersion {
  const version = auditVersions.find(item => item === (value ?? "standard"));
  if (!version) throw new Error("Choose the approved audit scope.");
  return version;
}
export function salesScope(offer: keyof typeof salesOffers, currency: CatalogCurrency, version: AuditVersion = "standard") {
  const scope = salesOffers[offer].scope.replace("USD currency", `${currency} currency`);
  return offer === "audit" && version !== "standard" ? scope.replace("1,000 rows", `${auditOfferVersions[version].rowLimit} rows`) : scope;
}
export type OfferTerms = { offer: "audit"; period: null } | { offer: "monitoring"; period: string };
export type SalesAcceptance = OfferTerms & {
  orderId: string; leadId: string; replyId: string; acceptedAt: number;
  amountCents: number; scope: string; inputFingerprint: string | null; acceptedInputHash: string | null; issuedAt: number | null;
  invoiceIdentity?: string | null; gstCents?: number | null;
  contractJson?: string | null;
  currency: CatalogCurrency | null; version: AuditVersion | null;
};

function legacyTerms(row: SalesAcceptance) {
  for (const currency of ["USD", "AUD"] as const) {
    for (const version of auditVersions) {
      if (row.offer === "monitoring" && version !== "standard") continue;
      const offer = row.offer === "audit" ? auditOfferVersions[version] : salesOffers.monitoring;
      if (row.amountCents === offer.amountCents && row.scope === salesScope(row.offer, currency, version)) return { currency, version };
    }
  }
  return null;
}

export function acceptedCurrency(order: SalesAcceptance) {
  if ((order.currency !== "AUD" && order.currency !== "USD") || !auditVersions.some(version => version === order.version)) {
    throw new Error("Review the original accepted order terms.");
  }
  return order.currency;
}

export function repeatTermsEqual(raw: string, terms: OfferTerms, currency: CatalogCurrency) {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || !("offer" in value) || !("period" in value) ||
        Object.keys(value).some(key => !["offer", "period", "currency"].includes(key))) return false;
    const saved = salesOfferTerms(value.offer, value.period);
    return saved.offer === terms.offer && saved.period === terms.period &&
      ("currency" in value ? value.currency : "USD") === currency;
  } catch { return false; }
}

export function salesOfferTerms(offer: unknown, period: unknown): OfferTerms {
  if ((offer === undefined || offer === "audit") && (period === undefined || period === null || period === "")) {
    return { offer: "audit", period: null };
  }
  if (offer === "monitoring" && typeof period === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    return { offer, period };
  }
  throw new Error("Choose an audit or one monitoring month (YYYY-MM).");
}

export function salesText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) {
    throw new Error(`Enter ${name} using up to ${max} characters.`);
  }
  return value.trim();
}

export function salesEmail(value: unknown): string {
  const email = salesText(value, "an email address", 254).toLowerCase();
  if (!/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(email) ||
      email.indexOf("@") > 64) throw new Error("Enter one valid email address.");
  return email;
}

export function publicSource(value: unknown): string {
  const url = new URL(salesText(value, "a public source URL", 1500));
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !url.hostname.includes(".") || /^(?:\d+\.|localhost\.|.*\.local$)/i.test(url.hostname)) {
    throw new Error("Use a public HTTPS source URL.");
  }
  url.hash = "";
  return url.href;
}

function checkSalesFile(file: string, flags: number) {
  const fd = fs.openSync(file, flags | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY, 0o600);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
      throw new Error("Sales storage must be a private local file.");
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function readSales<T>(action: (db: Database.Database) => T, options?: { projectLegacy?: boolean }) {
  const file = path.join(fleetDirectory(), "sales.db");
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
  checkSalesFile(file, 0);
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => {
      if (!options?.projectLegacy) return action(db);
      // Old stores are projected through the same migration as command paths.
      // The source remains read-only, including when a legacy table is absent.
      const hasColumns = (table: string, required: string[]) => {
        const columns = new Set(db.prepare<[], { name: string }>(`PRAGMA table_info(${table})`).all().map(column => column.name));
        return required.every(column => columns.has(column));
      };
      const current = hasColumns("sales_orders", ["invoiceIdentity", "gstCents", "contractJson", "currency", "version", "acceptedInputHash"]) &&
        hasColumns("sales_messages", ["orderId", "repeatOffer", "kind", "paymentRoute", "cardReference", "checkoutUrl",
          "quoteCurrency", "quoteVersion", "quoteExpiresAt"]) &&
        hasColumns("sales_leads", ["consentExpiresAt"]) && hasColumns("sales_search_runs", ["startedAt"]);
      if (current) return action(db);
      const bytes = db.serialize();
      // SQLite's in-memory deserializer cannot open a WAL-mode image.
      bytes[18] = 1;
      bytes[19] = 1;
      const projection = new Database(bytes);
      try {
        initializeSales(projection);
        return projection.transaction(() => action(projection))();
      } finally { projection.close(); }
    })();
  } finally { db.close(); }
}

export function inferSalesInvoiceRoute(body: string) {
  const card = !body.includes("Bank: Westpac") ? /^Invoice ([^\s]+)\nPay securely: (https:\/\/[^\s]+)$/m.exec(body) : null;
  const route: Message["paymentRoute"] = card ? "card" : body.includes("Bank: Westpac\n") ? "bank" : null;
  return { route, cardReference: card?.[1] ?? null, checkoutUrl: card?.[2] ?? null };
}

function initializeSales(db: Database.Database) {
    db.pragma("foreign_keys = ON");
    db.exec(`
      CREATE TABLE IF NOT EXISTS sales_leads (
        id TEXT PRIMARY KEY, organization TEXT NOT NULL, sourceUrl TEXT UNIQUE NOT NULL,
        evidence TEXT NOT NULL, discoveredAt INTEGER NOT NULL,
        stage TEXT NOT NULL CHECK(stage IN ('found','qualified','declined','invoiced')),
        email TEXT, consent TEXT, consentAt INTEGER, orderId TEXT, acceptedReplyId TEXT
      );
      CREATE TABLE IF NOT EXISTS sales_messages (
        id TEXT PRIMARY KEY, leadId TEXT NOT NULL REFERENCES sales_leads(id), subject TEXT NOT NULL, body TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('draft','sending','sent','unconfirmed')), createdAt INTEGER NOT NULL,
        sentAt INTEGER, providerId TEXT UNIQUE, threadId TEXT, account TEXT, replyId TEXT
      );
      CREATE TABLE IF NOT EXISTS sales_replies (
        id TEXT PRIMARY KEY, leadId TEXT NOT NULL REFERENCES sales_leads(id), "from" TEXT NOT NULL,
        text TEXT NOT NULL, receivedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_reply_lineage (
        replyId TEXT PRIMARY KEY REFERENCES sales_replies(id), account TEXT NOT NULL, threadId TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_search_runs (
        day TEXT PRIMARY KEY, state TEXT NOT NULL, message TEXT NOT NULL, found INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS sales_search_sources (
        day TEXT NOT NULL REFERENCES sales_search_runs(day), url TEXT NOT NULL,
        title TEXT NOT NULL, snippet TEXT NOT NULL, PRIMARY KEY(day,url)
      );
      CREATE TABLE IF NOT EXISTS sales_demand_test (
        id INTEGER PRIMARY KEY CHECK(id=1), startedAt INTEGER NOT NULL, hypothesis TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_thread_checks (
        threadId TEXT PRIMARY KEY, checkedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_inbound (
        id TEXT PRIMARY KEY, leadId TEXT NOT NULL REFERENCES sales_leads(id), account TEXT NOT NULL,
        threadId TEXT NOT NULL, "from" TEXT NOT NULL, subject TEXT NOT NULL, text TEXT NOT NULL, receivedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_suppressed (
        email TEXT PRIMARY KEY, receivedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_orders (
        orderId TEXT PRIMARY KEY, leadId TEXT NOT NULL REFERENCES sales_leads(id),
        replyId TEXT NOT NULL REFERENCES sales_replies(id), offer TEXT NOT NULL CHECK(offer IN ('audit','monitoring')),
        period TEXT, acceptedAt INTEGER NOT NULL, amountCents INTEGER NOT NULL, scope TEXT NOT NULL,
        acceptedInputHash TEXT,
        inputFingerprint TEXT, issuedAt INTEGER, UNIQUE(leadId, replyId), UNIQUE(leadId, period),
        CHECK((offer='audit' AND period IS NULL) OR (offer='monitoring' AND period IS NOT NULL))
      );
      CREATE TABLE IF NOT EXISTS sales_customer_outcomes (
        id TEXT PRIMARY KEY, orderId TEXT NOT NULL REFERENCES sales_orders(orderId),
        kind TEXT NOT NULL CHECK(kind IN ('feedback','correction','resolved')),
        evidence TEXT NOT NULL, minutes INTEGER NOT NULL, nextUpdateOn TEXT,
        followUpPermission TEXT, recordedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_corrections (
        messageId TEXT PRIMARY KEY REFERENCES sales_messages(id), orderId TEXT NOT NULL REFERENCES sales_orders(orderId),
        inputFingerprint TEXT NOT NULL, artifact TEXT NOT NULL, evidence TEXT NOT NULL, createdAt INTEGER NOT NULL,
        UNIQUE(orderId,inputFingerprint)
      );
    `);
    db.exec(`INSERT OR IGNORE INTO sales_reply_lineage(replyId,account,threadId)
      SELECT r.id,i.account,i.threadId FROM sales_replies r JOIN sales_inbound i ON i.id=r.id AND i.leadId=r.leadId`);
    db.transaction(() => {
      const columns = db.prepare<[], { name: string }>("PRAGMA table_info(sales_messages)").all();
      if (!db.prepare<[], { name: string }>("PRAGMA table_info(sales_search_runs)").all().some(column => column.name === "startedAt")) {
        db.exec("ALTER TABLE sales_search_runs ADD COLUMN startedAt INTEGER");
      }
      if (!columns.some(column => column.name === "orderId")) db.exec("ALTER TABLE sales_messages ADD COLUMN orderId TEXT REFERENCES sales_orders(orderId)");
      if (!columns.some(column => column.name === "repeatOffer")) db.exec("ALTER TABLE sales_messages ADD COLUMN repeatOffer TEXT");
      if (!columns.some(column => column.name === "kind")) db.exec("ALTER TABLE sales_messages ADD COLUMN kind TEXT CHECK(kind IN ('quote','repeat','invoice','delivery','correction','unknown'))");
      if (!columns.some(column => column.name === "paymentRoute")) db.exec("ALTER TABLE sales_messages ADD COLUMN paymentRoute TEXT CHECK(paymentRoute IN ('bank','card'))");
      if (!columns.some(column => column.name === "cardReference")) db.exec("ALTER TABLE sales_messages ADD COLUMN cardReference TEXT");
      if (!columns.some(column => column.name === "checkoutUrl")) db.exec("ALTER TABLE sales_messages ADD COLUMN checkoutUrl TEXT");
      if (!columns.some(column => column.name === "quoteCurrency")) db.exec("ALTER TABLE sales_messages ADD COLUMN quoteCurrency TEXT CHECK(quoteCurrency IN ('USD','AUD'))");
      if (!columns.some(column => column.name === "quoteVersion")) db.exec("ALTER TABLE sales_messages ADD COLUMN quoteVersion TEXT CHECK(quoteVersion IN ('standard','small','focused'))");
      if (!columns.some(column => column.name === "quoteExpiresAt")) db.exec("ALTER TABLE sales_messages ADD COLUMN quoteExpiresAt INTEGER");
      const leadColumns = db.prepare<[], { name: string }>("PRAGMA table_info(sales_leads)").all();
      if (!leadColumns.some(column => column.name === "consentExpiresAt")) db.exec("ALTER TABLE sales_leads ADD COLUMN consentExpiresAt INTEGER");
      const orderColumns = db.prepare<[], { name: string }>("PRAGMA table_info(sales_orders)").all();
      if (!orderColumns.some(column => column.name === "acceptedInputHash")) db.exec("ALTER TABLE sales_orders ADD COLUMN acceptedInputHash TEXT");
      if (!orderColumns.some(column => column.name === "invoiceIdentity")) db.exec("ALTER TABLE sales_orders ADD COLUMN invoiceIdentity TEXT");
      if (!orderColumns.some(column => column.name === "gstCents")) db.exec("ALTER TABLE sales_orders ADD COLUMN gstCents INTEGER");
      if (!orderColumns.some(column => column.name === "contractJson")) db.exec("ALTER TABLE sales_orders ADD COLUMN contractJson TEXT");
      if (!orderColumns.some(column => column.name === "currency")) db.exec("ALTER TABLE sales_orders ADD COLUMN currency TEXT CHECK(currency IN ('USD','AUD'))");
      if (!orderColumns.some(column => column.name === "version")) db.exec("ALTER TABLE sales_orders ADD COLUMN version TEXT CHECK(version IN ('standard','small','focused'))");
      const legacy = db.prepare<[], Lead>(`SELECT * FROM sales_leads WHERE orderId IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM sales_orders o WHERE o.orderId=sales_leads.orderId)`).all();
      for (const lead of legacy) {
        const invoice = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE id=?").get(`invoice-${digest(lead.id)}`);
        const reply = db.prepare<[string | null], Reply>("SELECT * FROM sales_replies WHERE id=?").get(lead.acceptedReplyId);
        if (!lead.orderId || !reply) throw new Error("The original sales order is missing its buyer acceptance.");
        const acceptedAt = invoice?.createdAt ?? reply.receivedAt;
        db.prepare(`INSERT INTO sales_orders (orderId,leadId,replyId,offer,acceptedAt,amountCents,scope,issuedAt)
          VALUES (?,?,?,'audit',?,?,?,?)`).run(lead.orderId, lead.id, reply.id, acceptedAt, salesOffer.amountCents, salesOffer.scope, acceptedAt);
        db.prepare("UPDATE sales_messages SET orderId=? WHERE leadId=? AND id IN (?,?)")
          .run(lead.orderId, lead.id, `invoice-${digest(lead.id)}`, `delivery-${digest(lead.id)}`);
      }
      for (const row of db.prepare<[], SalesAcceptance>("SELECT * FROM sales_orders WHERE currency IS NULL OR version IS NULL").all()) {
        const terms = legacyTerms(row);
        if (terms) db.prepare("UPDATE sales_orders SET currency=?,version=? WHERE orderId=?").run(terms.currency, terms.version, row.orderId);
      }
      for (const message of db.prepare<[], LegacyMessage>("SELECT * FROM sales_messages WHERE kind IS NULL OR (kind='invoice' AND paymentRoute IS NULL)").all()) {
        const kind = message.kind ?? (
          message.orderId && message.id.startsWith("invoice-") ? "invoice" :
          message.orderId && message.id.startsWith("delivery-") ? "delivery" :
          message.orderId && message.id.startsWith("correction-") ? "correction" :
          !message.orderId && message.id.startsWith("mail-") ? message.repeatOffer ? "repeat" : "quote" : "unknown");
        const invoice = kind === "invoice" ? inferSalesInvoiceRoute(message.body) : undefined;
        db.prepare("UPDATE sales_messages SET kind=?,paymentRoute=?,cardReference=?,checkoutUrl=? WHERE id=?")
          .run(kind, invoice?.route ?? null, invoice?.cardReference ?? null, invoice?.checkoutUrl ?? null, message.id);
      }
    }).immediate();
}

export function withSales<T>(action: (db: Database.Database) => T): T {
  const dir = fleetDirectory();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "sales.db");
  checkSalesFile(file, fs.constants.O_CREAT);
  const db = new Database(file);
  try {
    initializeSales(db);
    return action(db);
  } finally {
    db.close();
  }
}

export function requireLead(db: Database.Database, id: string): Lead {
  const lead = db.prepare<[string], Lead>("SELECT * FROM sales_leads WHERE id = ?").get(id);
  if (!lead) throw new Error("Lead not found.");
  return lead;
}

// Draft mutations run inside the caller's immediate Sales transaction. The
// predicates keep dispatch evidence intact even when a caller has an old ID.
export function insertSalesQuoteDraft(db: Database.Database, input: {
  id: string; leadId: string; subject: string; body: string; createdAt: number;
  replyId: string | null; repeatOffer: string | null; kind: "quote" | "repeat";
  currency: CatalogCurrency | null; version: AuditVersion | null; expiresAt: number | null;
}) {
  db.prepare(`INSERT INTO sales_messages
    (id,leadId,subject,body,state,createdAt,replyId,repeatOffer,kind,quoteCurrency,quoteVersion,quoteExpiresAt)
    VALUES (@id,@leadId,@subject,@body,'draft',@createdAt,@replyId,@repeatOffer,@kind,@currency,@version,@expiresAt)`).run(input);
}

export function removeSalesDraft(db: Database.Database, id: string) {
  const result = db.prepare(`DELETE FROM sales_messages WHERE id=? AND state='draft'
    AND account IS NULL AND sentAt IS NULL AND providerId IS NULL AND threadId IS NULL`).run(id);
  if (result.changes !== 1) throw new Error("Check the current draft before replacing it.");
}

export function rotateSalesDraft(db: Database.Database, id: string, replacementId: string, replyId?: string) {
  const result = db.prepare(`UPDATE sales_messages SET id=?, replyId=COALESCE(?,replyId), createdAt=?
    WHERE id=? AND state='draft' AND account IS NULL AND sentAt IS NULL
      AND providerId IS NULL AND threadId IS NULL`).run(replacementId, replyId ?? null, Date.now(), id);
  if (result.changes !== 1) throw new Error("Check the current draft before replacing it.");
}

export function claimSalesDraft(db: Database.Database, id: string, account: string) {
  const result = db.prepare(`UPDATE sales_messages SET state='sending',account=?,sentAt=?
    WHERE id=? AND state='draft' AND account IS NULL AND sentAt IS NULL
      AND providerId IS NULL AND threadId IS NULL`).run(account, Date.now(), id);
  if (result.changes !== 1) throw new Error("The message was already sent, claimed or needs review.");
}

export function leadView(db: Database.Database, lead: Lead): SalesLead {
  // Older fleets can load the pipeline before demandStore installs the service column.
  // A null service denotes an assigned audit, an absent assignment follows the manual test.
  const assignment = db.prepare("SELECT 1 FROM pragma_table_info('demand_experiments') WHERE name='serviceId'").get()
    ? db.prepare<[string], { serviceId: string | null }>(`
        SELECT e.serviceId FROM demand_parallel_leads p
        JOIN demand_experiments e ON e.id=p.experimentId WHERE p.leadId=?
      `).get(lead.id)
    : undefined;
  return {
    ...lead, ...assignment,
    messages: db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE leadId = ? ORDER BY createdAt, rowid").all(lead.id),
    replies: db.prepare<[string], Reply>("SELECT * FROM sales_replies WHERE leadId = ? ORDER BY receivedAt, rowid").all(lead.id),
    enquiry: db.prepare<[string], Inbound>("SELECT id,account,threadId,\"from\",subject,text,receivedAt FROM sales_inbound WHERE leadId=? ORDER BY receivedAt DESC LIMIT 1").get(lead.id) ?? null,
    orderHistory: orderHistory(db, lead.id),
  };
}

export function orderHistory(db: Database.Database, leadId: string) {
  return db.prepare<[string], SalesAcceptance>("SELECT * FROM sales_orders WHERE leadId=? ORDER BY rowid").all(leadId);
}
