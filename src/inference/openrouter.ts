import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { ChatMessage, InferenceClient, InferenceOptions, InferenceResponse, InferenceToolCall } from "../types.js";

export const OPENROUTER_MODEL = "z-ai/glm-5.3-flash";
const OPENROUTER_MODEL_SNAPSHOT = "z-ai/glm-5.3-flash-20260826";
const API = "https://openrouter.ai/api/v1/";
const NANOS_PER_USD = 1_000_000_000;
const maxPrice = { prompt: 0.0356, completion: 0.0815 };

export class InferenceStop extends Error {
  constructor(
    readonly kind: "auth" | "budget" | "usage" | "transport" | "limit",
    message: string,
  ) {
    super(message);
  }
}

export class ProviderUnavailable extends InferenceStop {}

export interface OpenRouterOptions {
  db: Database.Database;
  apiKey?: string;
  dailyLimitNanos: number;
  lifetimeLimitNanos: number;
  jobId?: string;
  jobBudget?: {
    maxCalls: number;
    maxTokens: number;
    used: () => { calls: number; tokens: number };
  };
  transport?: typeof fetch;
  signal?: AbortSignal;
  verifyCap?: boolean;
  requestCeilingNanos?: number;
  boundRequestCost?: boolean;
}

type ChatOptions = Omit<InferenceOptions, "tools"> & {
  tools?: unknown[];
  purpose?: string;
  toolChoice?: "auto" | "none" | "required" | Record<string, unknown>;
  responseFormat?: { type: "json_object" | "text" };
};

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

function spendingTotals(db: Database.Database, maximumRequest: number) {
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

export interface JobAttempt {
  id: string; provider: string; purpose: string; status: string; startedAt: string;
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
  return db.prepare(`
    SELECT attempt_id AS attemptId, job_id AS jobId, started_at AS startedAt, status, provider
    FROM provider_usage WHERE (status IN ('pending', 'unresolved')
      OR (status = 'actual' AND cost_nanos IS NULL))
      AND NOT (status = 'pending' AND COALESCE(job_id, '') = ? AND started_at >= ?)
    ORDER BY started_at
  `).all(current?.id ?? "", current?.startedAt != null ? new Date(current.startedAt).toISOString() : "9999");
}

export function reconcileUsage(db: Database.Database, attempt: string, costNanos: number): void {
  if (!Number.isSafeInteger(costNanos) || costNanos < 0 || costNanos > 1_000_000_000_000) {
    throw new Error("Enter the confirmed charge as integer USD nanos.");
  }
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
  }).immediate();
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function toolCalls(value: unknown): InferenceToolCall[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 10) throw new InferenceStop("transport", "Invalid tool calls.");
  return value.map((entry: unknown) => {
    const call = object(entry);
    const fn = object(call.function);
    if (call.type !== "function" || typeof call.id !== "string" ||
        typeof fn.name !== "string" || typeof fn.arguments !== "string") {
      throw new InferenceStop("transport", "Invalid tool call.");
    }
    return { id: call.id, type: "function", function: { name: fn.name, arguments: fn.arguments } };
  });
}

export type SubagentCapability = "text" | "workspace-tools";
export type BoundedModelOption = {
  provider: "openrouter" | "openai";
  model: string;
  available: boolean;
  capabilities: SubagentCapability[];
  priceNanosPerToken: { input: number; output: number };
  priceBasis: string;
  requestCeilingNanos: number;
  remainingAllowanceNanos: number;
  minimumReservationNanos: number;
  reservation: "request-ceiling" | "token-count";
};

export interface OpenRouterClient extends InferenceClient {
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<InferenceResponse>;
  boundedModel?: () => BoundedModelOption;
}

