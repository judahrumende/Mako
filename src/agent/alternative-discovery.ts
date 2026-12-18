import { braveSearchStatus, searchBraveForResearch } from "../integrations/brave-search.js";
import { researchAllowance } from "../state/conversation-research.js";
import type { FileWorkScope } from "../state/conversation-files.js";
import type { ChildToolScope, ConversationTool } from "./conversation-tools.js";

export function alternativeDiscoveryTools(scope: FileWorkScope, beforeRequest: () => void): ConversationTool[] {
  const available = () => researchAllowance().enabled && braveSearchStatus().configured;
  return [{
    definition: { type: "function", function: {
      name: "find_free_alternatives",
      description: "Search for public free or open-source alternatives to a generic capability when a service is blocked or requires payment. Results are unverified discovery only. Read the returned source IDs with web_read before making claims about price, terms or eligibility. This tool cannot register, send, pay or bypass restrictions.",
      parameters: { type: "object", additionalProperties: false, required: ["capability"],
        properties: { capability: { type: "string" } } },
    } },
    advertised: available(),
    inheritable: available,
    run: async (raw: string, child?: ChildToolScope) => {
      let capability: unknown;
      try {
        const input = raw.length <= 300 ? JSON.parse(raw) as Record<string, unknown> : null;
        if (!input || Object.keys(input).length !== 1) throw new Error();
        capability = input.capability;
      } catch { return JSON.stringify({ status: "blocked", detail: "Provide a generic public capability." }); }
      if (typeof capability !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9 -]{0,99}$/.test(capability.trim()) ||
          !available()) return JSON.stringify({ status: "blocked", detail: "Authorized public research is unavailable or the capability is invalid. Ask the Owner to review the blocker." });
      const query = capability.trim() + " free open source alternatives official";
      const result = JSON.parse(await searchBraveForResearch(scope, query, beforeRequest, child?.subagentId)) as Record<string, unknown>;
      return JSON.stringify({ ...result, verification: "unverified", next: "Read relevant official pages with web_read and check current limits and terms. No signup or paid action is authorized." });
    },
  }];
}
