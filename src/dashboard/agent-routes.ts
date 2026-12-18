import { autopilotLaunchStatus } from "./autopilot-launch.js";
import { pipeline } from "node:stream/promises";
import { assessChiefSupervision } from "../chief-supervision.js";
import { assessWorkerPerformance, recordWorkerRemediation } from "../worker-performance.js";
import { agentProfileRoute } from "./agent-profile.js";
import { WorkspaceReadError } from "../agent/workspace.js";
import { InferenceStop } from "../inference/client.js";
import { chatGptStatus } from "../inference/chatgpt-session.js";
import { openAiStatus } from "../inference/openai-session.js";
import { createLocalAgent, getAgentDetail, getAgentRoster, getFleetOverview, parseCreateAgentPayload } from "./agent-service.js";
import { businessPlaybookCatalog, proposalReview } from "../commerce/business-review.js";
import { recordedWorkerApproval, retireWorkerApproval, WorkerApprovalConflict } from "../worker-approval.js";
import { MandateError } from "../operating-mandate.js";
import { RevenueExpansionPaused } from "../strict-revenue.js";
import { workspaceOwnerDecisions } from "./chief-service.js";
import { fleetPaused, pauseFleet } from "../state/fleet-state.js";
import { withFinance } from "../manual-finance.js";
import { dashboardRunsEnabled, localHost, readJsonBody, sameLocalOrigin, send, sendJson, type RouteContext } from "./dashboard-http.js";

