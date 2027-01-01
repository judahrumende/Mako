import { CommandRejection } from "../conversations/command-records.js";
import { declineFunding, fundingDecisions, fundingDetail } from "../conversations/command-decisions.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteContext, type RouteHandler } from "./dashboard-http.js";
import { ordinaryMailOwnerDecisions, providerUsageOwnerDecisions } from "./agent-service.js";

export function fundingOwner({ request, decisionOwner }: RouteContext) {
  return localReadOrMutation(request) ? decisionOwner?.() : undefined;
}

export const decisionRoutes: RouteHandler = async context => {
  const { request, response, pathname } = context;
  if (pathname === "/api/inbox/provider-usage") {
    if (request.method !== "GET") return sendJson(response, 405, { error: "Use GET." });
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
    try { return sendJson(response, 200, providerUsageOwnerDecisions()); }
    catch { return sendJson(response, 503, { error: "Provider usage reviews unavailable." }); }
  }
  if (pathname === "/api/inbox/ordinary-mail") {
    if (request.method !== "GET") return sendJson(response, 405, { error: "Use GET." });
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
    try { return sendJson(response, 200, ordinaryMailOwnerDecisions()); }
    catch { return sendJson(response, 503, { error: "Ordinary mail reviews unavailable." }); }
  }
  const route = /^\/api\/inbox\/funding(?:\/([a-f0-9-]{36})(\/decline)?)?$/.exec(pathname);
  if (!route) return false;
  try {
    if (route[2] && request.method === "POST") {
      const body = await readJsonBody(request).catch(() => null);
      const owner = fundingOwner(context);
      if (!owner) return sendJson(response, 404, { error: "Funding review unavailable." });
      declineFunding(owner, route[1], body);
      return sendJson(response, 200, fundingDetail(owner, route[1]));
    }
    const owner = fundingOwner(context);
    if (route[2] || request.method !== "GET") return sendJson(response, 405, { error: "Use the current review." });
    if (!route[1] && localReadOrMutation(request)) return sendJson(response, 200, { items: fundingDecisions(owner) });
    const detail = owner && fundingDetail(owner, route[1]);
    return detail ? sendJson(response, 200, detail) : sendJson(response, 404, { error: "Funding review unavailable." });
  } catch (error) {
    if (error instanceof CommandRejection) return sendJson(response, error.status, { error: error.ownerMessage });
    return sendJson(response, 503, { error: "Could not check funding reviews." });
  }
};
