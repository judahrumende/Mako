import type { LoadedAgentConfig, ProviderId } from "../local-config.js";
import { chatGptStatus } from "./chatgpt-session.js";
import { OPENAI_MODEL } from "./openai-session.js";
import { OPENROUTER_MODEL } from "./openrouter.js";
import { InferenceStop } from "./client.js";
import { providerCapabilities } from "./provider-capabilities.js";

export type ChiefModelSelection = { provider: ProviderId; model: string };
type Effort = "none" | "default";
type ModelOption =
  | (ChiefModelSelection & { effort: Effort; state: "available" })
  | { provider: ProviderId; model: string | null; effort: Effort; state: "connect" | "unavailable"; reason: string };

export function parseChiefModelSelection(value: unknown): ChiefModelSelection | undefined {
  if (value == null) return undefined;
  if (typeof value !== "object" || !("provider" in value) || !("model" in value) ||
      (value.provider !== "openrouter" && value.provider !== "openai" && value.provider !== "chatgpt") ||
      typeof value.model !== "string" || !value.model || value.model.length > 120) {
    throw new Error("Choose a valid model.");
  }
  return { provider: value.provider, model: value.model };
}

export function chiefModelCatalog(config: LoadedAgentConfig, directory: string) {
  const fixture = Boolean(process.env.ARCHIPELAGO_FIXTURE_URL);
  const { policy, monetaryReason, canAuthorizeWork } = providerCapabilities(config, directory);
  const options: ModelOption[] = [];
  const openrouter = { provider: "openrouter" as const, model: OPENROUTER_MODEL, effort: "none" as const };
  if (config.providerMode === "openrouter") {
    options.push(monetaryReason ? { ...openrouter, state: "unavailable", reason: monetaryReason } : { ...openrouter, state: "available" });
  }

  const openai = { provider: "openai" as const, model: OPENAI_MODEL, effort: "none" as const };
  const openAiReason = fixture ? "Unavailable in the local fixture."
    : policy.monetary?.provider !== "openai" ? "Not configured for this agent's spending policy." : monetaryReason;
  options.push(openAiReason ? { ...openai, state: "unavailable", reason: openAiReason } : { ...openai, state: "available" });

  const chatgpt = chatGptStatus();
  const accountEligible = !config.businessAssignment || config.providerMode !== "openrouter";
  const accountModel = chatgpt.model;
  const plan = { provider: "chatgpt" as const, model: accountModel, effort: "default" as const };
  if (fixture) options.push({ ...plan, state: "unavailable", reason: "ChatGPT requests are disabled in the local fixture." });
  else if (!accountEligible) options.push({ ...plan, state: "unavailable", reason: "Not configured for this agent's approved business plan." });
  else if (!chatgpt.connected) options.push({ ...plan, state: "connect", reason: "Connect your ChatGPT account to use its plan." });
  else if (!accountModel) options.push({ ...plan, state: "unavailable", reason: "No eligible account model was recorded." });
  else for (const model of chatgpt.models) options.push({ ...plan, model, state: "available" });
  const defaultProvider = policy.preferred;
  const defaultModel = defaultProvider === "chatgpt" ? accountModel : OPENROUTER_MODEL;
  const fallbackAvailable = policy.monetary?.provider === "openai" && canAuthorizeWork;
  return { defaultProvider, defaultModel, options, canAuthorizeWork, fallbackAvailable };
}

export function requireChiefModel(selection: ChiefModelSelection, config: LoadedAgentConfig, directory: string): void {
  const match = chiefModelCatalog(config, directory).options.find(option =>
    option.provider === selection.provider && option.model === selection.model && option.state === "available");
  if (!match) throw new InferenceStop("auth", "Choose an available model. The selected provider or model is no longer available.");
}
