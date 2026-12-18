import { demandReads } from "./sales-demand.js";
import { orderCancellation } from "./sales-agreement.js";
import { readFinanceDatabase, readFinancePayments } from "./manual-finance.js";
import { growthAccountingReads } from "./growth-accounting.js";
import { financeReadSchema } from "./finance-read-schema.js";
import type Database from "better-sqlite3";
import { readSales, requireLead, salesText, withSales, type SalesAcceptance } from "./sales-store.js";
import type { ReportOrder } from "./orders.js";
import { exactPayment } from "./payment-evidence.js";

export function organizationOrders(db: Database.Database, leadId: string) {
  const demand = demandReads(db);
  const organization = demand.organization(leadId);
  return db.prepare<[string], SalesAcceptance>(`SELECT o.* FROM sales_orders o
    LEFT JOIN demand_organizations a ON a.leadId=o.leadId
    WHERE COALESCE(a.organizationId,o.leadId)=? ORDER BY o.acceptedAt,o.rowid`).all(organization);
}

export function cancelSalesOrder(leadId: string, orderId: string, input: Record<string, unknown>) {
  if (input.approved !== true) throw new Error("Confirm the buyer's cancellation.");
  const requestId = salesText(input.requestId, "cancellation ID", 100);
  const evidence = salesText(input.evidence, "buyer cancellation evidence", 1200);
  return withSales(db => db.transaction(() => {
    requireLead(db, leadId);
    if (!db.prepare("SELECT 1 FROM sales_orders WHERE leadId=? AND orderId=? AND issuedAt IS NOT NULL").get(leadId, orderId)) {
      throw new Error("Choose an issued order for this buyer.");
    }
    const saved = orderCancellation(db, orderId);
    if (saved) {
      if (saved.requestId !== requestId || saved.evidence !== evidence) throw new Error("This cancellation already has different evidence.");
      return saved;
    }
    const cancelledAt = Date.now();
    db.prepare("INSERT INTO sales_order_cancellations (orderId,requestId,evidence,cancelledAt) VALUES (?,?,?,?)")
      .run(orderId, requestId, evidence, cancelledAt);
    return { requestId, evidence, cancelledAt };
  }).immediate());
}

/** Observations only. A due reminder never grants permission to send. */
export function repeatBusinessSummary(reports: ReportOrder[], now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  const paymentFacts = readFinancePayments(finance => ({
    payments: finance.orderPayments("chief-of-staff", now),
    reversals: finance.orderReversals("chief-of-staff", now),
    refunds: finance.cardRefundEntries("chief-of-staff", now),
  }));
  const accepted = readFinanceDatabase(db => {
    const schema = financeReadSchema(db);
    return growthAccountingReads(db, schema.sql, schema.paymentEvidenceAvailable).accepted(now);
  }) ?? [];
  const acceptedByReference = new Map(accepted.map(row => [row.reference, row]));
  return readSales(db => {
    const demand = demandReads(db);
    const orders = db.prepare<[], SalesAcceptance>("SELECT * FROM sales_orders WHERE issuedAt IS NOT NULL ORDER BY acceptedAt,rowid").all();
    const outcomes = db.prepare<[], { orderId: string; kind: string; evidence: string; satisfaction: string | null;
      reportedSavingsCents: number | null; nextUpdateOn: string | null;
      followUpPermission: string | null; followUpRequestedAt: number | null; followUpSender: string | null; followUpRecipient: string | null }>(
      "SELECT * FROM sales_customer_outcomes ORDER BY recordedAt,rowid").all();
    const latestOutcome = new Map(outcomes.map(row => [row.orderId, row]));
    const feedback = new Map(outcomes.filter(row => row.satisfaction !== null && row.satisfaction !== undefined ||
      row.reportedSavingsCents !== null && row.reportedSavingsCents !== undefined).map(row => [row.orderId, row]));
    const reportById = new Map(reports.map(row => [row.id, row]));
    const first = new Set<string>();
    const repeat = new Set<string>();
    const due = new Set<string>();
    const renewed = new Set<string>();
    const lapsed = new Set<string>();
    const cancelled = new Set<string>();
    const refunded = new Set<string>();
    const seen = new Set<string>();
    const latestOrder = new Map(orders.map(order => [demand.organization(order.leadId), order.orderId]));
    const currentMonitoring = new Set(orders.filter(order => order.period && order.period >= today.slice(0, 7) &&
      !orderCancellation(db, order.orderId)).map(order => demand.organization(order.leadId)));
    let contractedRecurringCents = 0;
    let collectedCents = 0;
    const rows = orders.flatMap(order => {
      const report = reportById.get(order.orderId);
      if (!report) return [];
      const organization = demand.organization(order.leadId);
      const lead = requireLead(db, order.leadId);
      const cancellation = orderCancellation(db, order.orderId);
      const outcome = latestOutcome.get(order.orderId);
      const payment = paymentFacts && exactPayment(paymentFacts.payments, { agent: "chief-of-staff",
        reference: report.invoiceId, amountCents: order.amountCents });
      const refund = paymentFacts?.reversals.has(report.invoiceId) ||
        paymentFacts?.refunds.some(entry => entry.reference === report.invoiceId && entry.verified && entry.signedCents < 0);
      const acceptance = acceptedByReference.get(report.invoiceId);
      const delivered = report.state === "delivered";
      if (payment) collectedCents += payment.amountCents;
      if (cancellation) cancelled.add(organization);
      if (refund) refunded.add(organization);
      if (acceptance && delivered) {
        if (seen.has(organization)) repeat.add(organization);
        else { seen.add(organization); first.add(organization); }
      }
      if (order.offer === "monitoring" && order.period >= today.slice(0, 7) && !cancellation && !refund) {
        contractedRecurringCents += order.amountCents;
      }
      if (order.offer === "monitoring" && order.period < today.slice(0, 7) && !cancellation && !refund &&
          !currentMonitoring.has(organization)) lapsed.add(organization);
      if (order.offer === "monitoring" && acceptance && delivered) renewed.add(organization);
      const reminderEligible = Boolean(latestOrder.get(organization) === order.orderId && !cancellation && !refund && payment && delivered && acceptance &&
        outcome?.nextUpdateOn && outcome.nextUpdateOn <= today && outcome.followUpPermission &&
        outcome.followUpRequestedAt && outcome.followUpRequestedAt + 30 * 86400000 > now &&
        outcome.followUpSender === lead.consentSender && outcome.followUpRecipient === lead.email &&
        lead.stage !== "declined" && !demand.organizationSuppressed(order.leadId));
      if (reminderEligible) due.add(organization);
      return [{ orderId: order.orderId, organization, period: order.period, delivered,
        accepted: Boolean(acceptance && delivered), cancelled: Boolean(cancellation), refunded: Boolean(refund),
        reminderEligible, nextUpdateOn: outcome?.nextUpdateOn ?? null, outcome: outcome?.kind ?? null,
        satisfaction: feedback.get(order.orderId)?.satisfaction ?? null,
        reportedSavingsCents: feedback.get(order.orderId)?.reportedSavingsCents ?? null }];
    });
    return { firstBuyers: first.size, repeatBuyers: repeat.size, due: due.size, renewed: renewed.size,
      lapsed: lapsed.size, cancelled: cancelled.size, refunded: refunded.size,
      contractedRecurringCents, collectedCents: paymentFacts ? collectedCents : null, rows };
  });
}
