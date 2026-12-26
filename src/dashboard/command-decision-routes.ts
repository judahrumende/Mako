import { CommandRejection } from "../conversations/command-records.js";
import { declineFunding, fundingDecisions, fundingDetail } from "../conversations/command-decisions.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteContext, type RouteHandler } from "./dashboard-http.js";

export function fundingOwner({ request, decisionOwner }: RouteContext) {
  if (!decisionOwner || !localReadOrMutation(request) ||
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "") ||
      Object.keys(request.headers).some(key => /^(forwarded$|via$|x-forwarded|x-real-ip|x-original-|x-mako-|x-archipelago-|cf-connecting-ip|true-client-ip)/i.test(key)) ||
      request.headers["sec-fetch-site"] && request.headers["sec-fetch-site"] !== "same-origin") return;
  return decisionOwner(request);
}

export const decisionRoutes: RouteHandler = async context => {
  const { request, response, pathname } = context;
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
