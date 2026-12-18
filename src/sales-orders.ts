import { mayAcceptReply } from "./sales-policy.js";
import type Database from "better-sqlite3";
import { agreedDueDate, agreementForReply, paymentDueDate, requireCurrentAgreement } from "./sales-agreement.js";
import type { ReportOrder } from "./orders.js";
import { verifiedSalesReport } from "./order-operations.js";
import { sameSupplierSource } from "./skills/supplier-export.js";
import { supplierReport } from "./skills/supplier-report.js";
import type { SupplierReport } from "./skills/supplier-accuracy.js";
import { permissionTiming } from "./sales-permission.js";
import { organizationOrders } from "./sales-repeat-business.js";
import { demandStore, type AuditVersion } from "./sales-demand.js";
import { supplierContract, type CatalogCurrency, type SupplierContract } from "./skills/catalog-report.js";
import { requireChiefDispatch } from "./operating-mandate.js";
import { audCents, withFinance, type BusinessIdentity } from "./manual-finance.js";
import {
  withSales, readSales, inferSalesInvoiceRoute, requireLead, orderHistory, digest, maxOutgoingText, salesOrderId, acceptedCurrency, repeatTermsEqual, salesScope, salesText,
  salesOffers, auditOfferVersions, type OfferTerms, type SalesAcceptance, type Reply, type Message, type SalesOutcome, type OrderKey, type Lead,
} from "./sales-store.js";

export function approvedSalesOrder(input: {
  id: string; replyId: string; approved: boolean; terms: OfferTerms;
  inputFingerprint: string; priorFingerprints: ReadonlyMap<string, string>;
  sourceDigest: string;
  currency?: CatalogCurrency;
  contract?: SupplierContract;
  version?: AuditVersion;
  dueDate?: unknown;
}) {
  const { id, replyId, approved, terms, inputFingerprint, priorFingerprints } = input;
  const version = input.version ?? "standard";
  const contract = supplierContract(input.contract);
  if (terms.offer !== "audit" && version !== "standard") throw new Error("Choose the standard monitoring offer.");
  const offer = terms.offer === "audit" ? auditOfferVersions[version] : salesOffers[terms.offer];
  const scope = salesScope(terms.offer, input.currency ?? "USD", version);
  if (!approved) throw new Error(`Confirm that the customer accepted the exact scope and AUD $${offer.amountAud} price.`);
  return withSales(db => db.transaction(() => {
    const lead = requireLead(db, id);
    const reply = db.prepare<[string, string], Reply>("SELECT * FROM sales_replies WHERE leadId=? AND id=?").get(id, replyId);
    if (!mayAcceptReply(lead, Boolean(lead.email && db.prepare("SELECT 1 FROM sales_suppressed WHERE email=?").get(lead.email))) || !reply) {
      throw new Error("Choose a real reply from this approved customer before creating an order.");
    }
    const history = orderHistory(db, id);
    const existing = history.find(order => order.replyId === replyId);
    if (existing) {
      if (existing.offer !== terms.offer || existing.period !== terms.period ||
          !sameSupplierSource(existing, input) ||
          existing.amountCents !== offer.amountCents || existing.currency !== (input.currency ?? "USD") || existing.version !== version ||
          JSON.stringify(supplierContract(existing.contractJson ? JSON.parse(existing.contractJson) : undefined)) !== JSON.stringify(contract) ||
          (existing.inputFingerprint ?? priorFingerprints.get(existing.orderId)) !== inputFingerprint) {
        throw new Error("This reply already accepted an order with different terms or files.");
      }
      const agreement = requireCurrentAgreement(db, existing);
      if (input.dueDate !== undefined && paymentDueDate(input.dueDate) !== agreedDueDate(agreement)) {
        throw new Error("The payment due date differs from the accepted terms.");
      }
      if (existing.issuedAt === null && !agreedDueDate(agreement)) {
        throw new Error("Obtain the buyer's agreement to an explicit payment due date before invoicing.");
      }
      return { lead, acceptance: existing };
    }
    requireChiefDispatch({ auditCents: offer.amountCents });
    if (terms.period !== null && terms.period !== new Date().toISOString().slice(0, 7)) {
      throw new Error("Issue the monitoring comparison in its agreed UTC calendar month.");
    }
    const previous = history.at(-1);
    if (previous) {
      if (previous.issuedAt === null) throw new Error("Finish the pending invoice using its original reply and files first.");
      const priorReply = db.prepare<[string], Reply>("SELECT * FROM sales_replies WHERE id=?").get(previous.replyId);
      if (!priorReply || reply.receivedAt <= priorReply.receivedAt || reply.receivedAt < previous.acceptedAt) {
        throw new Error("Choose a fresh buyer reply received after the previous acceptance.");
      }
      if (organizationOrders(db, id).some(order => (order.inputFingerprint ?? priorFingerprints.get(order.orderId)) === inputFingerprint)) {
        throw new Error("Use a fresh comparison, not the same approved file pair from a previous order.");
      }
      if (db.prepare("SELECT 1 FROM sales_messages WHERE leadId=? AND state IN ('draft','sending','unconfirmed') AND (repeatOffer IS NOT NULL OR state <> 'draft')").get(id)) {
        throw new Error("Review the outstanding offer or unconfirmed email first.");
      }
      const quote = db.prepare<[string], Message>(`SELECT * FROM sales_messages WHERE leadId=? AND repeatOffer IS NOT NULL
        AND state='sent' ORDER BY sentAt DESC,rowid DESC LIMIT 1`).get(id);
      if (quote && (quote.sentAt ?? 0) > previous.acceptedAt &&
           (reply.receivedAt < (quote.sentAt ?? Infinity) || quote.replyId === reply.id ||
            !quote.repeatOffer || !repeatTermsEqual(quote.repeatOffer, terms, input.currency ?? "USD"))) {
        throw new Error("Choose a new reply accepting the exact sent repeat offer.");
      }
    } else if (terms.offer !== "audit") {
      throw new Error("Start with an audit before offering monitoring.");
    }
    if (terms.period && organizationOrders(db, id).some(order => order.period === terms.period)) throw new Error("This monitoring month already has an accepted offer.");
    const key = previous ? JSON.stringify([id, replyId]) : id;
    const orderId = salesOrderId(key);
    const agreement = agreementForReply(db, reply, terms, input.currency ?? "USD", version);
    if (!agreedDueDate(agreement.agreementText)) throw new Error("Obtain the buyer's agreement to an explicit payment due date before invoicing.");
    if (input.dueDate !== undefined && paymentDueDate(input.dueDate) !== agreedDueDate(agreement.agreementText)) {
      throw new Error("The payment due date differs from the accepted terms.");
    }
    const acceptance = { ...terms, ...agreement, acceptedDueDate: agreedDueDate(agreement.agreementText), orderId, leadId: id, replyId, amountCents: offer.amountCents, scope,
      acceptedAt: Date.now(), issuedAt: null, inputFingerprint, currency: input.currency ?? "USD", version,
      contractJson: contract ? JSON.stringify(contract) : null, sourceDigest: input.sourceDigest };
    db.prepare(`INSERT INTO sales_orders (orderId,leadId,replyId,offer,period,acceptedAt,amountCents,scope,inputFingerprint,contractJson,currency,version,sourceDigest,quoteId,agreementText,acceptedDueDate)
      VALUES (@orderId,@leadId,@replyId,@offer,@period,@acceptedAt,@amountCents,@scope,@inputFingerprint,@contractJson,@currency,@version,@sourceDigest,@quoteId,@agreementText,@acceptedDueDate)`).run(acceptance);
    const demand = demandStore(db);
    const linked = demand.linkOrder(orderId, id, reply.receivedAt, acceptance);
    const activeTest = demand.current();
    if (version !== "standard" && !linked && (activeTest?.offerVersion !== version || activeTest.blocker)) {
      throw new Error("Approve the smaller audit scope as a demand test before issuing an invoice.");
    }
    return { lead, acceptance };
  }).immediate());
}