export async function agentRoutes(context: RouteContext): Promise<void | false> {
  const { request, response, pathname, searchParams } = context;
  const performance = /^\/api\/teams\/([a-z][a-z0-9-]{0,31})\/workers\/([a-z][a-z0-9-]{0,31})\/performance$/.exec(pathname);
  if (performance?.[1] && performance[2]) {
    if (!localHost(request)) return sendJson(response, 403, { error: "Local access only." });
    if (request.method === "GET") {
      try {
        return sendJson(response, 200, assessWorkerPerformance({ managerId: performance[1], workerId: performance[2] }));
      } catch {
        return sendJson(response, 403, { error: "Only the responsible Chief may review this Worker." });
      }
    }
    if (request.method === "POST") {
      if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Request origin was rejected." });
      try {
        const body: unknown = await readJsonBody(request);
        if (!body || typeof body !== "object" || !("action" in body) || !("startedAt" in body) ||
            !("reviewAfter" in body) || !("evidenceReference" in body) ||
            (body.action !== "improvement" && body.action !== "reassignment") ||
            typeof body.startedAt !== "number" || typeof body.reviewAfter !== "number" ||
            typeof body.evidenceReference !== "string") {
          return sendJson(response, 400, { error: "Provide a remediation action, review window and evidence reference." });
        }
        const saved = recordWorkerRemediation({ managerId: performance[1], workerId: performance[2],
          action: body.action, startedAt: body.startedAt, reviewAfter: body.reviewAfter, evidenceReference: body.evidenceReference });
        return sendJson(response, 200, saved);
      } catch {
        return sendJson(response, 403, { error: "The remediation record could not be confirmed." });
      }
    }
    response.setHeader("Allow", "GET, POST");
    return sendJson(response, 405, { error: "Method not allowed." });
  }
  const supervision = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/supervision$/.exec(pathname);
  if (supervision?.[1] && request.method === "GET") {
    if (!localHost(request)) return sendJson(response, 403, { error: "Local access only." });
    return sendJson(response, 200, assessChiefSupervision({ managerId: supervision[1], periodMs: 86_400_000 }));
  }
  const profile = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/profile$/.exec(pathname);
  if (profile?.[1]) return agentProfileRoute(context, profile[1]);
  if (pathname === "/api/fleet/pause") {
    if (!localHost(request) || (request.method === "POST" && !sameLocalOrigin(request))) {
      return sendJson(response, 403, { error: "Local access only." });
    }
    if (request.method === "POST") {
      let body: unknown;
      try {
        body = await readJsonBody(request);
      } catch {
        return sendJson(response, 400, { error: "Choose whether to pause or resume operations." });
      }
      if (!body || typeof body !== "object" || !("paused" in body) || typeof body.paused !== "boolean") {
        return sendJson(response, 400, { error: "Choose whether to pause or resume operations." });
      }
      try {
        pauseFleet(body.paused);
      } catch {
        return sendJson(response, 503, { error: "The fleet pause state could not be confirmed." });
      }
    } else if (request.method !== "GET") {
      response.setHeader("Allow", "GET, POST");
      return sendJson(response, 405, { error: "Method not allowed." });
    }
    return sendJson(response, 200, { paused: fleetPaused() });
  }
  if (pathname === "/api/playbooks" && request.method === "GET") {
    if (!localHost(request)) {
      sendJson(response, 403, { error: "Local access only." });
      return;
    }
    sendJson(response, 200, businessPlaybookCatalog());
    return;
  }
  const proposalMatch = /^\/api\/playbook-proposals\/([a-z0-9-]{1,128})$/i.exec(pathname);
  if (proposalMatch && request.method === "GET") {
    if (!localHost(request)) {
      sendJson(response, 403, { error: "Local access only." });
      return;
    }
    try {
      const proposal = recordedWorkerApproval(proposalMatch[1]!) ?? proposalReview(proposalMatch[1]!);
      sendJson(response, proposal ? 200 : 404, proposal ?? { error: "Business proposal not found." });
    } catch {
      sendJson(response, 422, { error: "Business proposal could not be reviewed." });
    }
    return;
  }
  if (proposalMatch && request.method === "POST") {
    if (!sameLocalOrigin(request)) return sendJson(response, 403, { error: "Request origin was rejected." });
    try {
      const body: unknown = await readJsonBody(request);
      if (!body || typeof body !== "object" || !("action" in body) || body.action !== "retire" ||
          !("approved" in body) || body.approved !== true) {
        return sendJson(response, 400, { error: "Confirm retirement of the unpublished Worker approval." });
      }
      return sendJson(response, 200, await retireWorkerApproval(proposalMatch[1]!));
    } catch (error) {
      return sendJson(response, error instanceof WorkerApprovalConflict ? error.status : 409,
        { error: error instanceof WorkerApprovalConflict ? error.message : "The Worker approval could not be confirmed. Check its saved state." });
    }
  }
  const workspace = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/workspace$/.exec(pathname);
  if (workspace?.[1] && request.method === "GET") {
    if (!localHost(request)) {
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
    const roster = searchParams.get("roster");
    if (roster !== null) {
      if (!localHost(request)) return sendJson(response, 403, { error: "Local access only." });
      return sendJson(response, 200, await getAgentRoster(roster));
    }
    send(response, 200, JSON.stringify(await getFleetOverview()), "application/json; charset=utf-8");
    return;
  }
  const agentWork = /^\/api\/agents\/([a-z][a-z0-9-]{0,31})\/context$/.exec(pathname);
  if (agentWork?.[1] && request.method === "GET") {
    if (!localHost(request)) {
      return sendJson(response, 403, { error: "Local access only." });
    }
    const { parseWorkspaceWork, workspaceAgentWork } = await import("../jobs/workspace-reads.js");
    let work;
    try {
      work = parseWorkspaceWork(searchParams);
    } catch {
      return sendJson(response, 400, { error: "Choose a valid work context." });
    }
    try {
      const data = workspaceAgentWork(agentWork[1], work);
      const decisions = workspaceOwnerDecisions({ agentId: agentWork[1], jobIds: data.jobIds });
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
      if (payload.launchAutopilot && (!chatGptStatus().connected || !openAiStatus().connected)) {
        return sendJson(response, 409, { error: "Connect ChatGPT and the OpenAI API before launching Autopilot.", issue: "connections", rejection: true });
      }
      if (payload.launchAutopilot && !withFinance(finance => finance.budget()).configured) {
        return sendJson(response, 409, { error: "Save your starting funds and operating limits before launching Autopilot.", issue: "budget", rejection: true });
      }
      if (payload.launchAutopilot) {
        const readiness = autopilotLaunchStatus();
        if (readiness.mandateIssue || readiness.mandateRevision !== payload.mandateRevision) {
          return sendJson(response, 409, { error: readiness.mandateIssue ?? "The mandate changed. Review the current revision before launch.", issue: "mandate", rejection: true });
        }
        if (readiness.chat.state !== "verified" || readiness.api.state !== "verified") {
          return sendJson(response, 409, { error: "Check both AI connections again before launch.", issue: "connections", rejection: true });
        }
      }
      const agent = await createLocalAgent(payload);
      sendJson(response, 201, agent);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Agent creation failed.";
      if (error instanceof MandateError) return sendJson(response, error.status, { error: error.message });
      if (error instanceof RevenueExpansionPaused) {
        return sendJson(response, 409, { error: message, issue: "revenue-pause" });
      }
      if (error instanceof WorkerApprovalConflict) {
        return sendJson(response, error.status, { error: message, issue: "proposal-save" });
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
  return false;
}
