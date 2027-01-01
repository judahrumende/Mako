import { createPrivateExperiment, readPrivateExperiments, readPrivateExperiment, recordHeldRehearsal, revisePrivateExperiment } from "../commerce/private-experiments.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";
import type { IncomingMessage } from "node:http";

/** Provided only by a future server-side verified Owner/Business authority seam. */
export type VerifiedPrivateExperimentScope = Readonly<{
  ownerId: string; workspaceId: string; businessId: string;
  authorizationRevision: string; businessReference: string;
}>;
export type PrivateExperimentScopeResolver = (request: IncomingMessage) => Promise<VerifiedPrivateExperimentScope | null>;

function validScope(scope: VerifiedPrivateExperimentScope | null | undefined): scope is VerifiedPrivateExperimentScope {
  return !!scope && [scope.ownerId,scope.workspaceId,scope.businessId,scope.authorizationRevision,scope.businessReference]
    .every(value => typeof value === "string" && value.length > 0 && value === value.trim());
}
function bodyMatchesScope(value: unknown, scope: VerifiedPrivateExperimentScope): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    (value as Record<string,unknown>).workspaceId === scope.workspaceId &&
    (value as Record<string,unknown>).businessId === scope.businessId;
}

export async function verifiedExperimentScope(request: IncomingMessage, resolveScope?: PrivateExperimentScopeResolver) {
  const forwarded = Object.keys(request.headers).some(key => key === "forwarded" || key === "x-mako-forwarded" || key.startsWith("x-forwarded-"));
  if (forwarded || !localReadOrMutation(request) || !resolveScope) return null;
  try {
    const scope = await resolveScope(request);
    return validScope(scope) ? scope : null;
  } catch { return null; }
}

export function privateExperimentRoute(resolveScope?: PrivateExperimentScopeResolver): RouteHandler {
  return async ({ request, response, pathname, searchParams }) => {
    if (pathname !== "/api/private-experiments" && pathname !== "/api/private-experiments/rehearsal" && pathname !== "/api/private-experiments/revision") return false;
    const scope = await verifiedExperimentScope(request, resolveScope);
    if (!scope) return sendJson(response, 403, { error: "Verified Owner and Business scope required." });
    const stillAuthorized = async () => {
      const current = await verifiedExperimentScope(request, resolveScope);
      return current && current.ownerId === scope.ownerId && current.workspaceId === scope.workspaceId &&
        current.businessId === scope.businessId && current.businessReference === scope.businessReference &&
        current.authorizationRevision === scope.authorizationRevision;
    };
    try {
    if (pathname.endsWith("/rehearsal")) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "Use POST to record a held rehearsal." });
      const body = await readJsonBody(request, 16_384);
      if (!bodyMatchesScope(body,scope) || !await stillAuthorized()) return sendJson(response,403,{error:"Verified Business scope mismatch."});
      return sendJson(response, 201, recordHeldRehearsal(body as Parameters<typeof recordHeldRehearsal>[0]));
    }
    if (pathname.endsWith("/revision")) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "Use POST to save a new plan revision." });
      const rawBody = await readJsonBody(request, 16_384);
      if (!bodyMatchesScope(rawBody,scope) || !await stillAuthorized()) return sendJson(response,403,{error:"Verified Business scope mismatch."});
      const body = rawBody as unknown as {
        workspaceId: string; businessId: string; experimentId: string; expectedRevision: number;
        revision: Parameters<typeof revisePrivateExperiment>[4];
      };
      if (!body || !body.revision) throw Error("Revision is required.");
      return sendJson(response, 201, revisePrivateExperiment(body.workspaceId,body.businessId,body.experimentId,
        body.expectedRevision,body.revision));
    }
    if (request.method === "GET") {
      const workspaceId = searchParams.get("workspaceId"), businessId = searchParams.get("businessId");
      if (workspaceId !== scope.workspaceId || businessId !== scope.businessId) return sendJson(response,403,{error:"Verified Business scope mismatch."});
      const experimentId = searchParams.get("experimentId"), rawRevision = searchParams.get("revision");
      if (!experimentId) return sendJson(response, 200, readPrivateExperiments(workspaceId,businessId));
      const revision = rawRevision === null ? undefined : Number(rawRevision);
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) throw Error("Invalid revision.");
      const experiment = readPrivateExperiment(workspaceId,businessId,experimentId,revision);
      return sendJson(response, experiment ? 200 : 404, experiment ? { availability: "available", experiment } : { availability: "unavailable", experiment: null });
    }
    if (request.method === "POST") {
      const body = await readJsonBody(request, 16_384);
      if (!bodyMatchesScope(body,scope) || !await stillAuthorized()) return sendJson(response,403,{error:"Verified Business scope mismatch."});
      return sendJson(response, 201, createPrivateExperiment(body as Parameters<typeof createPrivateExperiment>[0]));
    }
    return sendJson(response, 405, { error: "Method not supported." });
    } catch {
    return sendJson(response, 400, { error: "Private experiment unavailable or invalid. Check the current Business scope and request identity." });
    }
  };
}
