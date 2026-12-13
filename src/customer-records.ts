import { orderOperations } from "./order-operations.js";
import { acceptedAgreement } from "./sales-agreement.js";
import { markSalesInvoiced, recordSalesOutcome } from "./sales-orders.js";
import { readSales, type Message, type OrderKey, type Reply, type SalesAcceptance } from "./sales-store.js";

type Actor =
  | { kind: "customer"; leadId: string; email: string }
  | { kind: "agent"; agentId: string };

const chief = "chief-of-staff";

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
      currency: report.catalog.currency, contract: report.catalog.contract, version: accepted.version,
      agreement: acceptedAgreement(accepted), acceptance: { id: replyId, from, text, receivedAt, acceptedAt } };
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
  async function exportReport(file: OrderKey & { inputFingerprint: string }) {
    const source = await order(file);
    if (source.state !== "delivered" || file.inputFingerprint !== source.inputFingerprint) unavailable();
    return await orderOperations(chief).deliveredCatalog({
      orderId: source.orderId, recipient: source.acceptance.from.toLowerCase(), inputFingerprint: source.inputFingerprint,
    }) ?? unavailable();
  }
  async function recordOutcome(key: OrderKey, input: Record<string, unknown>) {
    if (!isFleetChief) unavailable();
    const source = await order(key);
    if (source.state !== "delivered") throw new Error("Record an outcome after the paid report is delivered.");
    return recordSalesOutcome(source.orderId, input);
  }
  return { order, message, exportReport, recordOutcome };
}
