import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { agentMail } from "../integrations/agent-mail.js";
import { localHost, sameLocalOrigin, readJsonBody, sendJson, type RouteContext } from "./dashboard-http.js";

export async function agentMailRoutes({ request, response, pathname }: RouteContext): Promise<void | false> {
  if (pathname !== "/api/agent-mail") return false;
  if (request.method === "GET") {
    if (!localHost(request)) return sendJson(response, 403, { error: "Local access only." });
    try {
      return sendJson(response, 200, existsSync(join(fleetDirectory(), "agent-mail.db")) ? agentMail().status() : { configured: false });
    } catch { return sendJson(response, 503, { error: "Agent inbox status is unavailable." }); }
  }
  if (request.method === "POST") {
    if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Request origin was rejected." });
    if (process.env.ARCHIPELAGO_FIXTURE_URL) return sendJson(response, 409, { error: "Live inbox connections are disabled in fixture mode." });
    try {
      const body = await readJsonBody(request, 8192);
      if (!body || typeof body !== "object" || !("endpoint" in body) || !("token" in body) ||
          typeof body.endpoint !== "string" || typeof body.token !== "string") throw new Error();
      return sendJson(response, 200, await agentMail().connect(body.endpoint, body.token));
    } catch {
      return sendJson(response, 400, { error: "Could not verify the gateway. Check its HTTPS address, token, domain routing and Keychain access." });
    }
  }
  return sendJson(response, 405, { error: "Method not allowed." });
}
