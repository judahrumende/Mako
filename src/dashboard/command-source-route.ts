import { commandDisclosure } from "../conversations/command-disclosure.js";
import { localReadOrMutation, sameLocalOrigin, sendJson, type RouteContext } from "./dashboard-http.js";

export async function commandSourceRoute(context: RouteContext) {
  const { pathname, searchParams, request, response } = context;
  const route = /^\/api\/chief\/commands\/([a-f0-9-]{36})\/sources\/([a-z_]+)$/i.exec(pathname);
  if (!route) return false as const;
  if (!localReadOrMutation(request) || request.headers.origin && !sameLocalOrigin(request) ||
      request.headers["sec-fetch-site"] === "cross-site") {
    return sendJson(response, 403, { error: "Local access only." });
  }
  if (request.method !== "GET") return sendJson(response, 405, { error: "Evidence is read-only." });
  const missing = () => sendJson(response, 404, { error: "This evidence is unavailable." });
  try {
    const result = commandDisclosure(route[1], route[2], searchParams, context);
    return result ? sendJson(response, 200, result) : missing();
  } catch {
    return missing();
  }
}
