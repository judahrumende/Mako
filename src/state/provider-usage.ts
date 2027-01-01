import type Database from "better-sqlite3";
import { InferenceStop } from "../inference/client.js";

export function initializeUsage(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_usage (
      attempt_id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      job_id TEXT,
      purpose TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'openrouter',
      model TEXT NOT NULL,
      request_id TEXT UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('pending', 'actual', 'rejected', 'unresolved')),
      input_tokens INTEGER,
      output_tokens INTEGER,
      cached_tokens INTEGER,
      reasoning_tokens INTEGER,
      cost_nanos INTEGER
    );
    CREATE INDEX IF NOT EXISTS provider_usage_started ON provider_usage(started_at);
    CREATE INDEX IF NOT EXISTS provider_usage_job ON provider_usage(job_id);
    CREATE TABLE IF NOT EXISTS usage_reconciliations (
      attempt_id TEXT PRIMARY KEY REFERENCES provider_usage(attempt_id),
      reconciled_at TEXT NOT NULL,
      cost_nanos INTEGER NOT NULL
    );
  `);
  db.transaction(() => {
    const columns = db.prepare("PRAGMA table_info(provider_usage)").all() as Array<{ name: string }>;
    for (const [name, definition] of Object.entries({
      provider: "TEXT NOT NULL DEFAULT 'openrouter'", requested_model: "TEXT",
      reported_model: "TEXT", fallback_reason: "TEXT", failure_reason: "TEXT",
      answered: "INTEGER", reported_total_tokens: "INTEGER", reserved_cost_nanos: "INTEGER",
      reported_request_id: "TEXT", reserved_tokens: "INTEGER",
    })) {
      if (!columns.some(column => column.name === name)) {
        db.exec(`ALTER TABLE provider_usage ADD COLUMN ${name} ${definition}`);
      }
    }
  }).immediate();
}

export interface UnattendedBudget {
  dailyLimitNanos: number;
  lifetimeLimitNanos: number;
  maxRequestNanos: number;
}

export function spendingTotals(db: Database.Database, maximumRequest: number) {
  return db.prepare(`SELECT
    COALESCE(SUM(COALESCE(cost_nanos, reserved_cost_nanos, ?)), 0) AS lifetime,
    COALESCE(SUM(CASE WHEN started_at >= ? THEN COALESCE(cost_nanos, reserved_cost_nanos, ?) ELSE 0 END), 0) AS daily
    FROM provider_usage WHERE status <> 'rejected'`)
    .get(maximumRequest, new Date().toISOString().slice(0, 10), maximumRequest) as
    { daily: number; lifetime: number };
}

export function checkSpendingReservation(db: Database.Database, budget: UnattendedBudget): void {
  const totals = spendingTotals(db, budget.maxRequestNanos);
  if (totals.daily + budget.maxRequestNanos > budget.dailyLimitNanos ||
      totals.lifetime + budget.maxRequestNanos > budget.lifetimeLimitNanos) {
    throw new InferenceStop("budget", "Unattended inference budget exhausted.");
  }
}

export interface MonthlyBudget {
  monthlyLimitNanos: number;
  maxRequestNanos: number;
  approvedPlanLimitNanos?: number;
}

function monthlySpendingTotals(db: Database.Database, maximumRequest: number) {
  const monthStart = `${new Date().toISOString().slice(0, 7)}-01`;
  return db.prepare(`SELECT
    COALESCE(SUM(COALESCE(cost_nanos, reserved_cost_nanos, ?)), 0) AS lifetime,
    COALESCE(SUM(CASE WHEN started_at >= ? THEN COALESCE(cost_nanos, reserved_cost_nanos, ?) ELSE 0 END), 0) AS monthly
    FROM provider_usage WHERE status <> 'rejected' AND provider = 'openai'`)
    .get(maximumRequest, monthStart, maximumRequest) as { lifetime: number; monthly: number };
}

export function remainingMonthlyAllowance(db: Database.Database, budget: MonthlyBudget) {
  const totals = monthlySpendingTotals(db, budget.maxRequestNanos);
  return Math.max(0, Math.min(budget.monthlyLimitNanos - totals.monthly,
    (budget.approvedPlanLimitNanos ?? Infinity) - totals.lifetime));
}

export function checkMonthlySpendingReservation(db: Database.Database, budget: MonthlyBudget, reservationNanos = budget.maxRequestNanos): void {
  const totals = monthlySpendingTotals(db, budget.maxRequestNanos);
  if (totals.monthly + reservationNanos > budget.monthlyLimitNanos) {
    throw new InferenceStop("budget", "OpenAI API monthly spending limit reached.");
  }
  if (budget.approvedPlanLimitNanos !== undefined && totals.lifetime + reservationNanos > budget.approvedPlanLimitNanos) {
    throw new InferenceStop("budget", "OpenAI API approved business plan spending limit reached.");
  }
}

export type AttemptStatus = "pending" | "actual" | "rejected" | "unresolved";

export interface JobAttempt {
  id: string; provider: string; purpose: string; status: AttemptStatus; startedAt: string;
  requestedModel: string | null; reportedModel: string | null; recordedModel: string;
  fallbackReason: string | null; failureReason: string | null; answered: number | null;
  inputTokens: number | null; outputTokens: number | null; totalTokens: number | null;
  cachedTokens: number | null; reasoningTokens: number | null; costNanos: number | null;
  reservedCostNanos: number | null; requestId: string | null;
}

export function jobAttempts(db: Database.Database, jobId: string, limit?: number): JobAttempt[] {
  const columns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(provider_usage)").all().map(row => row.name));
  const optional = (column: string, alias: string) => `${columns.has(column) ? column : "NULL"} AS ${alias}`;
  const rows = db.prepare<[string, number], JobAttempt>(`SELECT attempt_id AS id, ${columns.has("provider") ? "provider" : "'openrouter' AS provider"},
    purpose, status, started_at AS startedAt,
    ${optional("requested_model", "requestedModel")}, ${optional("reported_model", "reportedModel")}, model AS recordedModel,
    ${optional("fallback_reason", "fallbackReason")}, ${optional("failure_reason", "failureReason")}, ${optional("answered", "answered")},
    ${optional("input_tokens", "inputTokens")}, ${optional("output_tokens", "outputTokens")}, ${optional("reported_total_tokens", "totalTokens")},
    ${optional("cached_tokens", "cachedTokens")}, ${optional("reasoning_tokens", "reasoningTokens")}, ${optional("cost_nanos", "costNanos")},
    ${optional("reserved_cost_nanos", "reservedCostNanos")}, ${optional("reported_request_id", "requestId")}
    FROM provider_usage WHERE job_id = ? ORDER BY rowid DESC LIMIT ?`).all(jobId, limit ?? -1);
  return rows.reverse();
}

export function readUsage(db: Database.Database, since = "") {
  return db.prepare(`
    SELECT COUNT(*) AS attempts, COALESCE(SUM(status = 'actual' AND answered IS NOT 0), 0) AS calls,
           COALESCE(SUM(status IN ('pending', 'unresolved')), 0) AS unresolved,
           COALESCE(SUM(cost_nanos), 0) AS costNanos,
           COALESCE(SUM(input_tokens), 0) AS inputTokens,
           COALESCE(SUM(output_tokens), 0) AS outputTokens,
           COALESCE(SUM(cached_tokens), 0) AS cachedTokens,
           COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens
    FROM provider_usage WHERE started_at >= ?
  `).get(since) as {
    attempts: number; calls: number; unresolved: number; costNanos: number;
    inputTokens: number; outputTokens: number; cachedTokens: number; reasoningTokens: number;
  };
}

export function assertUsageResolved(db: Database.Database, live: ReadonlySet<string>): void {
  const unsettled = db.prepare<[], { id: string; status: string }>(
    "SELECT attempt_id AS id,status FROM provider_usage WHERE status IN ('pending','unresolved')",
  ).all();
  if (unsettled.some(attempt => attempt.status === "unresolved" || !live.has(attempt.id))) {
    throw new InferenceStop("usage", "Provider usage needs operator reconciliation.");
  }
}

export function usageToReview(db: Database.Database, current?: { id: string; startedAt: number | null }) {
  return db.prepare<[string, string], { attemptId: string; jobId: string | null; startedAt: string; status: AttemptStatus; provider: string }>(`
    SELECT attempt_id AS attemptId, job_id AS jobId, started_at AS startedAt, status, provider
    FROM provider_usage WHERE (status IN ('pending', 'unresolved')
      OR (status = 'actual' AND cost_nanos IS NULL))
      AND NOT (status = 'pending' AND COALESCE(job_id, '') = ? AND started_at >= ?)
    ORDER BY started_at
  `).all(current?.id ?? "", current?.startedAt != null ? new Date(current.startedAt).toISOString() : "9999");
}

function recordOperatorCharge(db: Database.Database, attempt: string, costNanos: number, requestId?: string): void {
  if (!Number.isSafeInteger(costNanos) || costNanos < 0 || costNanos > 1_000_000_000_000) {
    throw new Error("Enter the confirmed charge as integer USD nanos.");
  }
  db.transaction(() => {
    if (db.prepare(`SELECT 1 FROM agent_jobs WHERE state = 'running'`).get()) {
      throw new Error("Wait for the agent worker to stop before reconciling usage.");
    }
    if (requestId !== undefined) {
      const matches = db.prepare(`
        SELECT 1 FROM provider_usage WHERE attempt_id = ? AND provider = 'openai'
          AND status = 'actual' AND request_id = ? AND reported_request_id = ? AND cost_nanos = ?
      `).get(attempt, requestId, requestId, costNanos);
      if (!matches) throw new Error("Confirmed charge does not match the OpenAI request and estimate.");
      const prior = db.prepare("SELECT cost_nanos FROM usage_reconciliations WHERE attempt_id = ?").pluck().get(attempt);
      if (prior === costNanos) return;
      if (prior !== undefined) throw new Error("A different reconciliation already exists.");
    } else {
      const changed = db.prepare(`
        UPDATE provider_usage SET status = 'actual', cost_nanos = ?
        WHERE attempt_id = ? AND (status IN ('pending', 'unresolved') OR (status = 'actual' AND cost_nanos IS NULL))
      `).run(costNanos, attempt).changes;
      if (changed !== 1) throw new Error("No unresolved usage with that attempt ID.");
    }
    db.prepare("INSERT INTO usage_reconciliations VALUES (?, ?, ?)").run(attempt, new Date().toISOString(), costNanos);
  }).immediate();
}

export function reconcileUsage(db: Database.Database, attempt: string, costNanos: number): void {
  recordOperatorCharge(db, attempt, costNanos);
}

// The operator checks the provider statement independently. Never substitute the stored estimate.
export function confirmOpenAiCharge(db: Database.Database, attempt: string, requestId: string, costNanos: number): void {
  if (!requestId?.trim()) throw new Error("Enter the provider request ID.");
  recordOperatorCharge(db, attempt, costNanos, requestId);
}

export function jobChainUsage(db: Database.Database, jobId: string) {
  return db.prepare<[string], { calls: number; tokens: number; workMs: number; retries: number }>(`
    WITH RECURSIVE history(id, parent_id, work_ms, retry_count) AS (
      SELECT id, parent_id, work_ms, retry_count FROM agent_jobs WHERE id = ?
      UNION ALL
      SELECT p.id, p.parent_id, p.work_ms, p.retry_count FROM agent_jobs p JOIN history h ON p.id = h.parent_id
    )
    SELECT
      (SELECT COUNT(*) FROM provider_usage WHERE job_id IN (SELECT id FROM history)) AS calls,
      (SELECT COALESCE(SUM(MAX(COALESCE(reported_total_tokens, 0), COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0),
        CASE WHEN status IN ('pending','unresolved') THEN COALESCE(reserved_tokens, 0) ELSE 0 END)), 0)
        FROM provider_usage WHERE job_id IN (SELECT id FROM history)) AS tokens,
      COALESCE(SUM(work_ms), 0) AS workMs,
      COALESCE(SUM(retry_count), 0) AS retries
    FROM history
  `).get(jobId)!;
}

export function hasUncheckpointedUsage(db: Database.Database, jobId: string): boolean {
  return Boolean(db.prepare(`
    SELECT 1 FROM provider_usage WHERE job_id = ? AND status IN ('actual', 'pending', 'unresolved')
      AND rowid > COALESCE((SELECT usage_row FROM job_checkpoints WHERE job_id = ?), 0) LIMIT 1
  `).get(jobId, jobId));
}

export function hasNonRejectedUsage(db: Database.Database, jobId: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM provider_usage WHERE job_id=? AND status <> 'rejected'").get(jobId));
}

export type CheckpointWatermark="response"|"collected-helpers"|{kind:"collected-business-helpers";helperIds:string[]};
export function accountedCheckpointRow(db: Database.Database, jobId: string, requestId: string,
  watermark: CheckpointWatermark): number {
  let childRequest:string|undefined;
  if(watermark==="collected-helpers")childRequest=db.prepare<[string,string],{requestId:string|null}>(
    `SELECT request_id AS requestId FROM provider_usage WHERE job_id=? AND purpose LIKE 'subagent:%'
     AND status='actual' AND answered=1 AND rowid>(SELECT rowid FROM provider_usage WHERE request_id=?)
     ORDER BY rowid DESC LIMIT 1`).get(jobId,requestId)?.requestId??undefined;
  if(typeof watermark==="object"){
    const ids=[...new Set(watermark.helperIds)];
    const parentRow=db.prepare<[string,string],number>("SELECT rowid FROM provider_usage WHERE job_id=? AND request_id=? AND status='actual' AND answered=1")
      .pluck().get(jobId,requestId);
    if(typeof parentRow!=="number")throw new Error("Business helper checkpoint requires its parent response to be accounted.");
    let latestRow=parentRow;
    for(const helperId of ids){
      if(!/^business-helper-[a-f0-9]+$/.test(helperId))throw new Error("Invalid Business helper checkpoint identity.");
      const helperRow=db.prepare<[string,string],{requestId:string|null;rowid:number}>(`SELECT request_id AS requestId,rowid FROM provider_usage
        WHERE job_id=? AND purpose LIKE ? AND status='actual' AND answered=1 ORDER BY rowid DESC LIMIT 1`)
        .get(jobId,`business-helper:${helperId}:%`);
      if(!helperRow?.requestId)throw new Error("Business helper checkpoint requires every listed helper response to be accounted.");
      if(helperRow.rowid>latestRow){latestRow=helperRow.rowid;childRequest=helperRow.requestId;}
    }
  }
  const row = db.prepare(`SELECT rowid FROM provider_usage WHERE job_id = ? AND request_id = ? AND status = 'actual' AND answered=1`)
    .pluck().get(jobId, childRequest ?? requestId);
  if (typeof row !== "number") throw new Error("Checkpoint requires an accounted response.");
  return row;
}

type Reservation = {
  id: string;
  jobId?: string;
  startedAt: string;
  purpose: string;
  provider: "openrouter" | "openai" | "chatgpt";
  model: string;
  reservedCostNanos: number | null;
  reservedTokens: number | null;
  fallbackReason?: string;
};

type UsageEvidence = {
  requestId: string | null;
  reportedModel: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | string | null;
  reasoningTokens: number | string | null;
  costNanos: number | null;
  totalTokens: number | null;
};

type AttemptEvidence = UsageEvidence & (
  { kind: "partial" } |
  { kind: "accounted"; requestId: string; inputTokens: number; outputTokens: number }
);

export class ProviderUsageLedger {
  private readonly live = new Set<string>();

  constructor(private readonly db: Database.Database) {}

  assertResolved() {
    assertUsageResolved(this.db, this.live);
  }

  reserve<T>(prepare: () => { reservation: Reservation; value: T }, parallel: boolean): T {
    const { reservation, value } = this.db.transaction(() => {
      this.assertResolved();
      const prepared = prepare();
      this.insert(prepared.reservation);
      return prepared;
    }).immediate();
    if (parallel) this.live.add(reservation.id);
    return value;
  }

  private insert(reservation: Reservation) {
    const { id, startedAt, jobId, purpose, provider, model, reservedCostNanos, reservedTokens, fallbackReason } = reservation;
    this.db.prepare(`INSERT INTO provider_usage
      (attempt_id, started_at, job_id, purpose, provider, model, requested_model, answered, status, reserved_cost_nanos, reserved_tokens, fallback_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?, ?)`)
      .run(id, startedAt, jobId ?? null, purpose, provider, model, model, reservedCostNanos, reservedTokens, fallbackReason ?? null);
  }

  release(id: string) {
    this.live.delete(id);
  }

  reject(id: string) {
    this.db.prepare("UPDATE provider_usage SET status = 'rejected' WHERE attempt_id = ? AND status = 'pending'").run(id);
  }

  record(id: string, evidence: AttemptEvidence) {
    const { requestId, reportedModel, inputTokens, outputTokens, cachedTokens, reasoningTokens, costNanos, totalTokens } = evidence;
    const values = [requestId, reportedModel, inputTokens, outputTokens, cachedTokens, reasoningTokens, costNanos, totalTokens];
    if (evidence.kind === "accounted") {
      this.db.prepare(`UPDATE provider_usage SET status = 'actual', request_id = ?, model = ?,
        reported_request_id = ?, reported_model = ?, input_tokens = ?, output_tokens = ?, cached_tokens = ?,
        reasoning_tokens = ?, cost_nanos = ?, reported_total_tokens = ? WHERE attempt_id = ?`)
        .run(requestId, reportedModel ?? "unreported", ...values, id);
    } else {
      this.db.prepare(`UPDATE provider_usage SET reported_request_id = ?, reported_model = ?, input_tokens = ?,
        output_tokens = ?, cached_tokens = ?, reasoning_tokens = ?, cost_nanos = ?, reported_total_tokens = ? WHERE attempt_id = ?`)
        .run(...values, id);
    }
  }

  answer(id: string) {
    this.db.prepare("UPDATE provider_usage SET answered = 1 WHERE attempt_id = ?").run(id);
  }

  fail(id: string, reason: string): boolean {
    const unresolved = this.db.prepare(`UPDATE provider_usage SET status = 'unresolved'
      WHERE attempt_id = ? AND status = 'pending'`).run(id).changes > 0;
    this.db.prepare("UPDATE provider_usage SET failure_reason = ? WHERE attempt_id = ?").run(reason, id);
    return unresolved;
  }
}
