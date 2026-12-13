import type Database from "better-sqlite3";
import { auditOfferVersions, digest, readSales, salesOffers, salesScope, type Message, type OfferTerms, type Reply, type SalesAcceptance } from "./sales-store.js";
import type { AuditVersion } from "./sales-demand.js";
import type { CatalogCurrency } from "./skills/catalog-report.js";

export function offeredAgreement(terms: OfferTerms, currency: CatalogCurrency, version: AuditVersion) {
  const offer = terms.offer === "audit" ? auditOfferVersions[version] : salesOffers.monitoring;
  const service = terms.offer === "audit" ? `Supplier audit (${version})` : `Monitoring (${terms.period}, UTC)`;
  const scope = salesScope(terms.offer, currency, version);
  const text = [
    `Service: ${service}. AUD $${offer.amountAud}. ${scope}`,
    "Privacy: Provide only approved supplier data. We keep order, payment and correspondence records for fulfilment and review. Email and payment providers process their parts of the transaction. Ask us about retention or removal before sharing files.",
    "Corrections: Reply with the invoice reference and the discrepancy. We review the agreed scope and approved files and keep a record of corrections.",
    "Refunds: Reply with the invoice reference and reason for review. Refunds require verified payment and eligibility. These terms do not limit your statutory rights.",
  ].join("\n");
  const revision = digest(text);
  return { text: `Terms revision ${revision}\n${text}`, revision, scope, amountCents: offer.amountCents };
}

function evidence(quote: Message, reply: Reply) {
  return digest(JSON.stringify([reply.leadId, quote.id, quote.subject, quote.body, quote.providerId, quote.sentAt,
    reply.id, reply.from, reply.text, reply.receivedAt]));
}

function identifiedQuote(db: Database.Database, reply: Reply) {
  const quotes = db.prepare<[string, number], Message>(`SELECT * FROM sales_messages WHERE leadId=? AND kind IN ('quote','repeat')
    AND state='sent' AND sentAt<=?`).all(reply.leadId, reply.receivedAt);
  const acceptance = /^I accept quote (\S+)$/i.exec(reply.text.trim());
  if (acceptance) return quotes.find(quote => quote.id === acceptance[1]);
  if (quotes.length === 1 && !/accept quote |Terms revision /i.test(reply.text)) return quotes[0];
}

export function bindReplyQuote(db: Database.Database, reply: Reply) {
  const quote = identifiedQuote(db, reply);
  if (quote) db.prepare("INSERT INTO sales_reply_quotes (replyId,quoteId,evidence) VALUES (?,?,?)")
    .run(reply.id, quote.id, evidence(quote, reply));
}

function originalQuote(db: Database.Database, reply: Reply) {
  const quote = db.prepare<[string, string], Message & { evidence: string }>(`SELECT m.*,link.evidence FROM sales_reply_quotes link
    JOIN sales_messages m ON m.id=link.quoteId AND m.state='sent'
    WHERE link.replyId=? AND m.leadId=?`).get(reply.id, reply.leadId);
  return quote && evidence(quote, reply) === quote.evidence && identifiedQuote(db, reply)?.id === quote.id ? quote : undefined;
}

export function agreementForReply(db: Database.Database, reply: Reply, terms: OfferTerms, currency: CatalogCurrency, version: AuditVersion) {
  const quote = originalQuote(db, reply);
  const { text } = offeredAgreement(terms, currency, version);
  const latest = db.prepare<[string], { id: string }>(`SELECT id FROM sales_messages WHERE leadId=?
    AND kind IN ('quote','repeat') ORDER BY rowid DESC LIMIT 1`).get(reply.leadId);
  if (!quote || latest?.id !== quote.id || !quote.providerId ||
      !quote.quoteExpiresAt || quote.quoteExpiresAt < reply.receivedAt ||
      quote.quoteCurrency !== currency || quote.quoteVersion !== version ||
      db.prepare("SELECT 1 FROM sales_orders WHERE quoteId=?").get(quote.id) ||
      quote.replyId === reply.id || !quote.body.endsWith(`\n\n${text}`)) {
    throw new Error("The acceptance must match the attributed quote. Send the current terms and confirm a fresh buyer reply.");
  }
  return { quoteId: quote.id, agreementText: text };
}

export class AgreementReview extends Error {}

export function requireCurrentAgreement(db: Database.Database, order: SalesAcceptance) {
  const agreement = acceptedAgreement(order);
  const reply = db.prepare<[string, string], Reply>(`SELECT r.* FROM sales_replies r
    JOIN sales_leads l ON l.id=r.leadId AND l.email=lower(r."from")
    WHERE r.leadId=? AND r.id=?`).get(order.leadId, order.replyId);
  const quote = agreement.status === "current" && reply && originalQuote(db, reply);
  if (!quote || quote.id !== agreement.quoteId || !quote.body.endsWith(`\n\n${agreement.text}`)) {
    throw new AgreementReview("Review the original terms and obtain renewed agreement before proceeding.");
  }
  return agreement.text;
}

export type ReportEvidence = {
  id: string; recipient: string; amountCents: number; catalogFingerprint: string | null;
  catalogContract?: string | null; catalogCurrency?: CatalogCurrency;
};

export function requireReportAgreement(agent: string, report: ReportEvidence) {
  if (agent !== "chief-of-staff" || !/^sale-[0-9a-f]{24}$/.test(report.id)) return;
  const matches = readSales(db => {
    const order = db.prepare<[string, string], SalesAcceptance>(`SELECT o.* FROM sales_orders o
      JOIN sales_leads l ON l.id=o.leadId WHERE o.orderId=? AND l.email=? AND o.issuedAt IS NOT NULL`)
      .get(report.id, report.recipient);
    if (!order) return false;
    requireCurrentAgreement(db, order);
    return order.inputFingerprint && order.inputFingerprint === report.catalogFingerprint &&
      order.amountCents === report.amountCents && order.currency === report.catalogCurrency &&
      order.contractJson === report.catalogContract;
  });
  if (!matches) throw new AgreementReview("Review the accepted terms and original report inputs before fulfilment.");
}

export function acceptedAgreement(order: SalesAcceptance) {
  const { agreementText: text, quoteId, currency, version } = order;
  if (!text || !quoteId) return { status: "legacy", text: null, revision: null, quoteId: null } as const;
  const revision = /^Terms revision ([a-f0-9]{32})\n/.exec(text)?.[1] ?? null;
  const current = currency && version && offeredAgreement(order, currency, version);
  const matches = current && current.text === text && current.scope === order.scope && current.amountCents === order.amountCents;
  return { status: matches ? "current" : "revised", text, quoteId, revision, currentRevision: current?.revision } as const;
}
