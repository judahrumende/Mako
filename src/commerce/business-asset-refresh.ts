import { createHash } from "node:crypto";
import { readPublicCompetitorPage, type CompetitorPage, type CompetitorPageReader } from "./competitor-refresh.js";
import { fleetPaused } from "../state/fleet-state.js";
import {
  businessAssetResearchLimits, completeBusinessAssetSourceRead, failBusinessAssetSourceRead,
  isBusinessAssetReadCurrent, reserveBusinessAssetSourceRead, runnableBusinessAssetSources,
  validateBusinessAssetSourceUrl,
  type BusinessAssetEvidenceObservation, type BusinessAssetListingObservation, type BusinessAssetSource,
} from "./business-asset-research.js";

export type BusinessAssetRefreshResult = { checked: number; unavailable: number; skipped: number; blocked: boolean };
export type BusinessAssetRefreshOptions = { now?: number; trigger?: "schedule" | "owner"; readPage?: CompetitorPageReader };

const activeReads = new Map<string, Set<AbortController>>();
const readKey = (sourceId: string) => sourceId;

export function abortBusinessAssetSourceReads(sourceId: string): void {
  for (const controller of activeReads.get(readKey(sourceId)) ?? []) controller.abort(new Error("Source grant changed."));
}

export function abortAllBusinessAssetSourceReads(): void {
  for (const controllers of activeReads.values()) for (const controller of controllers) controller.abort(new Error("Asset research paused."));
}

function untrustedText(value: unknown, maximum = 500): string | null {
  if (typeof value !== "string") return null;
  const safe = value.normalize("NFKC").replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[contact details removed]")
    .replace(/(?:\+?\d[\d .()/-]{7,}\d)/g, "[contact details removed]").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return safe ? safe.slice(0, maximum) : null;
}

function publicDescription(value: unknown): string | null {
  if (typeof value !== "string" || /customer\s+(?:names?|emails?|phones?|contacts?|records?|lists?)|buyer\s+(?:names?|emails?|phones?|contacts?|records?|lists?)/i.test(value)) return null;
  return untrustedText(value, 1_000);
}

function typed(value: unknown, expected: string): boolean {
  if (!value || typeof value !== "object") return false;
  const type = (value as Record<string, unknown>)["@type"];
  const types = Array.isArray(type) ? type : [type];
  return types.some(item => typeof item === "string" && item.toLowerCase().endsWith(expected.toLowerCase()));
}

function structuredRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(structuredRows);
  if (!value || typeof value !== "object") return [];
  const row = value as Record<string, unknown>;
  return [row, ...(Array.isArray(row["@graph"]) ? structuredRows(row["@graph"]) : [])];
}

