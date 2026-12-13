import { orderOperations } from "./order-operations.js";
import { readSales, type Message, type Reply, type SalesAcceptance } from "./sales-store.js";

type Actor =
  | { kind: "customer"; leadId: string; email: string }
  | { kind: "agent"; agentId: string };
type OrderKey = Pick<SalesAcceptance, "leadId" | "orderId">;

const chief = "chief-of-staff";

function unavailable(): never {
  throw new Error("Record unavailable");
}

export function customerRecords(actor: Actor) {
  const customer = actor.kind === "customer" ? { leadId: actor.leadId, email: actor.email } : null;
  const manager = actor.kind === "agent" && actor.agentId === chief;
  async function order(key: OrderKey) {
    const { leadId, orderId } = key;
    if (!manager && customer?.leadId !== leadId) unavailable();
    const accepted = readSales(db => db.prepare<[string, string], SalesAcceptance & Pick<Reply, "from" | "text" | "receivedAt">>(`
      SELECT o.*, r."from", r.text, r.receivedAt FROM sales_orders o
      JOIN sales_leads l ON l.id=o.leadId
      JOIN sales_replies r ON r.leadId=l.id AND r.id=o.replyId AND lower(r."from")=l.email
      WHERE o.leadId=? AND o.orderId=? AND o.issuedAt IS NOT NULL
    `).get(leadId, orderId));
    if (!accepted || (!manager && accepted.from.toLowerCase() !== customer?.email)) unavailable();
    const report = await orderOperations(chief).show(orderId);
    if (!report.catalog || !accepted.inputFingerprint || report.catalog.inputFingerprint !== accepted.inputFingerprint ||
        report.recipient !== accepted.from.toLowerCase() || report.amountCents !== accepted.amountCents ||
        report.catalog.currency !== accepted.currency) unavailable();
    const { amountCents, inputFingerprint, scope, replyId, from, text, receivedAt, acceptedAt } = accepted;
    return { leadId, orderId, invoiceId: report.invoiceId, amountCents, inputFingerprint, scope, state: report.state,
      currency: report.catalog.currency, contract: report.catalog.contract, version: accepted.version,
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
  async function exportReport(file: OrderKey & { inputFingerprint: string }) {
    const source = await order(file);
    if (source.state !== "delivered" || file.inputFingerprint !== source.inputFingerprint) unavailable();
    return await orderOperations(chief).deliveredCatalog({
      orderId: source.orderId, recipient: source.acceptance.from.toLowerCase(), inputFingerprint: source.inputFingerprint,
    }) ?? unavailable();
  }
  return { order, message, exportReport };
}
