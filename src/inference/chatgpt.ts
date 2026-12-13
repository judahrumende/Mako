import { randomUUID } from "node:crypto";
import { requireOnline } from "../state/connectivity.js";
import type { ChatMessage, InferenceToolCall } from "../types.js";
import { chatGptAccess, chatGptStatus, textEvidence } from "./chatgpt-session.js";
import { accessRejected, connectionEvidence } from "../connection-evidence.js";
import { OPENAI_MODEL, openAiKey, openAiStatus } from "./openai-session.js";
import { InferenceStop, ProviderUnavailable, ResourceWait, requireModelAuthority, type ProviderClient, type ProviderRequestContext } from "./client.js";
import { ProviderUsageLedger, checkMonthlySpendingReservation, remainingMonthlyAllowance, type MonthlyBudget } from "../state/provider-usage.js";

export class PrimaryUnavailable extends ProviderUnavailable {}
export class RequestCeilingExceeded extends PrimaryUnavailable {}

// Luna Standard rates, using the higher cache-write input rate as a
// conservative upper bound. This excludes taxes and other account charges.
const inputNanos = 125;
const outputNanos = 500;
const minimumPaidOutputTokens = 16;
export const minimumReservationNanos = inputNanos + minimumPaidOutputTokens * outputNanos;

export function draftReservationNanos(messages: ChatMessage[]) {
  const input = { model: OPENAI_MODEL, input: responseInput(messages) };
  // Budget one token per serialized byte locally. Dispatch still requires the provider count.
  return Buffer.byteLength(JSON.stringify(input)) * inputNanos + minimumPaidOutputTokens * outputNanos;
}

function workerStopped(worker: AbortSignal | undefined, request: AbortSignal) {
  return worker?.aborted && request.reason === worker.reason;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new InferenceStop("usage", "ChatGPT did not report token usage.");
  }
  return value;
}

function optionalCount(value: unknown): number | string | null {
  if (value == null) return null;
  if (typeof value === "number" || typeof value === "string") return value;
  throw new TypeError("Invalid reported token detail.");
}

function responseInput(messages: ChatMessage[]) {
  const input: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      input.push({ type: "function_call_output", call_id: message.tool_call_id, output: message.content });
      continue;
    }
    if (message.content) input.push({ role: message.role === "system" ? "developer" : message.role, content: message.content });
    for (const call of message.tool_calls ?? []) {
      input.push({ type: "function_call", call_id: call.id, name: call.function.name,
        namespace: "workspace", arguments: call.function.arguments });
    }
  }
  return input;
}

