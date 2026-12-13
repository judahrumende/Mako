import type Database from "better-sqlite3";

export const providerCommitments = `
  SELECT u.started_at, u.provider, u.status,
    CASE
      WHEN u.status = 'pending' THEN u.reserved_cost_nanos
      WHEN u.status = 'actual' AND r.attempt_id IS NOT NULL THEN r.cost_nanos
      WHEN u.status = 'actual' AND u.provider = 'openai' THEN MAX(u.cost_nanos, u.reserved_cost_nanos)
      WHEN u.status = 'actual' THEN u.cost_nanos
    END AS amount
  FROM provider_usage u LEFT JOIN usage_reconciliations r USING (attempt_id)
  WHERE u.status <> 'rejected'`;

export function monthlyCommitments(db: Database.Database, now: number) {
  const start = `${new Date(now).toISOString().slice(0, 7)}-01`;
  const total = db.prepare<[string], number | null>(`
    SELECT CASE WHEN COUNT(*) = COUNT(amount) AND MIN(amount) >= 0 THEN SUM(amount)
      WHEN COUNT(*) = 0 THEN 0 END
    FROM (${providerCommitments})
    WHERE started_at >= ? OR status IN ('pending','unresolved')
  `).pluck().get(start);
  if (total == null || !Number.isSafeInteger(total)) throw new Error("Review unconfirmed model costs.");
  return total;
}
