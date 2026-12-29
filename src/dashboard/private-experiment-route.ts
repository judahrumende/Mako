import { createPrivateExperiment, readPrivateExperiments, readPrivateExperiment, recordHeldRehearsal, revisePrivateExperiment } from "../commerce/private-experiments.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";

export const privateExperimentRoute: RouteHandler = async ({ request, response, pathname, searchParams }) => {
  if (pathname !== "/api/private-experiments" && pathname !== "/api/private-experiments/rehearsal" && pathname !== "/api/private-experiments/revision") return false;
  if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local Owner access required." });
  try {
    if (pathname.endsWith("/rehearsal")) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "Use POST to record a held rehearsal." });
      const body = await readJsonBody(request, 16_384);
      return sendJson(response, 201, recordHeldRehearsal(body as Parameters<typeof recordHeldRehearsal>[0]));
    }
    if (pathname.endsWith("/revision")) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "Use POST to save a new plan revision." });
      const body = await readJsonBody(request, 16_384) as {
        workspaceId: string; businessId: string; experimentId: string; expectedRevision: number;
        revision: Parameters<typeof revisePrivateExperiment>[4];
      };
      if (!body || !body.revision) throw Error("Revision is required.");
      return sendJson(response, 201, revisePrivateExperiment(body.workspaceId,body.businessId,body.experimentId,
        body.expectedRevision,body.revision));
    }
    if (request.method === "GET") {
      const workspaceId = searchParams.get("workspaceId"), businessId = searchParams.get("businessId");
      if (!workspaceId || !businessId) throw Error("Business scope required.");
      const experimentId = searchParams.get("experimentId"), rawRevision = searchParams.get("revision");
      if (!experimentId) return sendJson(response, 200, readPrivateExperiments(workspaceId,businessId));
      const revision = rawRevision === null ? undefined : Number(rawRevision);
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) throw Error("Invalid revision.");
      const experiment = readPrivateExperiment(workspaceId,businessId,experimentId,revision);
      return sendJson(response, experiment ? 200 : 404, experiment ? { availability: "available", experiment } : { availability: "unavailable", experiment: null });
    }
    if (request.method === "POST") {
      const body = await readJsonBody(request, 16_384);
      return sendJson(response, 201, createPrivateExperiment(body as Parameters<typeof createPrivateExperiment>[0]));
    }
    return sendJson(response, 405, { error: "Method not supported." });
  } catch {
    return sendJson(response, 400, { error: "Private experiment unavailable or invalid. Check the current Business scope and request identity." });
  }
};
