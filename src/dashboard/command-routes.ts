import { commandContext, ScopeRejected } from "../conversations/command-scope.js";
import { reconcileDependentReviews } from "../conversations/command-compound.js";
import { stopReview } from "../conversations/command-execution.js";
import { allocationProposal, allocationStatus, changeAllocation, type AllocationAuthority } from "../conversations/command-approval.js";
import { answerChiefCommand } from "../conversations/command-reads.js";
import { chiefCommandReceipt, localCommandsEnabled, CommandRejection, submitChiefCommand } from "../conversations/command-records.js";
import { ConversationRejected, unconfirmedConversationChange } from "../conversations/conversation-records.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteContext } from "./dashboard-http.js";

export async function commandRoutes(access: RouteContext, authority?: AllocationAuthority): Promise<void | false> {
  const { request, response, pathname, searchParams } = access;
  const receipt = /^\/api\/chief\/commands\/([a-f0-9-]{36})$/i.exec(pathname);
  const operation = /^\/api\/chief\/operations\/([a-f0-9-]{36})(?:\/(preview|confirm|cancel))?$/.exec(pathname);
  const context = { request, authority };
  const commandAccess = { ...access, reviews: { request, authority: access.reviewAuthority }, allocations: context };
  const stop = /^\/api\/chief\/operations\/([a-f0-9-]{36})\/stop$/i.exec(pathname);
  if (pathname !== "/api/chief/context" && !stop && !receipt && !operation && pathname !== "/api/chief/commands") return false;
  if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
  let requestId: string | undefined = receipt?.[1];
  try {
    if (stop) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "Use the Stop control." });
      const body = await readJsonBody(request, 1024).catch(() => { throw new ConversationRejected("Choose the review to stop."); });
      return sendJson(response, 200, stopReview(stop[1], body, access));
    }
    if (pathname === "/api/chief/context") {
      if (!localCommandsEnabled()) return sendJson(response, 403, { error: "Local answers are disabled." });
      if (request.method !== "GET") return sendJson(response, 405, { error: "Context is read-only." });
      return sendJson(response, 200, commandContext(searchParams, access));
    }
    if (operation) {
      const [, id, action] = operation;
      if (!action && request.method === "GET") return sendJson(response, 200, allocationStatus(id, context));
      if (!action || request.method !== "POST") return sendJson(response, 405, { error: "Action unavailable." });
      const body = await readJsonBody(request, 1024).catch(() => { throw new ConversationRejected("Use the current review."); });
      const result = changeAllocation(id, action, body, context);
      if (action === "confirm" && result.state === "completed") {
        try { reconcileDependentReviews(access.reviewAuthority, id); }
        catch { /* The dispatcher resumes the durable dependency. */ }
      }
      return sendJson(response, 200, result);
    }
    if (receipt && request.method === "GET") {
      const saved = chiefCommandReceipt(receipt[1], commandAccess);
      return sendJson(response, 200, "operationType" in saved && saved.operationType === "wallet_allocation"
        ? { ...saved, allocation: allocationStatus(saved.operationId, context) } : saved);
    }
    if (!receipt && request.method === "POST") {
      const body = await readJsonBody(request).catch(() => { throw new ConversationRejected("Enter valid command details."); });
      if (body && typeof body === "object" && "requestId" in body && typeof body.requestId === "string" &&
          /^[a-f0-9-]{36}$/i.test(body.requestId)) requestId = body.requestId;
      const proposal = allocationProposal(context);
      const saved = submitChiefCommand(body, (command, at) => proposal(command, at) ?? answerChiefCommand(command, at), access, context);
      return sendJson(response, 200, saved.operationType === "wallet_allocation"
        ? { ...saved, allocation: allocationStatus(saved.operationId, context) } : saved);
    }
    return sendJson(response, 405, { error: "Command action unavailable." });
  } catch (error) {
    const rejected = error instanceof ConversationRejected;
    const message = rejected ? error.ownerMessage : unconfirmedConversationChange;
    const status = error instanceof CommandRejection || error instanceof ScopeRejected ? error.status : rejected ? 400 : 503;
    const code = error instanceof CommandRejection || error instanceof ScopeRejected ? error.code : rejected ? "invalid" : "unconfirmed";
    return sendJson(response, status, { code, requestId: code === "access_denied" ? undefined : requestId, rejection: rejected, retryable: false, message, error: message });
  }
}