function orderMessageId(db: Database.Database, order: SalesAcceptance, kind: "invoice" | "delivery") {
  const first = orderHistory(db, order.leadId)[0];
  return `${kind}-${digest(first?.orderId === order.orderId ? order.leadId : order.orderId)}`;
}

function currentBilling() {
  const identity = withFinance(finance => finance.businessIdentity());
  if (!identity) throw new Error("Resolve the trading identity checks in Billing before invoicing.");
  return identity;
}

function invoiceIdentity(identity: BusinessIdentity, amountCents: number, recipient: string, issuedAt: number) {
  const tax = identity.gst === "registered-taxable";
  const gstCents = tax ? Math.round(amountCents / 11) : 0;
  const names = identity.tradingName ? `${identity.name}\nTrading as: ${identity.tradingName}` : identity.name;
  return { gstCents, text: `${tax ? "Tax invoice" : "Invoice"}\n${names}\nABN: ${identity.abn}\nContact: ${identity.contact}\nTo: ${recipient}\nIssued: ${new Date(issuedAt).toISOString().slice(0, 10)}\n${tax ? `GST included: AUD $${(gstCents / 100).toFixed(2)}` : "No GST charged."}\n\n` };
}

export function salesTaxEvidence() {
  return withSales(db => db.prepare<[], { orderId: string; gstCents: number | null }>("SELECT orderId,gstCents FROM sales_orders WHERE issuedAt IS NOT NULL").all());
}

export function salesInvoiceDueDate(orderId: string) {
  return withSales(db => {
    const order = db.prepare<[string], SalesAcceptance>("SELECT * FROM sales_orders WHERE orderId=? AND issuedAt IS NOT NULL").get(orderId);
    if (!order) return null;
    return agreedDueDate(requireCurrentAgreement(db, order));
  });
}

export function markSalesInvoiced(acceptance: SalesAcceptance, order: ReportOrder) {
  return withSales(db => db.transaction(() => {
    const { leadId: id, replyId } = acceptance;
    const lead = requireLead(db, id);
    if (order.id !== acceptance.orderId || order.amountCents !== acceptance.amountCents || lead.email !== order.recipient ||
        !order.catalog || order.catalog.currency !== acceptedCurrency(acceptance) ||
        (acceptance.inputFingerprint !== null && order.catalog.inputFingerprint !== acceptance.inputFingerprint)) {
      throw new Error("The invoice does not match the accepted offer.");
    }
    if (acceptance.issuedAt !== null) {
      db.prepare("UPDATE sales_orders SET inputFingerprint=? WHERE orderId=? AND inputFingerprint IS NULL").run(order.catalog.inputFingerprint, order.id);
      return lead;
    }
    const agreement = requireCurrentAgreement(db, acceptance);
    const dueDate = agreedDueDate(agreement);
    if (!dueDate) throw new Error("Obtain the buyer's agreement to an explicit payment due date before invoicing.");
    const taxEvidence = withFinance(finance => finance.invoiceTaxEvidence());
    if (!taxEvidence) throw new Error("Obtain current signed register and adviser evidence before invoicing.");
    const identity = invoiceIdentity(currentBilling(), order.amountCents, order.recipient, acceptance.acceptedAt);
    db.prepare("UPDATE sales_orders SET issuedAt=?,invoiceIdentity=?,gstCents=?,invoiceTaxEvidence=? WHERE orderId=?")
      .run(Date.now(), identity.text, identity.gstCents, JSON.stringify(taxEvidence), order.id);
    db.prepare("UPDATE sales_leads SET stage='invoiced',acceptedReplyId=?,orderId=? WHERE id=? AND stage IN ('qualified','invoiced')")
      .run(replyId, order.id, id);
    const last = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE leadId = ? AND state = 'sent' ORDER BY createdAt DESC LIMIT 1").get(id);
    const subject = last ? last.subject.startsWith("Re: ") ? last.subject : `Re: ${last.subject}` : "Supplier price-change audit invoice";
    const description = acceptance.offer === "audit" ? "supplier price-change audit" : `prepaid monitoring month (${acceptance.period}, UTC) for one comparison`;
    const body = `${identity.text}Thank you for confirming the agreed ${description}.\n\nInvoice ${order.invoiceId}\nAmount due: AUD $${(order.amountCents / 100).toFixed(2)}\nPayment due date: ${dueDate} (UTC).\nBank: Westpac\nAccount name: ${order.bank.name}\nBSB: ${order.bank.bsb}\nAccount number: ${order.bank.accountNumber}\nPayment reference: ${order.invoiceId}\n\nWe will prepare the verified report after the matching bank deposit is confirmed.`;
    const invoiceBody = `${body}\n\n${agreement}`;
    db.prepare("INSERT INTO sales_messages (id,leadId,subject,body,state,createdAt,replyId,orderId,kind,paymentRoute) VALUES (?,?,?,?,'draft',?,?,?,'invoice','bank')")
      .run(orderMessageId(db, acceptance, "invoice"), id, subject, invoiceBody, Date.now(), replyId, order.id);
    db.prepare("UPDATE sales_orders SET invoiceDigest=? WHERE orderId=?").run(digest(invoiceBody), order.id);
    return requireLead(db, id);
  }).immediate());
}

