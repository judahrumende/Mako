import type { AgentConfig } from "../local-config.js";
import type { MonthlyBudget } from "./openrouter.js";

export const openAiLimits = {
  monthlyLimitNanos: 10_000_000_000,
  maxRequestNanos: 20_000_000,
};

type MonetaryProvider =
  | { provider: "openai"; budget: MonthlyBudget; automatic: boolean }
  | { provider: "openrouter"; automatic: boolean };

export type ApprovedModelSpending = {
  preferred: "chatgpt" | "openrouter";
  monetary: MonetaryProvider | null;
};

export function reviewedJobProvider(policy: ApprovedModelSpending) {
  return policy.monetary?.provider ?? policy.preferred;
}

export function approvedModelSpending(config: AgentConfig): ApprovedModelSpending {
  if (config.providerChain.includes("openai")) {
    const monthlyLimitNanos = config.monthlyLimitNanos ?? config.lifetimeLimitNanos;
    const approvedPlanLimitNanos = config.businessAssignment
      ? config.businessAssignment.workerCapUsdCents * 10_000_000 : undefined;
    const maxRequestNanos = Math.min(monthlyLimitNanos, approvedPlanLimitNanos ?? monthlyLimitNanos,
      config.unattended ? config.unattended.maxRequestNanos : openAiLimits.maxRequestNanos);
    return {
      preferred: "chatgpt",
      monetary: { provider: "openai", budget: { monthlyLimitNanos, approvedPlanLimitNanos, maxRequestNanos },
        automatic: Boolean(config.unattended) && maxRequestNanos > 0 },
    };
  }
  if (config.providerChain.includes("openrouter")) {
    return { preferred: "openrouter", monetary: { provider: "openrouter", automatic: config.unattended !== false } };
  }
  return { preferred: "chatgpt", monetary: null };
}
