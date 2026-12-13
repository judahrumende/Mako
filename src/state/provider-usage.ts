import { billingDigest, claimModelCost } from "./billing-identity.js";
import type Database from "better-sqlite3";
import { InferenceStop, ResourceWait } from "../inference/client.js";
import { activeMandate, InsufficientHeadroom, MandateError, remainingFleetUsdNanos, withUsdReservation } from "../operating-mandate.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { providerCommitments, unmatchedOverrun, usageWithMatches } from "./provider-commitments.js";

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
      cost_nanos INTEGER NOT NULL,
      estimated_nanos INTEGER,
      credit_nanos INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.transaction(() => {
    const columns = db.prepare("PRAGMA table_info(provider_usage)").all() as Array<{ name: string }>;
    for (const [name, definition] of Object.entries({
      provider: "TEXT NOT NULL DEFAULT 'openrouter'", requested_model: "TEXT",
      reported_model: "TEXT", fallback_reason: "TEXT", failure_reason: "TEXT",
      answered: "INTEGER", reported_total_tokens: "INTEGER", reserved_cost_nanos: "INTEGER",
      reported_request_id: "TEXT", reserved_tokens: "INTEGER", billing_account: "TEXT",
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

function periodTotals(db: Database.Database, maximumRequest: number, period: "day" | "month") {
  const today = new Date().toISOString().slice(0, 10);
  const start = period === "day" ? today : `${today.slice(0, 7)}-01`;
  const totals = db.prepare<[number, string, number], { lifetime: number; committed: number }>(`SELECT
    COALESCE(SUM(COALESCE(amount, ?)), 0) AS lifetime,
    COALESCE(SUM(CASE WHEN started_at >= ? OR held
      THEN COALESCE(amount, ?) ELSE 0 END), 0) AS committed
    FROM (${providerCommitments}) ${period === "month" ? "WHERE provider = 'openai'" : ""}`)
    .get(maximumRequest, start, maximumRequest);
  if (!totals) throw new InferenceStop("usage", "Unable to verify spending commitments.");
  return totals;
}

export function spendingTotals(db: Database.Database, maximumRequest: number) {
  const { committed, lifetime } = periodTotals(db, maximumRequest, "day");
  return { daily: committed, lifetime };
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
  const { committed, lifetime } = periodTotals(db, maximumRequest, "month");
  return { monthly: committed, lifetime };
}

export function remainingMonthlyAllowance(db: Database.Database, budget: MonthlyBudget) {
  const totals = monthlySpendingTotals(db, budget.maxRequestNanos);
  return Math.max(0, Math.min(budget.monthlyLimitNanos - totals.monthly,
    (budget.approvedPlanLimitNanos ?? Infinity) - totals.lifetime));
}

export function checkMonthlySpendingReservation(db: Database.Database, budget: MonthlyBudget, reservationNanos = budget.maxRequestNanos): void {
  const totals = monthlySpendingTotals(db, budget.maxRequestNanos);
  if (totals.monthly + reservationNanos > budget.monthlyLimitNanos) {
    throw new ResourceWait("OpenAI API monthly spending limit reached.", reservationNanos);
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
           COALESCE(SUM(status IN ('pending', 'unresolved') OR ${unmatchedOverrun}), 0) AS unresolved,
           COALESCE(SUM(u.cost_nanos), 0) AS costNanos,
           COALESCE(SUM(input_tokens), 0) AS inputTokens,
           COALESCE(SUM(output_tokens), 0) AS outputTokens,
           COALESCE(SUM(cached_tokens), 0) AS cachedTokens,
           COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens
    ${usageWithMatches} WHERE started_at >= ?
  `).get(since) as {
    attempts: number; calls: number; unresolved: number; costNanos: number;
    inputTokens: number; outputTokens: number; cachedTokens: number; reasoningTokens: number;
  };
}

export function modelUsageHold(db: Database.Database, live?: ReadonlySet<string>) {
  const unsettled = db.prepare<[], { id: string; status: string; overrun: number }>(
    `SELECT attempt_id AS id, status, overrun FROM (${providerCommitments}) WHERE status IN ('pending','unresolved') OR overrun`,
  ).all();
  if (unsettled.some(attempt => attempt.overrun)) {
    return "Model work for this agent is paused. A charge exceeded its reservation. Match the USD statement line in Finance.";
  }
  if (unsettled.some(attempt => attempt.status === "unresolved" || !live?.has(attempt.id))) {
    return "Model work for this agent is paused. Match the uncertain charge to its USD statement line in Finance before continuing.";
  }
}

export function usageToReview(db: Database.Database, current?: { id: string; startedAt: number | null }) {
  return db.prepare<[string, string], { attemptId: string; jobId: string | null; startedAt: string; status: AttemptStatus; provider: string;
    heldNanos: number | null; reason: "overrun" | "uncertain" | "statement" }>(`
    SELECT attempt_id AS attemptId, job_id AS jobId, started_at AS startedAt, status, provider, amount AS heldNanos,
      CASE WHEN overrun THEN 'overrun' WHEN status IN ('pending','unresolved') THEN 'uncertain' ELSE 'statement' END AS reason
    FROM (${providerCommitments}) WHERE (held OR amount IS NULL)
      AND NOT (status = 'pending' AND COALESCE(job_id, '') = ? AND started_at >= ?)
    ORDER BY started_at
  `).all(current?.id ?? "", current?.startedAt != null ? new Date(current.startedAt).toISOString() : "9999");
}

export function reconcileUsage(db: Database.Database, attempt: string, costNanos: number, creditNanos = 0, statementLine?: unknown): void {
  if (!Number.isSafeInteger(creditNanos) || creditNanos < 0 || creditNanos > costNanos) {
    throw new Error("The USD credit cannot exceed the confirmed charge.");
  }
  if (!Number.isSafeInteger(costNanos) || costNanos < 0 || costNanos > 1_000_000_000_000) {
    throw new Error("Enter the confirmed charge as integer USD nanos.");
  }
  db.transaction(() => {
    if (db.prepare(`SELECT 1 FROM agent_jobs WHERE state = 'running'`).get()) {
      throw new Error("Wait for the agent worker to stop before reconciling usage.");
    }
    const changed = db.prepare(`
      INSERT INTO usage_reconciliations (attempt_id, reconciled_at, cost_nanos, estimated_nanos, credit_nanos)
      SELECT attempt_id, ?, ?, CASE WHEN provider='openai' THEN cost_nanos END, ? FROM provider_usage
      WHERE attempt_id = ? AND (
        status IN ('pending', 'unresolved') OR
        (status = 'actual' AND (cost_nanos IS NULL OR provider = 'openai')) OR
        (status = 'actual' AND provider = 'openrouter' AND cost_nanos = ?
          AND (cost_nanos > reserved_cost_nanos OR (billing_account IS NOT NULL AND ? > 0))))
        AND NOT EXISTS (SELECT 1 FROM usage_reconciliations WHERE attempt_id = ?)
    `).run(new Date().toISOString(), costNanos, creditNanos, attempt, costNanos, creditNanos, attempt).changes;
    if (changed !== 1) throw new Error("No unresolved usage with that attempt ID.");
    claimModelCost(db, attempt, { line: statementLine, cost: costNanos, credit: creditNanos });
    db.prepare("UPDATE provider_usage SET status='actual', cost_nanos=? WHERE attempt_id=?").run(costNanos, attempt);
  }).immediate();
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

export function accountedCheckpointRow(db: Database.Database, jobId: string, requestId: string,
  watermark: "response" | "collected-helpers"): number {
  const childRequest = watermark === "collected-helpers" ? db.prepare<[string, string], { requestId: string | null }>(
    `SELECT request_id AS requestId FROM provider_usage
     WHERE job_id=? AND purpose LIKE 'subagent:%' AND status='actual' AND answered=1
     AND rowid > (SELECT rowid FROM provider_usage WHERE request_id=?)
     ORDER BY rowid DESC LIMIT 1`,
  ).get(jobId, requestId)?.requestId : undefined;
  const row = db.prepare(`
    SELECT rowid FROM provider_usage WHERE job_id = ? AND request_id = ? AND status = 'actual'
  `).pluck().get(jobId, childRequest ?? requestId);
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
  account?: string;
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
    const hold = modelUsageHold(this.db, this.live);
    if (hold) throw new InferenceStop("usage", hold);
  }

  remainingAllowance(agentNanos: number) {
    try {
      this.assertResolved();
      const mandate = activeMandate();
      if (!mandate) return agentNanos;
      const now = Date.now();
      return Math.min(agentNanos, remainingFleetUsdNanos(mandate.terms, businessSalesStatus(now), now, this.db));
    } catch {
      return 0;
    }
  }

  reserve<T>(prepare: () => { reservation: Reservation; value: T }, parallel: boolean): T {
    try {
      const { reservation, value } = withUsdReservation(businessSalesStatus, check => this.db.transaction(() => {
        this.assertResolved();
        const prepared = prepare();
        const { provider, reservedCostNanos } = prepared.reservation;
        if (provider !== "chatgpt") check(reservedCostNanos);
        this.insert(prepared.reservation);
        return prepared;
      }).immediate(), this.db);
      if (parallel) this.live.add(reservation.id);
      return value;
    } catch (error) {
      if (error instanceof InsufficientHeadroom) throw new ResourceWait(error.message, error.requiredNanos, "auth");
      if (error instanceof MandateError) throw new InferenceStop("auth", error.message);
      throw error;
    }
  }

  private insert(reservation: Reservation) {
    const { id, startedAt, jobId, purpose, provider, model, reservedCostNanos, reservedTokens, fallbackReason } = reservation;
    this.db.prepare(`INSERT INTO provider_usage
      (attempt_id, started_at, job_id, purpose, provider, model, requested_model, answered, status, reserved_cost_nanos, reserved_tokens, fallback_reason, billing_account)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?, ?, ?)`)
      .run(id, startedAt, jobId ?? null, purpose, provider, model, model, reservedCostNanos, reservedTokens, fallbackReason ?? null,
        reservation.account ? billingDigest(provider, reservation.account) : null);
  }

  release(id: string) {
    this.live.delete(id);
  }

  reject(id: string) {
    this.db.prepare("UPDATE provider_usage SET status = 'rejected' WHERE attempt_id = ? AND status = 'pending'").run(id);
  }

  record(id: string, evidence: AttemptEvidence) {
    const { requestId, reportedModel, inputTokens, outputTokens, cachedTokens, reasoningTokens, costNanos, totalTokens } = evidence;
    this.db.prepare(`UPDATE provider_usage SET reported_request_id = ?, reported_model = ?, input_tokens = ?, output_tokens = ?,
      cached_tokens = ?, reasoning_tokens = ?, cost_nanos = ?, reported_total_tokens = ? WHERE attempt_id = ? AND status='pending'`)
      .run(requestId, reportedModel, inputTokens, outputTokens, cachedTokens, reasoningTokens,
        evidence.kind === "partial" ? costNanos : null, totalTokens, id);
    if (evidence.kind === "partial") return;
    this.db.transaction(() => {
      const provider = this.db.prepare(`UPDATE provider_usage SET status='actual', cost_nanos=?, request_id=reported_request_id,
        model=COALESCE(reported_model, 'unreported') WHERE attempt_id=? AND status='pending' RETURNING provider`).pluck().get(costNanos, id);
      if (provider === "openrouter") claimModelCost(this.db, id);
    }).immediate();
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
