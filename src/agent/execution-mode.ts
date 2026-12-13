import type { LoadedAgentConfig } from "../local-config.js";
import type { FileWorkScope } from "../state/conversation-files.js";
import { reviewedJobProvider, type ApprovedModelSpending } from "../inference/approved-model-spending.js";
import { requireChiefModel, type ChiefModelSelection } from "../inference/chief-models.js";
import { createChatGpt, createOpenAi } from "../inference/chatgpt.js";
import { InferenceStop, ProviderUnavailable, type ProviderRequestContext } from "../inference/client.js";
import { openAiStatus } from "../inference/openai-session.js";
import { createOpenRouter } from "../inference/openrouter.js";
import type { providerOptions } from "./provider.js";

type ConversationDispatch = { requestId: string; prompt: string } & (
  { kind: "worker-chat" } | { kind: "chief-chat"; modelSelection?: ChiefModelSelection }
);

export type Dispatch =
  | { kind: "queue" }
  | { kind: "dashboard"; requestId: string; prompt: string }
  | ConversationDispatch;

type ExecutionMode =
  | { kind: "queue" }
  | { kind: "fallback"; reason: string }
  | { kind: "text"; origin: "dashboard" | ConversationDispatch["kind"]; selection?: ChiefModelSelection }
  | { kind: "conversation"; scope: FileWorkScope; selection?: ChiefModelSelection };

export function executionMode(dispatch: Dispatch, fileScope: FileWorkScope | undefined, fallbackReason?: string): ExecutionMode {
  if (dispatch.kind === "queue") return { kind: "queue" };
  if (dispatch.kind === "dashboard") return { kind: "text", origin: "dashboard" };
  const selection = dispatch.kind === "chief-chat" ? dispatch.modelSelection : undefined;
  if (!selection && !fileScope && fallbackReason) return { kind: "fallback", reason: fallbackReason };
  return fileScope ? { kind: "conversation", scope: fileScope, selection }
    : { kind: "text", origin: dispatch.kind, selection };
}

export function executionProvider(policy: ApprovedModelSpending, mode: ExecutionMode) {
  if (mode.kind === "fallback") return "openai";
  if (mode.kind === "queue") return policy.monetary?.provider;
  if (mode.selection) return mode.selection.provider;
  if (mode.kind === "conversation") return policy.monetary?.provider;
  return mode.origin === "dashboard" ? reviewedJobProvider(policy) : policy.preferred;
}

export function admittedInference({ id, directory, config, policy, mode, unattended, openRouterProvider, active, recordFallback, request, reviewLimit }: {
  id: string;
  directory: string;
  config: LoadedAgentConfig;
  policy: ApprovedModelSpending;
  mode: ExecutionMode;
  unattended: boolean;
  reviewLimit?: number;
  openRouterProvider: () => ReturnType<typeof providerOptions>;
  active: () => void;
  recordFallback: (reason: string) => void;
  request: ProviderRequestContext & { onText?: (delta: string) => void };
}) {
  const selection = mode.kind === "queue" || mode.kind === "fallback" ? undefined : mode.selection;
  if (selection) {
    if (id !== "chief-of-staff") throw new InferenceStop("auth", "Model selection is available only for Chief conversations.");
    requireChiefModel(selection, config, directory);
  }
  const reviewedJob = mode.kind === "text" && mode.origin === "dashboard";
  const bounded = mode.kind !== "text" || reviewedJob && Boolean(policy.monetary);
  const providerId = executionProvider(policy, mode);
  if (reviewLimit !== undefined && providerId !== "openai") throw new InferenceStop("limit", "Objective reviews require capped OpenAI.");
  if (!providerId || bounded && providerId === "chatgpt") {
    throw new InferenceStop("budget", "Workspace file work requires a provider with an approved monetary request limit. ChatGPT plan charges cannot be reserved.");
  }
  const fileWork = mode.kind === "conversation";
  if (fileWork && !process.env.ARCHIPELAGO_FIXTURE_URL && !config.unattended) {
    throw new InferenceStop("budget", "Approve a request spending ceiling with archipelago unattended before enabling workspace file work.");
  }
  if (providerId !== "openrouter" && process.env.ARCHIPELAGO_FIXTURE_URL) {
    throw new InferenceStop("auth", "OpenAI inference is unavailable in fixture mode.");
  }
  const paid = policy.monetary?.provider === "openai" ? policy.monetary : undefined;
  if (providerId === "openai") {
    if (!paid || paid.budget.maxRequestNanos <= 0) throw new InferenceStop("budget", "No approved OpenAI API spending limit.");
    if (mode.kind === "fallback" && !paid.automatic) throw new InferenceStop("auth", "Automatic OpenAI fallback is no longer approved.");
    if (!openAiStatus().connected) throw new InferenceStop("auth", "Connect the capped OpenAI API backup in Settings.");
    const budget = reviewLimit === undefined ? paid.budget
      : { ...paid.budget, maxRequestNanos: Math.min(reviewLimit, paid.budget.maxRequestNanos) };
    return { providerId, inference: createOpenAi(request, budget, mode.kind === "fallback" ? mode.reason : undefined) };
  }
  if (providerId === "chatgpt") {
    const primary = createChatGpt({ ...request, requestedModel: selection?.model });
    if (selection || bounded || !paid?.automatic) return { providerId, inference: primary };
    return { providerId, inference: {
      ...primary,
      async chat(...args: Parameters<typeof primary.chat>) {
        try {
          return await primary.chat(...args);
        } catch (error) {
          if (!(error instanceof ProviderUnavailable) || !openAiStatus().connected) throw error;
          active();
          recordFallback(error.message);
          return createOpenAi(request, paid.budget, error.message).chat(...args);
        }
      },
    } };
  }
  return { providerId, inference: createOpenRouter({ ...config, ...request, ...openRouterProvider(),
    boundRequestCost: fileWork,
    requestCeilingNanos: (unattended || fileWork) && config.unattended ? config.unattended.maxRequestNanos : undefined }) };
}
