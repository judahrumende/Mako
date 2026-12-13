import { textHealth } from "../inference/chatgpt-session.js";
import { openAiKey } from "../inference/openai-session.js";
import { braveSearchSettings } from "../integrations/brave-search.js";
import { businessInboxHealth } from "../integrations/business-sales.js";
import { businessEvidence } from "../integrations/business-mcp.js";
import { gmailHealth } from "../sales-mail.js";
import { connectionEvidence, type ConnectionStatus } from "../connection-evidence.js";
import { privateRead } from "../private-storage.js";

function assess(provider: string, work: string, remedy: string, href: string, read: () => ConnectionStatus | undefined) {
  const base = { provider, work, remedy, href, lastSuccessAt: null, source: null, checkedAt: null };
  try {
    const result = read();
    if (!result) return { ...base, state: "unconfigured" };
    return { ...base, ...result, remedy: result.state === "verified" ? null : remedy };
  } catch {
    return { ...base, state: "unavailable" };
  }
}

function usesBusinessTools() {
  try {
    return privateRead("business-mcp.json") !== undefined || privateRead("business-sales.json") !== undefined;
  } catch {
    return true;
  }
}

export function connectionHealth() {
  const sales = "/work?view=sales";
  const settings = "/settings#connections";
  const brave = assess("Brave Search", "Public research", "Check Brave access", `${sales}#brave-connection`, () => {
    const saved = braveSearchSettings();
    return saved && connectionEvidence("brave", saved.key).status();
  });
  const gmail = assess("Gmail", "Existing email threads", "Check Gmail access", `${sales}#gmail-connection`, gmailHealth);
  const business = usesBusinessTools() || (brave.state === "unconfigured" && gmail.state === "unconfigured");
  return {
    text: assess("ChatGPT", "Subscription replies", "Sign in to ChatGPT", settings, textHealth),
    api: assess("OpenAI API", "Capped jobs and delegated work", "Check the API key", settings, () => {
      const key = openAiKey();
      return key ? connectionEvidence("openai", key).status() : undefined;
    }),
    search: business ? assess("Tavily", "Sales discovery", "Review discovery in Sales", `${sales}#sales-connections`,
      () => businessEvidence()?.status()) : brave,
    mailbox: business ? assess("AgentMail", "Sales email and reply checks", "Review the inbox in Sales",
      `${sales}#sales-connections`, businessInboxHealth) : gmail,
    ...(business && brave.state !== "unconfigured" && { brave }),
    ...(business && gmail.state !== "unconfigured" && { gmail }),
  };
}
