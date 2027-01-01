import type Database from "better-sqlite3";
import { InferenceStop } from "../inference/client.js";
import { projectOwnerDecisions, type OwnerDecision } from "../owner-decision-projection.js";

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
    CREATE TABLE IF NOT EXISTS owner_usage_reconciliations (
      agent_id TEXT NOT NULL,
      attempt_id TEXT NOT NULL,
      attempted_at INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('confirmed-charge','confirmed-no-charge','identity-mismatch','inconclusive')),
      PRIMARY KEY (agent_id, attempt_id)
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

export type OwnerUsageReconciliationOutcome = "confirmed-charge" | "confirmed-no-charge" | "identity-mismatch" | "inconclusive";

export function recordOwnerUsageReconciliation(db: Database.Database, agentId: string, attemptId: string,
  outcome: OwnerUsageReconciliationOutcome, attemptedAt = Date.now()): void {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(agentId) || !/^[A-Za-z0-9_-]{1,128}$/.test(attemptId) ||
      !Number.isSafeInteger(attemptedAt) || attemptedAt < 0 || attemptedAt > Date.now() ||
      !["confirmed-charge", "confirmed-no-charge", "identity-mismatch", "inconclusive"].includes(outcome)) {
    throw new Error("Invalid provider usage reconciliation record.");
  }
  db.prepare(`INSERT INTO owner_usage_reconciliations(agent_id,attempt_id,attempted_at,outcome)
    VALUES (?,?,?,?) ON CONFLICT(agent_id,attempt_id) DO UPDATE SET attempted_at=excluded.attempted_at,outcome=excluded.outcome
    WHERE owner_usage_reconciliations.outcome NOT IN ('confirmed-charge','confirmed-no-charge')`)
    .run(agentId, attemptId, attemptedAt, outcome);
}

export type ProviderUsageOwnerDecision = OwnerDecision & {
  agentId: string;
  agentName: string;
  attemptId: string;
  jobId: string | null;
  provider: string;
  startedAt: string;
  outcome?: OwnerUsageReconciliationOutcome;
  attemptedAt?: number;
  costNanos: number | null;
};

export type OwnerUsageReview = {
  attemptId: string;
  jobId: string | null;
  startedAt: string;
  status: AttemptStatus;
  provider: string;
  reservedCostNanos: number | null;
  costNanos: number | null;
  outcome?: OwnerUsageReconciliationOutcome;
  attemptedAt?: number;
};

export function ownerUsageReviews(db: Database.Database, agentId: string,
  current?: { id: string; startedAt: number | null }): OwnerUsageReview[] {
  const history = new Map(db.prepare<[string], { attemptId: string; outcome: OwnerUsageReconciliationOutcome; attemptedAt: number }>(
    "SELECT attempt_id AS attemptId,outcome,attempted_at AS attemptedAt FROM owner_usage_reconciliations WHERE agent_id=?")
    .all(agentId).map(item => [item.attemptId, item]));
  const open = usageToReview(db, current).map(attempt => ({
    ...attempt,
    reservedCostNanos: db.prepare<[string], { value: number | null }>(
      "SELECT reserved_cost_nanos AS value FROM provider_usage WHERE attempt_id=?").get(attempt.attemptId)?.value ?? null,
    costNanos: db.prepare<[string], { value: number | null }>(
      "SELECT cost_nanos AS value FROM provider_usage WHERE attempt_id=?").get(attempt.attemptId)?.value ?? null,
    ...history.get(attempt.attemptId),
  }));
  const completed = db.prepare<[string], OwnerUsageReview>(`SELECT u.attempt_id AS attemptId,u.job_id AS jobId,
      u.started_at AS startedAt,u.status,u.provider,u.reserved_cost_nanos AS reservedCostNanos,u.cost_nanos AS costNanos,
      r.outcome,r.attempted_at AS attemptedAt
    FROM owner_usage_reconciliations r JOIN provider_usage u ON u.attempt_id=r.attempt_id
    WHERE r.agent_id=? AND r.outcome IN ('confirmed-charge','confirmed-no-charge')
      AND u.status='actual' AND u.cost_nanos IS NOT NULL ORDER BY r.attempted_at DESC`).all(agentId);
  const byAttempt = new Map<string, OwnerUsageReview>();
  for (const item of [...open, ...completed]) byAttempt.set(item.attemptId, item);
  return [...byAttempt.values()];
}

const reconciliationLabel: Record<OwnerUsageReconciliationOutcome, string> = {
  "confirmed-charge": "confirmed a charge",
  "confirmed-no-charge": "confirmed no charge",
  "identity-mismatch": "could not match the exact unresolved attempt",
  inconclusive: "could not confirm the charge",
};

