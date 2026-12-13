import { randomUUID } from "node:crypto";
import { requireOnline } from "../state/connectivity.js";
import type { InferenceToolCall } from "../types.js";
import { InferenceStop, ProviderUnavailable, requireModelAuthority, type ProviderClient, type ProviderRequestContext } from "./client.js";
import { ProviderUsageLedger, checkSpendingReservation, readUsage, spendingTotals } from "../state/provider-usage.js";

export const OPENROUTER_MODEL = "z-ai/glm-5.3-flash";
const OPENROUTER_MODEL_SNAPSHOT = "z-ai/glm-5.3-flash-20260826";
const API = "https://openrouter.ai/api/v1/";
const NANOS_PER_USD = 1_000_000_000;
const maxPrice = { prompt: 0.0356, completion: 0.0815 };

export interface OpenRouterOptions extends ProviderRequestContext {
  apiKey?: string;
  dailyLimitNanos: number;
  lifetimeLimitNanos: number;
  verifyCap?: boolean;
  requestCeilingNanos?: number;
  boundRequestCost?: boolean;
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

export function createOpenRouter(options: OpenRouterOptions): ProviderClient {
  const { db, apiKey, dailyLimitNanos, lifetimeLimitNanos, requestCeilingNanos, jobId, transport = fetch, signal } = options;
  const budget = options.jobBudget;
  const ledger = new ProviderUsageLedger(db);
  const reserve = (id: string, purpose: string, requestedOutput: number, inputBytes: number) => ledger.reserve(() => {
    requireOnline();
    options.beforeDispatch?.("openrouter");
    requireModelAuthority("openrouter", requestCeilingNanos ?? lifetimeLimitNanos);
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
    if (requestCeilingNanos !== undefined) {
      const inputNanos = Math.ceil(inputBytes * maxPrice.prompt * 1000);
      maxOutput = Math.min(maxOutput, Math.floor((requestCeilingNanos - inputNanos) / (maxPrice.completion * 1000)));
      if (maxOutput < 1) throw new InferenceStop("budget", "OpenRouter request would exceed its configured spending ceiling.");
    }
    return { value: maxOutput, reservation: { id, startedAt: now, jobId, purpose, provider: "openrouter", account: apiKey, model: OPENROUTER_MODEL,
      reservedCostNanos: requestCeilingNanos ?? null, reservedTokens: inputBytes + maxOutput } };
  }, Boolean(options.boundRequestCost && requestCeilingNanos !== undefined));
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
        remainingAllowanceNanos: ledger.remainingAllowance(Math.max(0, Math.min(dailyLimitNanos - totals.daily, lifetimeLimitNanos - totals.lifetime))),
        minimumReservationNanos: requestCeilingNanos,
        reservation: "request-ceiling",
      };
    } : undefined,
    async chat(messages, { maxTokens = 2048, temperature, tools, purpose = "agent_turn", toolChoice, responseFormat } = {}) {
      requireOnline();
      if (!apiKey) throw new InferenceStop("auth", "No OpenRouter key configured for this agent.");
      if (options.verifyCap && !checkedKey) {
        options.beforeDispatch?.("openrouter");
        const timeout = AbortSignal.timeout(10_000);
        const response = await transport(`${API}key`, {
          headers: { Authorization: `Bearer ${apiKey}` }, redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        }).catch(() => { throw new InferenceStop("transport", "Could not check the OpenRouter key."); });
        if (!response.ok) {
          if (response.status === 429) {
            options.rateLimited?.("openrouter", response);
            await response.body?.cancel();
            throw new InferenceStop("budget", "OpenRouter key check throttled.", "definitive-throttle");
          }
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
      const maxOutput = reserve(attempt, purpose, Math.max(1, Math.min(2048, maxTokens)), inputBytes);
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
          if ([400, 401, 402, 403, 404, 422, 429].includes(response.status)) ledger.reject(attempt);
          if (response.status === 429) options.rateLimited?.("openrouter", response);
          await response.body?.cancel();
          if (response.status === 404) throw new ProviderUnavailable(kind, "OpenRouter returned HTTP 404.");
          throw new InferenceStop(kind, `OpenRouter returned HTTP ${response.status}.`, response.status === 429 ? "definitive-throttle" : undefined);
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
        const evidence = { requestId: providerId, reportedModel: model, inputTokens: input, outputTokens: output,
          cachedTokens: cached, reasoningTokens: reasoning, costNanos: cost, totalTokens: tokens };
        if (input === null || output === null || cost === null || providerId === null) {
          ledger.record(attempt, { kind: "partial", ...evidence });
          throw new InferenceStop("usage", "OpenRouter response lacked billable usage details.");
        }
        ledger.record(attempt, { kind: "accounted", ...evidence, requestId: providerId, inputTokens: input, outputTokens: output });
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
        ledger.answer(attempt);
        return {
          id: providerId, model, message: { role: "assistant", content: typeof message.content === "string" ? message.content : "" },
          toolCalls: calls, usage: { promptTokens: input, completionTokens: output, totalTokens: input + output },
          finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : "unknown",
        };
      } catch (error) {
        const unknownCharge = ledger.fail(attempt, error instanceof InferenceStop ? error.message : "OpenRouter request failed.");
        if (unknownCharge) throw new InferenceStop("usage", "OpenRouter request outcome needs reconciliation.");
        if (error instanceof InferenceStop) throw error;
        throw new InferenceStop("transport", "OpenRouter request failed.");
      } finally {
        ledger.release(attempt);
      }
    },
  };
}