export function salesMessageOrder(id: string) {
  return withSales(db => db.prepare<[string], OrderKey & Pick<Lead, "email">>(`
    SELECT m.orderId, l.id AS leadId, l.email FROM sales_messages m JOIN sales_leads l ON l.id=m.leadId
    JOIN sales_orders o ON o.orderId=m.orderId AND o.leadId=l.id
    WHERE m.id=? AND l.stage='invoiced' AND o.issuedAt IS NOT NULL`).get(id));
}

function matchingInvoiceOrder(db: Database.Database, message: Message, billing: BusinessIdentity) {
  const order = message.orderId ? db.prepare<[string, string], SalesAcceptance>(
    "SELECT * FROM sales_orders WHERE orderId=? AND leadId=? AND issuedAt IS NOT NULL").get(message.orderId, message.leadId) : undefined;
  const { email } = requireLead(db, message.leadId);
  if (!order?.invoiceTaxEvidence || order.invoiceDigest !== digest(message.body) || !email) return;
  const identity = invoiceIdentity(billing, order.amountCents, email, order.acceptedAt);
  if (order.invoiceIdentity === identity.text && order.gstCents === identity.gstCents && message.body.startsWith(identity.text)) return order;
}

export function invoiceDraftsMatch(billing: BusinessIdentity) {
  return readSales(db => {
    const drafts = db.prepare<[], Message>("SELECT * FROM sales_messages WHERE state='draft' AND kind='invoice'");
    for (const draft of drafts.iterate()) if (!matchingInvoiceOrder(db, draft, billing)) return false;
    return true;
  }) ?? true;
}

export function requireInvoiceIdentity(db: Database.Database, message: Message) {
  if (!withFinance(finance => finance.invoiceTaxEvidence())) throw new Error("Review trading identity and current signed register and adviser evidence before sending the invoice.");
  const order = matchingInvoiceOrder(db, message, currentBilling());
  if (!order) throw new Error("Review the invoice before sending. Its trading identity does not match Billing.");
  const terms = requireCurrentAgreement(db, order);
  if (!message.body.endsWith(`\n\n${terms}`)) throw new Error("Review the invoice terms before sending.");
  return { ...order, agreementText: terms };
}

export function salesInvoiceDraft(id: string) {
  return withSales(db => {
    const message = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE id=? AND state='draft' AND orderId IS NOT NULL").get(id);
    if (!message || message.kind !== "invoice" || !message.orderId) throw new Error("Choose the unsent invoice draft.");
    requireInvoiceIdentity(db, message);
    return { ...message, orderId: message.orderId };
  });
}

