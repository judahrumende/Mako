import { commandContext, ScopeRejected } from "../conversations/command-scope.js";
import { chiefCommandReceipt, localCommandsEnabled, CommandRejection, submitChiefCommand } from "../conversations/command-records.js";
import { ConversationRejected, unconfirmedConversationChange } from "../conversations/conversation-records.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteContext } from "./dashboard-http.js";

export async function commandRoutes({ request, response, pathname, searchParams }: RouteContext): Promise<void | false> {
  const receipt = /^\/api\/chief\/commands\/([a-f0-9-]{36})$/i.exec(pathname);
  const context = pathname === "/api/chief/context";
  if (!context && !receipt && pathname !== "/api/chief/commands") return false;
  if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
  let requestId: string | undefined = receipt?.[1];
  try {
    if (context) {
      if (!localCommandsEnabled()) return sendJson(response, 403, { error: "Local answers are disabled." });
      if (request.method !== "GET") return sendJson(response, 405, { error: "Context is read-only." });
      return sendJson(response, 200, commandContext(searchParams));
    }
    if (receipt && request.method === "GET") return sendJson(response, 200, chiefCommandReceipt(receipt[1]));
    if (!receipt && request.method === "POST") {
      const body = await readJsonBody(request).catch(() => { throw new ConversationRejected("Enter valid command details."); });
      if (body && typeof body === "object" && "requestId" in body && typeof body.requestId === "string" &&
          /^[a-f0-9-]{36}$/i.test(body.requestId)) requestId = body.requestId;
      return sendJson(response, 200, submitChiefCommand(body));
    }
    return sendJson(response, 405, { error: "Command action unavailable." });
  } catch (error) {
    const rejected = error instanceof ConversationRejected;
    const message = rejected ? error.ownerMessage : unconfirmedConversationChange;
    const status = error instanceof CommandRejection || error instanceof ScopeRejected ? error.status : rejected ? 400 : 503;
    const code = error instanceof CommandRejection || error instanceof ScopeRejected ? error.code : rejected ? "invalid" : "unconfirmed";
    return sendJson(response, status, { code, requestId, rejection: rejected, retryable: false, message, error: message });
  }
}
