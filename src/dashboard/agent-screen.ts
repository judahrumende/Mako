import { browserRegistrationRequests, decideBrowserRegistration } from "../browser/records.js";
import { saveBrowserGuide, saveScreenshot, deleteScreenshots, screenHistory, screenshot } from "../browser/screen-history.js";
import { agentIds, isAgentId } from "../fleet-paths.js";
import { idleBrowserView, type BrowserInput, type BrowserViewScope } from "../browser/agent-browser.js";
import { readScreen, screenAttention, screenControl, screenFrame, screenHeartbeat, screenInput } from "../browser/browser-view-client.js";
import { localReadOrMutation, readJsonBody, send, sendJson, type RouteHandler } from "./dashboard-http.js";

type ControlLease = { scope: BrowserViewScope; client: string; draft?: { site: string; steps: string[]; ended: boolean }; expiry?: NodeJS.Timeout };
let owner: ControlLease | undefined;

function release() {
  clearTimeout(owner?.expiry);
  owner = undefined;
}

async function disconnect(scope: BrowserViewScope, lease: ControlLease) {
  if (owner === lease) release();
  const current = await readScreen(scope.agentId);
  if (current.teaching || lease.draft) await screenControl(scope, "teach-discard", lease.client);
  return screenControl(scope, "disconnect", lease.client);
}

function heartbeat(lease: ControlLease) {
  clearTimeout(lease.expiry);
  lease.expiry = setTimeout(() => {
    if (owner !== lease) return;
    release();
    void readScreen(lease.scope.agentId).then(current => {
      if (current.jobId === lease.scope.jobId && current.control === "owner") {
        return disconnect({ ...lease.scope, generation: current.generation }, lease);
      }
    }).catch(() => {});
  }, 12000);
  lease.expiry.unref();
}

function validInput(input: BrowserInput) {
  switch (input?.type) {
    case "click": return Number.isFinite(input.x) && Number.isFinite(input.y);
    case "scroll": return Number.isFinite(input.deltaX) && Number.isFinite(input.deltaY);
    case "key": return typeof input.key === "string" && input.key.length < 20;
    case "text": return typeof input.text === "string" && input.text.length <= 2000;
    default: return false;
  }
}