export function ownerProviderUsageDecisions(db: Database.Database, agentId: string, agentName: string,
  checkedAt = Date.now(), current?: { id: string; startedAt: number | null }): ProviderUsageOwnerDecision[] {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(agentId) || !agentName.trim() ||
      !Number.isSafeInteger(checkedAt) || checkedAt < 0) return [];
  const records = ownerUsageReviews(db, agentId, current).map(attempt => {
    const reservation = db.prepare<[string], { reservedCostNanos: number | null }>(
      "SELECT reserved_cost_nanos AS reservedCostNanos FROM provider_usage WHERE attempt_id=?").get(attempt.attemptId);
    const reconciliation = attempt.outcome ? { attemptedAt: attempt.attemptedAt!, outcome: attempt.outcome } : undefined;
    const reconciled = attempt.outcome === "confirmed-charge" || attempt.outcome === "confirmed-no-charge";
    const cause = reconciled ? "provider-usage-reconciled" : "provider-usage-unverified";
    const scope = JSON.stringify([agentId, attempt.attemptId]);
    const reserved = reservation?.reservedCostNanos;
    const reservationText = reconciled && attempt.outcome === "confirmed-charge"
      ? `The Owner recorded a confirmed charge of USD ${((attempt.costNanos ?? 0) / 1_000_000_000).toFixed(9)}.`
      : reconciled ? "The Owner recorded provider-confirmed no charge."
      : Number.isSafeInteger(reserved) && reserved! >= 0 && reserved! <= 1_000_000_000_000
      ? `Up to USD ${(reserved! / 1_000_000_000).toFixed(9)} was reserved; the actual charge is unverified.`
      : "Reservation amount is unavailable in the local usage record.";
    const reconciliationText = reconciliation
      ? `Last Owner check: ${reconciliationLabel[reconciliation.outcome]} (${new Date(reconciliation.attemptedAt).toISOString()}).`
      : "Not yet checked by the Owner.";
    return {
      sourceId: `provider-usage:${agentId}:${attempt.attemptId}`, cause, scope, kind: "provider-usage",
      verifiedAt: checkedAt,
      affected: [
        ...(attempt.jobId ? [{ kind: "job", id: attempt.jobId }] : []),
        { kind: "attempt", id: attempt.attemptId },
      ],
      risk: reconciled ? attempt.outcome === "confirmed-no-charge" ? "The Owner recorded a provider-confirmed no-charge result."
        : "The Owner recorded a provider-confirmed charge; this does not assert Job completion."
        : attempt.status === "unresolved" ? "Provider usage is unknown. Do not infer zero cost or successful completion."
        : attempt.status === "pending" ? "Provider usage is still pending. Do not infer zero cost or successful completion."
          : "Usage was recorded, but the provider charge is unverified.",
      reservation: reservationText,
      authority: "Existing Owner provider usage review only; no new spending or approval authority is granted.",
      reconciliation: reconciliationText,
      evidenceNeeded: reconciled ? "No further provider check is needed for this recorded outcome."
        : "Check the provider usage for this exact attempt and enter the confirmed charge. Enter zero only when the provider confirms no charge.",
      action: { label: `Review usage for ${agentName}`, href: `/agents/${agentId}?tab=jobs#reviews` },
      agentId, agentName, attemptId: attempt.attemptId, jobId: attempt.jobId, provider: attempt.provider,
      startedAt: attempt.startedAt,
      outcome: attempt.outcome,
      attemptedAt: attempt.attemptedAt,
      costNanos: attempt.costNanos,
    };
  });
  const projected = projectOwnerDecisions(records);
  const bySource = new Map(records.map(record => [record.sourceId, record]));
  return projected.flatMap(decision => {
    const source = bySource.get(decision.sourceIds[0] ?? "");
    return source ? [{ ...decision, agentId, agentName, attemptId: source.attemptId, jobId: source.jobId,
      provider: source.provider, startedAt: source.startedAt, outcome: source.outcome,
      attemptedAt: source.attemptedAt, costNanos: source.costNanos }] : [];
  });
}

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

export function reconcileUsage(db: Database.Database, attempt: string, costNanos: number, ownerAgentId?: string,
  ownerAttemptedAt = Date.now()): void {
  validateReconciliationCost(costNanos);
  db.transaction(() => {
    if (db.prepare(`SELECT 1 FROM agent_jobs WHERE state = 'running'`).get()) {
      throw new Error("Wait for the agent worker to stop before reconciling usage.");
    }
    const changed = db.prepare(`
      UPDATE provider_usage SET status = 'actual', cost_nanos = ?
      WHERE attempt_id = ? AND (status IN ('pending', 'unresolved') OR (status = 'actual' AND cost_nanos IS NULL))
    `).run(costNanos, attempt).changes;
    if (changed !== 1) throw new Error("No unresolved usage with that attempt ID.");
    db.prepare("INSERT INTO usage_reconciliations VALUES (?, ?, ?)").run(attempt, new Date().toISOString(), costNanos);
    if (ownerAgentId) recordOwnerUsageReconciliation(db, ownerAgentId, attempt,
      costNanos === 0 ? "confirmed-no-charge" : "confirmed-charge", ownerAttemptedAt);
  }).immediate();
}

export function validateReconciliationCost(costNanos: number): void {
  if (!Number.isSafeInteger(costNanos) || costNanos < 0 || costNanos > 1_000_000_000_000) {
    throw new Error("Enter the confirmed charge as integer USD nanos.");
  }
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
