import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { WorkspaceReadError } from "../agent/workspace.js";
import { getDemoPortfolio } from "./demo-data.js";
import { InferenceStop } from "../inference/openrouter.js";
import { createLocalAgent, getAgentDetail, getFleetOverview, parseCreateAgentPayload } from "./agent-service.js";
import { businessPlaybookCatalog, proposalReview } from "./business-review.js";
import { compareSupplierExports } from "../skills/supplier-export.js";
import { checkoutSandbox } from "./checkout-sandbox.js";
import { existingWorkspacePage, workspacePage, type WorkspaceSection } from "./workspace-shell.js";
import { RevenueExpansionPaused } from "../strict-revenue.js";
import { beginChatGptSignIn, chatGptStatus, completeChatGptSignIn, firstChatGptSignInUrl, refreshChatGptModels } from "../inference/chatgpt-session.js";
import { maxConcurrentWorkers, withProviderAccount, withFleetLock, withWorkerLock } from "../dispatch-lock.js";
import { agentDirectory, fleetDirectory } from "../fleet-paths.js";
import { openAiStatus, saveOpenAiKey } from "../inference/openai-session.js";
import { agentIds, dispatchDashboardWork, observeDispatcher } from "../supervisor.js";
import { completeMailSignIn } from "../sales-mail.js";
import { salesService, salesTick, salesDecisions } from "./sales-service.js";
import { connectorService } from "./connector-service.js";
import { growthService, recordGrowthReview } from "./growth-service.js";
import { chiefExists, chiefOverview, chiefProfile, chiefConversations, chiefConversation, saveChiefProfile, dispatchAgentMessage, workspaceOwnerDecisions, agentConversations, agentConversation } from "./chief-service.js";
import { updateAgentConversation, submitAgentMessage, submitAutomaticAgentMessage } from "./conversation-admission.js";
import { ConversationRejected, ownerMessageReceipt } from "./conversation-records.js";
import { reconcileDelegations } from "./delegation-service.js";

const publicDirectory = resolve(process.cwd(), "src/dashboard/public");
const assets = new Map([
  ["/workspace-connectors.js", { file: "workspace-connectors.js", type: "text/javascript; charset=utf-8" }],
  ["/classic", { file: "home.html", type: "text/html; charset=utf-8" }],
  ["/agents", { file: "agent.html", type: "text/html; charset=utf-8" }],
  ["/run", { file: "run.html", type: "text/html; charset=utf-8" }],
  ["/work", { file: "work.html", type: "text/html; charset=utf-8" }],
  ["/sandbox-checkout", { file: "sandbox-checkout.html", type: "text/html; charset=utf-8" }],
  ["/sandbox-checkout.js", { file: "sandbox-checkout.js", type: "text/javascript; charset=utf-8" }],
  ["/work.js", { file: "work.js", type: "text/javascript; charset=utf-8" }],
  ["/work.css", { file: "work.css", type: "text/css; charset=utf-8" }],
  ["/run.js", { file: "run.js", type: "text/javascript; charset=utf-8" }],
  ["/job-export.js", { file: "job-export.js", type: "text/javascript; charset=utf-8" }],
  ["/agent.js", { file: "agent.js", type: "text/javascript; charset=utf-8" }],
  ["/dashboard.css", { file: "dashboard.css", type: "text/css; charset=utf-8" }],
  ["/dashboard.js", { file: "dashboard.js", type: "text/javascript; charset=utf-8" }],
  ["/fix-guide.js", { file: "fix-guide.js", type: "text/javascript; charset=utf-8" }],
  ["/home.js", { file: "home.js", type: "text/javascript; charset=utf-8" }],
  ["/revenue-goals.js", { file: "revenue-goals.js", type: "text/javascript; charset=utf-8" }],
  ["/demo-workspaces.js", { file: "demo-workspaces.js", type: "text/javascript; charset=utf-8" }],
  ["/finance.js", { file: "finance.js", type: "text/javascript; charset=utf-8" }],
  ["/manual-payments.js", { file: "manual-payments.js", type: "text/javascript; charset=utf-8" }],
  ["/chat.js", { file: "chat.js", type: "text/javascript; charset=utf-8" }],
  ["/favicon.svg", { file: "favicon.svg", type: "image/svg+xml" }],
  ["/workspace-icons.svg", { file: "workspace-icons.svg", type: "image/svg+xml" }],
  ["/art/chief-avatar.png", { file: "art/chief-avatar.png", type: "image/png" }],
  ["/art/archipelago-sky.jpg", { file: "art/archipelago-sky.jpg", type: "image/jpeg" }],
]);

