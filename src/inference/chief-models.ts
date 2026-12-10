import type { AgentConfig, ProviderId } from "../local-config.js";
import { chatGptStatus } from "./chatgpt-session.js";
import { credentialStatus } from "./credentials.js";
import { OPENAI_MODEL, openAiStatus } from "./openai-session.js";
import { OPENROUTER_MODEL, InferenceStop } from "./openrouter.js";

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

export function chiefModelCatalog(config: AgentConfig, directory: string) {
  const fixture = Boolean(process.env.ARCHIPELAGO_FIXTURE_URL);
  const options: ModelOption[] = [];
  const openrouter = { provider: "openrouter" as const, model: OPENROUTER_MODEL, effort: "none" as const };
  let openRouterReason = "";
  if (!config.providerChain.includes("openrouter")) openRouterReason = "Not configured for this agent.";
  else if (!fixture && process.env.ARCHIPELAGO_ALLOW_PAID !== "1") openRouterReason = "Paid OpenRouter inference is off.";
  else if (!fixture) {
    try {
      if (!credentialStatus(directory, "openrouter").configured) openRouterReason = "Connect this agent's OpenRouter key.";
    } catch { openRouterReason = "OpenRouter connection unavailable."; }
  }
  options.push(openRouterReason ? { ...openrouter, state: "unavailable", reason: openRouterReason } : { ...openrouter, state: "available" });

  const openai = { provider: "openai" as const, model: OPENAI_MODEL, effort: "none" as const };
  const openAiReason = fixture ? "Unavailable in the local fixture."
    : !config.providerChain.includes("openai") ? "Not configured for this agent's spending policy."
      : !openAiStatus().connected ? "Connect the OpenAI API key in Settings." : "";
  options.push(openAiReason ? { ...openai, state: "unavailable", reason: openAiReason } : { ...openai, state: "available" });

  const chatgpt = chatGptStatus();
  const accountEligible = !config.businessAssignment || config.providerChain.includes("chatgpt");
  const accountModel = chatgpt.model;
  const plan = { provider: "chatgpt" as const, model: accountModel, effort: "default" as const };
  if (fixture) options.push({ ...plan, state: "unavailable", reason: "ChatGPT requests are disabled in the local fixture." });
  else if (!accountEligible) options.push({ ...plan, state: "unavailable", reason: "Not configured for this agent's approved business plan." });
  else if (!chatgpt.connected) options.push({ ...plan, state: "connect", reason: "Connect your ChatGPT account to use its plan." });
  else if (!accountModel) options.push({ ...plan, state: "unavailable", reason: "No eligible account model was recorded." });
  else for (const model of chatgpt.models) options.push({ ...plan, model, state: "available" });
  const defaultProvider = config.providerChain[0]!;
  const defaultModel = defaultProvider === "chatgpt" ? accountModel : defaultProvider === "openai" ? OPENAI_MODEL : OPENROUTER_MODEL;
  return { defaultProvider, defaultModel, options };
}

export function requireChiefModel(selection: ChiefModelSelection, config: AgentConfig, directory: string): void {
  const match = chiefModelCatalog(config, directory).options.find(option =>
    option.provider === selection.provider && option.model === selection.model && option.state === "available");
  if (!match) throw new InferenceStop("auth", "Choose an available model. The selected provider or model is no longer available.");
}
