import { agentIds } from "../fleet-paths.js";
import { ConversationInputError } from "../conversations/conversation-records.js";
import { workspaceActivity } from "../jobs/workspace-reads.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { fleetPaused } from "../state/fleet-state.js";
import { executionStatus, JobStore } from "../state/jobs.js";
import { workspaceOwnerDecisions } from "./chief-service.js";
import { profileFinance } from "./profile-finance.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteContext } from "./dashboard-http.js";
import { profileIdentity, saveProfileIdentity } from "./profile-identity.js";
import { businessStory } from "./profile-story.js";
import { profileUsage } from "./profile-usage.js";

const chief = "chief-of-staff";

function available<T>(read: () => T): T | null {
  try { return read(); } catch { return null; }
}

function readProfile(id: string, now: number, summary: boolean) {
  return readAgentSnapshot(id, (db, config) => {
    const jobs = new JobStore(db, false);
    const running = jobs.running();
    const next = jobs.next();
    const identity = {
      id, ...profileIdentity(config),
      state: running ? "running" : jobs.pauseReason() || fleetPaused() ? "paused" : next ? "queued" : "idle",
      fresh: !!running && executionStatus(running, now) === "fresh",
      nextJobAt: next ? new Date(next.dueAt).toISOString() : null,
    };
    const story = id === chief ? null : businessStory(config);
    if (summary) return { ...identity, model: story?.label };
    return { ...identity, story, finance: profileFinance(db, id),
      usage: available(() => profileUsage(db, now, config.createdAt)) };
  });
}

function fleetSummary(ids: string[], now: number) {
  const workers = ids.filter(id => id !== chief).map(id =>
    available(() => readProfile(id, now, true)) ?? { id, name: id, state: "unavailable" });
  const dispatch = available(() => workspaceActivity(now).dispatcher.state);
  return { workers, dispatch, paused: available(fleetPaused), decisions: available(() => workspaceOwnerDecisions()) };
}

export async function agentProfileRoute({ request, response }: RouteContext, id: string) {
  if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
  const ids = available(() => agentIds());
  if (!ids) return sendJson(response, 503, { error: "Fleet unavailable." });
  if (!ids.includes(id)) return sendJson(response, 404, { error: "Agent not found." });
  if (request.method === "POST") {
    let input;
    try { input = await readJsonBody(request, 160_000); }
    catch { return sendJson(response, 400, { error: "Invalid profile details." }); }
    try {
      return sendJson(response, 200, await saveProfileIdentity(id, input));
    } catch (error) {
      if (error instanceof ConversationInputError) return sendJson(response, 400, { error: error.ownerMessage });
      return sendJson(response, 503, { error: "Couldn’t save this profile." });
    }
  }
  if (request.method !== "GET") return sendJson(response, 405, { error: "Method not allowed." });
  const checkedAt = Date.now();
  const agent = available(() => readProfile(id, checkedAt, false));
  if (!agent) return sendJson(response, 503, { error: "Profile unavailable." });
  const fleet = id === chief ? fleetSummary(ids, checkedAt) : null;
  return sendJson(response, 200, { ...agent, checkedAt, fleet });
}
