import type Database from "better-sqlite3";
import { threadOwner } from "./sales-permission.js";
import { auditOfferVersions, digest, isSalesOrderId, orderHistory, readSales, replyOnThread, requireLead, salesOffers, salesScope, withSales, type Message, type OfferTerms, type Reply, type SalesAcceptance } from "./sales-store.js";
import type { AuditVersion } from "./sales-demand.js";
import type { CatalogCurrency } from "./skills/catalog-report.js";

const quoteDays = 14;

export function quoteExpiryDate() {
  return new Date(Date.now() + quoteDays * 86_400_000).toISOString().slice(0, 10);
}

const standardAuditDetails = [
  "UTF-8 CSV, 256 KiB max each: sku,unit_price or agreed mapping. Unique SKUs, nonnegative prices, up to two decimals.",
  "JSON report: old and new prices in cents, null for absent items.",
  "Exclusions: No conversions, XLSX, PDFs or savings estimates.",
  `Turnaround: Estimated two business days after settlement and file checks. Quotes expire after ${quoteDays} days at UTC day end.`,
];

export function paymentDueDate(value: unknown) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error("Choose a valid payment due date.");
  }
  return value;
}

export function agreedDueDate(text: string | null | undefined) {
  return paymentDueDate(/\nPayment due date: (\d{4}-\d{2}-\d{2}) \(UTC\)\./.exec(text ?? "")?.[1]);
}

export function offeredAgreement(terms: OfferTerms, currency: CatalogCurrency, version: AuditVersion, dueDate?: string | null) {
  const date = paymentDueDate(dueDate);
  const offer = terms.offer === "audit" ? auditOfferVersions[version] : salesOffers.monitoring;
  const service = terms.offer === "audit" ? `Supplier audit (${version})` : `Monitoring (${terms.period}, UTC)`;
  const scope = salesScope(terms.offer, currency, version);
  const text = [
    `Service: ${service}. AUD $${offer.amountAud}. ${scope}`,
    ...(date ? [`Payment due date: ${date} (UTC).`] : []),
    ...(terms.offer === "audit" && version === "standard" ? standardAuditDetails : []),
    "Privacy: Provide only approved supplier data. We keep order, payment and correspondence records for fulfilment and review. Email and payment providers process their parts of the transaction. Ask us about retention or removal before sharing files.",
    "Corrections: Reply with the invoice reference and the discrepancy. We review the agreed scope and approved files and keep a record of corrections.",
    "Refunds: Reply with the invoice reference and reason for review. Refunds require verified payment and eligibility. These terms do not limit your statutory rights.",
  ].join("\n");
  const revision = digest(text);
  return { text: `Terms revision ${revision}\n${text}`, revision, scope, amountCents: offer.amountCents };
}

export function renewalBody(orderId: string, id: string, expiresOn: string, text: string) {
  return `These terms apply only to existing order ${orderId}. The original files, scope and price stay the same. There is no new charge.\n\nQuote valid until ${expiresOn} (UTC). To agree, reply with only this line:\nI accept quote ${id}\n\n${text}`;
}

function evidence(quote: Message, reply: Reply) {
  return digest(JSON.stringify([reply.leadId, quote.id, quote.subject, quote.body, quote.providerId, quote.sentAt,
    quote.account, quote.threadId, quote.kind, quote.orderId,
    reply.id, reply.from, reply.text, reply.receivedAt]));
}