function documents(page: CompetitorPage): unknown[] {
  if (page.body.byteLength > 1_048_576) throw new Error("oversized");
  const text = Buffer.from(page.body).toString("utf8");
  const result: unknown[] = [];
  const script = /<script\b[^>]*\btype\s*=\s*(["'])application\/ld\+json\1[^>]*>([\s\S]*?)<\/script\s*>/gi;
  for (const match of text.matchAll(script)) {
    try { result.push(JSON.parse(match[2])); } catch { /* Invalid public structured data is treated as unavailable evidence. */ }
  }
  if (!result.length && /application\/(?:ld\+json|json)/i.test(page.contentType)) {
    try { result.push(JSON.parse(text)); } catch { /* The exact page did not contain valid structured data. */ }
  }
  return result;
}

function itemListItems(node: Record<string, unknown>): Record<string, unknown>[] {
  const items = node.itemListElement;
  const rows = Array.isArray(items) ? items : items ? [items] : [];
  return rows.flatMap(value => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, unknown>;
    const item = row.item && typeof row.item === "object" ? row.item as Record<string, unknown> : row;
    return [item];
  });
}

function propertyValue(node: Record<string, unknown>, name: string): unknown {
  const direct = node[name];
  if (direct !== undefined) return direct;
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const list = node.additionalProperty;
  for (const property of Array.isArray(list) ? list : list ? [list] : []) {
    if (!property || typeof property !== "object") continue;
    const row = property as Record<string, unknown>;
    if (typeof row.name === "string" && row.name.toLowerCase().replace(/[^a-z0-9]/g, "") === normalized) return row.value;
  }
  return undefined;
}

function safeClaims(value: unknown, maximum = 12): unknown[] {
  const rows = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return rows.slice(0, maximum).flatMap<unknown>((row): unknown[] => {
    if (typeof row === "string" || typeof row === "number") {
      const safe = typeof row === "string" ? untrustedText(row, 240) : Number.isFinite(row) ? row : null;
      return safe === null ? [] : [{ claim: safe, evidence: "seller claim" }];
    }
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const item = row as Record<string, unknown>;
    const amount = typeof item.amount === "string" || typeof item.amount === "number" ? String(item.amount).slice(0, 40) : undefined;
    const currency = typeof item.currency === "string" && /^[A-Za-z]{3}$/.test(item.currency) ? item.currency.toUpperCase() : undefined;
    const periodStart = typeof item.periodStart === "string" ? item.periodStart.slice(0, 24) : undefined;
    const periodEnd = typeof item.periodEnd === "string" ? item.periodEnd.slice(0, 24) : undefined;
    const period = typeof item.period === "string" ? untrustedText(item.period, 80) : undefined;
    return [{ ...(amount ? { amount } : {}), ...(currency ? { currency } : {}), ...(periodStart ? { periodStart } : {}),
      ...(periodEnd ? { periodEnd } : {}), ...(period ? { period } : {}), evidence: "seller claim" }];
  });
}

function parseListing(item: Record<string, unknown>, source: BusinessAssetSource, now: number): BusinessAssetListingObservation | null {
  if (!typed(item, "BusinessAssetListing")) return null;
  const rawUrl = typeof item.url === "string" ? item.url : "";
  let canonicalUrl: string;
  try {
    const result = validateBusinessAssetSourceUrl(rawUrl);
    if (result.domain !== source.domain) return null;
    canonicalUrl = result.url;
  } catch { return null; }
  const offer = item.offers && typeof item.offers === "object" && !Array.isArray(item.offers) ? item.offers as Record<string, unknown> : {};
  const seller = item.seller && typeof item.seller === "object" && !Array.isArray(item.seller) ? item.seller as Record<string, unknown> : {};
  const sellerIdentity = untrustedText(typeof item.seller === "string" ? item.seller : seller.name ?? seller.identifier, 120);
  const rawPrice = typeof offer.price === "string" || typeof offer.price === "number" ? String(offer.price).slice(0, 40) : null;
  const price = rawPrice && /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(rawPrice) ? rawPrice : null;
  const currency = typeof offer.priceCurrency === "string" && /^[A-Za-z]{3}$/.test(offer.priceCurrency) ? offer.priceCurrency.toUpperCase() : null;
  const listingExpiresAt = typeof offer.priceValidUntil === "string" || typeof offer.validThrough === "string"
    ? Date.parse(String(offer.priceValidUntil ?? offer.validThrough)) : NaN;
  const additionalProperty = item.additionalProperty && typeof item.additionalProperty === "object" ? item.additionalProperty : null;
  const facts = {
    sellerIdentity,
    revenueHistory: safeClaims(propertyValue(item, "revenueHistory")),
    statedProfitHistory: safeClaims(propertyValue(item, "profitHistory")),
    trafficClaims: safeClaims(propertyValue(item, "trafficClaims")),
    concentrationClaims: safeClaims(propertyValue(item, "concentrationClaims")),
    seasonality: safeClaims(propertyValue(item, "seasonality"), 24),
    transferTerms: safeClaims(propertyValue(item, "transferTerms"), 12),
    transferRisks: safeClaims(propertyValue(item, "transferRisks"), 12),
    immediateMoneyRequired: propertyValue(item, "immediateMoneyRequired") === true,
    ...(propertyValue(item, "depositAmount") !== undefined ? { depositRequested: true } : {}),
    ...(additionalProperty ? { hasStructuredTransferClaims: true } : {}),
  };
  return { canonicalUrl, sellerIdentity, capturedAt: now, sourceExpiresAt: Number.isFinite(listingExpiresAt) ? listingExpiresAt : source.expiresAt,
    data: { canonicalUrl, title: untrustedText(item.name, 160) ?? "Untitled public listing",
      description: publicDescription(item.description), askingPrice: price && currency ? { amount: price, currency } : null,
      capturedAt: now, listingExpiresAt: Number.isFinite(listingExpiresAt) ? listingExpiresAt : null,
      source: { id: source.id, revision: source.revision, domain: source.domain, url: source.url, role: "listing" },
      listingRevision: createHash("sha256").update(JSON.stringify([rawUrl, item.name, offer.price, offer.priceCurrency, item.description])).digest("hex"), facts } };
}

function sanitizeEvidence(item: Record<string, unknown>, source: BusinessAssetSource, now: number): BusinessAssetEvidenceObservation | null {
  if (!typed(item, "BusinessAssetEvidence")) return null;
  const about = typeof item.about === "string" ? item.about : typeof (item.about as Record<string, unknown> | undefined)?.url === "string"
    ? String((item.about as Record<string, unknown>).url) : "";
  let canonicalUrl: string;
  try { canonicalUrl = validateBusinessAssetSourceUrl(about).url; } catch { return null; }
  const materialRisks: Record<string, unknown> = {};
  for (const key of ["requiresStaff", "debt", "physicalInventory", "regulated", "materialContracts", "materialObligations", "customerDataTransfer", "permissionTransfer"]) {
    const value = propertyValue(item, key);
    if (typeof value === "boolean") materialRisks[key] = value;
  }
  const dependenciesValue = propertyValue(item, "dependencies");
  const dependencies = (Array.isArray(dependenciesValue) ? dependenciesValue : dependenciesValue === undefined ? null : [dependenciesValue])
    ?.flatMap(value => { const safe = untrustedText(typeof value === "string" ? value : typeof value === "object" && value ? String((value as Record<string, unknown>).name ?? "") : "", 120); return safe ? [safe] : []; }) ?? null;
  const historyValue = propertyValue(item, "verifiedNetOwnerEarningsHistory");
  const history = (Array.isArray(historyValue) ? historyValue : historyValue === undefined ? [] : [historyValue]).slice(0, 12).flatMap(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>;
    return [{ amount: typeof row.amount === "string" || typeof row.amount === "number" ? String(row.amount).slice(0, 40) : null,
      currency: typeof row.currency === "string" ? row.currency.toUpperCase().slice(0, 3) : null,
      periodStart: typeof row.periodStart === "string" ? row.periodStart.slice(0, 24) : null,
      periodEnd: typeof row.periodEnd === "string" ? row.periodEnd.slice(0, 24) : null,
      netOf: Array.isArray(row.netOf) ? row.netOf.flatMap(net => { const text = untrustedText(String(net), 40); return text ? [text.toLowerCase()] : []; }).slice(0, 12) : [] }];
  });
  const amountObject = (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    return { status: typeof row.status === "string" ? row.status.slice(0, 40).toLowerCase() : "unknown",
      amount: typeof row.amount === "string" || typeof row.amount === "number" ? String(row.amount).slice(0, 40) : null,
      currency: typeof row.currency === "string" ? row.currency.toUpperCase().slice(0, 3) : null };
  };
  const liabilities = amountObject(propertyValue(item, "liabilities"));
  const transferCosts = amountObject(propertyValue(item, "transferCosts"));
  const maintenance = propertyValue(item, "maintenanceHoursPerWeek");
  const support = untrustedText(String(propertyValue(item, "supportExpectations") ?? ""), 240);
  const authority = propertyValue(item, "sellerAuthorityStatus");
  const evidence = {
    sellerAuthorityStatus: typeof authority === "string" ? authority.toLowerCase().slice(0, 40) : "unknown",
    verifiedNetOwnerEarningsHistory: history,
    liabilities,
    transferCosts,
    materialRisks,
    licenceTransferable: typeof propertyValue(item, "licenceTransferable") === "boolean" ? propertyValue(item, "licenceTransferable") : null,
    contractsTransferable: typeof propertyValue(item, "contractsTransferable") === "boolean" ? propertyValue(item, "contractsTransferable") : null,
    maintenanceHoursPerWeek: typeof maintenance === "number" ? maintenance : null,
    dependencies,
    supportExpectations: support,
    runbookAvailable: typeof propertyValue(item, "runbookAvailable") === "boolean" ? propertyValue(item, "runbookAvailable") : null,
    capturedAt: now,
  };
  return { canonicalUrl, capturedAt: now, sourceExpiresAt: source.expiresAt,
    data: { canonicalUrl, source: { id: source.id, revision: source.revision, domain: source.domain, url: source.url, role: "independent-evidence" }, evidence } };
}

