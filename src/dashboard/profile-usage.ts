import type Database from "better-sqlite3";
import { jobEvidenceGaps } from "../state/job-evidence-coverage.js";

type ModelUsage = {
  model: string;
  total: number;
  input: number | null;
  output: number | null;
  partial: number;
};

type DayUsage = {
  date: string;
  total: number;
  partial: boolean;
  models: ModelUsage[];
};

const utcDate = (time: number) => new Date(time).toISOString().slice(0, 10);

export function profileUsage(db: Database.Database, now: number, createdAt?: number | null) {
  const columns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(provider_usage)").all().map(row => row.name));
  if (!columns.has("input_tokens") || !columns.has("output_tokens")) return null;

  const today = utcDate(now);
  const recent = utcDate(now - 29 * 86_400_000);
  const start = new Date(now + 86_400_000);
  start.setUTCFullYear(start.getUTCFullYear() - 1);
  const since = utcDate(start.getTime());
  const created = createdAt && createdAt > 0 && createdAt <= now ? utcDate(createdAt) : null;
  const reported = columns.has("reported_model") ? "NULLIF(reported_model, '')" : "NULL";
  const total = columns.has("reported_total_tokens") ? "reported_total_tokens" : "NULL";
  const rows = db.prepare<[], ModelUsage & { date: string | null }>(`
    WITH attempts AS (
      SELECT date(started_at) AS date,
        CASE WHEN typeof(${total}) = 'integer' AND ${total} >= 0 THEN ${total} END AS reported,
        COALESCE(${reported}, NULLIF(model, ''), 'Unknown model') AS name,
        CASE WHEN typeof(input_tokens) = 'integer' AND input_tokens >= 0 THEN input_tokens END AS input,
        CASE WHEN typeof(output_tokens) = 'integer' AND output_tokens >= 0 THEN output_tokens END AS output
      FROM provider_usage WHERE status <> 'rejected'
    )
    SELECT date, name AS model, SUM(input) AS input, SUM(output) AS output,
      SUM(MAX(COALESCE(reported, 0), COALESCE(input, 0) + COALESCE(output, 0))) AS total,
      MAX(input IS NULL OR output IS NULL) AS partial
    FROM attempts GROUP BY date, name ORDER BY date, name
  `);

  let gaps = jobEvidenceGaps(db).has("attempts");
  let lifetime = 0;
  let last30 = 0;
  let peak: { date: string; total: number } | null = null;
  let partial = false;
  let recentPartial = false;
  let first: string | null = null;
  const days: DayUsage[] = [];
  let day: DayUsage | undefined;
  for (const { date, ...model } of rows.iterate()) {
    if (!date || date > today) {
      gaps = true;
      continue;
    }
    first ??= date;
    if (day?.date !== date) {
      day = { date, total: 0, partial: false, models: [] };
      if (date >= since) days.push(day);
    }
    const tokens = model.total;
    day.total += tokens;
    day.partial ||= Boolean(model.partial);
    day.models.push(model);
    lifetime += tokens;
    partial ||= day.partial;
    if (date >= recent) {
      last30 += tokens;
      recentPartial ||= day.partial;
    }
    if (day.total > (peak?.total ?? 0)) peak = { date, total: day.total };
  }
  return {
    today, since, created, first, gaps, lifetime, last30, peak, days,
    partial: partial || gaps,
    recentPartial: recentPartial || gaps,
  };
}
