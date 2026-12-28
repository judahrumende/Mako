import { commandEvidenceEnabled } from "../conversations/command-disclosure.js";
import { fundingOwner } from "./command-decision-routes.js";
import { fundingDecisions, linkFundingDecisions } from "../conversations/command-decisions.js";
import { comparisonsEnabled } from "../conversations/command-comparison.js";
import { allocationStatus, type AllocationAuthority } from "../conversations/command-approval.js";
import { CommandRejection, localCommandsEnabled } from "../conversations/command-records.js";
import { chiefOverview, chiefProfile, chiefConversations, saveChiefProfile } from "./chief-service.js";
import { agentConversations, agentConversation, searchChiefConversations } from "../conversations/history.js";
import { updateAgentConversation, submitAgentMessage, submitAutomaticAgentMessage } from "../conversations/conversation-admission.js";
import { ConversationInputError, ConversationRejected, ownerMessageReceipt, unconfirmedConversationChange } from "../conversations/conversation-records.js";
import { dashboardRunsEnabled, localReadOrMutation, readJsonBody, sendJson, type RouteContext } from "./dashboard-http.js";

type ConversationRoute = { agentId: string } & (
  { kind: "list" | "automatic" } | { kind: "selected" | "message" | "receipt"; id: string }
);

function conversationRoute(pathname: string, chiefAlias: boolean): ConversationRoute | undefined {
  if (chiefAlias) {
    const agentId = "chief-of-staff";
    if (pathname === "/api/chief/conversations") return { agentId, kind: "list" };
    if (pathname === "/api/chief/conversations/messages") return { agentId, kind: "automatic" };
    const receipt = /^\/api\/chief\/conversations\/messages\/([a-f0-9-]{36})$/i.exec(pathname);
    if (receipt?.[1]) return { agentId, kind: "receipt", id: receipt[1] };
    const chat = /^\/api\/chief\/conversations\/([a-f0-9-]{36})(\/messages)?$/i.exec(pathname);
    if (chat?.[1]) return { agentId, kind: chat[2] ? "message" : "selected", id: chat[1] };
    return undefined;
  }
  const worker = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/conversations(?:(?:\/([a-f0-9-]{36}))?(\/messages)?|\/messages\/([a-f0-9-]{36}))$/i.exec(pathname);
  if (!worker?.[1]) return undefined;
  const [, , id, messages, receipt] = worker;
  if (receipt) return { agentId: worker[1], kind: "receipt", id: receipt };
  if (id) return { agentId: worker[1], kind: messages ? "message" : "selected", id };
  return { agentId: worker[1], kind: messages ? "automatic" : "list" };
}

export async function conversationRoutes(context: RouteContext, authority?: AllocationAuthority): Promise<void | false> {
  const { request, response, pathname, searchParams } = context;
  const childAccess = { ...context, reviews: { request, authority: context.reviewAuthority }, allocations: { request, authority } };
  const chiefAlias = pathname.startsWith("/api/chief/");
  const route = conversationRoute(pathname, chiefAlias);
  if (!chiefAlias && !route) return false;
  if (!localReadOrMutation(request)) return sendJson(response, 403, {
    error: chiefAlias ? "Open your Chief of Staff on this computer." : "Local access only.",
  });
  try {
    if (chiefAlias && pathname === "/api/chief/overview" && request.method === "GET") {
      const overview = chiefOverview(context);
      try {
        const rows = fundingDecisions(fundingOwner(context));
        overview.summary.review += rows.length;
        overview.attention.push(...rows.map(({ title, action, reviewPath }) => ({ title, action, href: reviewPath })));
      } catch { overview.partial = true; overview.summary.complete = false; }
      return sendJson(response, 200, { ...overview, commandEvidence: commandEvidenceEnabled(), localCommands: localCommandsEnabled(), localComparisons: localCommandsEnabled() && comparisonsEnabled(), canSend: dashboardRunsEnabled() });
    }
    if (chiefAlias && pathname === "/api/chief/conversations/search" && request.method === "POST") {
      return sendJson(response, 200, searchChiefConversations(await readJsonBody(request), context));
    }
    if (chiefAlias && pathname === "/api/chief/profile") {
      if (request.method === "GET") return sendJson(response, 200, chiefProfile());
      if (request.method === "POST") return sendJson(response, 200, await saveChiefProfile(await readJsonBody(request, 170_000)));
    }
    if (route) {
      const { agentId, kind } = route;
      if (request.method === "GET") {
        const before = searchParams.get("before") ?? undefined;
        const archivedBefore = searchParams.get("archivedBefore") ?? undefined;
        if (kind === "receipt") return sendJson(response, 200, ownerMessageReceipt(agentId, route.id));
        if (kind === "selected") {
          const chat = agentConversation(agentId, route.id, before, 50, childAccess);
          if (agentId === "chief-of-staff") linkFundingDecisions(fundingOwner(context), chat.messages);
          for (const message of chat.messages) {
            if (!("command" in message) || message.command.operationType !== "wallet_allocation") continue;
            try {
              const allocation = allocationStatus(message.command.operationId, { request, authority });
              Object.assign(message.command, { allocation });
            } catch {
              throw new ConversationRejected("Conversation unavailable.");
            }
          }
          return sendJson(response, 200, chat);
        }
        if (kind === "list") return sendJson(response, 200, chiefAlias
          ? { ...chiefConversations(before, archivedBefore, childAccess), localCommands: localCommandsEnabled() }
          : { ...agentConversations(agentId, before, archivedBefore, childAccess), canSend: dashboardRunsEnabled(),
              ...(agentId === "chief-of-staff" && { localCommands: localCommandsEnabled() }) });
      }
      if (request.method === "POST") {
        if (kind === "list") return sendJson(response, 200, updateAgentConversation(agentId, await readJsonBody(request)));
        if (kind === "automatic" || kind === "message") {
          if (!dashboardRunsEnabled()) return sendJson(response, 409, { rejection: true, error: "Connect an inference provider before sending a message." });
          const data = await readJsonBody(request);
          return sendJson(response, 202, kind === "message"
            ? submitAgentMessage(agentId, route.id, data) : submitAutomaticAgentMessage(agentId, data));
        }
      }
    }
    return sendJson(response, chiefAlias ? 404 : 405, {
      error: chiefAlias ? "Chief of Staff action not found." : "Conversation action unavailable.",
    });
  } catch (error) {
    if (error instanceof CommandRejection) return sendJson(response, error.status, {
      code: error.code, rejection: true, error: error.ownerMessage,
    });
    return sendJson(response, 400, {
      ...(error instanceof ConversationRejected ? { rejection: true } : {}),
      error: error instanceof ConversationInputError ? error.ownerMessage : unconfirmedConversationChange,
    });
  }
}
