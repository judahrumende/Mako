import { readRecordedVentureInventory, type VentureInventoryScope } from "../commerce/recorded-venture-inventory.js";
import { localReadOrMutation, sameLocalOrigin, sendJson, type RouteContext } from "./dashboard-http.js";

export const ventureInventoryPath = "/api/home/venture-inventory";
function scopeFrom(params: URLSearchParams): VentureInventoryScope | null {
  const kind = params.get("scope");
  if (kind === "portfolio" && params.get("businessId") === null) return { kind: "portfolio" };
  const businessId = params.get("businessId");
  if (kind === "business" && businessId && /^[a-zA-Z0-9_-]{1,100}$/.test(businessId)) return { kind: "business", businessId };
  return null;
}

/** Read-only, explicit-scope endpoint for recorded venture state. */
export async function ventureInventoryRoute({ request, response, pathname, searchParams }: RouteContext): Promise<void | false> {
  if (pathname !== ventureInventoryPath) return false;
  if (!localReadOrMutation(request) || request.headers.origin && !sameLocalOrigin(request) || request.headers["sec-fetch-site"] === "cross-site")
    return sendJson(response, 403, { error: "Local access only." });
  if (request.method !== "GET") return sendJson(response, 405, { error: "Venture evidence is read-only." });
  const scope = scopeFrom(searchParams);
  const keys = [...searchParams.keys()];
  if (!scope || keys.some(key => key !== "scope" && key !== "businessId") || keys.some(key => searchParams.getAll(key).length !== 1))
    return sendJson(response, 400, { error: "Choose one explicit portfolio or Business scope." });
  try {
    return sendJson(response, 200, readRecordedVentureInventory(scope));
  } catch {
    return sendJson(response, 400, { error: "Invalid venture evidence scope." });
  }
}