async function completedResponse(response: Response, onText?: (delta: string) => void) {
  if (!response.body) throw new InferenceStop("transport", "ChatGPT returned no response stream.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      if (buffer.length > 2_000_000) throw new InferenceStop("limit", "ChatGPT stream exceeded the local response limit.");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        const event = record(JSON.parse(data));
        if (event.type === "response.output_text.delta" && typeof event.delta === "string") onText?.(event.delta);
        if (event.type === "response.completed" || event.type === "response.incomplete") return record(event.response);
        if (event.type === "response.failed" || event.type === "error") {
          const error = record(record(event.response).error);
          throw new InferenceStop(
            String(error.code).startsWith("subscription_sharing_usage_") ? "budget" : "transport",
            "ChatGPT did not complete the request. Check your plan usage before retrying.",
          );
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  throw new InferenceStop("transport", "ChatGPT response ended before completion.");
}

type ResponseOptions = ProviderRequestContext & {
  onText?: (delta: string) => void;
  requestedModel?: string;
};

export function createChatGpt(options: ResponseOptions, fallbackReason?: string): ProviderClient {
  return createResponses(options, undefined, fallbackReason);
}

export function createOpenAi(options: ResponseOptions, budget: MonthlyBudget, fallbackReason?: string): ProviderClient {
  return createResponses(options, budget, fallbackReason);
}

function createResponses(options: ResponseOptions, paid?: MonthlyBudget, fallbackReason?: string): ProviderClient {
  const { db, jobBudget, jobId, signal, transport = fetch } = options;
  const provider = paid ? "openai" : "chatgpt";
  const label = paid ? "OpenAI API" : "ChatGPT";
  const ledger = new ProviderUsageLedger(db);
  return {
    getDefaultModel: () => paid ? OPENAI_MODEL : options.requestedModel ?? chatGptStatus().model ?? "ChatGPT",
    setLowComputeMode: () => {},
    boundedModel: paid ? () => ({
      provider: "openai", model: OPENAI_MODEL, available: openAiStatus().connected,
      capabilities: ["text", "workspace-tools"],
      priceNanosPerToken: { input: inputNanos, output: outputNanos },
      priceBasis: "Luna Standard, conservative cache-write input rate",
      requestCeilingNanos: paid.maxRequestNanos,
      remainingAllowanceNanos: ledger.remainingAllowance(remainingMonthlyAllowance(db, paid)),
      minimumReservationNanos,
      reservation: "token-count",
    }) : undefined,
    async chat(messages, { tools, purpose = "agent_turn", maxTokens = 2048 } = {}) {
      requireOnline();
      ledger.assertResolved();
      options.beforeDispatch?.(provider);
      const credential = paid ? { accessToken: openAiKey(), model: OPENAI_MODEL } : await chatGptAccess(options.requestedModel, signal);
      if (signal?.aborted) throw new InferenceStop("limit", "Worker stopped before dispatch.");
      const { accessToken, model } = credential;
      if (options.requestedModel && options.requestedModel !== model) throw new InferenceStop("auth", "The selected ChatGPT model is no longer available.");
      if (!accessToken) throw new PrimaryUnavailable("auth", "OpenAI API key is not connected.");
      const evidence = "subject" in credential ? textEvidence(credential) : connectionEvidence("openai", accessToken);
      const functions = (tools ?? []).map(tool => ({ type: "function", ...record(record(tool).function), strict: false }));
      const input = {
        model, input: responseInput(messages),
        ...(functions.length ? { tools: [{ type: "namespace", name: "workspace", description: "Approved local workspace tools", tools: functions }] } : {}),
      };
      const inputBytes = Buffer.byteLength(JSON.stringify(input));
      const used = jobBudget?.used();
      if (inputBytes > 80_000 || jobBudget && used &&
          (used.calls >= jobBudget.maxCalls || !paid && used.tokens + inputBytes >= jobBudget.maxTokens)) {
        throw new InferenceStop("limit", "Job chain inference limit reached.");
      }
      const headers = { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" };
      let estimatedInput = inputBytes;
      if (paid) {
        requireModelAuthority("openai", minimumReservationNanos);
        // The token-count endpoint measures the same input and tools before
        // generation. It does not run a model completion.
        const timeout = AbortSignal.timeout(15_000);
        const countSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
        requireOnline();
        const estimate = await transport("https://api.openai.com/v1/responses/input_tokens", {
          method: "POST", redirect: "error", headers, body: JSON.stringify(input),
          signal: countSignal,
        }).catch(() => {
          if (!workerStopped(signal, countSignal)) evidence.record("unavailable", "Token count");
          throw new PrimaryUnavailable("transport", "OpenAI API token count is unavailable.");
        });
        if (!estimate.ok) {
          if (estimate.status === 429) options.rateLimited?.("openai", estimate);
          evidence.record(accessRejected(estimate.status) ? "rejected" : "unavailable", "Token count");
          await estimate.body?.cancel();
          if ([401, 402, 403, 404, 429, 503].includes(estimate.status)) {
            throw new PrimaryUnavailable("budget", `OpenAI API token count returned HTTP ${estimate.status}.`, estimate.status === 429 ? "definitive-throttle" : undefined);
          }
          throw new InferenceStop("transport", `OpenAI API token count returned HTTP ${estimate.status}.`);
        }
        try {
          estimatedInput = count(record(await estimate.json()).input_tokens);
        } catch (error) {
          if (!workerStopped(signal, countSignal)) evidence.record("unavailable", "Token count");
          throw error;
        }
        if (estimatedInput > 120_000) throw new InferenceStop("limit", "OpenAI input exceeds the local token limit.");
      }
      const attempt = randomUUID();
      if (signal?.aborted) throw new InferenceStop("limit", "Worker stopped before dispatch.");
      const { outputLimit, reserved } = ledger.reserve(() => {
        requireOnline();
        options.beforeDispatch?.(provider);
        const latest = jobBudget?.used();
        let outputLimit = Math.max(1, Math.min(2048, maxTokens));
        if (jobBudget && latest) {
          if (latest.calls >= jobBudget.maxCalls) throw new InferenceStop("limit", "Job chain inference limit reached.");
          outputLimit = Math.min(outputLimit, jobBudget.maxTokens - latest.tokens - estimatedInput);
          if (outputLimit < (paid ? minimumPaidOutputTokens : 1)) throw new InferenceStop("limit", "Job chain has insufficient tokens for another request.");
        }
        if (paid) {
          outputLimit = Math.min(outputLimit, Math.floor((paid.maxRequestNanos - estimatedInput * inputNanos) / outputNanos));
          if (outputLimit < minimumPaidOutputTokens) throw new RequestCeilingExceeded("budget", "OpenAI API request would exceed its configured limit.");
        }
        const reserved = paid ? estimatedInput * inputNanos + outputLimit * outputNanos : null;
        if (paid && reserved !== null) {
          requireModelAuthority("openai", reserved);
          try {
            checkMonthlySpendingReservation(db, paid, reserved);
          } catch (error) {
            if (error instanceof ResourceWait) throw error;
            if (error instanceof InferenceStop && error.kind === "budget") throw new PrimaryUnavailable("budget", error.message);
            throw error;
          }
        }
        return { value: { outputLimit, reserved }, reservation: { id: attempt, startedAt: new Date().toISOString(), jobId, purpose, provider, model,
          account: "subject" in credential ? credential.subject : accessToken,
          reservedCostNanos: reserved, reservedTokens: paid ? estimatedInput + outputLimit : null, fallbackReason } };
      }, Boolean(paid));
      const timeout = AbortSignal.timeout(90_000);
      const responseSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let limitReached = false;
      try {
        const response = await transport("https://api.openai.com/v1/responses", {
          method: "POST", redirect: "error", headers,
          body: JSON.stringify({ ...input, store: false, stream: true, ...(paid ? { max_output_tokens: outputLimit, service_tier: "default", reasoning: { effort: "none" } } : {}) }),
          signal: responseSignal,
        });
        if (!response.ok) {
          if ([400, 401, 402, 403, 404, 422, 429].includes(response.status)) ledger.reject(attempt);
          if (response.status === 429) options.rateLimited?.(provider, response);
          await response.body?.cancel();
          const kind = accessRejected(response.status) ? "auth" :
            response.status === 402 || response.status === 429 ? "budget" : "transport";
          if ([401, 402, 403, 404, 429].includes(response.status)) {
            throw new PrimaryUnavailable(kind, `${label} returned HTTP ${response.status}.`, response.status === 429 ? "definitive-throttle" : undefined);
          }
          throw new InferenceStop(kind, `${label} returned HTTP ${response.status}.`);
        }
        const data = await completedResponse(response, purpose === "agent_turn" ? options.onText : undefined);
        const usage = record(data.usage);
        const inputTokens = count(usage.input_tokens);
        const output = count(usage.output_tokens);
        if (typeof data.id !== "string" || typeof data.model !== "string") throw new InferenceStop("usage", "ChatGPT response identity was missing.");
        if (paid && data.model !== OPENAI_MODEL) {
          throw new InferenceStop("usage", "OpenAI API returned an unexpected model.");
        }
        const cost = paid ? inputTokens * inputNanos + output * outputNanos : null;
        ledger.record(attempt, { kind: "accounted", requestId: data.id, reportedModel: data.model,
          inputTokens, outputTokens: output, costNanos: cost, totalTokens: inputTokens + output,
          cachedTokens: optionalCount(record(usage.input_tokens_details).cached_tokens),
          reasoningTokens: optionalCount(record(usage.output_tokens_details).reasoning_tokens) });
        if (paid && (cost === null || reserved === null || cost > reserved)) {
          throw new InferenceStop("usage", "OpenAI API exceeded its reservation or returned an unexpected model. Review billing before continuing.");
        }
        limitReached = data.status === "incomplete" || Boolean(jobBudget && jobBudget.used().tokens > jobBudget.maxTokens);
        if (limitReached) throw new InferenceStop("limit", data.status === "incomplete"
          ? `${label} reached its response limit.` : "ChatGPT exceeded the job token limit.");
        const calls: InferenceToolCall[] = [];
        const text: string[] = [];
        for (const item of Array.isArray(data.output) ? data.output.map(record) : []) {
          if (item.type === "message" && Array.isArray(item.content)) {
            for (const part of item.content.map(record)) {
              if (part.type === "output_text" && typeof part.text === "string") text.push(part.text);
            }
          }
          if (item.type === "function_call" && typeof item.call_id === "string" &&
              typeof item.name === "string" && typeof item.arguments === "string" && item.namespace === "workspace") {
            calls.push({ id: item.call_id, type: "function", function: { name: item.name, arguments: item.arguments } });
          }
        }
        if (!text.length && !calls.length || calls.length > 10) throw new InferenceStop("transport", "ChatGPT did not return a usable answer.");
        ledger.answer(attempt);
        evidence.record("verified", "Model response");
        return { id: data.id, model: data.model, message: { role: "assistant", content: text.join("\n") },
          toolCalls: calls, usage: { promptTokens: inputTokens, completionTokens: output, totalTokens: inputTokens + output }, finishReason: "stop" };
      } catch (error) {
        if (limitReached) evidence.record("verified", "Model response");
        else if (!workerStopped(signal, responseSignal)) {
          evidence.record(error instanceof InferenceStop && error.kind === "auth" ? "rejected" : "unavailable", "Model response");
        }
        const message = error instanceof InferenceStop ? error.message : `${label} request failed.`;
        const unresolved = ledger.fail(attempt, message);
        if (unresolved) throw new InferenceStop("usage", `${label} request outcome needs reconciliation.`);
        throw error instanceof InferenceStop ? error : new InferenceStop("transport", message);
      } finally {
        ledger.release(attempt);
      }
    },
  };
}
