import { lstatSync } from "node:fs";
import { connectionHealth } from "./connection-health.js";
import { commercialReadiness } from "./commercial-readiness.js";
import { agentDirectory, loadAgent } from "../local-config.js";
import { agentIdPattern, jobPagePattern } from "./dashboard-paths.js";
import { dashboardRunsEnabled, localHost, sendJson, type RouteContext } from "./dashboard-http.js";

function chiefConfiguration(): "missing" | "configured" | "unavailable" {
  const directory = agentDirectory("chief-of-staff");
  try {
    if (!lstatSync(directory, { throwIfNoEntry: false })) return "missing";
    loadAgent(directory);
    return "configured";
  } catch {
    return "unavailable";
  }
}

export async function jobRoutes({ request, response, pathname, searchParams }: RouteContext): Promise<void | false> {
  if (request.method === "GET" && pathname === "/api/jobs") {
    const title = searchParams.get("title")?.trim() ?? "";
    if (searchParams.has("title") && !localHost(request)) {
      return sendJson(response, 403, { error: "Local access only." });
    }
    if (searchParams.has("title") && (title.length < 2 || title.length > 96)) {
      return sendJson(response, 400, { error: "Enter 2 to 96 characters to search job titles." });
    }
    const { parseJobCursor, parseJobGroup, workspaceJobs } = await import("../jobs/workspace-reads.js");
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
    if (!localHost(request)) {
      return sendJson(response, 403, { error: "Local access only." });
    }
    const refs = searchParams.getAll("ref");
    const matches = refs.map(ref => jobPagePattern.exec(`/jobs/${ref}`));
    if (refs.length > 25 || matches.some(match => !match)) {
      return sendJson(response, 400, { error: "Choose up to 25 valid jobs." });
    }
    try {
      const { workspaceJobPreviews } = await import("../jobs/workspace-reads.js");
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
      const { workspaceJob } = await import("../jobs/workspace-reads.js");
      const result = workspaceJob(exactJob[1], exactJob[2]);
      return result ? sendJson(response, 200, result) : sendJson(response, 404, { error: "Job not found." });
    } catch {
      return sendJson(response, 503, { error: "Couldn’t check this job." });
    }
  }
  if (request.method === "GET" && pathname === "/api/inbox/proposals") {
    try {
      const { workspacePendingProposals } = await import("../jobs/workspace-reads.js");
      return sendJson(response, 200, { proposals: workspacePendingProposals() });
    } catch {
      return sendJson(response, 503, { error: "Couldn’t check agent proposals." });
    }
  }
  if (request.method === "GET" && pathname === "/api/workspace-readiness") {
    const mode = process.env.ARCHIPELAGO_FIXTURE_URL ? "fixture"
      : dashboardRunsEnabled() ? "real" : "off";
    if (!localHost(request)) return sendJson(response, 200, { mode });
    const chief = chiefConfiguration();
    const connections = connectionHealth();
    const capabilities = await commercialReadiness(chief, connections, mode);
    const { commercialAssessment } = await import("../commerce/commercial-assessment.js");
    const supervisedReady = mode === "real" && [capabilities.research, capabilities.contact,
      capabilities.invoice, capabilities.settlement, capabilities.delivery].every(stage => stage.state !== "blocked");
    const assessment = commercialAssessment(supervisedReady);
    return sendJson(response, 200, { mode, chief, connections, capabilities, assessment });
  }
  return false;
}
