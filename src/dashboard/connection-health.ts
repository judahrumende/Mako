import { textHealth } from "../inference/chatgpt-session.js";
import { openAiKey } from "../inference/openai-session.js";
import { braveSearchSettings } from "../integrations/brave-search.js";
import { businessInboxHealth } from "../integrations/business-sales.js";
import { businessEvidence } from "../integrations/business-mcp.js";
import { gmailHealth } from "../sales-mail.js";
import { connectionEvidence, type ConnectionProvider, type ConnectionStatus } from "../connection-evidence.js";
import { privateRead } from "../private-storage.js";

type ConnectionDescriptor = {
  id: ConnectionProvider;
  provider: string;
  work: string;
  remedy: string;
  href: string;
};

function assess(connection: ConnectionDescriptor, read: () => ConnectionStatus | undefined) {
  const base = { ...connection, lastSuccessAt: null, source: null, checkedAt: null };
  try {
    const result = read();
    if (!result) return { ...base, state: "unconfigured" };
    return { ...base, ...result, remedy: result.state === "verified" ? null : connection.remedy };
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
  const brave = assess({ id: "brave", provider: "Brave Search", work: "Public research",
    remedy: "Check Brave access", href: `${sales}#brave-connection` }, () => {
    const saved = braveSearchSettings();
    return saved && connectionEvidence("brave", saved.key).status();
  });
  const gmail = assess({ id: "gmail", provider: "Gmail", work: "Existing email threads",
    remedy: "Check Gmail access", href: `${sales}#gmail-connection` }, gmailHealth);
  const business = usesBusinessTools() || (brave.state === "unconfigured" && gmail.state === "unconfigured");
  return {
    text: assess({ id: "chatgpt", provider: "ChatGPT", work: "Subscription replies",
      remedy: "Sign in to ChatGPT", href: settings }, textHealth),
    api: assess({ id: "openai", provider: "OpenAI API", work: "Capped jobs and delegated work",
      remedy: "Check the API key", href: settings }, () => {
      const key = openAiKey();
      return key ? connectionEvidence("openai", key).status() : undefined;
    }),
    search: business ? assess({ id: "tavily", provider: "Tavily", work: "Sales discovery",
      remedy: "Review discovery in Sales", href: `${sales}#sales-connections` }, () => businessEvidence()?.status()) : brave,
    mailbox: business ? assess({ id: "agentmail", provider: "AgentMail", work: "Sales email and reply checks",
      remedy: "Review the inbox in Sales", href: `${sales}#sales-connections` }, businessInboxHealth) : gmail,
    ...(business && brave.state !== "unconfigured" && { brave }),
    ...(business && gmail.state !== "unconfigured" && { gmail }),
  };
}
