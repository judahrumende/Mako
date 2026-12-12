import type Database from "better-sqlite3";
import { growthWorkerCommitments } from "../growth-accounting.js";
import { readFinanceDatabase } from "../manual-finance.js";

function settledAmounts(agent: string | null) {
  return readFinanceDatabase(db => {
    // A card batch is deposited under the Chief. Attribute each sale and refund
    // to its order instead, without also counting the batch deposit.
    const totals = db.prepare<[{ agent: string | null }], { revenueCents: number; expensesCents: number }>(`
      SELECT COALESCE(SUM(revenue), 0) AS revenueCents, COALESCE(SUM(expense), 0) AS expensesCents
      FROM (
        SELECT agent, amountCents AS revenue, 0 AS expense FROM bank_receipts
        WHERE reference NOT IN (SELECT reference FROM bank_reversals)
          AND reference NOT IN (SELECT batchReference FROM bank_card_allocations)
        UNION ALL
        SELECT c.agent, a.grossCents, a.feeCents FROM bank_card_allocations a
        JOIN bank_card_routes c USING (reference)
        JOIN bank_receipts r ON r.reference = a.batchReference
        WHERE r.reference NOT IN (SELECT reference FROM bank_reversals)
        UNION ALL
        SELECT c.agent, -d.refundCents, d.feeCents FROM bank_card_adjustments d
        JOIN bank_card_routes c USING (reference)
        UNION ALL
        SELECT agent, 0, actualCents FROM purchase_requests WHERE status = 'paid'
      ) WHERE @agent IS NULL OR agent = @agent
    `).get({ agent });
    if (!totals) return null;
    for (const worker of growthWorkerCommitments(db)) {
      if (agent === null || worker.agentId === agent) totals.expensesCents += worker.actualCents;
    }
    return totals;
  }) ?? null;
}

export function modelCosts(db: Database.Database, period?: { from: number; now: number }) {
  return db.prepare<[{ start: string | null; end: string | null }], {
    confirmedNanos: number | null;
    estimatedNanos: number | null;
    reservedNanos: number | null;
    unknownSubscription: number;
    unresolved: number;
  }>(`
    SELECT SUM(u.cost_nanos) FILTER (WHERE u.status = 'actual'
             AND (u.provider <> 'openai' OR r.attempt_id IS NOT NULL)) AS confirmedNanos,
           SUM(u.cost_nanos) FILTER (WHERE u.status = 'actual'
             AND u.provider = 'openai' AND r.attempt_id IS NULL) AS estimatedNanos,
           SUM(u.reserved_cost_nanos) FILTER (WHERE u.status IN ('pending', 'unresolved')) AS reservedNanos,
           COUNT(*) FILTER (WHERE u.provider = 'chatgpt' AND u.cost_nanos IS NULL) AS unknownSubscription,
           COUNT(*) FILTER (WHERE u.status IN ('pending', 'unresolved')
             OR (u.provider <> 'chatgpt' AND u.cost_nanos IS NULL)) AS unresolved
    FROM provider_usage u LEFT JOIN usage_reconciliations r USING (attempt_id)
    WHERE u.status <> 'rejected' AND (@start IS NULL OR u.started_at BETWEEN @start AND @end)
  `).get({ start: period ? new Date(period.from).toISOString() : null,
    end: period ? new Date(period.now).toISOString() : null }) ?? null;
}

export function profileFinance(db: Database.Database, id: string) {
  const scope = id === "chief-of-staff" ? "fleet" : "business";
  let ledger = null;
  let costs = null;
  try { ledger = settledAmounts(scope === "fleet" ? null : id); } catch {}
  try { costs = modelCosts(db); } catch {}
  return { scope, ledger, costs };
}
