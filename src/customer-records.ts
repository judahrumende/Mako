import { orderOperations } from "./order-operations.js";
import { acceptedAgreement, agreementHistory } from "./sales-agreement.js";
import { manualCorrection, markSalesInvoiced, recordSalesOutcome } from "./sales-orders.js";
import { demandStore } from "./sales-demand.js";
import { withdrawPermission } from "./sales-permission.js";
import {
  digest, readSales, requireLead, salesDate, salesText, withSales,
  type Lead, type Message, type OrderKey, type Reply, type SalesAcceptance,
} from "./sales-store.js";

type Actor =
  | { kind: "customer"; leadId: string; email: string }
  | { kind: "agent"; agentId: string };

const chief = "chief-of-staff";

type Opportunity = {
  opportunityId: string;
  opportunity: string; requirement: string; objection: string | null; recordedAt: number;
} & (
  | { nextAction: string; dueOn: string; lossReason: null }
  | { nextAction: null; dueOn: null; lossReason: string }
);

function disposition(input: Record<string, unknown>) {
  if (input.lossReason) {
    if (input.nextAction || input.dueOn) throw new Error("Choose a next action or a loss reason, not both.");
    return { lossReason: salesText(input.lossReason, "reason lost", 600), nextAction: null, dueOn: null };
  }
  const nextAction = salesText(input.nextAction, "next action", 600);
  const dueOn = salesDate(input.dueOn, "due date");
  return { nextAction, dueOn, lossReason: null };
}

function unavailable(): never {
  throw new Error("Record unavailable");
}

