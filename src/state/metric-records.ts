import type BetterSqlite3 from "better-sqlite3";

type DatabaseType = BetterSqlite3.Database;

export interface MetricSnapshotRow {
  id: string; // ULID
  snapshotAt: string;
  metricsJson: string; // JSON array of MetricEntry
  alertsJson: string; // JSON array of fired alert names
  createdAt: string;
}

export function metricsInsertSnapshot(db: DatabaseType, row: MetricSnapshotRow): void {
  db.prepare(
    `INSERT INTO metric_snapshots (id, snapshot_at, metrics_json, alerts_json, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.snapshotAt,
    row.metricsJson,
    row.alertsJson,
    row.createdAt,
  );
}

export function metricsGetSnapshots(db: DatabaseType, since: string, limit?: number): MetricSnapshotRow[] {
  const query = limit
    ? "SELECT * FROM metric_snapshots WHERE snapshot_at >= ? ORDER BY snapshot_at DESC LIMIT ?"
    : "SELECT * FROM metric_snapshots WHERE snapshot_at >= ? ORDER BY snapshot_at DESC";

  const params = limit ? [since, limit] : [since];

  const rows = db.prepare(query).all(...params) as any[];
  return rows.map(deserializeMetricSnapshotRow);
}

export function metricsGetLatest(db: DatabaseType): MetricSnapshotRow | undefined {
  const row = db
    .prepare("SELECT * FROM metric_snapshots ORDER BY snapshot_at DESC LIMIT 1")
    .get() as any | undefined;
  return row ? deserializeMetricSnapshotRow(row) : undefined;
}

export function metricsPruneOld(db: DatabaseType, olderThanDays: number = 7): number {
  const result = db
    .prepare("DELETE FROM metric_snapshots WHERE snapshot_at < datetime('now', ?)")
    .run(`-${olderThanDays} days`);
  return result.changes;
}

function deserializeMetricSnapshotRow(row: any): MetricSnapshotRow {
  return {
    id: row.id,
    snapshotAt: row.snapshot_at,
    metricsJson: row.metrics_json,
    alertsJson: row.alerts_json,
    createdAt: row.created_at,
  };
}