export function createOpenRouter(options: OpenRouterOptions): OpenRouterClient {
  const { db, apiKey, dailyLimitNanos, lifetimeLimitNanos, requestCeilingNanos, jobId, transport = fetch, signal } = options;
  const budget = options.jobBudget;
  initializeUsage(db);
  const live = new Set<string>();
  const reserve = db.transaction((id: string, purpose: string, requestedOutput: number, inputBytes: number) => {
    assertUsageResolved(db, live);
    const total = readUsage(db);
    const now = new Date().toISOString();
    const today = readUsage(db, now.slice(0, 10));
    if (today.costNanos >= dailyLimitNanos || total.costNanos >= lifetimeLimitNanos) {
      throw new InferenceStop("budget", "Agent inference budget exhausted.");
    }
    if (requestCeilingNanos !== undefined) {
      checkSpendingReservation(db, { dailyLimitNanos, lifetimeLimitNanos, maxRequestNanos: requestCeilingNanos });
    }
    let maxOutput = requestedOutput;
    if (budget) {
      const used = budget.used();
      if (used.calls >= budget.maxCalls) throw new InferenceStop("limit", "Job chain inference call limit reached.");
      maxOutput = Math.min(maxOutput, budget.maxTokens - used.tokens - inputBytes);
      if (maxOutput < 1) throw new InferenceStop("limit", "Job chain has insufficient tokens for another request.");
    }
    if (options.boundRequestCost && requestCeilingNanos !== undefined) {
      const inputNanos = Math.ceil(inputBytes * maxPrice.prompt * 1000);
      maxOutput = Math.min(maxOutput, Math.floor((requestCeilingNanos - inputNanos) / (maxPrice.completion * 1000)));
      if (maxOutput < 1) throw new InferenceStop("budget", "OpenRouter request would exceed its configured spending ceiling.");
    }
    db.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, requested_model, reserved_cost_nanos, reserved_tokens, answered, status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending')`).run(id, now, jobId ?? null, purpose,
      OPENROUTER_MODEL, OPENROUTER_MODEL, requestCeilingNanos ?? null, inputBytes + maxOutput);
    return maxOutput;
  });
  const mark = db.prepare("UPDATE provider_usage SET status = ? WHERE attempt_id = ? AND status = 'pending'");
  const account = db.prepare(`
    UPDATE provider_usage SET status = 'actual', request_id = ?, reported_request_id = ?, model = ?, reported_model = ?, input_tokens = ?,
      output_tokens = ?, cached_tokens = ?, reasoning_tokens = ?, cost_nanos = ?, reported_total_tokens = ? WHERE attempt_id = ?
  `);
  let checkedKey = false;

  return {
    getDefaultModel: () => OPENROUTER_MODEL,
    setLowComputeMode: () => {},
    boundedModel: options.boundRequestCost && requestCeilingNanos !== undefined ? () => {
      const totals = spendingTotals(db, requestCeilingNanos);
      return {
        provider: "openrouter", model: OPENROUTER_MODEL,
        available: Boolean(apiKey) && (!options.verifyCap || checkedKey),
        capabilities: ["text", "workspace-tools"],
        priceNanosPerToken: { input: maxPrice.prompt * 1000, output: maxPrice.completion * 1000 },
        priceBasis: "Pinned OpenRouter maximum input and output prices",
        requestCeilingNanos,
        remainingAllowanceNanos: Math.max(0, Math.min(dailyLimitNanos - totals.daily, lifetimeLimitNanos - totals.lifetime)),
        minimumReservationNanos: requestCeilingNanos,
        reservation: "request-ceiling",
      };
    } : undefined,
    async chat(messages, { maxTokens = 2048, temperature, tools, purpose = "agent_turn", toolChoice, responseFormat } = {}) {
      if (!apiKey) throw new InferenceStop("auth", "No OpenRouter key configured for this agent.");
      if (options.verifyCap && !checkedKey) {
        const timeout = AbortSignal.timeout(10_000);
        const response = await transport(`${API}key`, {
          headers: { Authorization: `Bearer ${apiKey}` }, redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        }).catch(() => { throw new InferenceStop("transport", "Could not check the OpenRouter key."); });
        if (!response.ok) {
          await response.body?.cancel();
          throw new InferenceStop(response.status === 402 ? "budget" : "auth", "OpenRouter key check failed.");
        }
        const keyBody: unknown = await response.json().catch(() => null);
        const key = object(object(keyBody).data);
        if (typeof key.limit !== "number" || !Number.isFinite(key.limit) || key.limit <= 0 ||
            Math.round(key.limit * NANOS_PER_USD) > lifetimeLimitNanos || key.is_management_key === true) {
          throw new InferenceStop("auth", "Use a non-management OpenRouter key capped at or below this agent's lifetime limit.");
        }
        if (typeof key.limit_remaining !== "number" || !Number.isFinite(key.limit_remaining) || key.limit_remaining <= 0) {
          throw new InferenceStop("budget", "OpenRouter key limit exhausted or unavailable.");
        }
        checkedKey = true;
      }
      const payload = {
        model: OPENROUTER_MODEL, messages, temperature, tools, tool_choice: toolChoice,
        response_format: responseFormat,
        reasoning: { enabled: false },
        usage: { include: true },
        provider: {
          only: ["relace/fp4"],
          allow_fallbacks: false,
          require_parameters: true,
          max_price: maxPrice,
        },
      };
      const inputBytes = Buffer.byteLength(JSON.stringify(payload)) + 128;
      if (inputBytes > 80_000) throw new InferenceStop("limit", "Model input exceeds job limit.");
      const attempt = randomUUID();
      if (signal?.aborted) throw new InferenceStop("limit", "Worker stopped before dispatch.");
      const maxOutput = reserve.immediate(attempt, purpose, Math.max(1, Math.min(2048, maxTokens)), inputBytes);
      if (options.boundRequestCost && requestCeilingNanos !== undefined) live.add(attempt);
      try {
        const timeout = AbortSignal.timeout(45_000);
        const response = await transport(`${API}chat/completions`, {
          method: "POST", redirect: "error",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, max_tokens: maxOutput }),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!response.ok) {
          const kind = response.status === 401 || response.status === 403 ? "auth"
            : response.status === 402 ? "budget" : "transport";
          if ([400, 401, 402, 403, 404, 422, 429].includes(response.status)) mark.run("rejected", attempt);
          await response.body?.cancel();
          if (response.status === 404) throw new ProviderUnavailable(kind, "OpenRouter returned HTTP 404.");
          throw new InferenceStop(kind, `OpenRouter returned HTTP ${response.status}.`);
        }
        const data = object(await response.json());
        const usage = object(data.usage);
        const input = count(usage.prompt_tokens);
        const output = count(usage.completion_tokens);
        const cost = typeof usage.cost === "number" && usage.cost >= 0 ? count(Math.round(usage.cost * NANOS_PER_USD)) : null;
        const providerId = typeof data.id === "string" && data.id ? data.id : null;
        const model = typeof data.model === "string" && data.model ? data.model : null;
        const cached = count(object(usage.prompt_tokens_details).cached_tokens);
        const reasoning = count(object(usage.completion_tokens_details).reasoning_tokens);
        const tokens = count(usage.total_tokens);
        if (input === null || output === null || cost === null || providerId === null) {
          db.prepare(`UPDATE provider_usage SET reported_request_id = ?, reported_model = ?, input_tokens = ?,
            output_tokens = ?, cached_tokens = ?, reasoning_tokens = ?, cost_nanos = ?, reported_total_tokens = ? WHERE attempt_id = ?`)
            .run(providerId, model, input, output, cached, reasoning, cost, tokens, attempt);
          throw new InferenceStop("usage", "OpenRouter response lacked billable usage details.");
        }
        account.run(providerId, providerId, model ?? "unreported", model, input, output, cached, reasoning, cost, tokens, attempt);
        if (requestCeilingNanos !== undefined && cost > requestCeilingNanos) {
          throw new InferenceStop("budget", "Provider charge exceeded the configured request ceiling.");
        }
        if (budget && budget.used().tokens > budget.maxTokens) {
          throw new InferenceStop("limit", "Provider-reported tokens exceeded the job chain limit.");
        }
        if (model !== OPENROUTER_MODEL && model !== OPENROUTER_MODEL_SNAPSHOT) {
          throw new InferenceStop("transport", "OpenRouter did not confirm the configured model.");
        }
        const choice = Array.isArray(data.choices) ? object(data.choices[0]) : {};
        const message = object(choice.message);
        const calls = toolCalls(message.tool_calls);
        if (typeof message.content !== "string" && !calls?.length) {
          throw new InferenceStop("transport", "OpenRouter did not return an assistant message.");
        }
        db.prepare("UPDATE provider_usage SET answered = 1 WHERE attempt_id = ?").run(attempt);
        return {
          id: providerId, model, message: { role: "assistant", content: typeof message.content === "string" ? message.content : "" },
          toolCalls: calls, usage: { promptTokens: input, completionTokens: output, totalTokens: input + output },
          finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : "unknown",
        };
      } catch (error) {
        const unknownCharge = mark.run("unresolved", attempt).changes > 0;
        db.prepare("UPDATE provider_usage SET failure_reason = ? WHERE attempt_id = ?").run(
          error instanceof InferenceStop ? error.message : "OpenRouter request failed.", attempt);
        if (unknownCharge) throw new InferenceStop("usage", "OpenRouter request outcome needs reconciliation.");
        if (error instanceof InferenceStop) throw error;
        throw new InferenceStop("transport", "OpenRouter request failed.");
      } finally {
        live.delete(attempt);
      }
    },
  };
}
