import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import type Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import type { RecordRow } from "./service-orders.js";

// A temporary stop must leave the original paid order available for resumption.
export function deliveryBlocked() {
  const fleet = fleetDirectory();
  const root = /\/businesses\/[a-f0-9]{64}$/.test(fleet) ? resolve(fleet, "../..") : fleet;
  return [fleet, root].some(dir =>
    [join(dir, "automation.paused"), join(dir, "emergency-lock.json"), dir + ".migration-freeze.json"]
      .some(file => lstatSync(file, { throwIfNoEntry: false })));
}

// Verify the historical acceptance against its original quote window. Neither
// today's acquisition deadline nor a later quote can replace that agreement.
export function assertDeliverySource(db: Database.Database, row: RecordRow, acceptance: string) {
  const source = db.prepare<[string, string, string, number, string, number, number],
    { body: string; text: string; sender: string }>(`
    SELECT m.body,r.text,r."from" sender FROM service_quotes q
    JOIN sales_messages m ON m.id=q.messageId AND m.kind='quote' AND m.state='sent'
    JOIN sales_replies r ON r.leadId=m.leadId
    JOIN demand_parallel_leads a ON a.leadId=m.leadId AND a.experimentId=q.experimentId
    JOIN demand_experiments t ON t.id=a.experimentId AND t.serviceId=q.serviceId
    WHERE q.messageId=? AND r.id=? AND m.leadId=? AND q.experimentId=? AND q.serviceId=?
      AND q.priceCents=? AND r.receivedAt BETWEEN m.sentAt AND q.expiresAt AND r.receivedAt<=?
  `).get(row.messageId,row.replyId,row.leadId,row.experimentId,row.serviceId,row.priceCents,row.issuedAt);
  if (!source || !source.body.includes(row.scope) || !source.body.split(/\r?\n/).includes(acceptance) ||
      source.text.split(/\r?\n/, 1)[0].trim() !== acceptance ||
      !row.invoice.split("\n").some(line => line.toLowerCase() === "to " + source.sender.toLowerCase())) {
    throw Error("Original delivery evidence requires review.");
  }
}