export const agentScreenRoutes: RouteHandler = async ({ request, response, pathname, searchParams }) => {
  const match = /^\/api\/agent-screen\/([^/]+)$/.exec(pathname);
  const attention = pathname === "/api/browser-attention";
  if (!match && !attention) return false;
  const agentId = match?.[1] ?? "";
  const site = request.headers["sec-fetch-site"];
  if (!localReadOrMutation(request) || (site && site !== "same-origin" && site !== "none")) {
    return sendJson(response, 403, { error: "Open the local dashboard." });
  }
  if (attention) {
    if (request.method !== "GET") return sendJson(response, 405, {});
    return sendJson(response, 200, { requests: await screenAttention() });
  }
  if (!isAgentId(agentId) || !agentIds().includes(agentId)) return sendJson(response, 404, {});
  try {
    const view = await readScreen(agentId);
    const job = searchParams.get("job");
    if (request.method === "GET" && searchParams.has("history")) return sendJson(response, 200, screenHistory(agentId, job));
    const stored = searchParams.get("capture");
    if (request.method === "GET" && stored) {
      const image = screenshot(agentId, stored);
      return image ? send(response, 200, image, "image/png") : sendJson(response, 404, {});
    }
    if (job && view.jobId !== job) {
      if (request.method === "GET" && !searchParams.has("frame")) return sendJson(response, 200, idleBrowserView(agentId));
      return sendJson(response, 404, {});
    }
    if (request.method === "GET") {
      if (!searchParams.has("frame")) {
        const registrations = view.jobId ? browserRegistrationRequests(agentId, view.jobId) as
          { id: string; url: string; receipt: string; state: string }[] : [];
        const request = registrations.find(row => row.state === "pending");
        return sendJson(response, 200, { ...view, registration: request && {
          id: request.id, url: request.url, receipt: request.receipt,
        } });
      }
      const generation = Number(searchParams.get("frame"));
      if (!job || generation !== view.generation || view.sensitive || view.verification === "authentication") return sendJson(response, 409, {});
      const frame = await screenFrame({ agentId, jobId: job, generation });
      if (!frame) return sendJson(response, 409, {});
      return send(response, 200, frame, "image/png");
    }
    if (request.method !== "POST") return sendJson(response, 405, {});
    const body = await readJsonBody(request, 8192) as Record<string, unknown>;
    const client = body?.client;
    if (typeof client !== "string" || !/^[0-9a-f-]{36}$/.test(client)) return sendJson(response, 400, {});
    if (body.action === "delete-screenshots") {
      deleteScreenshots(agentId);
      return sendJson(response, 200, { deleted: true });
    }
    const current = await readScreen(agentId);
    if (!current.jobId || current.jobId !== body.jobId || current.generation !== body.generation) {
      return sendJson(response, 409, { error: "This tab has changed. Check the current page." });
    }
    const scope = { agentId, jobId: current.jobId, generation: current.generation };
    const action = body.action;
    if (action === "registration" && typeof body.id === "string" && typeof body.approve === "boolean") {
      const rows = browserRegistrationRequests(agentId, current.jobId) as { id: string; url: string; receipt: string }[];
      const item = rows.find(row => row.id === body.id);
      if (!item || item.url !== body.url || item.receipt !== body.receipt || new URL(item.url).origin !== current.site) {
        return sendJson(response, 409, { error: "Registration details have changed." });
      }
      decideBrowserRegistration(scope, item.id, body.approve);
      return sendJson(response, 200, current);
    }
    if (action === "save-screenshot") {
      if (current.verification) return sendJson(response, 409, { error: "Verification cannot be recorded." });
      const frame = await screenFrame(scope);
      if (!frame) return sendJson(response, 409, { error: "This frame cannot be saved." });
      saveScreenshot(scope, frame);
      return sendJson(response, 200, current);
    }
    if (action === "takeover" && current.control !== "owner") {
      release();
      const result = await screenControl(scope, "takeover", client);
      owner = { client, scope };
      heartbeat(owner);
      return sendJson(response, 200, result);
    }
    if (!owner || owner.client !== client || owner.scope.agentId !== agentId ||
        owner.scope.jobId !== scope.jobId || current.control !== "owner") {
      return sendJson(response, 409, { error: "Another viewer has control or this session ended." });
    }
    owner.scope = scope;
    heartbeat(owner);
    if (action === "heartbeat") return sendJson(response, 200, await screenHeartbeat(scope, client));
    if (action === "input" && validInput(body.input as BrowserInput)) {
      const lease = owner;
      const input = body.input as BrowserInput;
      const next = await screenInput(scope, input, client);
      if (lease.draft && !lease.draft.ended && current.teaching && !next.sensitive &&
          current.site === lease.draft.site && lease.draft.steps.length < 50) {
        const step = input.type === "text" ? "Enter the approved value (text omitted)" :
          input.type === "scroll" ? (input.deltaY > 0 ? "Scroll down" : "Scroll up") :
          input.type === "key" ? "Press " + input.key :
          next.lastStep || "Select the demonstrated control";
        if (input.type !== "text" || lease.draft.steps.at(-1) !== step) lease.draft.steps.push(step.slice(0, 200));
      }
      return sendJson(response, 200, next);
    }
    if (action === "save-guide" && owner.draft?.ended) {
      saveBrowserGuide(agentId, owner.draft.site, owner.draft.steps);
      owner.draft = undefined;
      return sendJson(response, 200, current);
    }
    if (action === "teach-start" && (!current.site || current.sensitive || owner.draft)) {
      return sendJson(response, 409, { error: "Teaching unavailable on this page." });
    }
    if (action === "handback" && (current.teaching || owner.draft)) return sendJson(response, 409, { error: "End teaching first." });
    if (action === "disconnect") return sendJson(response, 200, await disconnect(scope, owner));
    if (action === "handback" || action === "teach-start" ||
        action === "teach-end" || action === "teach-discard") {
      const lease = owner;
      const result = await screenControl(scope, action, client);
      if (action === "teach-start" && current.site) lease.draft = { site: current.site, steps: [], ended: false };
      if (action === "teach-discard") lease.draft = undefined;
      if (action === "teach-end" && lease.draft) {
        lease.draft.ended = true;
        return sendJson(response, 200, { ...result, proposal: lease.draft });
      }
      if (action === "handback" && owner === lease) release();
      return sendJson(response, 200, result);
    }
    return sendJson(response, 400, {});
  } catch { return sendJson(response, 409, { error: "Browser action unavailable. Check the current tab." }); }
};
