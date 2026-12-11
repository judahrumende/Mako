import type BetterSqlite3 from "better-sqlite3";
import { ulid } from "ulid";

type DatabaseType = BetterSqlite3.Database;

export interface InferenceCostRow {
  id: string; // ULID
  sessionId: string;
  turnId: string | null;
  model: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  costCents: number;
  latencyMs: number;
  tier: string;
  taskType: string;
  cacheHit: boolean;
  createdAt: string;
}
export interface ModelRegistryRow {
  modelId: string;
  provider: string;
  displayName: string;
  tierMinimum: string;
  costPer1kInput: number;
  costPer1kOutput: number;
  maxTokens: number;
  contextWindow: number;
  supportsTools: boolean;
  supportsVision: boolean;
  parameterStyle: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export function inferenceInsertCost(db: DatabaseType, row: Omit<InferenceCostRow, "id" | "createdAt">): string {
  const id = ulid();
  db.prepare(
    `INSERT INTO inference_costs (id, session_id, turn_id, model, provider, input_tokens, output_tokens, cost_cents, latency_ms, tier, task_type, cache_hit)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    row.sessionId,
    row.turnId,
    row.model,
    row.provider,
    row.inputTokens,
    row.outputTokens,
    row.costCents,
    row.latencyMs,
    row.tier,
    row.taskType,
    row.cacheHit ? 1 : 0,
  );
  return id;
}

export function inferenceGetSessionCosts(db: DatabaseType, sessionId: string): InferenceCostRow[] {
  const rows = db
    .prepare("SELECT * FROM inference_costs WHERE session_id = ? ORDER BY created_at ASC")
    .all(sessionId) as any[];
  return rows.map(deserializeInferenceCostRow);
}

export function inferenceGetDailyCost(db: DatabaseType, date?: string): number {
  const targetDate = date || new Date().toISOString().slice(0, 10);
  // Compute the next day to use as exclusive upper bound, avoiding the off-by-one
  // that missed records created at exactly 23:59:59 or fractional seconds after it.
  const d = new Date(targetDate + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);

  const nextDate = d.toISOString().slice(0, 10);

  const row = db
    .prepare(
      "SELECT COALESCE(SUM(cost_cents), 0) as total FROM inference_costs WHERE created_at >= ? AND created_at < ?",
    )
    .get(`${targetDate} 00:00:00`, `${nextDate} 00:00:00`) as { total: number };
  return row.total;
}

export function inferenceGetHourlyCost(db: DatabaseType): number {
  const now = new Date();

  const pad = (n: number) => n.toString().padStart(2, "0");

  const hourStart = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())} ${pad(now.getUTCHours())}:00:00`;

  const row = db
    .prepare(
      "SELECT COALESCE(SUM(cost_cents), 0) as total FROM inference_costs WHERE created_at >= ?",
    )
    .get(hourStart) as { total: number };
  return row.total;
}

export function inferenceGetModelCosts(db: DatabaseType, model: string, days?: number): { totalCents: number; callCount: number } {
  const since = days
    ? new Date(Date.now() - days * 86400000).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")
    : "1970-01-01 00:00:00";

  const row = db
    .prepare(
      "SELECT COALESCE(SUM(cost_cents), 0) as total, COUNT(*) as count FROM inference_costs WHERE model = ? AND created_at >= ?",
    )
    .get(model, since) as { total: number; count: number };
  return { totalCents: row.total, callCount: row.count };
}

export function inferencePruneCosts(db: DatabaseType, retentionDays: number): number {
  const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "");

  const result = db
    .prepare("DELETE FROM inference_costs WHERE created_at < ?")
    .run(cutoff);
  return result.changes;
}


export function modelRegistryUpsert(db: DatabaseType, entry: ModelRegistryRow): void {
  db.prepare(
    `INSERT OR REPLACE INTO model_registry
     (model_id, provider, display_name, tier_minimum, cost_per_1k_input, cost_per_1k_output,
      max_tokens, context_window, supports_tools, supports_vision, parameter_style, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.modelId,
    entry.provider,
    entry.displayName,
    entry.tierMinimum,
    entry.costPer1kInput,
    entry.costPer1kOutput,
    entry.maxTokens,
    entry.contextWindow,
    entry.supportsTools ? 1 : 0,
    entry.supportsVision ? 1 : 0,
    entry.parameterStyle,
    entry.enabled ? 1 : 0,
    entry.createdAt,
    entry.updatedAt,
  );
}

export function modelRegistryGet(db: DatabaseType, modelId: string): ModelRegistryRow | undefined {
  const row = db
    .prepare("SELECT * FROM model_registry WHERE model_id = ?")
    .get(modelId) as any | undefined;
  return row ? deserializeModelRegistryRow(row) : undefined;
}

export function modelRegistryGetAll(db: DatabaseType): ModelRegistryRow[] {
  const rows = db
    .prepare("SELECT * FROM model_registry ORDER BY model_id")
    .all() as any[];
  return rows.map(deserializeModelRegistryRow);
}

export function modelRegistryGetAvailable(db: DatabaseType, tierMinimum?: string): ModelRegistryRow[] {
  if (tierMinimum) {
    const tierOrder: Record<string, number> = { dead: 0, critical: 1, low_compute: 2, normal: 3, high: 4 };
    const minOrder = tierOrder[tierMinimum] ?? 0;
    const rows = db
      .prepare("SELECT * FROM model_registry WHERE enabled = 1 ORDER BY model_id")
      .all() as any[];
    return rows
      .map(deserializeModelRegistryRow)
      .filter((r) => (tierOrder[r.tierMinimum] ?? 0) <= minOrder);
  }

  const rows = db
    .prepare("SELECT * FROM model_registry WHERE enabled = 1 ORDER BY model_id")
    .all() as any[];
  return rows.map(deserializeModelRegistryRow);
}

export function modelRegistrySetEnabled(db: DatabaseType, modelId: string, enabled: boolean): void {
  db.prepare(
    "UPDATE model_registry SET enabled = ?, updated_at = datetime('now') WHERE model_id = ?",
  ).run(enabled ? 1 : 0, modelId);
}

function deserializeInferenceCostRow(row: any): InferenceCostRow {
  return {
    id: row.id,
    sessionId: row.session_id,
    turnId: row.turn_id ?? null,
    model: row.model,
    provider: row.provider,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costCents: row.cost_cents,
    latencyMs: row.latency_ms,
    tier: row.tier,
    taskType: row.task_type,
    cacheHit: !!row.cache_hit,
    createdAt: row.created_at,
  };
}

function deserializeModelRegistryRow(row: any): ModelRegistryRow {
  return {
    modelId: row.model_id,
    provider: row.provider,
    displayName: row.display_name,
    tierMinimum: row.tier_minimum,
    costPer1kInput: row.cost_per_1k_input,
    costPer1kOutput: row.cost_per_1k_output,
    maxTokens: row.max_tokens,
    contextWindow: row.context_window,
    supportsTools: !!row.supports_tools,
    supportsVision: !!row.supports_vision,
    parameterStyle: row.parameter_style,
    enabled: !!row.enabled,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
