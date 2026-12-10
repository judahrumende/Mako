import type { ProviderId } from "../local-config.js";
import type { SubagentRunner } from "../state/subagents.js";
import type { BoundedModelOption, InferenceStop, OpenRouterClient, SubagentCapability } from "./openrouter.js";

type SelectionEvidence = {
  requiredCapabilities: SubagentCapability[];
  excludedProviders: { provider: ProviderId; reason: string }[];
  reason: string;
};

export type SubagentSelection = SelectionEvidence & (
  { status: "selected"; candidate: BoundedModelOption } |
  { status: "blocked"; candidate: BoundedModelOption | null; kind: InferenceStop["kind"] }
);

export function selectSubagentModel({ inference, runner, authorizedProviders, fileAccess }: {
  inference: OpenRouterClient;
  runner: SubagentRunner;
  authorizedProviders: ProviderId[];
  fileAccess: "none" | "read" | "write";
}): SubagentSelection {
  const requiredCapabilities: SubagentCapability[] = fileAccess === "none" ? ["text"] : ["text", "workspace-tools"];
  const candidate = inference.boundedModel?.() ?? null;
  const excludedProviders = authorizedProviders.filter(provider => provider !== candidate?.provider).map(provider => ({
    provider,
    reason: provider === "chatgpt" ? "Subscription charges cannot be reserved for automatic subagent work."
      : "No bounded model client is authorized for this conversation job.",
  }));
  const evidence = { requiredCapabilities, candidate, excludedProviders };
  if (!candidate) return { ...evidence, status: "blocked", kind: "budget",
    reason: "No authorized model with a monetary request ceiling is available for a subagent." };
  if (!authorizedProviders.includes(candidate.provider) || candidate.provider !== runner.provider ||
      candidate.model !== runner.model || !candidate.available) {
    return { ...evidence, status: "blocked", kind: "auth", reason: "The authorized paid model is unavailable." };
  }
  if (!requiredCapabilities.every(capability => candidate.capabilities.includes(capability))) {
    return { ...evidence, status: "blocked", kind: "limit", reason: "The authorized model does not support the task's required capabilities." };
  }
  if (Object.values(candidate.priceNanosPerToken).some(price => !Number.isFinite(price) || price <= 0)) {
    return { ...evidence, status: "blocked", kind: "budget", reason: "The authorized model has no known conservative price for this task." };
  }
  if (Math.min(candidate.remainingAllowanceNanos, candidate.requestCeilingNanos) < candidate.minimumReservationNanos) {
    return { ...evidence, status: "blocked", kind: "budget", reason: "The remaining approved allowance cannot cover a bounded subagent request." };
  }
  return { ...evidence, candidate, status: "selected",
    reason: `The only authorized bounded model supports ${fileAccess === "none" ? "text tasks" : `text and workspace ${fileAccess} tools`}. The provider must reserve the request within the parent's remaining allowance before dispatch.` };
}
