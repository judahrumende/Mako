import type Database from "better-sqlite3";

export const providerCommitments = `
  SELECT u.attempt_id, u.job_id, u.status, u.started_at, u.provider,
    (u.status IN ('pending','unresolved') OR (u.provider = 'openai' AND r.attempt_id IS NULL)) AS held,
    CASE
      WHEN u.status = 'pending' THEN u.reserved_cost_nanos
      WHEN u.status = 'actual' AND u.provider = 'openai' AND r.attempt_id IS NULL
        THEN MAX(COALESCE(u.cost_nanos, 0), u.reserved_cost_nanos)
      WHEN u.status = 'actual' THEN u.cost_nanos
    END AS amount
  FROM provider_usage u LEFT JOIN usage_reconciliations r
    ON r.attempt_id = u.attempt_id AND r.cost_nanos = u.cost_nanos
  WHERE u.status <> 'rejected'`;

export function monthlyCommitments(db: Database.Database, now: number) {
  const start = `${new Date(now).toISOString().slice(0, 7)}-01`;
  const total = db.prepare<[string], number | null>(`
    SELECT CASE WHEN COUNT(*) = COUNT(amount) AND MIN(amount) >= 0 THEN SUM(amount)
      WHEN COUNT(*) = 0 THEN 0 END
    FROM (${providerCommitments})
    WHERE started_at >= ? OR held
  `).pluck().get(start);
  if (total == null || !Number.isSafeInteger(total)) throw new Error("Review unconfirmed model costs.");
  return total;
}
