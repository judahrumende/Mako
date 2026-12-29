import { readPortfolio } from "../conversations/command-portfolio.js";
import { localReadOrMutation, sameLocalOrigin, sendJson, type RouteContext } from "./dashboard-http.js";

type HomeScope = { kind: "portfolio" } | { kind: "business"; businessId: string };
type Page = { offset: number; revision: string };

/** Public typed contract for the read-only Home evidence endpoint. */
export interface HomeEvidenceResponse {
  version: 1;
  scope: HomeScope;
  observedAt: number;
  source: { availability: "current" | "partial" | "unavailable"; revision: string | null };
  coverage: {
    /** This section includes lifecycle fields whose source is not complete. */
    availability: "partial" | "unavailable";
    operatingAvailability: "current" | "partial" | "unavailable";
    lifecycleAvailability: "unavailable";
    coverageReason: string;
    operatingCount: number | null;
    /** Unknown until a durable admission-history completeness marker exists. */
    launchedCount: null;
    closedCount: null;
    initialOpenings: null;
    additions: null;
    replacements: null;
    initialPlaces: null;
    unfilledInitialPlaces: null;
    outstandingReplacementNeeds: null;
    closedBusinessesWithOrders: null;
  };
  performance: {
    availability: "partial" | "unavailable";
    qualified: number | null;
    declining: number | null;
    evaluating: null;
    unassessedCount: number | null;
    note: string;
  };
  activity: {
    availability: "partial" | "unavailable";
    date: string | null;
    opportunities: number | null;
    acceptedOrders: null;
    openings: null;
    additions: number | null;
    replacements: number | null;
  };
  businesses: Array<{ businessId: string; status: string; operating: boolean | null; openedAt: number | null; closedAt: number | null; purpose: string | null }>;
  consequentialChanges: { availability: "unavailable"; items: []; nextCursor: null };
  chiefSummary: { availability: "unavailable"; text: null };
  nextCursor: string | null;
}

const routePath = "/api/home/evidence";
export function homeCoverageAvailability(source: HomeEvidenceResponse["source"]["availability"]): HomeEvidenceResponse["coverage"]["availability"] {
  return source === "unavailable" ? "unavailable" : "partial";
}
function parseScope(params: URLSearchParams): HomeScope | null {
  const kind = params.get("scope");
  if (kind === "portfolio" && params.get("businessId") === null) return { kind: "portfolio" };
  const businessId = params.get("businessId");
  if (kind === "business" && businessId && /^[a-zA-Z0-9_-]{1,100}$/.test(businessId)) return { kind: "business", businessId };
  return null;
}
function scopeKey(scope: HomeScope) { return scope.kind === "portfolio" ? "portfolio" : `business:${scope.businessId}`; }
function encodeCursor(scope: HomeScope, page: Page) {
  return Buffer.from(JSON.stringify({ scope: scopeKey(scope), ...page })).toString("base64url");
}
function decodeCursor(token: string, scope: HomeScope): Page | null {
  if (token.length > 2048) return null;
  try {
    const parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as Record<string, unknown>;
    if (parsed.scope !== scopeKey(scope) || !Number.isSafeInteger(parsed.offset) || typeof parsed.revision !== "string") return null;
    return { offset: parsed.offset as number, revision: parsed.revision };
  } catch { return null; }
}

export async function homeEvidenceRoute({ request, response, pathname, searchParams }: RouteContext): Promise<void | false> {
  if (pathname !== routePath) return false;
  if (!localReadOrMutation(request) || request.headers.origin && !sameLocalOrigin(request) || request.headers["sec-fetch-site"] === "cross-site")
    return sendJson(response, 403, { error: "Local access only." });
  if (request.method !== "GET") return sendJson(response, 405, { error: "Home evidence is read-only." });
  const scope = parseScope(searchParams);
  if (!scope || [...searchParams.keys()].some(key => !["scope", "businessId", "cursor"].includes(key)) ||
      [...searchParams.keys()].some(key => searchParams.getAll(key).length !== 1))
    return sendJson(response, 400, { error: "Choose one explicit portfolio or Business scope." });
  const cursorToken = searchParams.get("cursor");
  const decodedPage = cursorToken ? decodeCursor(cursorToken, scope) : null;
  if (cursorToken && !decodedPage) return sendJson(response, 400, { error: "Refresh Home evidence with the selected scope." });
  const page = decodedPage ?? undefined;
  const observedAt = Date.now();
  try {
    const source = readPortfolio(scope, observedAt, page);
    const sourceAvailability: HomeEvidenceResponse["source"]["availability"] = source.sources[0]?.availability === "current"
      ? "current" : source.sources[0]?.availability === "partial" ? "partial" : "unavailable";
    const available = sourceAvailability !== "unavailable";
    const summary = source.summary;
    const today = summary.daily?.at(-1) ?? null;
    const result: HomeEvidenceResponse = {
      version: 1,
      scope,
      observedAt,
      source: { availability: sourceAvailability, revision: source.sources[0]?.revision ?? null },
      coverage: {
        availability: homeCoverageAvailability(sourceAvailability),
        operatingAvailability: sourceAvailability,
        lifecycleAvailability: "unavailable",
        coverageReason: "Operating evidence and lifecycle totals have different coverage. The public source has no durable complete admissions ledger.",
        operatingCount: summary.operating,
        // Table presence alone cannot prove the lifetime admissions ledger is complete.
        launchedCount: null,
        closedCount: null,
        // The public read path has no complete, typed aggregate for these lifecycle obligations.
        initialOpenings: null, additions: null, replacements: null, initialPlaces: null,
        unfilledInitialPlaces: null, outstandingReplacementNeeds: null, closedBusinessesWithOrders: null,
      },
      performance: {
        availability: available ? "partial" : "unavailable",
        qualified: summary.qualified,
        declining: summary.declining,
        evaluating: null,
        unassessedCount: available ? source.coverage.missing : null,
        note: "Full performance class breakdown and review due count are not exposed by the current read contract.",
      },
      activity: {
        availability: today ? "partial" : "unavailable",
        date: today?.date ?? null,
        opportunities: today?.opportunities ?? null,
        acceptedOrders: null,
        openings: null,
        additions: today?.additions ?? null,
        replacements: today?.replacements ?? null,
      },
      businesses: source.rows.map(row => ({ businessId: row.businessId, status: row.status, operating: row.operating,
        openedAt: row.openedAt, closedAt: row.closedAt, purpose: row.purpose })),
      consequentialChanges: { availability: "unavailable", items: [], nextCursor: null },
      chiefSummary: { availability: "unavailable", text: null },
      nextCursor: source.nextPage ? encodeCursor(scope, source.nextPage) : null,
    };
    return sendJson(response, 200, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Home evidence is unavailable.";
    if (/disabled/i.test(message)) return sendJson(response, 503, { error: "Home evidence source is disabled.", availability: "unavailable" });
    if (/refresh/i.test(message)) return sendJson(response, 409, { error: "Home evidence changed. Refresh the selected scope." });
    if (/available Business|scope/i.test(message)) return sendJson(response, 400, { error: "Choose an available Business or portfolio scope." });
    return sendJson(response, 503, { error: "Home evidence is unavailable.", availability: "unavailable" });
  }
}
