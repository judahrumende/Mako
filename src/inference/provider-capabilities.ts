import type { LoadedAgentConfig } from "../local-config.js";
import { openRouterKeySource, readOpenRouterKey } from "../agent/provider.js";
import { approvedModelSpending } from "./approved-model-spending.js";
import { openAiStatus } from "./openai-session.js";

type CredentialAvailability = { source: "managed" | "external"; configured: boolean };

export function providerCapabilities(config: LoadedAgentConfig, directory: string) {
  const policy = approvedModelSpending(config);
  const monetary = policy.monetary;
  const fixture = Boolean(process.env.ARCHIPELAGO_FIXTURE_URL);
  let credential: CredentialAvailability | undefined;
  let monetaryReason = "";
  if (monetary?.provider === "openrouter") {
    if (!fixture) {
      if (process.env.ARCHIPELAGO_ALLOW_PAID !== "1") monetaryReason = "Paid OpenRouter inference is off.";
      else {
        const source = openRouterKeySource(config).kind === "managed" ? "managed" : "external";
        try {
          credential = { source, configured: Boolean(readOpenRouterKey(config, directory)) };
          if (!credential.configured) monetaryReason = "Connect this agent's OpenRouter key.";
        } catch {
          credential = { source, configured: false };
          monetaryReason = source === "managed" ? "Connect this agent's OpenRouter key." : "OpenRouter connection unavailable.";
        }
      }
    }
  } else if (monetary?.provider === "openai") {
    if (fixture) monetaryReason = "Unavailable in the local fixture.";
    else if (monetary.budget.maxRequestNanos <= 0) monetaryReason = "No approved OpenAI API spending limit.";
    else {
      credential = { source: "managed", configured: openAiStatus().connected };
      if (!credential.configured) monetaryReason = "Connect the OpenAI API backup in Settings.";
    }
  } else monetaryReason = "Not configured for this agent's spending policy.";
  const canAuthorizeWork = !monetaryReason &&
    Boolean(fixture && monetary?.provider === "openrouter" || config.unattended && monetary?.automatic);
  return { policy, monetaryReason, credential, canAuthorizeWork };
}
