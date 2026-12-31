import {
  businessAssetResearchOverview, grantBusinessAssetSource, pauseBusinessAssetResearch, revokeBusinessAssetSource,
  type BusinessAssetSourceRole,
} from "../commerce/business-asset-research.js";
import { abortAllBusinessAssetSourceReads, abortBusinessAssetSourceReads } from "../commerce/business-asset-refresh.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";

export const businessAssetResearchRoute: RouteHandler = async ({ request, response, pathname }) => {
  if (pathname !== "/api/business-asset-research") return false;
  if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Open Business asset research on the local dashboard." });
  if (request.method === "GET") {
    try { return sendJson(response, 200, businessAssetResearchOverview()); }
    catch { return sendJson(response, 503, { error: "Saved business asset evidence is unavailable." }); }
  }
  if (request.method !== "POST") return sendJson(response, 405, { error: "Use the local source and pause controls." });
  try {
    const input = await readJsonBody(request, 8192);
    if (!input || typeof input !== "object" || Array.isArray(input)) return sendJson(response, 400, { error: "Check the exact public source grant." });
    const body = input as Record<string, unknown>;
    if (body.action === "grant" && body.confirmReadOnly === true && body.confirmNoSellerContact === true &&
        body.confirmNoPurchaseAuthority === true && (body.role !== "independent-evidence" || body.confirmIndependent === true) &&
        typeof body.url === "string" &&
        (body.role === "listing" || body.role === "independent-evidence") && Number.isSafeInteger(body.expiresAt) &&
        (body.comparisonCapAudCents === undefined || body.comparisonCapAudCents === null || Number.isSafeInteger(body.comparisonCapAudCents)) &&
        (body.expectedRevision === undefined || Number.isSafeInteger(body.expectedRevision))) {
      const source = await grantBusinessAssetSource({
        url: body.url,
        role: body.role as BusinessAssetSourceRole,
        expiresAt: body.expiresAt as number,
        comparisonCapAudCents: body.comparisonCapAudCents as number | null | undefined,
        confirmReadOnly: true,
        confirmNoSellerContact: true,
        confirmNoPurchaseAuthority: true,
        confirmIndependent: body.role === "independent-evidence" ? true : undefined,
      }, Date.now(), body.expectedRevision as number | undefined);
      return sendJson(response, 200, { source, overview: businessAssetResearchOverview() });
    }
    if (body.action === "pause" && typeof body.paused === "boolean" && Number.isSafeInteger(body.expectedRevision)) {
      const overview = await pauseBusinessAssetResearch(body.paused, body.expectedRevision as number);
      if (body.paused) abortAllBusinessAssetSourceReads();
      return sendJson(response, 200, { overview });
    }
    if (body.action === "revoke" && typeof body.id === "string" && Number.isSafeInteger(body.revision)) {
      const source = await revokeBusinessAssetSource(body.id, body.revision as number);
      abortBusinessAssetSourceReads(body.id);
      return sendJson(response, 200, { source, overview: businessAssetResearchOverview() });
    }
    return sendJson(response, 400, { error: "Confirm the exact public read scope or reload the saved source before changing it." });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const safe = /^(Enter |Use |This Business|The fleet|The source|Choose |Reload |Confirm |The source list|Could not verify|The URL|The exact|Research controls|Research control|The source changed)/.test(message);
    const status = /changed|Reload/i.test(message) ? 409 : safe ? 400 : 503;
    return sendJson(response, status, { error: safe ? message : "The source control could not be confirmed. Reload before retrying." });
  }
};
