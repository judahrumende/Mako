import type Database from "better-sqlite3";

export function monthlyCommitments(db: Database.Database, now: number) {
  const start = `${new Date(now).toISOString().slice(0, 7)}-01`;
  const total = db.prepare<[string], number | null>(`
    SELECT CASE WHEN COUNT(*) = COUNT(amount) AND MIN(amount) >= 0 THEN SUM(amount)
      WHEN COUNT(*) = 0 THEN 0 END
    FROM (SELECT CASE status WHEN 'actual' THEN cost_nanos
      WHEN 'pending' THEN reserved_cost_nanos END AS amount
      FROM provider_usage WHERE status <> 'rejected' AND (started_at >= ? OR status IN ('pending','unresolved')))
  `).pluck().get(start);
  if (total == null || !Number.isSafeInteger(total)) throw new Error("Review unconfirmed model costs.");
  return total;
}
