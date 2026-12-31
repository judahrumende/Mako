import type { ReviewAuthority } from "../conversations/command-execution.js";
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
  { kind: "worker-chat" } | { kind: "chief-chat"; modelSelection?: ChiefModelSelection; reviewAuthority?: ReviewAuthority }
);

export type Dispatch =
  | { kind: "queue" }
  | { kind: "dashboard"; requestId: string; prompt: string }
  | ConversationDispatch;

type ExecutionMode =
  | { kind: "queue" }
  | { kind: "review"; selection: ChiefModelSelection }
  | { kind: "capability"; scopeDigest: string }
  | { kind: "text"; origin: "dashboard" | ConversationDispatch["kind"]; selection?: ChiefModelSelection }
  | { kind: "conversation"; scope: FileWorkScope; selection?: ChiefModelSelection };

export function executionMode(dispatch: Dispatch, fileScope: FileWorkScope | undefined): ExecutionMode {
  if (dispatch.kind === "queue") return { kind: "queue" };
  if (dispatch.kind === "dashboard") return { kind: "text", origin: "dashboard" };
  const selection = dispatch.kind === "chief-chat" ? dispatch.modelSelection : undefined;
  if (dispatch.kind === "chief-chat" && dispatch.reviewAuthority && selection && !fileScope) return { kind: "review", selection };
  return fileScope ? { kind: "conversation", scope: fileScope, selection }
    : { kind: "text", origin: dispatch.kind, selection };
}

export function admittedInference({ id, directory, config, policy, mode, unattended, openRouterProvider, active, request }: {
  id: string;
  directory: string;
  config: LoadedAgentConfig;
  policy: ApprovedModelSpending;
  mode: ExecutionMode;
  unattended: boolean;
  openRouterProvider: () => ReturnType<typeof providerOptions>;
  active: () => void;
  request: ProviderRequestContext & { onText?: (delta: string) => void };
}) {
  const selection = "selection" in mode ? mode.selection : undefined;
  if (selection) {
    if (id !== "chief-of-staff") throw new InferenceStop("auth", "Model selection is available only for Chief conversations.");
    requireChiefModel(selection, config, directory);
  }
  const reviewedJob = mode.kind === "text" && mode.origin === "dashboard";
  const bounded = mode.kind !== "text" || reviewedJob && Boolean(policy.monetary);
  const providerId = selection?.provider ?? (reviewedJob ? reviewedJobProvider(policy) : bounded ? policy.monetary?.provider : policy.preferred);
  if (!providerId || bounded && providerId === "chatgpt") {
    throw new InferenceStop("budget", "Workspace file work requires a provider with an approved monetary request limit. ChatGPT plan charges cannot be reserved.");
  }
  const fileWork = mode.kind === "conversation" || mode.kind === "review";
  if (fileWork && !process.env.ARCHIPELAGO_FIXTURE_URL && !config.unattended) {
    throw new InferenceStop("budget", "Approve a request spending ceiling with mako unattended before enabling workspace file work.");
  }
  if (providerId !== "openrouter" && process.env.ARCHIPELAGO_FIXTURE_URL) {
    throw new InferenceStop("auth", "OpenAI inference is unavailable in fixture mode.");
  }
  const paid = policy.monetary?.provider === "openai" ? policy.monetary : undefined;
  if (providerId === "openai") {
    if (!paid || paid.budget.maxRequestNanos <= 0) throw new InferenceStop("budget", "No approved OpenAI API spending limit.");
    if (!openAiStatus().connected) throw new InferenceStop("auth", "Connect the capped OpenAI API backup in Settings.");
    return { providerId, inference: createOpenAi(request, paid.budget) };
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
          return createOpenAi(request, paid.budget, error.message).chat(...args);
        }
      },
    } };
  }
  return { providerId, inference: createOpenRouter({ ...config, ...request, ...openRouterProvider(),
    boundRequestCost: fileWork,
    requestCeilingNanos: (unattended || fileWork) && config.unattended ? config.unattended.maxRequestNanos : undefined }) };
}