function deliveredQuote(db: Database.Database, reply: Reply) {
  const quoteId = /^I accept quote (\S+)$/.exec(reply.text)?.[1];
  if (!quoteId || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sales_response_permissions'").get()) return;
  const quote = db.prepare<[string, string, string, number], Message>(`
    SELECT m.* FROM sales_messages m
    JOIN sales_response_permissions p ON p.messageId=m.id AND p.sender=m.account
    JOIN sales_leads l ON l.id=m.leadId AND l.email=p.recipient
    WHERE m.leadId=? AND m.id=? AND p.recipient=lower(?) AND m.kind IN ('quote','repeat')
      AND p.purpose=CASE WHEN m.orderId IS NULL THEN m.kind ELSE 'renewal' END
      AND m.state='sent' AND m.sentAt<=?`)
    .get(reply.leadId, quoteId, reply.from, reply.receivedAt);
  if (!quote?.account || !quote.threadId || !quote.providerId || quote.replyId === reply.id ||
      !replyOnThread(db, reply.id, quote)) return;
  const validity = /\n\nQuote valid until (\d{4}-\d{2}-\d{2}) \(UTC\)\.[^\n]*\nI accept quote (\S+)\n\nTerms revision /.exec(quote.body);
  if (!validity || validity[2] !== quote.id) return;
  const expiresAt = Date.parse(validity[1]) + 86_400_000 - 1;
  if (!(reply.receivedAt <= expiresAt) || quote.quoteExpiresAt !== null && quote.quoteExpiresAt !== expiresAt) return;
  const owner = threadOwner(db, quote.account, quote.threadId);
  if (owner.kind === "owned" && owner.leadId === reply.leadId) return quote;
}

export function bindReplyQuote(db: Database.Database, reply: Reply) {
  const quote = deliveredQuote(db, reply);
  if (quote) db.prepare("INSERT INTO sales_reply_quotes (replyId,quoteId,evidence) VALUES (?,?,?) ON CONFLICT(replyId) DO NOTHING")
    .run(reply.id, quote.id, evidence(quote, reply));
}

function originalQuote(db: Database.Database, reply: Reply) {
  const quote = deliveredQuote(db, reply);
  if (quote && db.prepare("SELECT 1 FROM sales_reply_quotes WHERE replyId=? AND quoteId=? AND evidence=?")
    .get(reply.id, quote.id, evidence(quote, reply))) return quote;
}

export function orderDueDate(db: Database.Database, order: SalesAcceptance) {
  if (order.acceptedDueDate) return paymentDueDate(order.acceptedDueDate);
  const reply = db.prepare<[string, string], Reply>("SELECT * FROM sales_replies WHERE id=? AND leadId=?")
    .get(order.replyId, order.leadId);
  return reply ? agreedDueDate(originalQuote(db, reply)?.body) : null;
}

export function replyAnchoredToQuote(db: Database.Database, replyId: string, quoteId: string) {
  const reply = db.prepare<[string], Reply>("SELECT * FROM sales_replies WHERE id=?").get(replyId);
  return Boolean(reply && originalQuote(db, reply)?.id === quoteId);
}

export function agreementForReply(db: Database.Database, reply: Reply, terms: OfferTerms, currency: CatalogCurrency, version: AuditVersion) {
  const quote = originalQuote(db, reply);
  const { text } = offeredAgreement(terms, currency, version, quote?.quoteDueDate);
  const latest = db.prepare<[string], { id: string }>(`SELECT id FROM sales_messages WHERE leadId=?
    AND kind IN ('quote','repeat') AND orderId IS NULL ORDER BY rowid DESC LIMIT 1`).get(reply.leadId);
  if (!quote || quote.orderId || latest?.id !== quote.id ||
      quote.quoteCurrency !== currency || quote.quoteVersion !== version ||
      db.prepare("SELECT 1 FROM sales_orders WHERE quoteId=?").get(quote.id) ||
      !quote.body.endsWith(`\n\n${text}`)) {
    throw new Error("The acceptance must match the attributed quote. Send the current terms and confirm a fresh buyer reply.");
  }
  return { quoteId: quote.id, agreementText: text };
}

export class AgreementReview extends Error {}

type Renewal = Pick<SalesAcceptance, "replyId" | "acceptedAt"> & { agreementText: string; quoteId: string };

export function agreementHistory(db: Database.Database, order: SalesAcceptance) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sales_renewals'").get()) {
    return { renewals: [], activeTerms: null };
  }
  const renewals = db.prepare<[string], Renewal>(`SELECT quoteId,replyId,acceptedAt,agreementText
    FROM sales_renewals WHERE orderId=? ORDER BY rowid`).all(order.orderId);
  const renewal = renewals.at(-1);
  const current = renewal ? { ...order, ...renewal } : order;
  const agreement = acceptedAgreement(current);
  const reply = db.prepare<[string, string], Reply>(`SELECT r.* FROM sales_replies r
    JOIN sales_leads l ON l.id=r.leadId AND l.email=lower(r."from")
    WHERE r.leadId=? AND r.id=?`).get(order.leadId, current.replyId);
  const quote = agreement.status === "current" && reply && originalQuote(db, reply);
  const activeTerms = quote && quote.id === agreement.quoteId && quote.orderId === (renewal ? order.orderId : null) &&
    quote.body.endsWith(`\n\n${agreement.text}`) ? agreement.text : null;
  return { renewals, activeTerms };
}

