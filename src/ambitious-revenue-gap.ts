import { fleetDirectory } from "./fleet-paths.js";
import { executionCapacity } from "./dispatch-lock.js";
import { readFinanceDatabase } from "./manual-finance.js";
import { financeReadSchema } from "./finance-read-schema.js";
import { growthAccountingReads } from "./growth-accounting.js";
import { activePayments } from "./payment-evidence.js";
import { chiefLaunchTime, launchDeadline, payoutLaunchTime } from "./launch-deadline.js";
import { readSales } from "./sales-store.js";

const targetCents = 1_000_000_000;
const examplePriceCents = 29_900;
const day = 86_400_000;

// Only sent, permissioned, unexpired AUD offers enter the pipeline. Keep one
// current offer per organisation and exclude offers already converted to orders.
function verifiedPipeline(now: number) {
  return readSales(db => {
    const tables = new Set(db.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type='table'").pluck().all());
    if (!["demand_quotes", "sales_response_permissions", "sales_orders", "sales_messages"].every(t => tables.has(t))) {
      throw new Error("Pipeline evidence unavailable.");
    }
    const offers = db.prepare<[number, number, number], { organizationId: string; amountCents: number }>(`
      SELECT q.organizationId,q.amountCents FROM demand_quotes q
      JOIN sales_messages m ON m.id=q.messageId
      JOIN sales_response_permissions p ON p.messageId=m.id
      WHERE m.kind='quote' AND m.state='sent' AND m.quoteCurrency='AUD' AND p.purpose='quote'
        AND p.sender=m.account
        AND m.sentAt<=? AND p.requestedAt<=m.sentAt AND p.expiresAt>m.sentAt
        AND (q.expiresAt IS NULL OR q.expiresAt>?)
        AND NOT EXISTS (SELECT 1 FROM sales_orders o WHERE o.quoteId=m.id)
        AND q.amountCents>?
      ORDER BY m.sentAt DESC,m.id DESC
    `).all(now, now, 0);
    const unique = [...new Map(offers.slice().reverse().map(row => [row.organizationId, row])).values()];
    return { offers: unique.length, quotedCents: unique.reduce((sum, row) => sum + row.amountCents, 0) };
  });
}

export function ambitiousRevenueGap(now = Date.now()) {
  const host = executionCapacity(fleetDirectory());
  let startedAt: number | null = null;
  let verifiedCents: number | null = null;
  let acceptedOrders: number | null = null;
  let receiptDays = 0;
  let pipeline: ReturnType<typeof verifiedPipeline> | null = null;
  let complete = true;
  try {
    startedAt = chiefLaunchTime(now);
    const evidence = readFinanceDatabase(db => {
      const schema = financeReadSchema(db);
      if (!schema.paymentEvidenceAvailable) throw new Error("Payment evidence unavailable.");
      const capitalExists = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='capital_changes'").get() &&
        !!db.prepare("SELECT 1 FROM capital_changes LIMIT 1").get();
      const start = startedAt !== null || capitalExists ? payoutLaunchTime(db, now) : null;
      if (start === null) return null;
      const deadline = launchDeadline(start, 1);
      const payments = new Map(activePayments(db, now, {}, schema.sql).map(p => [p.reference, p]));
      const taxed = new Set(db.prepare<[], string>(schema.sql("SELECT reference FROM growth_sale_tax")).pluck().all());
      const accepted = growthAccountingReads(db, schema.sql, true).accepted(now).filter(sale => {
        const payment = payments.get(sale.reference);
        if (!taxed.has(sale.reference) || typeof sale.gstCents !== "number" || !Number.isSafeInteger(sale.gstCents)) {
          throw new Error("Revenue tax treatment is unverified.");
        }
        return payment && payment.receivedAt >= start && payment.receivedAt <= Math.min(now, deadline) &&
          sale.acceptedAt >= start && sale.acceptedAt <= Math.min(now, deadline);
      });
      return { start, accepted, payments };
    });
    if (evidence) {
      startedAt = evidence.start;
      verifiedCents = evidence.accepted.reduce((sum, sale) => sum + sale.amountCents - (sale.gstCents ?? 0), 0);
      acceptedOrders = evidence.accepted.length;
      receiptDays = new Set(evidence.accepted.map(sale =>
        Math.floor(evidence.payments.get(sale.reference)!.receivedAt / day))).size;
    } else if (evidence === undefined && startedAt !== null) {
      verifiedCents = 0;
      acceptedOrders = 0;
    }
  } catch {
    complete = false;
  }
  try { pipeline = verifiedPipeline(now) ?? { offers: 0, quotedCents: 0 }; }
  catch { complete = false; }
  const deadline = startedAt === null ? null : launchDeadline(startedAt, 1);
  const remainingCents = verifiedCents === null ? null : Math.max(0, targetCents - verifiedCents);
  const remainingDays = deadline === null ? null : Math.max(0, (deadline - now) / day);
  const elapsedDays = startedAt === null ? 0 : Math.max(0, (Math.min(now, deadline!) - startedAt) / day);
  const measurable = complete && elapsedDays >= 3 && receiptDays >= 2 && acceptedOrders !== null && acceptedOrders > 0;
  // A simple observed-rate scenario, capped at the target deadline. Quotes
  // never count as receipts or as conversions.
  const forecastCents = measurable && verifiedCents !== null && remainingDays !== null && remainingDays > 0
    ? Math.floor(verifiedCents + verifiedCents / elapsedDays * remainingDays) : null;
  const status = !complete ? "unverified" : remainingCents === null ? "waiting"
    : remainingCents === 0 ? "met" : remainingDays === 0 ? "missed"
      : forecastCents === null ? "infeasible" : forecastCents < targetCents ? "infeasible" : "on-pace";
  const requiredCentsPerDay = remainingDays && remainingCents !== null ? Math.ceil(remainingCents / remainingDays) : null;
  const observedOrdersPerDay = measurable && acceptedOrders !== null ? acceptedOrders / elapsedDays : null;
  const requiredOrdersPerDayAt299 = requiredCentsPerDay === null ? null : requiredCentsPerDay / examplePriceCents;
  const scenarios = remainingCents === null ? [] : [29_900, 2_000_000, 4_910_000].map(priceCents => {
    const orders = Math.ceil(remainingCents / priceCents);
    return { priceCents, orders, opportunitiesAtAssumedTwoPercent: orders * 50 };
  });
  return { targetCents, startedAt, deadline, verifiedCents, remainingCents, remainingDays, requiredCentsPerDay,
    requiredOrdersAt299: remainingCents === null ? null : Math.ceil(remainingCents / examplePriceCents),
    acceptedOrders, pipeline, hostSlots: host.limit, hostReason: host.reason, forecastCents, status,
    observedOrdersPerDay, requiredOrdersPerDayAt299, scenarios,
    feasibility: status === "infeasible"
      ? forecastCents === null ? "No reliable conversion history establishes a feasible pace."
        : "The observed revenue pace falls short of the remaining target."
      : status === "missed" ? "The month-one deadline passed with a shortfall."
        : status === "unverified" ? "Evidence could not be verified."
          : status === "waiting" ? "The operating launch has not been recorded."
            : "The verified result meets the target or observed pace supports it.",
    protectedCashReleasedCents: 0,
    recommendation: status === "met" ? "Review verified costs and protected payouts before any allocation."
      : "Run one bounded permissioned buyer test within existing limits; review paid conversions and delivery time before expanding.",
    uncertainty: "Verified revenue excludes GST and requires paid, accepted work. Host slots do not establish delivery throughput. Quotes may expire or fail to convert. Forecasts require three days and payments on two distinct days; costs and protected payouts remain separately governed." };
}
