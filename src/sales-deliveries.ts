import { readSales } from "./sales-store.js";

export type SalesDelivery = {
  messageId: string; orderId: string; state: "sending" | "unconfirmed" | "sent";
  providerId: string | null; threadId: string | null; recipient: string | null;
};

// Report emails that may have reached the buyer. The recipient is present only
// when the message belongs to the issued order of the same customer.
export function dispatchedSalesDeliveries(orderId?: string): SalesDelivery[] {
  return readSales(db => db.prepare<[string | null, string | null], SalesDelivery>(`
    SELECT m.id AS messageId, m.orderId, m.state, m.providerId, m.threadId,
      CASE WHEN o.issuedAt IS NOT NULL THEN l.email END AS recipient
    FROM sales_messages m
    LEFT JOIN sales_orders o ON o.orderId=m.orderId AND o.leadId=m.leadId
    LEFT JOIN sales_leads l ON l.id=m.leadId
    WHERE m.kind='delivery' AND m.orderId IS NOT NULL AND m.state IN ('sending','unconfirmed','sent')
      AND (? IS NULL OR m.orderId=?) ORDER BY m.createdAt, m.rowid`).all(orderId ?? null, orderId ?? null),
  { projectLegacy: true }) ?? [];
}