for (const file of ["workspace-agents.js", "workspace-theme.js", "workspace-run-activity.js", "workspace-shell.js", "workspace-sidebar.js", "workspace-ui.js", "workspace-activity.js", "workspace-pages.js", "workspace-setup.js", "workspace-finance.js", "workspace-agent.js", "workspace-agent-cards.js", "workspace-agent-id.js", "workspace-onlinepay.js", "workspace-sales.js", "workspace-growth.js", "chief-forecast.js", "chief-forecast-visual.js"]) {
  assets.set(`/${file}`, { file, type: "text/javascript; charset=utf-8" });
}
assets.set("/workspace.css", { file: "workspace.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-theme.css", { file: "workspace-theme.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-agent-cards.css", { file: "workspace-agent-cards.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-run-activity.css", { file: "workspace-run-activity.css", type: "text/css; charset=utf-8" });
assets.set("/fonts/InterVariable.woff2", { file: "fonts/InterVariable.woff2", type: "font/woff2" });
for (const font of ["InstrumentSans", "IBMPlexMono"]) {
  for (const subset of ["latin", "latin-ext"]) {
    const file = `fonts/${font}-${subset}.woff2`;
    assets.set(`/${file}`, { file, type: "font/woff2" });
  }
}

assets.set("/job-walkthrough.js", { file: "job-walkthrough.js", type: "text/javascript; charset=utf-8" });
assets.set("/kit/job-walkthrough.css", { file: "job-walkthrough.css", type: "text/css; charset=utf-8" });
assets.set("/job-walkthrough-preview.png", { file: "job-walkthrough-preview.png", type: "image/png" });

assets.set("/job-walkthrough-scene.css", { file: "job-walkthrough-scene.css", type: "text/css; charset=utf-8" });
assets.set("/onlinepay-walkthrough.js", { file: "onlinepay-walkthrough.js", type: "text/javascript; charset=utf-8" });
assets.set("/onlinepay-walkthrough.css", { file: "onlinepay-walkthrough.css", type: "text/css; charset=utf-8" });
assets.set("/chief-forecast-visual.css", { file: "chief-forecast-visual.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-chief.js", { file: "workspace-chief.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-chief.css", { file: "workspace-chief.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-finance.css", { file: "workspace-finance.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-agents.css", { file: "workspace-agents.css", type: "text/css; charset=utf-8" });
assets.set("/workspace-files.js", { file: "workspace-files.js", type: "text/javascript; charset=utf-8" });
for (const file of ["tokens.css", "assets.css", "components.css", "base.css"]) {
  assets.set(`/design-system/styles/${file}`, { file: `design-system/styles/${file}`, type: "text/css; charset=utf-8" });
}
for (const file of ["geist-variable.woff2", "phosphor.woff2"]) {
  assets.set(`/design-system/assets/${file}`, { file: `design-system/assets/${file}`, type: "font/woff2" });
}
for (const file of ["claude", "codex", "coral", "scout", "review", "ledger", "brief", "docs"]) {
  assets.set(`/design-system/assets/${file}.png`, { file: `design-system/assets/${file}.png`, type: "image/png" });
}
for (const file of ["openai", "openrouter"]) {
  assets.set(`/design-system/assets/${file}.svg`, { file: `design-system/assets/${file}.svg`, type: "image/svg+xml" });
}
assets.set("/workspace-chief-models.js", { file: "workspace-chief-models.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-worker-chat.js", { file: "workspace-worker-chat.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-chat-pages.js", { file: "workspace-chat-pages.js", type: "text/javascript; charset=utf-8" });
assets.set("/workspace-conversation.js", { file: "workspace-conversation.js", type: "text/javascript; charset=utf-8" });

const agentIdPattern = "[a-z][a-z0-9-]{0,31}";
const jobIdPattern = "[a-zA-Z0-9-]{1,128}";
const agentPagePattern = new RegExp(`^/agents/(${agentIdPattern})$`);
const jobPagePattern = new RegExp(`^/jobs/(${agentIdPattern})/(${jobIdPattern})$`);
const proposalPagePattern = new RegExp(`^/inbox/worker-proposals/(${jobIdPattern})$`);
const chiefChatId = "[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}";
const chiefChatReturnPattern = new RegExp(`^(?:/chief(?:\\?(?:chat=${chiefChatId}(?:&auto=1)?|new=1))?|/agents\\?bot=chief-of-staff(?:&(?:chat=${chiefChatId}(?:&auto=1)?|new=1))?)$`);

function workspaceRoute(pathname: string, query: URLSearchParams): {
  section: WorkspaceSection; file: string; module?: string;
} | undefined {
  if (pathname === "/chief") return { section: "Chief of Staff", file: "workspace-chief.html", module: "workspace-chief.js" };
  if (pathname === "/agents/new" || pathname === "/agents/new/chief-of-staff")
    return { section: "Agents", file: "workspace-setup.html", module: "workspace-setup.js" };
  if (proposalPagePattern.test(pathname))
    return { section: "Inbox", file: "workspace-setup.html", module: "workspace-setup.js" };
  if ((pathname === "/agents" && query.has("agent")) || agentPagePattern.test(pathname))
    return { section: "Agents", file: "agent.html" };
  if (pathname === "/agents") return { section: "Agents", file: "workspace-agents.html", module: "workspace-pages.js" };
  if (pathname === "/jobs/walkthrough")
    return { section: "Jobs", file: "workspace-walkthrough.html", module: "job-walkthrough.js" };
  if (pathname === "/jobs/new" || pathname === "/run")
    return { section: "Jobs", file: "run.html" };
  if (pathname === "/work" && query.get("view") === "sales")
    return { section: "Work", file: "workspace-sales.html", module: "workspace-sales.js" };
  if (pathname === "/work" || pathname === "/sandbox-checkout")
    return { section: "Work", file: pathname === "/work" ? "work.html" : "sandbox-checkout.html" };
  if (pathname === "/finance")
    return { section: "Finance", file: "workspace-finance.html", module: "workspace-finance.js" };
  const section = pathname === "/" || pathname === "/workspace" ? "Home" : pathname === "/agents" ? "Agents"
    : pathname === "/jobs" || jobPagePattern.test(pathname) ? "Jobs"
    : pathname === "/inbox" ? "Inbox" : pathname === "/settings" ? "Settings"
    : pathname === "/help" ? "Help" : undefined;
  return section ? { section, file: "workspace-view.html", module: "workspace-pages.js" } : undefined;
}

for (const id of ["tidepool", "fieldnotes", "quietcurrent"]) {
  const file = `art/island-${id}.png`;
  assets.set(`/${file}`, { file, type: "image/png" });
}

for (const name of ["islands", "clouds", "market-stall", "print-shop", "storefront", "workshop", "ferris-wheel"]) {
  const file = `art/${name}.webp`;
  assets.set(`/${file}`, { file, type: "image/webp" });
}

function send(
  response: ServerResponse,
  status: number,
  body: string | Buffer,
  contentType = "text/plain; charset=utf-8",
): void {
  response.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data: https://artificialanalysis.ai/img/logos/; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  response.end(body);
}

function dashboardRunsEnabled(): boolean {
  return process.env.ARCHIPELAGO_ALLOW_PAID === "1" || Boolean(process.env.ARCHIPELAGO_FIXTURE_URL) ||
    chatGptStatus().connected || openAiStatus().connected;
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  sandbox: ReturnType<typeof checkoutSandbox>,
): Promise<void> {
  const { pathname, searchParams } = new URL(request.url ?? "/", "http://127.0.0.1");
  if (pathname.startsWith("/api/chief/")) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "") ||
        (request.method !== "GET" && !sameLocalOrigin(request))) return sendJson(response, 403, { error: "Open your Chief of Staff on this computer." });
    try {
      if (request.method === "GET" && pathname === "/api/chief/overview") return sendJson(response, 200, { ...chiefOverview(), canSend: dashboardRunsEnabled() });
      if (request.method === "GET" && pathname === "/api/chief/profile") return sendJson(response, 200, chiefProfile());
      if (request.method === "GET" && pathname === "/api/chief/conversations") return sendJson(response, 200,
        chiefConversations(searchParams.get("before") ?? undefined, searchParams.get("archivedBefore") ?? undefined));
      if (request.method === "POST" && pathname === "/api/chief/profile") {
        return sendJson(response, 200, await saveChiefProfile(await readJsonBody(request, 170_000)));
      }
      if (request.method === "POST" && pathname === "/api/chief/conversations") {
        return sendJson(response, 200, updateAgentConversation("chief-of-staff", await readJsonBody(request)));
      }
      if (request.method === "POST" && pathname === "/api/chief/conversations/messages") {
        if (!dashboardRunsEnabled()) return sendJson(response, 409, { rejection: true, error: "Connect an inference provider before sending a message." });
        return sendJson(response, 202, submitAutomaticAgentMessage("chief-of-staff", await readJsonBody(request)));
      }
      const receipt = /^\/api\/chief\/conversations\/messages\/([a-f0-9-]{36})$/i.exec(pathname);
      if (request.method === "GET" && receipt?.[1]) return sendJson(response, 200, ownerMessageReceipt("chief-of-staff", receipt[1]));
      const conversation = /^\/api\/chief\/conversations\/([a-f0-9-]{36})(\/messages)?$/i.exec(pathname);
      if (conversation?.[1] && request.method === "GET" && !conversation[2]) {
        return sendJson(response, 200, chiefConversation(conversation[1], searchParams.get("before") ?? undefined));
      }
      if (conversation?.[1] && request.method === "POST" && conversation[2]) {
        if (!dashboardRunsEnabled()) return sendJson(response, 409, { rejection: true, error: "Connect an inference provider before sending a message." });
        return sendJson(response, 202, submitAgentMessage("chief-of-staff", conversation[1], await readJsonBody(request)));
      }
      return sendJson(response, 404, { error: "Chief of Staff action not found." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { ...(error instanceof ConversationRejected ? { rejection: true } : {}), error: /^(Enter|Choose|Invalid|Set up|Conversation|This message|Open a new|Wait|Your agent|Your Chief|Your team)/.test(message)
        ? message : "Could not confirm the conversation change. Check its saved state before retrying." });
    }
  }
  const agentChat = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/conversations(?:(?:\/([a-f0-9-]{36}))?(\/messages)?|\/messages\/([a-f0-9-]{36}))$/i.exec(pathname);
  if (agentChat?.[1]) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "") ||
        (request.method !== "GET" && !sameLocalOrigin(request))) return sendJson(response, 403, { error: "Local access only." });
    const [, agentId, conversationId, messages, messageId] = agentChat;
    try {
      if (request.method === "GET" && messageId) return sendJson(response, 200, ownerMessageReceipt(agentId!, messageId));
      if (messageId) return sendJson(response, 405, { error: "Conversation action unavailable." });
      if (request.method === "GET" && !messages) {
        return sendJson(response, 200, conversationId
          ? agentConversation(agentId!, conversationId, searchParams.get("before") ?? undefined)
          : { ...agentConversations(agentId!, searchParams.get("before") ?? undefined, searchParams.get("archivedBefore") ?? undefined), canSend: dashboardRunsEnabled() });
      }
      if (request.method === "POST" && !conversationId && !messages) {
        return sendJson(response, 200, updateAgentConversation(agentId!, await readJsonBody(request)));
      }
      if (request.method === "POST" && messages) {
        if (!dashboardRunsEnabled()) return sendJson(response, 409, { rejection: true, error: "Connect an inference provider before sending a message." });
        const data = await readJsonBody(request);
        return sendJson(response, 202, conversationId ? submitAgentMessage(agentId!, conversationId, data)
          : submitAutomaticAgentMessage(agentId!, data));
      }
      return sendJson(response, 405, { error: "Conversation action unavailable." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { ...(error instanceof ConversationRejected ? { rejection: true } : {}), error: /^(Enter|Choose|Invalid|Set up|Conversation|This message|Open a new|Wait|Your agent)/.test(message)
        ? message : "Could not confirm the conversation change. Check its saved state before retrying." });
    }
  }
  if (pathname === "/api/growth" && (request.method === "GET" || request.method === "POST")) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "") ||
        (request.method === "POST" && !sameLocalOrigin(request))) return sendJson(response, 403, { error: "Open Finance on this computer." });
    try {
      return sendJson(response, 200, growthService(request.method === "POST" ? await readJsonBody(request, 1_100_000) : undefined));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Choose|Enter|Confirm|Use|This|The|Two|Explicit|Pilot|Old file|New file)/.test(message)
        ? message : "Could not complete the growth action. Review the saved records." });
    }
  }
  if (pathname === "/api/sales/attention" && request.method === "GET") {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) return sendJson(response, 403, { error: "Local access only." });
    try { return sendJson(response, 200, salesDecisions()); }
    catch { return sendJson(response, 503, { error: "Could not check sales decisions." }); }
  }
  if (pathname === "/api/connectors" && (request.method === "GET" || request.method === "POST")) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "") ||
        (request.method === "POST" && !sameLocalOrigin(request))) return sendJson(response, 403, { error: "Open your workspace on this computer." });
    try {
      return sendJson(response, 200, await connectorService(request.method === "POST" ? await readJsonBody(request, 4096) : undefined,
        `http://${request.headers.host}`));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, request.method === "GET" ? 503 : 400, { error: /^(Choose|Enter|Confirm|Wait)/.test(message)
        ? message : "Could not confirm the shared connection. Review its saved state." });
    }
  }
  if (pathname === "/api/sales" && (request.method === "GET" || request.method === "POST")) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "") ||
        (request.method === "POST" && !sameLocalOrigin(request))) return sendJson(response, 403, { error: "Open Sales on this computer." });
    try {
      return sendJson(response, 200, await salesService(request.method === "POST"
        ? await readJsonBody(request, 1_100_000) : undefined, `http://${request.headers.host}`, searchParams));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Enter|Use|Choose|Confirm|Check|Lead|This|Keep|Review|Wait|Approve|Connect|The|Message|A sales|Could not|Open|Invalid|Old file|New file|Gmail)/.test(message)
        ? message : "Could not complete the sales action. Check its saved state before retrying." });
    }
  }
  if (pathname === "/auth/gmail/callback" && request.method === "GET") {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) return send(response, 403, "Local callback only.");
    try {
      const redirect = await withFleetLock(fleetDirectory(), "sales", () => completeMailSignIn(searchParams));
      if (!redirect) return send(response, 409, "A connection or sales action is busy. Return to your workspace and try again.");
      response.setHeader("Location", redirect);
      return send(response, 303, "Returning to your workspace.");
    } catch {
      return send(response, 400, "Gmail sign-in could not be completed. Return to your workspace and try again.");
    }
  }
  if (pathname === "/api/openai" && request.method === "GET") {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) return sendJson(response, 403, { error: "Local access only." });
    return sendJson(response, 200, openAiStatus());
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
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) return sendJson(response, 403, { error: "Local access only." });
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
  if (request.method === "GET" && pathname === "/api/jobs") {
    const title = searchParams.get("title")?.trim() ?? "";
    if (searchParams.has("title") && (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? ""))) {
      return sendJson(response, 403, { error: "Local access only." });
    }
    if (searchParams.has("title") && (title.length < 2 || title.length > 96)) {
      return sendJson(response, 400, { error: "Enter 2 to 96 characters to search job titles." });
    }
    const { parseJobCursor, parseJobGroup, workspaceJobs } = await import("./workspace-reads.js");
    let input;
    try {
      const agent = searchParams.get("agent");
      if (agent !== null && !new RegExp(`^${agentIdPattern}$`).test(agent)) throw new Error("Invalid agent.");
      input = { agent, group: parseJobGroup(searchParams.get("group")), cursor: parseJobCursor(searchParams.get("before")) };
    } catch {
      return sendJson(response, 400, { error: "Choose a valid job filter." });
    }
    try {
      return sendJson(response, 200, workspaceJobs(input.group, input.agent, input.cursor, title));
    } catch {
      return sendJson(response, 503, { error: "Couldn’t check jobs right now." });
    }
  }
  if (request.method === "GET" && pathname === "/api/workspace-sidebar/jobs") {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) {
      return sendJson(response, 403, { error: "Local access only." });
    }
    const refs = searchParams.getAll("ref");
    const matches = refs.map(ref => jobPagePattern.exec(`/jobs/${ref}`));
    if (refs.length > 25 || matches.some(match => !match)) {
      return sendJson(response, 400, { error: "Choose up to 25 valid jobs." });
    }
    try {
      const { workspaceJobPreviews } = await import("./workspace-reads.js");
      const jobs = matches.flatMap(match => {
        const [, agentId, id] = match ?? [];
        return agentId && id ? [{ agentId, id }] : [];
      });
      return sendJson(response, 200, workspaceJobPreviews(jobs));
    } catch {
      return sendJson(response, 503, { error: "Couldn’t read saved jobs." });
    }
  }
  const exactJob = jobPagePattern.exec(pathname.replace(/^\/api\//, "/"));
  if (request.method === "GET" && pathname.startsWith("/api/") && exactJob?.[1] && exactJob[2]) {
    try {
      const { workspaceJob } = await import("./workspace-reads.js");
      const result = workspaceJob(exactJob[1], exactJob[2]);
      return result ? sendJson(response, 200, result) : sendJson(response, 404, { error: "Job not found." });
    } catch {
      return sendJson(response, 503, { error: "Couldn’t check this job." });
    }
  }
  if (request.method === "GET" && pathname === "/api/inbox/proposals") {
    try {
      const { workspaceProposals } = await import("./workspace-reads.js");
      return sendJson(response, 200, { proposals: workspaceProposals() });
    } catch {
      return sendJson(response, 503, { error: "Couldn’t check agent proposals." });
    }
  }
  if (request.method === "GET" && pathname === "/api/workspace-readiness") {
    const mode = process.env.ARCHIPELAGO_FIXTURE_URL ? "fixture"
      : dashboardRunsEnabled() ? "real" : "off";
    return sendJson(response, 200, { mode });
  }
  if (pathname === "/api/onlinepay" && (request.method === "GET" || request.method === "POST")) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "") ||
        request.method === "POST" && !sameLocalOrigin(request)) {
      return sendJson(response, 403, { error: "Open the dashboard on this computer to manage OnlinePay." });
    }
    try {
      const { onlinePay } = await import("./onlinepay.js");
      return sendJson(response, 200, await onlinePay(request.method === "POST" ? await readJsonBody(request) : undefined));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Enter|Choose|Connect|Keep|Live|OnlinePay|This invoice|Check the unconfirmed)/.test(message)
        ? message : "Could not complete the OnlinePay action. Check the current state before retrying." });
    }
  }
  if (pathname === "/api/sandbox-checkout" && request.method === "POST") {
    if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Open practice checkout on this computer." });
    try {
      return sendJson(response, 200, sandbox.run(await readJsonBody(request, 1_100_000)));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Choose|Open|This|Too many|Old file|New file|The audit|The order|Restart)/.test(message)
        ? message : "Practice checkout did not finish. Check the files or restart the sample." });
    }
  }
  if (pathname === "/api/usd-revenue-goals" && (request.method === "GET" || request.method === "POST")) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "") ||
        (request.method === "POST" && !sameLocalOrigin(request))) {
      return sendJson(response, 403, { error: "Open the local dashboard to manage USD goals." });
    }
    try {
      const { startUsdRevenueGoals, usdRevenueGoals } = await import("../strict-revenue.js");
      if (request.method === "POST") {
        const input = await readJsonBody(request);
        if (!input || typeof input !== "object" || !("confirmStart" in input) || input.confirmStart !== true) {
          return sendJson(response, 400, { error: "Confirm the launch before starting the locked deadlines." });
        }
        startUsdRevenueGoals();
      }
      return sendJson(response, 200, usdRevenueGoals());
    } catch {
      return sendJson(response, 503, { error: "USD goal records could not be checked. Reload before continuing." });
    }
  }
  if (pathname === "/api/work/sample" && request.method === "GET") {
    return sendJson(response, 200, compareSupplierExports(
      "sku,unit_price\nABC-1,10.00\nRETIRED,4.00",
      "sku,unit_price\nABC-1,12.50\nNEW,9.00",
    ));
  }
  if (pathname === "/api/work" && (request.method === "GET" || request.method === "POST")) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "") ||
        (request.method === "POST" && !sameLocalOrigin(request))) {
      return sendJson(response, 403, { error: "Open Work on this computer to manage orders." });
    }
    try {
      const { commercialWork } = await import("./commercial-work.js");
      return sendJson(response, 200, commercialWork(request.method === "POST" ? await readJsonBody(request, 1_100_000) : undefined));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Provide|Choose|Send|Use|Invalid|Old file|New file|Confirm|Record|Report|This|The|Payment|Only|Refund|Reversals|Duplicate|Link|A repeat|A milestone|Delivery|Audit|Setup|Unknown|Commercial pilot order|Entry|Prepare|Open)/.test(message)
        ? message : "The work action did not finish. Open the order to check its status before retrying." });
    }
  }
  if (pathname === "/api/playbooks" && request.method === "GET") {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) {
      sendJson(response, 403, { error: "Local access only." });
      return;
    }
    sendJson(response, 200, businessPlaybookCatalog());
    return;
  }
  const proposalMatch = /^\/api\/playbook-proposals\/([a-z0-9-]{1,128})$/i.exec(pathname);
  if (proposalMatch && request.method === "GET") {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) {
      sendJson(response, 403, { error: "Local access only." });
      return;
    }
    try {
      const proposal = proposalReview(proposalMatch[1]!);
      sendJson(response, proposal ? 200 : 404, proposal ?? { error: "Business proposal not found." });
    } catch {
      sendJson(response, 422, { error: "Business proposal could not be reviewed." });
    }
    return;
  }
  const payments = /^\/api\/payments(?:\/([a-z][a-z0-9-]{0,31}))?$/.exec(pathname);
  if (payments && (request.method === "GET" || request.method === "POST")) {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "") ||
        request.method === "POST" && !sameLocalOrigin(request)) {
      return sendJson(response, 403, { error: "Open the dashboard on this computer to manage payments." });
    }
    try {
      const { manualPayments } = await import("./manual-payments.js");
      const result = await manualPayments(payments[1] ?? null, request.method === "POST" ? await readJsonBody(request) : undefined);
      return sendJson(response, 200, result ?? { saved: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return sendJson(response, 400, { error: /^(Enter|Fill|Check|Choose|That|This|The|Supply|Unknown report|Report order)/.test(message)
        ? message : "Could not complete the payment action. Check the current state before retrying." });
    }
  }
  if (pathname === "/api/finance-receipts-trend" && request.method === "GET") {
    const days = searchParams.get("days");
    if (days !== "7" && days !== "30") return sendJson(response, 400, { error: "Choose 7 or 30 days." });
    const dayMs = 86_400_000;
    const end = Math.floor(Date.now() / dayMs) + 1;
    const start = end - Number(days);
    try {
      const { withFinance } = await import("../manual-finance.js");
      const rows = withFinance(finance => finance.receiptTrend(start, end));
      const byDay = new Map(rows.map(row => [row.day, row.cents]));
      const points = Array.from({ length: Number(days) }, (_, index) => {
        const day = start + index;
        return { date: day * dayMs, cents: byDay.get(day) ?? 0 };
      });
      return sendJson(response, 200, { points });
    } catch {
      return sendJson(response, 503, { error: "Couldn’t load confirmed receipts." });
    }
  }
  if (pathname === "/api/finance-calendar" && request.method === "GET") {
    const start = Number(searchParams.get("start"));
    const end = Number(searchParams.get("end"));
    if (start <= 0 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        end <= start || end >= 8_640_000_000_000_000 || end - start > 35 * 86_400_000) {
      return sendJson(response, 400, { error: "Choose a valid calendar month." });
    }
    try {
      const { withFinance } = await import("../manual-finance.js");
      const rows = withFinance(finance => finance.calendar(start, end));
      return sendJson(response, 200, { records: rows.slice(0, 300), more: rows.length > 300 });
    } catch {
      return sendJson(response, 503, { error: "Couldn’t check finance calendar records." });
    }
  }
  if (pathname === "/api/purchase-notifications" && request.method === "GET") {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) return sendJson(response, 403, { error: "Local access only." });
    try {
      const { withFinance } = await import("../manual-finance.js");
      const pending = withFinance(finance => finance.purchases().filter(request => request.status === "pending")
        .map(({ id, agent, merchant, amountCents, createdAt, reason }) => ({ id, agent, merchant, amountCents, createdAt, reason, currency: "AUD",
          href: `/agents?agent=${encodeURIComponent(agent)}#money` })));
      return sendJson(response, 200, { pending });
    } catch {
      return sendJson(response, 503, { error: "Purchase notifications are unavailable." });
    }
  }
  if (pathname === "/api/revenue-goals" && (request.method === "GET" || request.method === "POST")) {
    if (request.method === "POST" && !sameLocalOrigin(request)) {
      return sendJson(response, 403, { error: "Request origin was rejected." });
    }
    try {
      const { getRevenueGoals, saveRevenueTargets } = await import("./revenue-goals.js");
      if (request.method === "POST") {
        const value = await readJsonBody(request);
        try {
          saveRevenueTargets(value);
        } catch (error) {
          if (error instanceof Error && /^(Enter |Each target )/.test(error.message)) {
            return sendJson(response, 400, { error: error.message });
          }
          throw error;
        }
        return sendJson(response, 200, { saved: true });
      }
      return sendJson(response, 200, getRevenueGoals());
    } catch {
      return sendJson(response, 503, { error: "Revenue goals are unavailable. Try again." });
    }
  }
  const workspace = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/workspace$/.exec(pathname);
  if (workspace?.[1] && request.method === "GET") {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) {
      return sendJson(response, 403, { error: "Local access only." });
    }
    try {
      const { browseWorkspace, downloadWorkspace } = await import("./agent-operations.js");
      const name = searchParams.get("path") ?? ".";
      const outputJob = searchParams.get("job") ?? undefined;
      if (searchParams.has("download")) {
        const { filename, stream } = downloadWorkspace(workspace[1], name, outputJob);
        response.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        });
        await pipeline(stream, response);
        return;
      }
      const data = browseWorkspace(workspace[1], name, searchParams.has("preview"), outputJob);
      if (data.unsupported) return sendJson(response, 415, { error: "Preview unavailable for this file type." });
      sendJson(response, 200, data);
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      const reason = error instanceof WorkspaceReadError ? error.reason : undefined;
      if (reason === "missing" || code === "ENOENT") return sendJson(response, 404, { error: "Workspace item is missing." });
      if (reason === "restricted" || code === "EACCES" || code === "EPERM" || code === "ELOOP" || code === "ENOTDIR") {
        return sendJson(response, 403, { error: "Workspace item is inaccessible." });
      }
      if (reason === "too-large") return sendJson(response, 413, { error: "File exceeds the preview size limit." });
      sendJson(response, 503, { error: "That workspace item is unavailable." });
    }
    return;
  }
  if (pathname === "/api/run-readiness" && request.method === "GET") {
    return sendJson(response, 200, { enabled: dashboardRunsEnabled() });
  }
  const run = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/run$/.exec(pathname);
  if (run && request.method === "POST") {
    if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Request origin was rejected." });
    try {
      const value = await readJsonBody(request) as { requestId?: unknown; prompt?: unknown } | null;
      if (typeof value?.requestId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.requestId) ||
          typeof value.prompt !== "string" || !value.prompt.trim() || value.prompt.length > 4000) {
        return sendJson(response, 400, { error: "Enter a task up to 4,000 characters." });
      }
      if (!dashboardRunsEnabled()) {
        return sendJson(response, 409, { error: "Provider calls are off on this server. Enable supervised inference in your local setup, or try the demo.", issue: "providers-off" });
      }
      const { work } = await import("../agent/worker.js");
      const result = await work(run[1]!, false, { requestId: value.requestId, prompt: value.prompt });
      if (!result.jobId) return sendJson(response, 409, { error: result.error ??
        (result.state === "busy" ? "Another job is running. No new job started." : "This agent is not ready to run.") });
      return sendJson(response, 200, { id: result.jobId, state: result.state });
    } catch {
      return sendJson(response, 409, { error: "The run could not be confirmed. Check job history before starting again.", issue: "run-unconfirmed" });
    }
  }
  const officeSave = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/office-save$/.exec(pathname);
  if (officeSave && request.method === "GET") {
    const action = searchParams.get("action") ?? "";
    const target = searchParams.get("target") ?? "";
    const expected = searchParams.get("expected") ?? "";
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(target) || !(action === "review" && /^(succeeded|failed)$/.test(expected) ||
        action === "reconcile" && /^\d{1,13}$/.test(expected))) {
      return sendJson(response, 400, { error: "Invalid save check." });
    }
    try {
      const { officeSaveStatus } = await import("./agent-operations.js");
      return sendJson(response, 200, { status: officeSaveStatus(officeSave[1]!, action, target, expected) });
    } catch {
      return sendJson(response, 404, { error: "Could not check this save." });
    }
  }
  const operation = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/(test-key|replace-key|test-model|pause|resume|review|reconcile|skill)$/.exec(pathname);
  if (operation && request.method === "POST") {
    if (!sameLocalOrigin(request)) {
      sendJson(response, 403, { error: "Request origin was rejected." });
      return;
    }
    try {
      const { agentOperation } = await import("./agent-operations.js");
      sendJson(response, 200, await agentOperation(operation[1]!, operation[2]!, await readJsonBody(request)));
    } catch (error) {
      if (operation[2] === "test-model" && error instanceof InferenceStop && error.kind === "usage") {
        sendJson(response, 400, { error: "The model test result could not be confirmed.", issue: "model-test-unconfirmed" });
        return;
      }
      const message = error instanceof Error ? error.message : "Agent action failed.";
      sendJson(response, 400, { error: /^[A-Z][\w .,:'-]{0,199}$/.test(message) ? message : "Agent action failed." });
    }
    return;
  }
  if (pathname === "/api/agents" && request.method === "GET") {
    send(response, 200, JSON.stringify(await getFleetOverview()), "application/json; charset=utf-8");
    return;
  }
  const agentWork = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/context$/.exec(pathname);
  if (agentWork?.[1] && request.method === "GET") {
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "")) {
      return sendJson(response, 403, { error: "Local access only." });
    }
    const { parseWorkspaceWork, workspaceAgentWork } = await import("./workspace-reads.js");
    let work;
    try {
      work = parseWorkspaceWork(searchParams);
    } catch {
      return sendJson(response, 400, { error: "Choose a valid work context." });
    }
    try {
      const data = workspaceAgentWork(agentWork[1], work);
      const decisions = workspaceOwnerDecisions(agentWork[1], data.jobIds);
      return sendJson(response, 200, { ...data, decisions: decisions.rows, decisionUnavailable: decisions.unavailable });
    } catch {
      return sendJson(response, 503, { error: "Couldn’t check this work context." });
    }
  }
  const agentMatch = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})$/.exec(pathname);
  if (agentMatch && request.method === "GET") {
    const agentId = agentMatch[1];
    if (!agentId) {
      sendJson(response, 404, { error: "Agent not found." });
      return;
    }
    const agent = await getAgentDetail(agentId);
    if (!agent) {
      sendJson(response, 404, { error: "Agent not found." });
      return;
    }
    sendJson(response, 200, agent);
    return;
  }
  if (pathname === "/api/agents" && request.method === "POST") {
    if (!sameLocalOrigin(request)) {
      sendJson(response, 403, { error: "Request origin was rejected." });
      return;
    }
    try {
      const payload = parseCreateAgentPayload(await readJsonBody(request));
      const agent = await createLocalAgent(payload);
      sendJson(response, 201, agent);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Agent creation failed.";
      if (error instanceof RevenueExpansionPaused) {
        return sendJson(response, 409, { error: message, issue: "revenue-pause" });
      }
      if (message === "A worker was already created from this proposal.") {
        return sendJson(response, 400, { error: message, issue: "proposal-save" });
      }
      if (message === "Another worker approval is being saved. Check the workspace before retrying.") {
        return sendJson(response, 409, { error: message, issue: "proposal-save" });
      }
      if (message.startsWith("New agents use ChatGPT.") || message.startsWith("This business plan uses a legacy provider.")) {
        return sendJson(response, 400, { error: message });
      }
      const systemCode = (error as NodeJS.ErrnoException | null)?.code ?? "";
      const database = /^SQLITE_/.test(systemCode) || /NODE_MODULE_VERSION|better_sqlite3\.node/.test(message);
      const storage = ["EACCES", "EPERM", "ENOSPC", "EDQUOT", "EROFS", "ENOTDIR"].includes(systemCode);
      if (database || storage) {
        sendJson(response, 500, database ? { error: "The local database could not start.", issue: "database" }
          : { error: "Archipelago could not save to its data folder.", issue: "storage" });
      } else if (message === "Agent already exists.") {
        sendJson(response, 409, { error: message, issue: "id-taken", field: "agent-id" });
      } else {
        const field = [
          [/agent ID/i, "agent-id"], [/agent name/i, "agent-name"], [/agent instructions/i, "agent-instructions"],
          [/openrouter API key/i, "openrouter-key"],
        ] as const;
        const match = field.find(([pattern]) => pattern.test(message))?.[1];
        sendJson(response, 400, match ? { error: message, issue: "field", field: match }
          : { error: "Archipelago could not create the agent.", issue: "unknown" });
      }
    }
    return;
  }
  if (request.method !== "GET") {
    response.setHeader("Allow", ["/api/agents", "/api/revenue-goals"].includes(pathname) ? "GET, POST" : "GET");
    send(response, 405, "Method not allowed");
    return;
  }
  const oldProposal = searchParams.get("workerProposal");
  if ((pathname === "/" || pathname === "/classic") && oldProposal && proposalPagePattern.test(`/inbox/worker-proposals/${oldProposal}`)) {
    response.setHeader("Location", `/inbox/worker-proposals/${oldProposal}`);
    return send(response, 302, "Open the suggested agent.");
  }
  if (pathname === "/" && chiefExists()) {
    response.setHeader("Location", "/chief");
    return send(response, 302, "Open your Chief of Staff.");
  }
  const page = workspaceRoute(pathname, searchParams);
  if (page) {
    try {
      let html = await readFile(resolve(publicDirectory, page.file), "utf8");
      if (page.file === "workspace-agents.html") {
        const chief = await readFile(resolve(publicDirectory, "workspace-chief.html"), "utf8");
        html += `<template id="agents-chief-template">${chief}</template>`;
      }
      const guided = page.file === "workspace-setup.html" || (pathname === "/work" && searchParams.get("view") === "sample");
      return send(response, 200, page.module
        ? workspacePage(page.section, html, page.module, guided)
        : existingWorkspacePage(page.section, html, guided), "text/html; charset=utf-8");
    } catch {
      return send(response, 500, "Dashboard assets are unavailable. Run this command from the project root.");
    }
  }
  if (pathname === "/api/demo/portfolio") {
    send(response, 200, JSON.stringify(getDemoPortfolio()), "application/json; charset=utf-8");
    return;
  }

  const asset = assets.get(pathname);
  if (!asset) {
    send(response, 404, "Not found");
    return;
  }

  try {
    const content = await readFile(resolve(publicDirectory, asset.file));
    if (pathname === "/classic") {
      const html = content.toString("utf8").replace("</head>", '<script src="/workspace-theme.js"></script><link rel="stylesheet" href="/workspace-theme.css"></head>');
      return send(response, 200, html, asset.type);
    }
    send(response, 200, content, asset.type);
  } catch {
    send(response, 500, "Dashboard assets are unavailable. Run this command from the project root.");
  }
}

function sameLocalOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  const host = request.headers.host;
  if (typeof origin !== "string" || typeof host !== "string" ||
      !/^(?:127\.0\.0\.1|localhost):\d+$/.test(host)) return false;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "http:" && parsed.host === host &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  } catch {
    return false;
  }
}

async function readJsonBody(request: IncomingMessage, limit = 32_768): Promise<unknown> {
  if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
    throw new Error("Send the setup form as JSON.");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) throw new Error("Setup request is too large.");
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new Error("Setup request must contain valid JSON.");
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  send(response, status, JSON.stringify(body), "application/json; charset=utf-8");
}

export function createDashboardServer() {
  const sandbox = checkoutSandbox();
  const server = createServer((request, response) => {
    void handleRequest(request, response, sandbox);
  });
  let checkingOnlinePay = false;
  const onlinePayTimer = setInterval(async () => {
    if (checkingOnlinePay) return;
    checkingOnlinePay = true;
    try {
      const { checkOnlinePayInvoices } = await import("./onlinepay.js");
      await checkOnlinePayInvoices();
    } catch {
      // Connection and invoice errors are shown in Finance.
    } finally {
      checkingOnlinePay = false;
    }
  }, 30_000);
  onlinePayTimer.unref();
  server.once("close", () => clearInterval(onlinePayTimer));
  server.once("close", sandbox.close);
  let dispatching = false;
  let chatDispatchEnabled = false;
  const active = new Set<string>();
  const jobTimer = setInterval(async () => {
    if (dispatching) {
      observeDispatcher("dashboard", !process.env.ARCHIPELAGO_FIXTURE_URL, chatDispatchEnabled);
      return;
    }
    dispatching = true;
    try {
      chatDispatchEnabled = dashboardRunsEnabled();
      observeDispatcher("dashboard", !process.env.ARCHIPELAGO_FIXTURE_URL, chatDispatchEnabled);
      try { reconcileDelegations(); } catch { /* Retry from the recorded assignment on the next dispatcher check. */ }
      if (chatDispatchEnabled) for (const id of agentIds()) {
        if (active.size >= maxConcurrentWorkers) break;
        if (active.has(id)) continue;
        try {
          if (!await withWorkerLock(agentDirectory(id), async () => true)) continue;
          if (active.has(id) || active.size >= maxConcurrentWorkers) continue;
          const chat = dispatchAgentMessage(id);
          if (!chat) continue;
          active.add(id);
          void chat.catch(() => true).then(async dispatched => {
            active.delete(id);
            if (!dispatched && server.listening) await dispatchDashboardWork(active);
          }).catch(() => {});
        } catch { /* An unavailable agent must not prevent other agents from dispatching. */ }
      }
      await dispatchDashboardWork(active);
    } catch {
      // Job state and review records expose failures.
    } finally {
      dispatching = false;
    }
  }, 2_000);
  jobTimer.unref();
  server.once("close", () => clearInterval(jobTimer));
  let checkingSales = false;
  const salesTimer = setInterval(async () => {
    if (checkingSales) return;
    checkingSales = true;
    try { await salesTick(); recordGrowthReview(); }
    catch { /* Check connection status in Sales. */ }
    finally { checkingSales = false; }
  }, 30_000);
  salesTimer.unref();
  server.once("close", () => clearInterval(salesTimer));
  return server;
}

export function dashboardLaunchUrl(origin: string): string {
  return firstChatGptSignInUrl(origin, agentIds().length ? "/settings#connections" : "/agents/new/chief-of-staff") ?? origin;
}

export function startDashboardServer(port = Number(process.env.PORT ?? 4173)): void {
  const server = createDashboardServer();
  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      console.error(`Port ${port} is busy. Open your existing dashboard or try PORT=4174 ./scripts/archipelago.sh dashboard.`);
      process.exitCode = 98;
      return;
    }
    console.error("The local dashboard could not bind to its port. Run ./scripts/archipelago.sh doctor.");
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      const url = `http://127.0.0.1:${address.port}`;
      console.log(`Archipelago dashboard ready at ${url}`);
      if (process.platform === "darwin" && process.env.ARCHIPELAGO_OPEN_BROWSER === "1" && !process.env.ARCHIPELAGO_FIXTURE_URL) {
        const browser = spawn("/usr/bin/open", [dashboardLaunchUrl(url)], { stdio: "ignore" });
        browser.on("error", () => {});
        browser.unref();
      }
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startDashboardServer();
}
