import { autopilotLaunchStatus } from "./autopilot-launch.js";
import { beginChatGptSignIn, chatGptStatus, completeChatGptSignIn, refreshChatGptModels } from "../inference/chatgpt-session.js";
import { checkSavedOpenAiKey, openAiStatus, saveOpenAiKey } from "../inference/openai-session.js";
import { withFleetLock, withProviderAccount } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { completeMailSignIn } from "../sales-mail.js";
import { connectorService } from "./connector-service.js";
import { agentPagePattern, proposalPagePattern, chiefChatReturnPattern } from "./dashboard-paths.js";
import { localHost, localReadOrMutation, readJsonBody, sameLocalOrigin, send, sendJson, type RouteContext } from "./dashboard-http.js";

export async function connectionRoutes({ request, response, pathname, searchParams }: RouteContext): Promise<void | false> {
  if (pathname === "/api/connectors" && (request.method === "GET" || request.method === "POST")) {
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Open your workspace on this computer." });
    try {
      return sendJson(response, 200, await connectorService(request.method === "POST" ? await readJsonBody(request, 4096) : undefined,
        `http://${request.headers.host}`));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, request.method === "GET" ? 503 : 400, { error: /^(Choose|Enter|Confirm|Wait)/.test(message)
        ? message : "Could not confirm the shared connection. Review its saved state." });
    }
  }
  if (pathname === "/auth/gmail/callback" && request.method === "GET") {
    if (!localHost(request)) return send(response, 403, "Local callback only.");
    try {
      const redirect = await withFleetLock(fleetDirectory(), "sales", () => completeMailSignIn(searchParams));
      if (!redirect) return send(response, 409, "A connection or sales action is busy. Return to your workspace and try again.");
      response.setHeader("Location", redirect);
      return send(response, 303, "Returning to your workspace.");
    } catch {
      return send(response, 400, "Gmail sign-in could not be completed. Return to your workspace and try again.");
    }
  }
  if (pathname === "/api/autopilot-setup" && request.method === "GET") {
    if (!localHost(request)) return sendJson(response, 403, { error: "Local access only." });
    return sendJson(response, 200, autopilotLaunchStatus());
  }
  if (pathname === "/api/openai" && request.method === "GET") {
    if (!localHost(request)) return sendJson(response, 403, { error: "Local access only." });
    return sendJson(response, 200, openAiStatus());
  }
  if (pathname === "/api/openai/check" && request.method === "POST") {
    if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Request origin was rejected." });
    if (process.env.ARCHIPELAGO_FIXTURE_URL) return sendJson(response, 409, { error: "OpenAI API connections are disabled in fixture mode." });
    try {
      return sendJson(response, 200, await checkSavedOpenAiKey());
    } catch {
      return sendJson(response, 400, { error: "Could not verify saved GPT-6 Luna access. Review the API connection." });
    }
  }
  if (pathname === "/api/openai" && request.method === "POST") {
    if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Request origin was rejected." });
    if (process.env.ARCHIPELAGO_FIXTURE_URL) return sendJson(response, 409, { error: "OpenAI API connections are disabled in fixture mode." });
    try {
      const body = await readJsonBody(request);
      if (!body || typeof body !== "object" || !("key" in body) || typeof body.key !== "string" ||
          body.key.length > 4096) throw new Error("Enter an OpenAI API key.");
      return sendJson(response, 200, await saveOpenAiKey(body.key));
    } catch {
      return sendJson(response, 400, { error: "Could not connect OpenAI API. Check your key, Luna access and whether a job is running." });
    }
  }
  if (pathname === "/api/chatgpt" && request.method === "GET") {
    if (!localHost(request)) return sendJson(response, 403, { error: "Local access only." });
    return sendJson(response, 200, { ...chatGptStatus(), fixture: Boolean(process.env.ARCHIPELAGO_FIXTURE_URL) });
  }
  if (pathname === "/api/chatgpt/models" && request.method === "POST") {
    if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Request origin was rejected." });
    if (process.env.ARCHIPELAGO_FIXTURE_URL || !chatGptStatus().connected) return sendJson(response, 409, { error: "Connect ChatGPT before refreshing models." });
    try {
      const status = await withProviderAccount(fleetDirectory(), "write", refreshChatGptModels);
      if (!status) return sendJson(response, 409, { error: "A job is running. Refresh models after it completes." });
      return sendJson(response, 200, status);
    } catch {
      return sendJson(response, 400, { error: "Could not refresh account models. Try again or reconnect ChatGPT." });
    }
  }
  if (pathname === "/api/chatgpt/sign-in" && request.method === "POST") {
    if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Request origin was rejected." });
    if (process.env.ARCHIPELAGO_FIXTURE_URL) return sendJson(response, 409, { error: "ChatGPT sign-in is disabled in fixture mode." });
    try {
      const body = await readJsonBody(request);
      const returnPath = body && typeof body === "object" && "returnPath" in body ? body.returnPath : null;
      if (typeof returnPath !== "string" || !(returnPath === "/agents/new" || returnPath === "/agents/new/chief-of-staff" ||
          returnPath === "/settings" || returnPath === "/settings#connections" ||
          agentPagePattern.test(returnPath) || proposalPagePattern.test(returnPath) || chiefChatReturnPattern.test(returnPath))) throw new Error("Invalid return page.");
      return sendJson(response, 200, { url: beginChatGptSignIn(`http://${request.headers.host}`, returnPath) });
    } catch {
      return sendJson(response, 400, { error: "Could not start ChatGPT sign-in." });
    }
  }
  if (pathname === "/auth/callback" && request.method === "GET") {
    if (!/^127\.0\.0\.1:\d+$/.test(request.headers.host ?? "")) return send(response, 403, "Local callback only.");
    try {
      const returnUrl = await withProviderAccount(fleetDirectory(), "write", () => completeChatGptSignIn(searchParams));
      if (!returnUrl) return send(response, 409, "A job is running. Return to Archipelago and try signing in again.");
      response.setHeader("Location", returnUrl);
      return send(response, 303, "Returning to Archipelago.");
    } catch {
      return send(response, 400, "ChatGPT sign-in could not be completed. Return to Archipelago and try again.");
    }
  }
  return false;
}
