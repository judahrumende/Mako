import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { fleetDirectory } from "./fleet-paths.js";
import { auditVersions, type AuditVersion } from "./sales-demand.js";
import type { CatalogCurrency } from "./skills/catalog-report.js";

export type LeadStage = "found" | "qualified" | "declined" | "invoiced";
export type SalesMessageState = "draft" | "sending" | "sent" | "unconfirmed";
export type Lead = {
  id: string; organization: string; sourceUrl: string; evidence: string; discoveredAt: number;
  stage: LeadStage; email: string | null; consent: string | null; consentAt: number | null;
  consentExpiresAt: number | null;
  consentSender: string | null; consentBasis: "request" | "referral" | null;
  consentRequestedAt: number | null; consentAfter: string | null;
  orderId: string | null; acceptedReplyId: string | null;
};
type MessageFields = {
  id: string; leadId: string; subject: string; body: string; state: SalesMessageState;
  reportDigest: string | null;
  createdAt: number; sentAt: number | null; providerId: string | null; threadId: string | null;
  account: string | null; replyId: string | null;
  paymentRoute: "bank" | "card" | null;
  cardReference: string | null; checkoutUrl: string | null;
  quoteCurrency: CatalogCurrency | null; quoteVersion: AuditVersion | null; quoteExpiresAt: number | null;
  quoteDueDate: string | null;
};
type MessagePurpose =
  | { kind: "quote"; orderId: string | null; repeatOffer: null }
  | { kind: "repeat"; orderId: null; repeatOffer: string }
  | { kind: "invoice" | "delivery" | "correction"; orderId: string; repeatOffer: null }
  | { kind: "unknown"; orderId: string | null; repeatOffer: string | null };
export type Message = MessageFields & MessagePurpose;
type LegacyMessage = MessageFields & { kind: Message["kind"] | null; orderId: string | null; repeatOffer: string | null };
export type Reply = { id: string; leadId: string; from: string; text: string; receivedAt: number };
export type Inbound = Omit<Reply, "leadId"> & { account: string; threadId: string; subject: string };
export type ResponsePermission = {
  messageId: string; recipient: string; sender: string; channel: "email";
  purpose: Exclude<Message["kind"], "unknown"> | "renewal";
  basis: "request" | "referral" | "order" | "reply"; proof: string;
  requestedAt: number; expiresAt: number;
};
export type MailNotice = Pick<Inbound, "id" | "account" | "threadId" | "receivedAt"> & { kind: "bounce" | "service" | "complaint" };
export type SalesLead = Lead & { lastSentId?: string | null; messages: (Message & { permission: ResponsePermission | null })[]; replies: Reply[]; notices: MailNotice[]; enquiry: Inbound | null; orderHistory: SalesAcceptance[] };
export type SalesOutcome = {
  id: string; orderId: string; kind: "feedback" | "correction" | "resolved";
  followUpRequestedAt: number | null; followUpSender: string | null; followUpRecipient: string | null;
  evidence: string; minutes: number; nextUpdateOn: string | null; followUpPermission: string | null; recordedAt: number;
  correctionRevision: string | null; correctionDeadline: string | null; agreementEvidence: string | null;
  satisfaction: "satisfied" | "neutral" | "dissatisfied" | null; reportedSavingsCents: number | null;
};

export const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);
export const incomingReview = "Review incoming sales mail for ";
export const maxOutgoingText = 90_000;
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
  amountCents: number; scope: string; inputFingerprint: string | null; issuedAt: number | null;
  invoiceIdentity?: string | null; gstCents?: number | null;
  invoiceTaxEvidence?: string | null;
  invoiceDigest?: string | null;
  acceptedDueDate?: string | null;
  quoteId: string | null; agreementText: string | null;
  contractJson?: string | null;
  sourceDigest?: string | null;
  currency: CatalogCurrency | null; version: AuditVersion | null;
};

export type OrderKey = Pick<SalesAcceptance, "leadId" | "orderId">;

const salesPrefix = "sale-";
const salesHashLength = 24;
export const salesOrderId = (key: string) => salesPrefix + digest(key).slice(0, salesHashLength);
export const isSalesOrderId = (id: string) => id.startsWith(salesPrefix) &&
  id.length === salesPrefix.length + salesHashLength && /^[0-9a-f]+$/.test(id.slice(salesPrefix.length));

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

export function savedRepeatTerms(raw: string, currency: CatalogCurrency) {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || !("offer" in value) || !("period" in value) ||
        Object.keys(value).some(key => !["offer", "period", "currency"].includes(key)) ||
        ("currency" in value ? value.currency : "USD") !== currency) return null;
    return salesOfferTerms(value.offer, value.period);
  } catch { return null; }
}