function parsePage(page: CompetitorPage, source: BusinessAssetSource, now: number): BusinessAssetListingObservation[] | BusinessAssetEvidenceObservation[] {
  const items = documents(page).flatMap(structuredRows).flatMap(node => typed(node, "ItemList") ? itemListItems(node) : []);
  const observations = source.role === "listing"
    ? items.flatMap(item => { const observation = parseListing(item, source, now); return observation ? [observation] : []; })
    : items.flatMap(item => { const observation = sanitizeEvidence(item, source, now); return observation ? [observation] : []; });
  const seen = new Set<string>();
  return observations.filter(observation => {
    const key = source.role === "listing"
      ? `${(observation as BusinessAssetListingObservation).canonicalUrl}\0${(observation as BusinessAssetListingObservation).sellerIdentity?.toLocaleLowerCase() ?? "unknown seller"}`
      : (observation as BusinessAssetEvidenceObservation).canonicalUrl;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, businessAssetResearchLimits.listingsPerDomainPerUtcDay);
}

function errorCode(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "unavailable";
  return /^[a-z][a-z0-9_]{0,40}$/.test(code) ? code : "unavailable";
}

export async function refreshBusinessAssetSources(options: BusinessAssetRefreshOptions = {}): Promise<BusinessAssetRefreshResult> {
  const now = options.now ?? Date.now();
  if (process.env.ARCHIPELAGO_FIXTURE_URL && !options.readPage) return { checked: 0, unavailable: 0, skipped: 0, blocked: true };
  const readPage = options.readPage ?? readPublicCompetitorPage;
  const sources = runnableBusinessAssetSources(now);
  if (!sources.length) return { checked: 0, unavailable: 0, skipped: 0, blocked: fleetPaused() };
  let checked = 0;
  let unavailable = 0;
  let skipped = 0;
  for (const source of sources) {
    if (fleetPaused()) { skipped += 1; continue; }
    const reserved = await reserveBusinessAssetSourceRead(source.id, now);
    if (!("reservation" in reserved)) { skipped += 1; continue; }
    const { reservation } = reserved;
    const controller = new AbortController();
    const key = readKey(source.id);
    const controllers = activeReads.get(key) ?? new Set<AbortController>();
    controllers.add(controller);
    activeReads.set(key, controllers);
    try {
      const stillAllowed = () => !fleetPaused() && isBusinessAssetReadCurrent(source.id, source.revision, Date.now());
      const page = await readPage(source.url, controller.signal, stillAllowed);
      if (!stillAllowed()) throw Object.assign(new Error("Source grant changed."), { code: "aborted" });
      const observations = parsePage(page, source, now);
      const committed = await completeBusinessAssetSourceRead(reservation, observations, now);
      if (committed.committed) checked += 1;
      else if (committed.reason === "paused" || committed.reason === "source_revoked") skipped += 1;
      else unavailable += 1;
    } catch (error) {
      await failBusinessAssetSourceRead(reservation, errorCode(error), now);
      if (fleetPaused() || !isBusinessAssetReadCurrent(source.id, source.revision, Date.now())) skipped += 1;
      else unavailable += 1;
    } finally {
      controllers.delete(controller);
      if (!controllers.size) activeReads.delete(key);
    }
  }
  return { checked, unavailable, skipped, blocked: fleetPaused() };
}