export function requireCurrentAgreement(db: Database.Database, order: SalesAcceptance) {
  if (orderCancellation(db, order.orderId)) throw new AgreementReview("This order was cancelled. Review any payment or refund separately.");
  const { activeTerms } = agreementHistory(db, order);
  if (!activeTerms) {
    throw new AgreementReview("Review the original terms and obtain renewed agreement before proceeding.");
  }
  return activeTerms;
}

export function orderCancellation(db: Database.Database, orderId: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sales_order_cancellations'").get()) return;
  return db.prepare<[string], { requestId: string; evidence: string; cancelledAt: number }>(
    "SELECT requestId,evidence,cancelledAt FROM sales_order_cancellations WHERE orderId=?").get(orderId);
}

export function pendingRenewal(db: Database.Database, order: SalesAcceptance, last?: Renewal, replyId?: string) {
  const latest = db.prepare<[string], Message>(`SELECT * FROM sales_messages WHERE kind='quote' AND orderId=?
    ORDER BY rowid DESC LIMIT 1`).get(order.orderId);
  if (!latest || latest.leadId !== order.leadId || latest.id === last?.quoteId || !order.currency || !order.version ||
      !latest.quoteExpiresAt || latest.quoteExpiresAt <= Date.now()) return { previousId: latest?.id };
  const terms = offeredAgreement(order, order.currency, order.version, orderDueDate(db, order));
  const date = new Date(latest.quoteExpiresAt).toISOString().slice(0, 10);
  if (terms.scope !== order.scope || terms.amountCents !== order.amountCents ||
      latest.body !== renewalBody(order.orderId, latest.id, date, terms.text)) return { previousId: latest.id };
  if (latest.state !== "sent" || !latest.providerId || latest.sentAt === null) return { quote: latest };
  const replies = db.prepare<[string, string, number, number], Reply & { linked: string | null }>(`SELECT r.*,link.quoteId AS linked FROM sales_replies r
    LEFT JOIN sales_reply_quotes link ON link.replyId=r.id
    JOIN sales_leads l ON l.id=r.leadId AND l.email=lower(r."from")
    WHERE r.text=? AND r.leadId=? AND r.receivedAt BETWEEN ? AND ?`).all(
      `I accept quote ${latest.id}`, order.leadId, Math.max(latest.sentAt, last?.acceptedAt ?? order.acceptedAt), latest.quoteExpiresAt);
  const reply = replies.find(item => (!replyId || item.id === replyId) &&
    (item.linked === null ? deliveredQuote(db, item) : originalQuote(db, item))?.id === latest.id);
  return { quote: latest, reply };
}