export function repeatTermsEqual(raw: string, terms: OfferTerms, currency: CatalogCurrency) {
  const saved = savedRepeatTerms(raw, currency);
  return saved?.offer === terms.offer && saved.period === terms.period;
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

export function salesDate(value: unknown, name: string): string {
  const date = salesText(value, name, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) throw new Error(`Enter a valid ${name}.`);
  return date;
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

export function readSales<T>(action: (db: Database.Database) => T, directory = fleetDirectory()) {
  const file = path.join(directory, "sales.db");
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
  checkSalesFile(file, 0);
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  try { return db.transaction(() => action(db))(); }
  finally { db.close(); }
}

export function inferSalesInvoiceRoute(body: string) {
  const card = !body.includes("Bank: Westpac") ? /^Invoice ([^\s]+)\nPay securely: (https:\/\/[^\s]+)$/m.exec(body) : null;
  const route: Message["paymentRoute"] = card ? "card" : body.includes("Bank: Westpac\n") ? "bank" : null;
  return { route, cardReference: card?.[1] ?? null, checkoutUrl: card?.[2] ?? null };
}

export function withSales<T>(action: (db: Database.Database) => T): T {
  const dir = fleetDirectory();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "sales.db");
  checkSalesFile(file, fs.constants.O_CREAT);
  const db = new Database(file);
  try {
    db.pragma("foreign_keys = ON");
    db.exec(`
      CREATE TABLE IF NOT EXISTS model_billing_claims (digest TEXT PRIMARY KEY, reference TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sales_billing_statements (
        digest TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, actualMills INTEGER NOT NULL, creditMills INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_billing_reports (
        reference TEXT PRIMARY KEY, account TEXT NOT NULL, category TEXT NOT NULL, started INTEGER NOT NULL, actualMills INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_billing_logs (digest TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS sales_leads (
        id TEXT PRIMARY KEY, organization TEXT NOT NULL, sourceUrl TEXT UNIQUE NOT NULL,
        evidence TEXT NOT NULL, discoveredAt INTEGER NOT NULL,
        stage TEXT NOT NULL CHECK(stage IN ('found','qualified','declined','invoiced')),
        email TEXT, consent TEXT, consentAt INTEGER, orderId TEXT, acceptedReplyId TEXT
      );
      CREATE TABLE IF NOT EXISTS sales_opportunities (
        id TEXT PRIMARY KEY, leadId TEXT NOT NULL REFERENCES sales_leads(id) ON DELETE CASCADE,
        opportunityId TEXT NOT NULL,
        opportunity TEXT NOT NULL, requirement TEXT NOT NULL, objection TEXT,
        nextAction TEXT, dueOn TEXT, lossReason TEXT, recordedAt INTEGER NOT NULL,
        CHECK ((lossReason IS NULL AND nextAction IS NOT NULL AND dueOn IS NOT NULL)
          OR (lossReason IS NOT NULL AND nextAction IS NULL AND dueOn IS NULL))
      );
      CREATE INDEX IF NOT EXISTS sales_opportunity_history ON sales_opportunities(leadId, recordedAt);
      CREATE TABLE IF NOT EXISTS sales_messages (
        id TEXT PRIMARY KEY, leadId TEXT NOT NULL REFERENCES sales_leads(id), subject TEXT NOT NULL, body TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('draft','sending','sent','unconfirmed')), createdAt INTEGER NOT NULL,
        sentAt INTEGER, providerId TEXT UNIQUE, threadId TEXT, account TEXT, replyId TEXT
      );
      CREATE TABLE IF NOT EXISTS sales_replies (
        id TEXT PRIMARY KEY, leadId TEXT NOT NULL REFERENCES sales_leads(id), "from" TEXT NOT NULL,
        text TEXT NOT NULL, receivedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_reply_threads (
        replyId TEXT PRIMARY KEY REFERENCES sales_replies(id) ON DELETE CASCADE,
        account TEXT NOT NULL, threadId TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_reply_quotes (
        replyId TEXT PRIMARY KEY REFERENCES sales_replies(id),
        quoteId TEXT NOT NULL REFERENCES sales_messages(id), evidence TEXT NOT NULL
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
      CREATE TABLE IF NOT EXISTS sales_mail_notices (
        id TEXT NOT NULL, account TEXT NOT NULL, threadId TEXT NOT NULL,
        leadId TEXT NOT NULL REFERENCES sales_leads(id), receivedAt INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('bounce','service','complaint')), PRIMARY KEY(account,id,kind)
      );
      CREATE INDEX IF NOT EXISTS sales_notice_history ON sales_mail_notices(leadId,receivedAt);
      CREATE TABLE IF NOT EXISTS sales_response_permissions (
        messageId TEXT PRIMARY KEY REFERENCES sales_messages(id) ON DELETE CASCADE,
        recipient TEXT NOT NULL, sender TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel='email'),
        purpose TEXT NOT NULL, basis TEXT NOT NULL, proof TEXT NOT NULL,
        requestedAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_removals (
        leadId TEXT PRIMARY KEY, revision TEXT NOT NULL UNIQUE, removedAt INTEGER NOT NULL,
        counts TEXT NOT NULL, sourceHash TEXT NOT NULL, addressHash TEXT
      );
      CREATE TABLE IF NOT EXISTS sales_removed_threads (threadHash TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS sales_removed_messages (messageHash TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS sales_removed_evidence (fingerprint TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS sales_orders (
        orderId TEXT PRIMARY KEY, leadId TEXT NOT NULL REFERENCES sales_leads(id),
        replyId TEXT NOT NULL REFERENCES sales_replies(id), offer TEXT NOT NULL CHECK(offer IN ('audit','monitoring')),
        period TEXT, acceptedAt INTEGER NOT NULL, amountCents INTEGER NOT NULL, scope TEXT NOT NULL,
        inputFingerprint TEXT, issuedAt INTEGER, UNIQUE(leadId, replyId), UNIQUE(leadId, period),
        CHECK((offer='audit' AND period IS NULL) OR (offer='monitoring' AND period IS NOT NULL))
      );
      CREATE TABLE IF NOT EXISTS sales_renewals (
        orderId TEXT NOT NULL REFERENCES sales_orders(orderId), quoteId TEXT PRIMARY KEY REFERENCES sales_messages(id),
        replyId TEXT UNIQUE NOT NULL REFERENCES sales_replies(id), agreementText TEXT NOT NULL, acceptedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_order_cancellations (
        orderId TEXT PRIMARY KEY REFERENCES sales_orders(orderId),
        requestId TEXT UNIQUE NOT NULL, evidence TEXT NOT NULL, cancelledAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_customer_outcomes (
        id TEXT PRIMARY KEY, orderId TEXT NOT NULL REFERENCES sales_orders(orderId),
        kind TEXT NOT NULL CHECK(kind IN ('feedback','correction','resolved')),
        evidence TEXT NOT NULL, minutes INTEGER NOT NULL, nextUpdateOn TEXT,
        followUpPermission TEXT, recordedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_correction_history (
        revision TEXT PRIMARY KEY, orderId TEXT NOT NULL REFERENCES sales_orders(orderId),
        predecessorRevision TEXT, agreementText TEXT, deadline TEXT, agreementEvidence TEXT,
        inputFingerprint TEXT NOT NULL, sourceDigest TEXT, artifact TEXT NOT NULL, evidence TEXT NOT NULL,
        beforePrices TEXT, afterPrices TEXT,
        createdAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sales_corrections (
        messageId TEXT PRIMARY KEY REFERENCES sales_messages(id), orderId TEXT NOT NULL REFERENCES sales_orders(orderId),
        inputFingerprint TEXT NOT NULL, artifact TEXT NOT NULL, evidence TEXT NOT NULL, createdAt INTEGER NOT NULL,
        UNIQUE(orderId,inputFingerprint)
      );
    `);
    db.transaction(() => {
      for (const table of ["sales_billing_statements", "model_billing_claims"]) {
        if (!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='legacyDigest'").get(table)) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN legacyDigest TEXT`);
        }
      }
      if (!db.prepare("SELECT 1 FROM pragma_table_info('sales_opportunities') WHERE name='opportunityId'").get()) {
        db.exec(`ALTER TABLE sales_opportunities ADD COLUMN opportunityId TEXT;
          UPDATE sales_opportunities AS entry SET opportunityId=(
            SELECT id FROM sales_opportunities WHERE leadId=entry.leadId AND opportunity=entry.opportunity
            ORDER BY recordedAt, rowid LIMIT 1)`);
      }
      const columns = db.prepare<[], { name: string }>("PRAGMA table_info(sales_messages)").all();
      if (!columns.some(column => column.name === "reportDigest")) db.exec("ALTER TABLE sales_messages ADD COLUMN reportDigest TEXT");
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
      if (!columns.some(column => column.name === "quoteDueDate")) db.exec("ALTER TABLE sales_messages ADD COLUMN quoteDueDate TEXT");
      const outcomeColumns = db.prepare<[], { name: string }>("PRAGMA table_info(sales_customer_outcomes)").all();
      for (const [name, type] of [["followUpRequestedAt", "INTEGER"], ["followUpSender", "TEXT"], ["followUpRecipient", "TEXT"]]) {
        if (!outcomeColumns.some(column => column.name === name)) db.exec(`ALTER TABLE sales_customer_outcomes ADD COLUMN ${name} ${type}`);
      }
      for (const [name, type] of [["correctionRevision", "TEXT"], ["correctionDeadline", "TEXT"], ["agreementEvidence", "TEXT"]]) {
        if (!outcomeColumns.some(column => column.name === name)) db.exec(`ALTER TABLE sales_customer_outcomes ADD COLUMN ${name} ${type}`);
      }
      for (const [name, type] of [["satisfaction", "TEXT"], ["reportedSavingsCents", "INTEGER"]]) {
        if (!outcomeColumns.some(column => column.name === name)) db.exec(`ALTER TABLE sales_customer_outcomes ADD COLUMN ${name} ${type}`);
      }
      const leadColumns = db.prepare<[], { name: string }>("PRAGMA table_info(sales_leads)").all();
      if (!leadColumns.some(column => column.name === "consentExpiresAt")) db.exec("ALTER TABLE sales_leads ADD COLUMN consentExpiresAt INTEGER");
      if (!leadColumns.some(column => column.name === "consentSender")) db.exec("ALTER TABLE sales_leads ADD COLUMN consentSender TEXT");
      if (!leadColumns.some(column => column.name === "consentBasis")) db.exec("ALTER TABLE sales_leads ADD COLUMN consentBasis TEXT");
      if (!leadColumns.some(column => column.name === "consentRequestedAt")) db.exec("ALTER TABLE sales_leads ADD COLUMN consentRequestedAt INTEGER");
      if (!leadColumns.some(column => column.name === "consentAfter")) db.exec("ALTER TABLE sales_leads ADD COLUMN consentAfter TEXT");
      const orderColumns = db.prepare<[], { name: string }>("PRAGMA table_info(sales_orders)").all();
      if (!orderColumns.some(column => column.name === "quoteId")) db.exec("ALTER TABLE sales_orders ADD COLUMN quoteId TEXT");
      if (!orderColumns.some(column => column.name === "agreementText")) db.exec("ALTER TABLE sales_orders ADD COLUMN agreementText TEXT");
      if (!orderColumns.some(column => column.name === "sourceDigest")) db.exec("ALTER TABLE sales_orders ADD COLUMN sourceDigest TEXT");
      if (!orderColumns.some(column => column.name === "invoiceTaxEvidence")) db.exec("ALTER TABLE sales_orders ADD COLUMN invoiceTaxEvidence TEXT");
      if (!orderColumns.some(column => column.name === "invoiceDigest")) db.exec("ALTER TABLE sales_orders ADD COLUMN invoiceDigest TEXT");
      if (!orderColumns.some(column => column.name === "acceptedDueDate")) db.exec("ALTER TABLE sales_orders ADD COLUMN acceptedDueDate TEXT");
      if (!db.prepare("SELECT 1 FROM pragma_table_info('sales_corrections') WHERE name='sourceDigest'").get()) {
        db.exec("ALTER TABLE sales_corrections ADD COLUMN sourceDigest TEXT");
      }
      if (!db.prepare("SELECT 1 FROM pragma_table_info('sales_corrections') WHERE name='revision'").get()) {
        db.exec(`
          ALTER TABLE sales_corrections RENAME TO old_corrections;
          CREATE TABLE sales_corrections (
            orderId TEXT NOT NULL REFERENCES sales_orders(orderId), inputFingerprint TEXT NOT NULL,
            artifact TEXT NOT NULL, evidence TEXT NOT NULL, createdAt INTEGER NOT NULL, sourceDigest TEXT,
            messageId TEXT UNIQUE REFERENCES sales_messages(id) ON UPDATE CASCADE,
            revision TEXT UNIQUE, beforePrices TEXT, afterPrices TEXT,
            PRIMARY KEY(orderId,inputFingerprint),
            CHECK ((messageId IS NOT NULL AND revision IS NULL AND beforePrices IS NULL AND afterPrices IS NULL)
              OR (messageId IS NULL AND revision IS NOT NULL AND beforePrices IS NOT NULL AND afterPrices IS NOT NULL))
          );
          INSERT INTO sales_corrections (messageId,orderId,inputFingerprint,artifact,evidence,createdAt,sourceDigest)
            SELECT messageId,orderId,inputFingerprint,artifact,evidence,createdAt,sourceDigest FROM old_corrections;
          DROP TABLE old_corrections;
        `);
      }
      db.exec(`CREATE TABLE IF NOT EXISTS sales_correction_sources (
        messageId TEXT PRIMARY KEY REFERENCES sales_messages(id) ON UPDATE CASCADE ON DELETE CASCADE,
        revision TEXT NOT NULL, beforePrices TEXT NOT NULL, afterPrices TEXT NOT NULL
      )`);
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

function hasReplyThreads(db: Database.Database) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sales_reply_threads'").get();
}

export function replyOnThread(db: Database.Database, replyId: string, message: Message) {
  return hasReplyThreads(db) &&
    db.prepare("SELECT 1 FROM sales_reply_threads WHERE replyId=? AND account=? AND threadId=?")
      .get(replyId, message.account, message.threadId);
}

export function lastSentMail(db: Database.Database, id: string) {
  return db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE leadId=? AND state='sent' ORDER BY sentAt DESC, rowid DESC LIMIT 1").get(id);
}

export function salesDraftContext(db: Database.Database, id: string) {
  const latest = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE leadId = ? ORDER BY createdAt DESC, rowid DESC LIMIT 1").get(id);
  const enquiry = latestEnquiry(db, id);
  const thread = latest?.state === "sent" ? latest : lastSentMail(db, id) ?? latestEnquiry(db, id);
  let reply: Reply | undefined;
  if (thread && hasReplyThreads(db)) {
    const scope = { id, account: thread.account, threadId: thread.threadId, enquiryAt: enquiry?.receivedAt ?? null };
    reply = db.prepare<typeof scope, Reply>(`
      SELECT r.* FROM sales_replies r
      JOIN sales_reply_threads t ON t.replyId=r.id
      JOIN sales_leads l ON l.id=r.leadId AND l.email=lower(r."from")
      WHERE r.leadId=@id AND t.account=@account AND t.threadId=@threadId
      AND (@enquiryAt IS NULL OR (l.stage IN ('qualified','invoiced') AND r.receivedAt>=@enquiryAt))
      ORDER BY r.receivedAt DESC, r.rowid DESC LIMIT 1
    `).get(scope);
  } else if (latest?.state !== "sent" && latest?.repeatOffer && latest.replyId) {
    reply = db.prepare<[string, string], Reply>("SELECT * FROM sales_replies WHERE leadId=? AND id=?").get(id, latest.replyId);
  }
  let blocker: "draft" | "reply" | null = null;
  if (latest?.state === "draft") blocker = "draft";
  else if (latest && (latest.state !== "sent" || !reply || reply.receivedAt < (latest.sentAt ?? Infinity) ||
      reply.id === latest.replyId)) {
    blocker = "reply";
  }
  return { latest, reply, blocker, thread };
}

export function latestEnquiry(db: Database.Database, leadId: string) {
  return db.prepare<[string], Inbound>(`SELECT id,account,threadId,"from",subject,text,receivedAt
    FROM sales_inbound WHERE leadId=? ORDER BY receivedAt DESC, rowid DESC LIMIT 1`).get(leadId);
}

export function leadView(db: Database.Database, lead: Lead): SalesLead {
  const permissions = db.prepare<[string], ResponsePermission>(`SELECT p.* FROM sales_response_permissions p
    JOIN sales_messages m ON m.id=p.messageId WHERE m.leadId=?`).all(lead.id);
  const byMessage = new Map(permissions.map(permission => [permission.messageId, permission]));
  return {
    ...lead,
    lastSentId: lastSentMail(db, lead.id)?.id ?? null,
    messages: db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE leadId = ? ORDER BY createdAt, rowid").all(lead.id)
      .map(message => ({ ...message, permission: byMessage.get(message.id) ?? null })),
    replies: db.prepare<[string], Reply>("SELECT * FROM sales_replies WHERE leadId = ? ORDER BY receivedAt, rowid").all(lead.id),
    notices: db.prepare<[string], MailNotice>(`SELECT id,account,threadId,receivedAt,kind FROM sales_mail_notices
      WHERE leadId=? ORDER BY receivedAt,rowid`).all(lead.id),
    enquiry: latestEnquiry(db, lead.id) ?? null,
    orderHistory: orderHistory(db, lead.id),
  };
}

export function orderHistory(db: Database.Database, leadId: string) {
  return db.prepare<[string], SalesAcceptance>("SELECT * FROM sales_orders WHERE leadId=? ORDER BY rowid").all(leadId);
}