export function salesInvoiceTexts() {
  return readSales(db => {
    const hasTable = (name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
    if (!hasTable("sales_messages")) return [];
    const hasKind = db.prepare("SELECT 1 FROM pragma_table_info('sales_messages') WHERE name='kind'").get();
    const messages = db.prepare<[], Pick<Message, "id" | "leadId" | "body"> & Partial<Pick<Message, "kind" | "orderId" | "paymentRoute" | "cardReference">>>(`
      SELECT * FROM sales_messages WHERE id LIKE 'invoice-%' ${hasKind ? "OR kind='invoice'" : ""}`).all();
    const legacy = hasTable("sales_leads") && hasTable("sales_replies")
      ? db.prepare<[string], { orderId: string }>(`
          SELECT l.orderId FROM sales_leads l JOIN sales_replies r ON r.id=l.acceptedReplyId
          WHERE l.id=? AND l.orderId IS NOT NULL`) : undefined;
    return messages.flatMap(message => {
      if (message.kind && message.kind !== "invoice") return [];
      const orderId = message.orderId ?? (message.id === `invoice-${digest(message.leadId)}` ? legacy?.get(message.leadId)?.orderId : undefined);
      if (!orderId) return [];
      const { route, cardReference } = message.paymentRoute
        ? { route: message.paymentRoute, cardReference: message.cardReference ?? null }
        : inferSalesInvoiceRoute(message.body);
      return [{ orderId, body: message.body, paymentRoute: route, cardReference }];
    });
  }) ?? [];
}

export function salesMessageKind(id: string) {
  return withSales(db => db.prepare<[string], Pick<Message, "kind">>("SELECT kind FROM sales_messages WHERE id=?").get(id)?.kind);
}

export function setSalesCardInvoice(id: string, checkout: { reference: string; url: string; amountCents: number }) {
  return withSales(db => db.transaction(() => {
    const message = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE id=? AND state='draft'").get(id);
    if (!message || message.kind !== "invoice") throw new Error("Choose the unsent invoice draft.");
    const order = requireInvoiceIdentity(db, message);
    if (order.amountCents !== checkout.amountCents) throw new Error("Checkout must match the unsent invoice.");
    const body = `${order.invoiceIdentity}Thank you for confirming the agreed comparison.\n\nAmount due: AUD $${(checkout.amountCents / 100).toFixed(2)}\nInvoice ${checkout.reference}\nPay securely: ${checkout.url}\n\nCard, Apple Pay and Google Pay where available. Work begins after the actual bank settlement is confirmed.\n\n${order.agreementText}`;
    db.prepare("UPDATE sales_messages SET body=?,paymentRoute='card',cardReference=?,checkoutUrl=? WHERE id=? AND state='draft'")
      .run(body, checkout.reference, checkout.url, id);
    db.prepare("UPDATE sales_orders SET invoiceDigest=? WHERE orderId=?").run(digest(body), order.orderId);
    return { ...message, body, paymentRoute: "card", cardReference: checkout.reference, checkoutUrl: checkout.url };
  }).immediate());
}

export function salesDeliveryOrder(id: string, requestedOrderId: unknown) {
  return withSales(db => {
    const lead = requireLead(db, id);
    const issued = orderHistory(db, id).filter(order => order.issuedAt !== null);
    const order = requestedOrderId === undefined && issued.length === 1 ? issued[0] : issued.find(order => order.orderId === requestedOrderId);
    if (!order || lead.stage !== "invoiced") throw new Error("Choose the specific accepted order for delivery.");
    return order.orderId;
  });
}

function reportText(audit: SupplierReport, artifact: string) {
  return `${audit.printable}\n\nChanges (CSV)\nImport the SKU column as text to keep leading zeros. A blank price means the item was absent.\n\n${audit.csv}\n\nChanges (JSON, prices in cents)\n${artifact}`;
}

function reportDigest(orderId: string, recipient: string, subject: string, body: string) {
  if (body.length > maxOutgoingText) throw new Error("The full report exceeds the email limit. Review manual delivery instead.");
  return digest(JSON.stringify([orderId, recipient, subject, body]));
}

function unclaimedDraft(db: Database.Database, message: Message) {
  return message.state === "draft" && message.sentAt === null &&
    !message.account && !message.threadId && !message.providerId &&
    !db.prepare("SELECT 1 FROM sales_response_permissions WHERE messageId=?").get(message.id);
}

function saveReportMail(db: Database.Database, order: SalesAcceptance, mail: {
  kind: "delivery" | "correction"; id: string; recipient: string; subject: string; body: string;
}, previous?: Message) {
  const { kind, recipient, subject, body } = mail;
  const id = previous ? `${kind}-${digest(previous.id)}` : mail.id;
  const hash = reportDigest(order.orderId, recipient, subject, body);
  if (previous) {
    db.prepare("UPDATE sales_messages SET id=?,subject=?,body=?,createdAt=?,reportDigest=? WHERE id=?")
      .run(id, subject, body, Date.now(), hash, previous.id);
  } else {
    db.prepare(`INSERT INTO sales_messages (id,leadId,subject,body,state,createdAt,orderId,kind,reportDigest)
      VALUES (?,?,?,?,'draft',?,?,?,?)`).run(id, order.leadId, subject, body, Date.now(), order.orderId, kind, hash);
  }
  return db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE id=?").get(id);
}

function deliveryBody(order: SalesAcceptance, audit: SupplierReport, artifact: string) {
  const period = order.offer === "monitoring" ? `Monitoring month ${order.period} (UTC)\n` : "";
  return `${period}${reportText(audit, artifact)}\n\nReply if any input or mapping needs correction.`;
}

function checkReportBody(body: string, expected: string, report: { audit: SupplierReport; artifact: string }) {
  if (body === expected) return;
  const { audit, artifact } = report;
  const section = !body.includes(audit.summary) ? "totals or conclusions" :
    !body.includes(audit.printable) ? "printable rows" :
    !body.includes(audit.csv) ? "CSV rows" :
    !body.includes(artifact) ? "JSON rows" : "message";
  throw new Error(`Review the report ${section}. The email differs from the verified comparison.`);
}

export function verifyReportMail(db: Database.Database, order: SalesAcceptance, email: string | null, message: Message) {
  if (!email || message.reportDigest !== reportDigest(order.orderId, email, message.subject, message.body)) {
    throw new Error("Review the verified report and recipient before sending.");
  }
  const state = message.kind === "delivery" ? "delivering" : "delivered";
  const report = verifiedSalesReport(order.orderId, email, order.inputFingerprint, state);
  if (!report) throw new Error("Review the reserved report.");
  if (message.kind === "delivery") checkReportBody(message.body, deliveryBody(order, report.audit, report.artifact), report);
  else checkCorrectionBody(db, order, email, message);
}

// Recheck the actual sent message against the pinned, delivered report.
export function verifiedSentCommercialDelivery(order: SalesAcceptance, recipient: string, message: Message) {
  if (message.kind !== "delivery" || message.state !== "sent" || !message.providerId ||
      !message.account || !message.threadId || !message.sentAt) return false;
  const report = verifiedSalesReport(order.orderId, recipient, order.inputFingerprint, "delivered");
  if (!report) return false;
  checkReportBody(message.body, deliveryBody(order, report.audit, report.artifact), report);
  return message.reportDigest === reportDigest(order.orderId, recipient, message.subject, message.body);
}

export function draftSalesDelivery(id: string, orderId: string, recipient: string, audit: SupplierReport, artifact: string) {
  return withSales(db => db.transaction(() => {
    const lead = requireLead(db, id);
    const order = orderHistory(db, id).find(order => order.orderId === orderId && order.issuedAt !== null);
    if (lead.stage !== "invoiced" || !order || lead.email !== recipient) throw new Error("The delivery does not match the accepted order.");
    const previous = db.prepare<[string, string], Message>(
      "SELECT * FROM sales_messages WHERE leadId=? AND orderId=? AND kind='delivery'").get(id, orderId);
    const body = deliveryBody(order, audit, artifact);
    if (previous && (!unclaimedDraft(db, previous) ||
        previous.body === body && previous.reportDigest === reportDigest(orderId, recipient, previous.subject, body))) return previous;
    const last = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE leadId=? AND state='sent' ORDER BY createdAt DESC LIMIT 1").get(id);
    const subject = last ? last.subject.startsWith("Re: ") ? last.subject : `Re: ${last.subject}` : "Your supplier price-change audit";
    return saveReportMail(db, order, { kind: "delivery", id: orderMessageId(db, order, "delivery"), recipient, subject, body }, previous);
  }).immediate());
}

type Correction = OrderKey & {
  inputFingerprint: string; sourceDigest: string; artifact: string; before: string; after: string; evidence: string; contract?: SupplierContract;
};

function correctionRevision(db: Database.Database, input: Correction, recipient: string) {
  const latest = db.prepare<[string], Pick<SalesOutcome, "kind" | "correctionRevision">>(`SELECT kind,correctionRevision
    FROM sales_customer_outcomes WHERE orderId=? AND kind IN ('correction','resolved')
    ORDER BY recordedAt DESC,rowid DESC LIMIT 1`).get(input.orderId);
  if (!latest || latest.kind !== "correction" && !latest.correctionRevision) {
    throw new Error("Record the customer's requested correction first.");
  }
  const request = db.prepare<[string], SalesOutcome & { correctionDeadline: string; agreementEvidence: string }>(`SELECT * FROM sales_customer_outcomes
    WHERE orderId=? AND kind='correction' ORDER BY recordedAt DESC,rowid DESC LIMIT 1`).get(input.orderId);
  if (!request) throw new Error("Record the customer's requested correction first.");
  const order = orderHistory(db, input.leadId).find(item => item.orderId === input.orderId);
  if (!order) throw new Error("Review the original agreement for this correction.");
  const agreement = requireCurrentAgreement(db, order);
  return digest(JSON.stringify([input.leadId, input.orderId, recipient, input.inputFingerprint, input.sourceDigest,
    input.artifact, input.evidence, request.id, request.evidence, request.recordedAt,
    request.correctionDeadline, request.agreementEvidence, agreement]));
}

function correctionBody(audit: SupplierReport, artifact: string, revision: string, deadline: string, agreement: string) {
  return `Corrected comparison version ${revision}. The original report remains in your order history.\nCorrection deadline: ${deadline}\nAgreed scope: ${agreement}\n\n${reportText(audit, artifact)}\n\nPlease confirm whether this resolves the requested correction.`;
}

function checkCorrectionBody(db: Database.Database, order: SalesAcceptance, recipient: string, message: Message) {
  const saved = db.prepare<[string, string], Correction & { revision: string }>(`
    SELECT c.orderId,c.inputFingerprint,c.sourceDigest,c.artifact,c.evidence,s.revision,s.beforePrices AS "before",s.afterPrices AS "after"
    FROM sales_corrections c JOIN sales_correction_sources s ON c.messageId=s.messageId
    WHERE c.messageId=? AND c.orderId=? AND c.sourceDigest IS NOT NULL`).get(message.id, order.orderId);
  const request = db.prepare<[string], Pick<SalesOutcome, "correctionDeadline" | "agreementEvidence">>(
    "SELECT correctionDeadline,agreementEvidence FROM sales_customer_outcomes WHERE orderId=? AND kind='correction' ORDER BY recordedAt DESC,rowid DESC LIMIT 1")
    .get(order.orderId);
  const historical = saved && db.prepare<[string, string], { agreementText: string }>(
    "SELECT agreementText FROM sales_correction_history WHERE revision=? AND orderId=?").get(saved.revision, order.orderId);
  const currentAgreement = requireCurrentAgreement(db, order);
  if (!saved || !request?.correctionDeadline || !request.agreementEvidence ||
      !historical || historical.agreementText !== currentAgreement ||
      correctionRevision(db, { ...saved, leadId: order.leadId, ...request }, recipient) !== saved.revision) {
    throw new Error("Review the approved correction and resubmit the original correction files.");
  }
  const contract = supplierContract(order.contractJson ? JSON.parse(order.contractJson) : undefined);
  const { audit } = supplierReport({ ...saved, contract, currency: acceptedCurrency(order), fingerprint: saved.inputFingerprint });
  checkReportBody(message.body, correctionBody(audit, saved.artifact, saved.revision, request.correctionDeadline, currentAgreement),
    { audit, artifact: saved.artifact });
}

export function manualCorrection(input: OrderKey & { revision: string; recipient: string; contract?: SupplierContract }) {
  return readSales(db => {
    const order = orderHistory(db, input.leadId).find(row => row.orderId === input.orderId && row.issuedAt !== null);
    const lead = requireLead(db, input.leadId);
    if (!order || lead.stage !== "invoiced" || lead.email !== input.recipient || demandStore(db).organizationSuppressed(lead.id)) {
      throw new Error("Review the original order and recipient.");
    }
    requireCurrentAgreement(db, order);
    const saved = db.prepare<[string, string], Omit<Correction, "leadId" | "orderId" | "contract">>(`
      SELECT inputFingerprint,sourceDigest,artifact,evidence,beforePrices AS "before",afterPrices AS "after"
      FROM sales_corrections WHERE orderId=? AND revision=? AND sourceDigest IS NOT NULL`).get(input.orderId, input.revision);
    if (!saved || correctionRevision(db, { ...input, ...saved }, lead.email) !== input.revision) {
      throw new Error("Review the approved correction and recipient.");
    }
    const { audit } = supplierReport({ ...input, ...saved, currency: acceptedCurrency(order), fingerprint: saved.inputFingerprint });
    return { ...audit, printable: `Corrected comparison\n${audit.printable}`, json: saved.artifact };
  });
}

export function draftSalesCorrection(input: Correction) {
  return withSales(db => db.transaction(() => {
    const lead = requireLead(db, input.leadId);
    const order = orderHistory(db, lead.id).find(row => row.orderId === input.orderId && row.issuedAt !== null);
    if (!order || lead.stage !== "invoiced" || !lead.email) throw new Error("Choose the original paid customer order.");
    requireCurrentAgreement(db, order);
    const revision = correctionRevision(db, input, lead.email);
    const request = db.prepare<[string], { correctionDeadline: string; agreementEvidence: string }>(`SELECT correctionDeadline,agreementEvidence
      FROM sales_customer_outcomes WHERE orderId=? AND kind='correction' ORDER BY recordedAt DESC,rowid DESC LIMIT 1`).get(order.orderId);
    if (!request?.correctionDeadline || !request.agreementEvidence) {
      throw new Error("Record the buyer's agreed correction deadline and scope evidence first.");
    }
    const existing = db.prepare<[string, string], { messageId: string | null; revision: string | null; artifact: string; evidence: string;
      sourceDigest: string | null; inputFingerprint: string; beforePrices: string | null; afterPrices: string | null }>(
      "SELECT messageId,revision,artifact,evidence,sourceDigest,inputFingerprint,beforePrices,afterPrices FROM sales_corrections WHERE orderId=? AND inputFingerprint=?")
      .get(order.orderId, input.inputFingerprint);
    let previous;
    if (existing) {
      if (!sameSupplierSource(existing, input) || existing.evidence !== input.evidence) {
        throw new Error("This correction already has different approved evidence.");
      }
      if (existing.revision) {
        const prior = db.prepare<[string, string], { revision: string }>(
          "SELECT revision FROM sales_correction_history WHERE revision=? AND orderId=?").get(existing.revision, order.orderId);
        if (!prior) {
          db.prepare(`INSERT INTO sales_correction_history
            (revision,orderId,predecessorRevision,agreementText,deadline,agreementEvidence,inputFingerprint,sourceDigest,artifact,evidence,beforePrices,afterPrices,createdAt)
            VALUES (?,?,NULL,NULL,NULL,NULL,?,?,?,?,?,?,?)`).run(existing.revision, order.orderId,
            existing.inputFingerprint, existing.sourceDigest, existing.artifact, existing.evidence,
            existing.beforePrices, existing.afterPrices, Date.now());
        }
        db.prepare("UPDATE sales_corrections SET revision=?,artifact=?,beforePrices=?,afterPrices=? WHERE revision=?")
          .run(revision, input.artifact, input.before, input.after, existing.revision);
        db.prepare(`INSERT OR IGNORE INTO sales_correction_history
          (revision,orderId,predecessorRevision,agreementText,deadline,agreementEvidence,inputFingerprint,sourceDigest,artifact,evidence,beforePrices,afterPrices,createdAt)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(revision, order.orderId, existing.revision,
          requireCurrentAgreement(db, order), request.correctionDeadline, request.agreementEvidence,
          input.inputFingerprint, input.sourceDigest, input.artifact, input.evidence, input.before, input.after, Date.now());
        return { state: "manual", revision };
      }
      if (!existing.messageId) throw new Error("Review the original correction message.");
      previous = db.prepare<[string, string, string], Message>(
        "SELECT * FROM sales_messages WHERE id=? AND leadId=? AND orderId=? AND kind='correction'").get(existing.messageId, lead.id, order.orderId);
      if (!previous) throw new Error("Review the original correction message.");
      if (!unclaimedDraft(db, previous)) return previous;
    } else if (db.prepare(`SELECT 1 FROM sales_messages WHERE orderId=? AND kind='correction' AND state IN ('draft','sending','unconfirmed')`).get(order.orderId)) {
      throw new Error("Review the existing correction message first.");
    }
    const { audit } = supplierReport({ ...input, currency: acceptedCurrency(order), fingerprint: input.inputFingerprint });
    const id = `correction-${digest(JSON.stringify([order.orderId, input.inputFingerprint]))}`;
    const last = db.prepare<[string], Message>("SELECT * FROM sales_messages WHERE leadId=? AND state='sent' ORDER BY createdAt DESC LIMIT 1").get(lead.id);
    const subject = last ? last.subject.startsWith("Re: ") ? last.subject : `Re: ${last.subject}` : "Corrected supplier comparison";
    const agreement = requireCurrentAgreement(db, order);
    const body = correctionBody(audit, input.artifact, revision, request.correctionDeadline, agreement);
    const previousRevision = db.prepare<[string], { revision: string }>(
      "SELECT revision FROM sales_correction_history WHERE orderId=? ORDER BY createdAt DESC,rowid DESC LIMIT 1").get(order.orderId);
    if (body.length > maxOutgoingText) {
      db.prepare(`INSERT INTO sales_corrections (orderId,inputFingerprint,artifact,evidence,createdAt,sourceDigest,revision,beforePrices,afterPrices)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(orderId,inputFingerprint) DO UPDATE SET
        messageId=NULL,revision=excluded.revision,artifact=excluded.artifact,beforePrices=excluded.beforePrices,afterPrices=excluded.afterPrices`)
        .run(order.orderId, input.inputFingerprint, input.artifact, input.evidence, Date.now(), input.sourceDigest, revision, input.before, input.after);
      if (previous) db.prepare("DELETE FROM sales_messages WHERE id=?").run(previous.id);
      return { state: "manual", revision };
    }
    if (previous) {
      const matches = db.prepare(`SELECT 1 FROM sales_correction_sources
        WHERE messageId=? AND revision=? AND beforePrices=? AND afterPrices=?`).get(previous.id, revision, input.before, input.after);
      if (matches && existing?.artifact === input.artifact && previous.body === body &&
          previous.reportDigest === reportDigest(order.orderId, lead.email, previous.subject, body)) return previous;
      db.prepare("UPDATE sales_corrections SET artifact=? WHERE messageId=?").run(input.artifact, previous.id);
    }
    const message = saveReportMail(db, order, { kind: "correction", id, recipient: lead.email, subject, body }, previous);
    if (!existing) db.prepare("INSERT INTO sales_corrections (messageId,orderId,inputFingerprint,artifact,evidence,createdAt,sourceDigest) VALUES (?,?,?,?,?,?,?)")
      .run(id, order.orderId, input.inputFingerprint, input.artifact, input.evidence, Date.now(), input.sourceDigest);
    if (!message) throw new Error("Review the saved correction.");
    db.prepare(`INSERT OR REPLACE INTO sales_correction_sources (messageId,revision,beforePrices,afterPrices) VALUES (?,?,?,?)`)
      .run(message.id, revision, input.before, input.after);
    db.prepare(`INSERT OR IGNORE INTO sales_correction_history
      (revision,orderId,predecessorRevision,agreementText,deadline,agreementEvidence,inputFingerprint,sourceDigest,artifact,evidence,beforePrices,afterPrices,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(revision, order.orderId, previousRevision?.revision ?? null, agreement,
      request.correctionDeadline, request.agreementEvidence, input.inputFingerprint, input.sourceDigest,
      input.artifact, input.evidence, input.before, input.after, Date.now());
    return { ...message, correctionVersion: revision, correctionDeadline: request.correctionDeadline, agreementEvidence: request.agreementEvidence };
  }).immediate());
}

export function salesOutcomes() {
  return withSales(db => db.prepare<[], SalesOutcome>("SELECT * FROM sales_customer_outcomes ORDER BY recordedAt, rowid").all());
}

export function salesCustomerReview() {
  return withSales(db => {
    const demand = demandStore(db);
    return db.prepare<[number], SalesOutcome & { leadId: string; followUpAllowed: number }>(`
    SELECT o.*, s.leadId, CASE WHEN l.stage <> 'declined' AND l.email IS NOT NULL AND
      o.followUpRequestedAt+30*86400000>? AND o.followUpRecipient=l.email AND o.followUpSender=l.consentSender AND
      NOT EXISTS(SELECT 1 FROM sales_suppressed p WHERE p.email=l.email) AND
      NOT EXISTS(SELECT 1 FROM sales_order_cancellations c WHERE c.orderId=s.orderId) THEN 1 ELSE 0 END AS followUpAllowed
    FROM sales_customer_outcomes o JOIN sales_orders s ON s.orderId=o.orderId
    JOIN sales_leads l ON l.id=s.leadId ORDER BY o.recordedAt, o.rowid`).all(Date.now())
      .map(row => ({ ...row, followUpAllowed: demand.organizationSuppressed(row.leadId) ? 0 : row.followUpAllowed }));
  });
}

export function recordSalesOutcome(orderId: string, input: Record<string, unknown>) {
  if (input.approved !== true) throw new Error("Confirm the actual customer outcome.");
  const kind = input.kind;
  if (kind !== "feedback" && kind !== "correction" && kind !== "resolved") throw new Error("Choose the outcome.");
  const evidence = salesText(input.evidence, "buyer outcome evidence", 1200);
  const satisfaction = input.satisfaction || null;
  if (satisfaction !== null && satisfaction !== "satisfied" && satisfaction !== "neutral" && satisfaction !== "dissatisfied") {
    throw new Error("Choose the buyer's reported satisfaction.");
  }
  const reportedSavingsCents = input.reportedSavingsAud == null || input.reportedSavingsAud === ""
    ? null : audCents(input.reportedSavingsAud, 0);
  const minutes = Number(input.minutes);
  if (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > 1440) throw new Error("Enter actual support minutes.");
  const nextUpdateOn = input.nextUpdateOn ? salesText(input.nextUpdateOn, "next update date", 10) : null;
  if (nextUpdateOn && (!/^\d{4}-\d{2}-\d{2}$/.test(nextUpdateOn) ||
      !Number.isFinite(Date.parse(nextUpdateOn)) || new Date(nextUpdateOn).toISOString().slice(0, 10) !== nextUpdateOn)) {
    throw new Error("Enter a valid next supplier update date.");
  }
  const followUpPermission = input.followUpPermission ? salesText(input.followUpPermission, "specific follow-up permission", 600) : null;
  if (followUpPermission && !nextUpdateOn) throw new Error("Record when the buyer requested the next follow-up.");
  const correctionDeadline = kind === "correction" ? salesText(input.correctionDeadline, "agreed correction deadline", 10) : null;
  if (correctionDeadline && (!/^\d{4}-\d{2}-\d{2}$/.test(correctionDeadline) ||
      !Number.isFinite(Date.parse(correctionDeadline)) || new Date(correctionDeadline).toISOString().slice(0, 10) !== correctionDeadline ||
      Date.parse(`${correctionDeadline}T00:00:00Z`) < Date.parse(new Date().toISOString().slice(0, 10)))) {
    throw new Error("Enter a valid agreed correction deadline.");
  }
  const acceptingCorrection = kind === "resolved" && input.correctionRevision !== undefined && input.correctionRevision !== "";
  const agreementEvidence = kind === "correction" || acceptingCorrection
    ? salesText(input.agreementEvidence, "buyer agreement evidence", 1200) : null;
  const correctionRevision = acceptingCorrection ? salesText(input.correctionRevision, "accepted correction version", 32) : null;
  return withSales(db => db.transaction(() => {
    const order = db.prepare<[string], SalesAcceptance>("SELECT * FROM sales_orders WHERE orderId=? AND issuedAt IS NOT NULL").get(orderId);
    if (!order) throw new Error("Choose an issued sales order.");
    const lead = requireLead(db, order.leadId);
    if (followUpPermission && (lead.stage === "declined" || !lead.email ||
        demandStore(db).organizationSuppressed(lead.id))) throw new Error("The buyer is no longer approved for follow-up.");
    const id = salesText(input.requestId, "outcome record ID", 100);
    if (correctionRevision) {
      const current = db.prepare<[string, string], { revision: string; agreementText: string }>(`SELECT h.revision,h.agreementText
        FROM sales_correction_history h
        WHERE h.orderId=? AND h.revision=(
          SELECT revision FROM sales_correction_history WHERE orderId=? ORDER BY createdAt DESC,rowid DESC LIMIT 1
        ) AND EXISTS (
          SELECT 1 FROM sales_correction_sources s JOIN sales_messages m ON m.id=s.messageId
          WHERE s.revision=h.revision AND m.orderId=h.orderId AND m.kind='correction' AND m.state='sent'
        )`).get(orderId, orderId);
      if (!current || current.revision !== correctionRevision || current.agreementText !== requireCurrentAgreement(db, order)) {
        throw new Error("Accept only the latest correction version after its delivery is recorded.");
      }
    }
    const timing = followUpPermission ? permissionTiming(input.followUpRequestedAt) : null;
    if (timing && (!lead.consentSender || timing.requestedAt < order.acceptedAt || !nextUpdateOn || Date.parse(nextUpdateOn) >= timing.expiresAt)) {
      throw new Error("Confirm the buyer's request for this follow-up date and mailbox.");
    }
    const entry = { id, orderId, kind, evidence, minutes, nextUpdateOn, followUpPermission, recordedAt: Date.now(),
      correctionRevision, correctionDeadline, agreementEvidence, satisfaction, reportedSavingsCents,
      followUpRequestedAt: timing?.requestedAt ?? null, followUpSender: timing ? lead.consentSender : null,
      followUpRecipient: timing ? lead.email : null };
    db.prepare(`INSERT OR IGNORE INTO sales_customer_outcomes
      (id,orderId,kind,evidence,minutes,nextUpdateOn,followUpPermission,recordedAt,followUpRequestedAt,followUpSender,followUpRecipient,
        correctionRevision,correctionDeadline,agreementEvidence,satisfaction,reportedSavingsCents)
      VALUES (@id,@orderId,@kind,@evidence,@minutes,@nextUpdateOn,@followUpPermission,@recordedAt,@followUpRequestedAt,@followUpSender,@followUpRecipient,
        @correctionRevision,@correctionDeadline,@agreementEvidence,@satisfaction,@reportedSavingsCents)`).run(entry);
    const saved = db.prepare<[string], SalesOutcome>("SELECT * FROM sales_customer_outcomes WHERE id=?").get(id);
    if (!saved || saved.orderId !== orderId || saved.kind !== kind || saved.evidence !== evidence || saved.minutes !== minutes ||
        saved.followUpRequestedAt !== entry.followUpRequestedAt || saved.nextUpdateOn !== nextUpdateOn || saved.followUpPermission !== followUpPermission ||
        saved.correctionRevision !== correctionRevision || saved.correctionDeadline !== correctionDeadline ||
        saved.agreementEvidence !== agreementEvidence || saved.satisfaction !== satisfaction ||
        saved.reportedSavingsCents !== reportedSavingsCents) throw new Error("This outcome already has different evidence.");
    return saved;
  }).immediate());
}

/** Return only the correction versions whose exact report was sent to this buyer. */
export function deliveredCorrections(key: OrderKey, recipient: string, contract: SupplierContract | undefined, currency: CatalogCurrency) {
  return readSales(db => {
    const rows = db.prepare<{ lead: string; order: string; recipient: string }, {
      revision: string; agreementText: string; deadline: string; inputFingerprint: string;
      artifact: string; beforePrices: string; afterPrices: string; body: string; subject: string; reportDigest: string;
    }>(`SELECT h.revision,h.agreementText,h.deadline,h.inputFingerprint,h.artifact,
      s.beforePrices,s.afterPrices,m.body,m.subject,m.reportDigest
      FROM sales_correction_history h
      JOIN sales_correction_sources s ON s.revision=h.revision
      JOIN sales_messages m ON m.id=s.messageId AND m.orderId=h.orderId
      JOIN sales_orders o ON o.orderId=h.orderId AND o.leadId=m.leadId
      JOIN sales_leads l ON l.id=o.leadId
      WHERE o.leadId=@lead AND h.orderId=@order AND lower(l.email)=lower(@recipient)
        AND m.kind='correction' AND m.state='sent' AND m.sentAt IS NOT NULL
        AND h.sourceDigest IS NOT NULL AND h.agreementText IS NOT NULL AND h.deadline IS NOT NULL
        AND s.beforePrices=h.beforePrices AND s.afterPrices=h.afterPrices
      ORDER BY h.createdAt,h.rowid`)
      .all({ lead: key.leadId, order: key.orderId, recipient });
    return rows.flatMap(row => {
      try {
        const { audit } = supplierReport({ orderId: key.orderId, currency, contract,
          before: row.beforePrices, after: row.afterPrices, fingerprint: row.inputFingerprint, artifact: row.artifact });
        if (row.body !== correctionBody(audit, row.artifact, row.revision, row.deadline, row.agreementText) ||
            row.reportDigest !== reportDigest(key.orderId, recipient, row.subject, row.body)) return [];
        return [{ revision: row.revision, kind: "correction" as const, formats: {
          csv: audit.csv, printable: `Corrected comparison\n${audit.printable}`, json: row.artifact,
        } }];
      } catch { return []; }
    });
  }) ?? [];
}
