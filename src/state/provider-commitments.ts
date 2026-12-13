import type Database from "better-sqlite3";

export const unconfirmedEstimate = `provider = 'openai' AND NOT EXISTS (
  SELECT 1 FROM usage_reconciliations r WHERE r.attempt_id = provider_usage.attempt_id
    AND r.cost_nanos = provider_usage.cost_nanos)`;

export const committedCost = `CASE WHEN ${unconfirmedEstimate}
  THEN MAX(reserved_cost_nanos, COALESCE(cost_nanos, 0)) ELSE cost_nanos END`;

export function monthlyCommitments(db: Database.Database, now: number) {
  const start = `${new Date(now).toISOString().slice(0, 7)}-01`;
  const total = db.prepare<[string], number | null>(`
    SELECT CASE WHEN COUNT(*) = COUNT(amount) AND MIN(amount) >= 0 THEN SUM(amount)
      WHEN COUNT(*) = 0 THEN 0 END
    FROM (SELECT CASE status WHEN 'actual' THEN ${committedCost}
      WHEN 'pending' THEN reserved_cost_nanos END AS amount
      FROM provider_usage WHERE status <> 'rejected' AND (started_at >= ? OR status IN ('pending','unresolved') OR (${unconfirmedEstimate})))
  `).pluck().get(start);
  if (total == null || !Number.isSafeInteger(total)) throw new Error("Review unconfirmed model costs.");
  return total;
}
