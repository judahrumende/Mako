import type { ProviderId } from "../local-config.js";
import type { SubagentRunner } from "../state/subagents.js";
import type { BoundedModelOption, InferenceStop, ProviderClient, SubagentCapability } from "./client.js";

export type SubagentTaskAccess = {
  browserAccess?: "none" | "scoped";
  fileAccess: "none" | "read" | "write";
  researchAccess: "none" | "public";
  mailAccess: "none" | "draft" | "send";
};
type TaskAccess = { requested: SubagentTaskAccess; grantedTools: string[] };

type SelectionEvidence = {
  requiredCapabilities: SubagentCapability[];
  taskAccess?: TaskAccess;
  excludedProviders: { provider: ProviderId; reason: string }[];
  reason: string;
};

export type SubagentSelection = SelectionEvidence & (
  { status: "selected"; candidate: BoundedModelOption } |
  { status: "blocked"; candidate: BoundedModelOption | null; kind: InferenceStop["kind"] }
);

export function selectSubagentModel({ inference, runner, authorizedProviders, taskAccess }: {
  inference: ProviderClient;
  runner: SubagentRunner;
  authorizedProviders: ProviderId[];
  taskAccess: TaskAccess;
}): SubagentSelection {
  const { grantedTools } = taskAccess;
  const requiredCapabilities: SubagentCapability[] = grantedTools.length ? ["text", "workspace-tools"] : ["text"];
  const candidate = inference.boundedModel?.() ?? null;
  const excludedProviders = authorizedProviders.filter(provider => provider !== candidate?.provider).map(provider => ({
    provider,
    reason: provider === "chatgpt" ? "Subscription charges cannot be reserved for automatic subagent work."
      : "No bounded model client is authorized for this conversation job.",
  }));
  const evidence = { requiredCapabilities, taskAccess, candidate, excludedProviders };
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
  const { fileAccess } = taskAccess.requested;
  const externalTools = grantedTools.some(name => name.startsWith("web_") || name.startsWith("gmail_") || name === "cite_source");
  const abilities = externalTools ? `text and the selected tool calls (${grantedTools.join(", ")})`
    : fileAccess === "none" ? "text tasks" : `text and workspace ${fileAccess} tools`;
  return { ...evidence, candidate, status: "selected",
    reason: `The only authorized bounded model supports ${abilities}. The provider must reserve the request within the parent's remaining allowance before dispatch.` };
}