export function renewAgreement(leadId: string, orderId: string, replyId?: string) {
  return withSales(db => db.transaction(() => {
    if (orderCancellation(db, orderId)) throw new Error("This order was cancelled.");
    const lead = requireLead(db, leadId);
    const order = orderHistory(db, leadId).find(row => row.orderId === orderId);
    if (!order?.currency || !order.version || !lead.email || !lead.consentAt || !["qualified", "invoiced"].includes(lead.stage) ||
        db.prepare("SELECT 1 FROM sales_suppressed WHERE email=?").get(lead.email)) {
      throw new Error("Choose an existing order and approved recipient.");
    }
    const terms = offeredAgreement(order, order.currency, order.version, orderDueDate(db, order));
    if (terms.scope !== order.scope || terms.amountCents !== order.amountCents) {
      throw new Error("Review the original price and scope. Renewing terms cannot change the order.");
    }
    const { renewals, activeTerms } = agreementHistory(db, order);
    const last = renewals.at(-1);
    if (activeTerms) {
      if (replyId && last?.replyId === replyId) return last;
      throw new Error("This order already has current terms.");
    }
    const { previousId, quote, reply } = pendingRenewal(db, order, last, replyId);
    if (!replyId) {
      if (quote) return quote;
      if (db.prepare("SELECT 1 FROM sales_messages WHERE leadId=? AND state IN ('sending','unconfirmed')").get(leadId)) {
        throw new Error("Check the original mailbox before preparing another message.");
      }
      const id = `renew-${digest(JSON.stringify([orderId, terms.revision, previousId]))}`;
      const expiresOn = quoteExpiryDate();
      const prior = db.prepare<[string], Message>(`SELECT * FROM sales_messages WHERE leadId=? AND state='sent'
        ORDER BY sentAt DESC,rowid DESC LIMIT 1`).get(leadId);
      const subject = prior ? prior.subject.startsWith("Re: ") ? prior.subject : `Re: ${prior.subject}` : `Updated terms for order ${orderId}`;
      const body = renewalBody(orderId, id, expiresOn, terms.text);
      db.prepare(`INSERT INTO sales_messages (id,leadId,orderId,subject,body,state,createdAt,kind,quoteCurrency,quoteVersion,quoteExpiresAt)
        VALUES (?,?,?,?,?,'draft',?,'quote',?,?,?)`).run(id, leadId, orderId, subject, body, Date.now(), order.currency, order.version, Date.parse(expiresOn) + 86_400_000 - 1);
      return { id, subject, body };
    }
    if (!reply || !quote) throw new Error("Choose the buyer's explicit reply to this order's current renewal quote.");
    if (reply.linked === null) bindReplyQuote(db, reply);
    const renewal = { quoteId: quote.id, replyId, agreementText: terms.text, acceptedAt: Date.now() };
    db.prepare(`INSERT INTO sales_renewals (orderId,quoteId,replyId,agreementText,acceptedAt)
      VALUES (@orderId,@quoteId,@replyId,@agreementText,@acceptedAt)`).run({ orderId, ...renewal });
    const invoice = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE orderId=? AND kind='invoice' AND state='draft'").get(orderId);
    if (invoice) {
      if (!order.invoiceDigest || order.invoiceDigest !== digest(invoice.body)) {
        throw new Error("Review the original invoice draft before renewing its terms.");
      }
      const original = invoice.body.split("\n\nTerms revision ")[0];
      const body = `${original}\n\n${terms.text}`;
      db.prepare("UPDATE sales_messages SET body=? WHERE id=?").run(body, invoice.id);
      db.prepare("UPDATE sales_orders SET invoiceDigest=? WHERE orderId=?").run(digest(body), orderId);
    }
    return renewal;
  }).immediate());
}

export type ReportEvidence = {
  id: string; recipient: string; amountCents: number; catalogFingerprint: string | null;
  catalogContract?: string | null; catalogCurrency?: CatalogCurrency; catalogSourceDigest?: string | null;
};

export function requireReportAgreement(agent: string, report: ReportEvidence) {
  checkReportEvidence(agent, report, true);
}

export function requireReportSources(agent: string, report: ReportEvidence) {
  checkReportEvidence(agent, report, false);
}

function checkReportEvidence(agent: string, report: ReportEvidence, currentTerms: boolean) {
  if (agent !== "chief-of-staff" || !isSalesOrderId(report.id)) return;
  const matches = readSales(db => {
    const order = db.prepare<[string, string], SalesAcceptance>(`SELECT o.* FROM sales_orders o
      JOIN sales_leads l ON l.id=o.leadId WHERE o.orderId=? AND l.email=? AND o.issuedAt IS NOT NULL`)
      .get(report.id, report.recipient);
    if (!order) return false;
    if (currentTerms) requireCurrentAgreement(db, order);
    return order.inputFingerprint && order.inputFingerprint === report.catalogFingerprint &&
      !!order.sourceDigest && order.sourceDigest === report.catalogSourceDigest &&
      order.amountCents === report.amountCents && order.currency === report.catalogCurrency &&
      order.contractJson === report.catalogContract;
  });
  if (!matches) throw new AgreementReview("Review the accepted terms and original report inputs before fulfilment.");
}

export function acceptedAgreement(order: SalesAcceptance) {
  const { agreementText: text, quoteId, currency, version } = order;
  if (!text || !quoteId) return { status: "legacy", text: null, revision: null, quoteId: null } as const;
  const revision = /^Terms revision ([a-f0-9]{32})\n/.exec(text)?.[1] ?? null;
  const current = currency && version && offeredAgreement(order, currency, version, agreedDueDate(text));
  const matches = current && current.text === text && current.scope === order.scope && current.amountCents === order.amountCents;
  return { status: matches ? "current" : "revised", text, quoteId, revision, currentRevision: current?.revision } as const;
}
