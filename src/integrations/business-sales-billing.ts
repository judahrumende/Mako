import { createHash } from "node:crypto";
import { billingDigest, checkBillingScope } from "../state/billing-identity.js";
import { withSales } from "../sales-store.js";
import { currentBusinessExecution, inboxExecutionCharge } from "./business-mcp.js";
import { assertSalesLease, type SalesLease } from "../dispatch-lock.js";
import { nonnegative, read, save, recordReport, reports, inboxChargeReference, businessSalesStatus, type UnmatchedReservation, type Settings } from "./business-sales-state.js";
import { applyExecutionCharge, matchReservationCost } from "./business-cost-transitions.js";

export function matchBusinessCost(lease: SalesLease, input: Record<string, unknown>) {
  assertSalesLease(lease);
  const s = read();
  const { statementLine, actualMills, creditMills = 0 } = input;
  const reservation = s.unmatchedReservations.find(entry => entry.reference === input.reference);
  const report = reports().find(entry => entry.reference === input.reference);
  const bill = reservation ?? report;
  if (!bill || (report && actualMills !== report.actualMills) ||
      (!reservation && (report?.creditMills !== null || !creditMills)) || (s.pending && reservation?.reservedMills !== 0) ||
      input.approved !== true || input.currency !== "USD" ||
      typeof statementLine !== "string" || !statementLine.trim() || statementLine.length > 256 ||
      !nonnegative(actualMills) || actualMills > 1_000_000_000 || !nonnegative(creditMills) || creditMills > actualMills) {
    throw new Error("Confirm an outstanding reservation and its exact USD statement line.");
  }
  if (!bill.account) {
    const { statementTime } = input;
    const sameSecond = (entry: UnmatchedReservation) => entry.category === bill.category &&
      Math.floor(entry.started / 1000) === Math.floor(bill.started / 1000);
    if (statementTime !== new Date(bill.started).toISOString().replace(/\.\d{3}Z$/, "Z") ||
        s.unmatchedReservations.filter(sameSecond).length !== 1) {
      throw new Error("The provider statement must identify one reservation in this category at that UTC second.");
    }
  }
  const legacy = createHash("sha256").update(statementLine.trim()).digest("hex");
  const digest = bill.account ? billingDigest(bill.account, "statement", statementLine.trim()) : legacy;
  withSales(db => db.transaction(() => {
    checkBillingScope(db, "sales_billing_statements", digest, legacy);
    if (!db.prepare(`INSERT INTO sales_billing_statements (digest, reference, actualMills, creditMills, legacyDigest)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(digest) DO UPDATE SET legacyDigest=excluded.legacyDigest
      WHERE reference=excluded.reference AND actualMills=excluded.actualMills AND creditMills=excluded.creditMills`)
      .run(digest, bill.reference, actualMills, creditMills, legacy).changes) throw new Error("This statement line has already been matched.");
  }).immediate());
  if (!reservation) return businessSalesStatus();
  matchReservationCost(s, reservation, !!report, actualMills, creditMills);
  save(lease, s);
  return businessSalesStatus();
}

export function mailboxExecution(s: Settings) {
  return currentBusinessExecution(s.inboxBills.filter(bill => bill.actual === null &&
    (bill.reserved > 0 || (bill.mailboxId !== undefined && bill.mailboxId === s.mailbox?.id))));
}

export async function reconcileInboxCost(lease: SalesLease, reference?: string) {
  assertSalesLease(lease);
  const s = read();
  const outstanding = s.inboxBills.filter(entry => entry.actual === null);
  const bill = reference === undefined
    ? mailboxExecution(s) ?? currentBusinessExecution(outstanding) ?? outstanding[0]
    : outstanding.find(entry => inboxChargeReference(entry) === reference);
  if (!bill) throw new Error("No identifiable inbox charge is ready for review.");
  const actual = await inboxExecutionCharge(bill);
  applyExecutionCharge(s, bill, actual);
  recordReport({ ...bill, reference: inboxChargeReference(bill) }, actual);
  save(lease, s);
  return businessSalesStatus();
}
