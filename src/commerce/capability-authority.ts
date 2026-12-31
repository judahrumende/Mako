import { createHash } from "node:crypto";
import { approvedModelSpending } from "../inference/approved-model-spending.js";
import type { LoadedAgentConfig } from "../local-config.js";

/** Hash the saved provider and execution limits that a capability must retain. */
export function capabilityPolicyVersion(config: LoadedAgentConfig): string {
  const revision = {
    policy: approvedModelSpending(config),
    providerMode: config.providerMode,
    providerChain: config.providerChain,
    unattended: config.unattended,
    dailyLimitNanos: config.dailyLimitNanos,
    lifetimeLimitNanos: config.lifetimeLimitNanos,
    businessAssignment: config.businessAssignment ?? null,
  };
  return createHash("sha256").update(JSON.stringify(revision)).digest("hex");
}