export function customerRecords(actor: Actor) {
  const customer = actor.kind === "customer" ? { leadId: actor.leadId, email: actor.email } : null;
  const isFleetChief = actor.kind === "agent" && actor.agentId === chief;
  async function order(key: OrderKey) {
    const { leadId, orderId } = key;
    if (!isFleetChief && customer?.leadId !== leadId) unavailable();
    const accepted = readSales(db => db.prepare<[string, string], SalesAcceptance & Pick<Reply, "from" | "text" | "receivedAt">>(`
      SELECT o.*, r."from", r.text, r.receivedAt FROM sales_orders o
      JOIN sales_leads l ON l.id=o.leadId
      JOIN sales_replies r ON r.leadId=l.id AND r.id=o.replyId AND lower(r."from")=l.email
      WHERE o.leadId=? AND o.orderId=? AND o.issuedAt IS NOT NULL
    `).get(leadId, orderId));
    if (!accepted || (!isFleetChief && accepted.from.toLowerCase() !== customer?.email)) unavailable();
    const report = await orderOperations(chief).show(orderId);
    if (!report.catalog || !report.catalog.inputFingerprint ||
        report.recipient !== accepted.from.toLowerCase() || report.amountCents !== accepted.amountCents ||
        report.catalog.currency !== accepted.currency) unavailable();
    const { inputFingerprint } = report.catalog;
    if (accepted.inputFingerprint === null && isFleetChief) markSalesInvoiced(accepted, report);
    else if (accepted.inputFingerprint !== inputFingerprint) unavailable();
    const { amountCents, scope, replyId, from, text, receivedAt, acceptedAt } = accepted;
    return { leadId, orderId, invoiceId: report.invoiceId, amountCents, inputFingerprint, scope, state: report.state,
      deliveryEvidence: await orderOperations(chief).deliveryEvidence(orderId, from.toLowerCase()),
      currency: report.catalog.currency, contract: report.catalog.contract, version: accepted.version,
      agreement: acceptedAgreement(accepted), renewals: readSales(db => agreementHistory(db, accepted).renewals),
      acceptance: { id: replyId, from, text, receivedAt, acceptedAt } };
  }
  async function message(key: OrderKey & { messageId: string }) {
    const { messageId } = key;
    const source = await order(key);
    type Sent = Pick<Message, "id" | "kind" | "subject" | "body" | "sentAt">;
    const sent = readSales(db => db.prepare<[string, string, string], Sent>(`
      SELECT id, kind, subject, body, sentAt FROM sales_messages
      WHERE leadId=? AND orderId=? AND id=? AND state='sent' AND sentAt IS NOT NULL
        AND kind IN ('invoice','delivery','correction')
    `).get(source.leadId, source.orderId, messageId));
    if (!sent || (sent.kind !== "invoice" && source.state !== "delivered")) unavailable();
    return sent;
  }
  async function exportReport(file: OrderKey & { inputFingerprint: string; revision?: string }, format: "json" | "csv" | "printable" = "json") {
    const source = await order(file);
    if (source.state !== "delivered" || file.inputFingerprint !== source.inputFingerprint) unavailable();
    const original = await orderOperations(chief).deliveredCatalog({
      orderId: source.orderId, recipient: source.acceptance.from.toLowerCase(), inputFingerprint: source.inputFingerprint,
      format: file.revision === undefined ? format : "json",
    }) ?? unavailable();
    if (file.revision === undefined) return original;
    if (!isFleetChief) unavailable();
    return manualCorrection({ ...file, revision: file.revision, recipient: source.acceptance.from.toLowerCase(),
      contract: source.contract })?.[format] ?? unavailable();
  }
  async function recordOutcome(key: OrderKey, input: Record<string, unknown>) {
    if (!isFleetChief) unavailable();
    const source = await order(key);
    if (source.state !== "delivered") throw new Error("Record an outcome after the paid report is delivered.");
    return recordSalesOutcome(source.orderId, input);
  }
  function recordOpportunity(leadId: string, input: Record<string, unknown>) {
    if (!isFleetChief) unavailable();
    if (input.approved !== true) throw new Error("Confirm the opportunity details.");
    const id = digest(JSON.stringify([leadId, salesText(input.requestId, "opportunity update ID", 100)]));
    const opportunityId = input.opportunityId ? salesText(input.opportunityId, "opportunity ID", 32) : id;
    const update = {
      leadId, opportunityId, opportunity: salesText(input.opportunity, "opportunity", 160),
      requirement: salesText(input.requirement, "buyer requirement", 1200),
      objection: input.objection ? salesText(input.objection, "objection", 600) : null,
      ...disposition(input),
    };
    return withSales(db => db.transaction(() => {
      if (requireLead(db, leadId).stage === "declined") throw new Error("This contact is closed.");
      if (input.opportunityId && !db.prepare("SELECT 1 FROM sales_opportunities WHERE id=? AND leadId=? AND opportunityId=id")
        .get(opportunityId, leadId)) unavailable();
      const inserted = db.prepare(`INSERT INTO sales_opportunities
        (id, leadId, opportunityId, opportunity, requirement, objection, nextAction, dueOn, lossReason, recordedAt)
        VALUES (@id, @leadId, @opportunityId, @opportunity, @requirement, @objection, @nextAction, @dueOn, @lossReason, @recordedAt)
        ON CONFLICT(id) DO NOTHING`).run({ id, ...update, recordedAt: Date.now() });
      if (!inserted.changes) {
        const saved = db.prepare<[string], Record<string, unknown>>("SELECT * FROM sales_opportunities WHERE id=?").get(id);
        if (!saved || Object.entries(update).some(([key, value]) => saved[key] !== value)) {
          throw new Error("This update already has different opportunity details.");
        }
      }
      return { id, opportunityId };
    }).immediate());
  }
  function history(leadId: string) {
    if (!isFleetChief) unavailable();
    return withSales(db => db.transaction(() => {
      const demand = demandStore(db);
      const organizationId = demand.organization(requireLead(db, leadId).id);
      const { organization } = requireLead(db, organizationId);
      type Contact = Pick<Lead, "id" | "organization" | "email" | "stage" | "evidence" | "discoveredAt">;
      const contacts = db.prepare<[string], Contact>(`
        SELECT l.id, l.organization, COALESCE(l.email, (SELECT "from" FROM sales_inbound
          WHERE leadId=l.id ORDER BY receivedAt DESC, rowid DESC LIMIT 1)) AS email, l.stage, l.evidence, l.discoveredAt
        FROM sales_leads l LEFT JOIN demand_organizations a ON a.leadId=l.id
        WHERE COALESCE(a.organizationId,l.id)=? ORDER BY l.discoveredAt,l.rowid
      `).all(organizationId);
      const opportunities = db.prepare<[string], Opportunity>(`
        SELECT opportunityId, opportunity, requirement, objection, nextAction, dueOn, lossReason, recordedAt
        FROM sales_opportunities WHERE leadId=? ORDER BY recordedAt DESC, rowid DESC`);
      type Quote = Pick<Message, "id" | "kind" | "state" | "subject" | "createdAt" | "sentAt" | "quoteExpiresAt">;
      const quotes = db.prepare<[string], Quote>(`
        SELECT id, kind, state, subject, createdAt, sentAt, quoteExpiresAt
        FROM sales_messages WHERE leadId=? AND kind IN ('quote','repeat') ORDER BY createdAt, rowid`);
      type Commitment = Pick<SalesAcceptance, "orderId" | "offer" | "period" | "scope" | "amountCents" | "acceptedAt" | "issuedAt">;
      const orders = db.prepare<[string], Commitment>(`
        SELECT orderId, offer, period, scope, amountCents, acceptedAt, issuedAt
        FROM sales_orders WHERE leadId=? ORDER BY acceptedAt, rowid`);
      type Evidence = { kind: string; evidence: string; deadline: string | null; recordedAt: number };
      const observations = db.prepare<[string], Evidence>(`
        SELECT o.kind, o.evidence, json_extract(o.details,'$.deadline') AS deadline, o.recordedAt
        FROM demand_observations o JOIN sales_leads l ON l.id=?
        WHERE o.leadId=l.id OR (o.leadId IS NULL AND o.sourceUrl=l.sourceUrl AND o.kind='buyer-request')
        ORDER BY o.recordedAt DESC, o.rowid DESC`);
      return { organizationId, organization, contacts: contacts.map(contact => ({
        ...contact, opportunities: opportunities.all(contact.id), quotes: quotes.all(contact.id), orders: orders.all(contact.id),
        observations: observations.all(contact.id),
      })) };
    })());
  }
  return { order, message, exportReport, recordOutcome, history, recordOpportunity,
    withdrawPermission: () => withdrawPermission(customer ?? unavailable()) };
}
