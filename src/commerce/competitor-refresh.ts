import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { resolve } from "node:path";
import { withFleetLock } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { fleetPaused } from "../state/fleet-state.js";
import { commercialEnabled } from "./commercial-mandate.js";
import {
  competitorLimits, competitorSourceCapacity, competitorSourceIsCurrent, failCompetitorAttempt, validateCompetitorSourceUrl,
  recordCompetitorObservation, reserveCompetitorAttempt, runnableCompetitorSources,
  type CompetitorOfferFacts, type StoredCompetitorSource,
} from "./competitor-intelligence.js";

export type CompetitorPage = { contentType: string; body: Uint8Array };
export type CompetitorPageReader = (exactUrl: string, signal: AbortSignal, stillAllowed?: () => boolean) => Promise<CompetitorPage>;
export type CompetitorRefreshResult = { checked: number; unavailable: number; skipped: number; blocked: boolean };

const activeReads = new Map<string, Set<AbortController>>();
const activeReadKey = (sourceId: string) => `${resolve(fleetDirectory())}\0${sourceId}`;

export function abortCompetitorSourceReads(sourceId: string): void {
  for (const controller of activeReads.get(activeReadKey(sourceId)) ?? []) controller.abort(new Error("Source grant changed."));
}

function propertyText(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim().slice(0, 240);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "included" : "excluded";
  if (Array.isArray(value) && value.length === 1) return propertyText(value[0]);
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return propertyText(object.name) ?? propertyText(object.title) ?? propertyText(object.text) ?? propertyText(object.value) ?? propertyText(object.url);
  }
  return null;
}

function typed(value: unknown, expected: string): boolean {
  const types = Array.isArray((value as { "@type"?: unknown })?.["@type"])
    ? (value as { "@type": unknown[] })["@type"] : [(value as { "@type"?: unknown })?.["@type"]];
  return types.some(type => typeof type === "string" && type.toLowerCase().endsWith(expected.toLowerCase()));
}

function values(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(values);
  if (!value || typeof value !== "object") return [];
  const row = value as Record<string, unknown>;
  return [row, ...(Array.isArray(row["@graph"]) ? values(row["@graph"]) : [])];
}

function extraProperties(...objects: Array<Record<string, unknown> | undefined>): Map<string, string> {
  const result = new Map<string, string>();
  for (const object of objects) {
    const list = object?.additionalProperty;
    for (const item of Array.isArray(list) ? list : list ? [list] : []) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const name = typeof row.name === "string" ? row.name.toLowerCase().replace(/[^a-z0-9]/g, "") : "";
      const value = propertyText(row.value);
      if (name && value) result.set(name, value);
    }
  }
  return result;
}

const term = (extras: Map<string, string>, keys: string[]) => keys.map(key => extras.get(key)).find(Boolean) ?? null;

function parseOfferNode(node: Record<string, unknown>, host: string): CompetitorOfferFacts | null {
  const offerValue = typed(node, "Offer") ? node : node.offers;
  const offers = Array.isArray(offerValue) ? offerValue.filter(value => value && typeof value === "object") :
    offerValue && typeof offerValue === "object" ? [offerValue] : [];
  if (offers.length !== 1) return null;
  const offer = offers[0] as Record<string, unknown>;
  if (!typed(offer, "Offer")) return null;
  const priceSpecification = offer.priceSpecification && typeof offer.priceSpecification === "object"
    ? offer.priceSpecification as Record<string, unknown> : undefined;
  const name = propertyText(node.name) ?? propertyText((offer.itemOffered as Record<string, unknown> | undefined)?.name);
  const price = propertyText(offer.price) ?? propertyText(priceSpecification?.price);
  const currency = propertyText(offer.priceCurrency) ?? propertyText(priceSpecification?.priceCurrency);
  if (!name || !price || !currency || !/^[A-Z]{3}$/.test(currency.toUpperCase()) || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/.test(price)) return null;
  const publisher = propertyText(offer.seller) ?? propertyText(node.provider) ?? propertyText(node.brand) ?? host;
  const extras = extraProperties(node, offer, priceSpecification);
  const availabilityValue = propertyText(offer.availability);
  const taxValue = propertyText(priceSpecification?.valueAddedTaxIncluded);
  const facts: CompetitorOfferFacts = {
    publisher,
    service: name,
    price,
    currency: currency.toUpperCase(),
    market: term(extras, ["market", "customermarket", "eligibleregion"]) ?? propertyText(offer.eligibleRegion) ?? propertyText(node.areaServed),
    segment: term(extras, ["segment", "audience", "audiencetype"]) ?? propertyText(node.audience),
    unit: term(extras, ["unit", "quantity", "unittext"]) ?? propertyText(priceSpecification?.unitText) ?? propertyText(priceSpecification?.unitCode),
    term: term(extras, ["term", "offerterm", "billingduration"]) ?? propertyText(priceSpecification?.billingDuration),
    eligibility: term(extras, ["eligibility", "eligiblecustomer", "eligiblecustomertype"]) ?? propertyText(offer.eligibleCustomerType),
    availability: term(extras, ["availability", "stock"]) ?? availabilityValue?.split("/").at(-1) ?? null,
    tax: term(extras, ["tax", "taxstatus"]) ?? taxValue,
    delivery: term(extras, ["delivery", "deliveryterms", "deliverytime"]) ?? propertyText((offer.shippingDetails as Record<string, unknown> | undefined)?.deliveryTime),
    fees: term(extras, ["fees", "additionalfees", "mandatoryfees"]),
    publishedFrom: propertyText(offer.validFrom) ?? propertyText(priceSpecification?.validFrom),
    publishedUntil: propertyText(offer.priceValidUntil) ?? propertyText(offer.validThrough),
  };
  return facts;
}

export function parseCompetitorOffer(body: Uint8Array, contentType: string, host: string): { facts: CompetitorOfferFacts | null; reason: string | null } {
  if (body.byteLength > competitorLimits.responseBytes) return { facts: null, reason: "The page exceeded the 1 MiB read limit." };
  const text = Buffer.from(body).toString("utf8");
  const documents: unknown[] = [];
  const script = /<script\b[^>]*\btype\s*=\s*(["'])application\/ld\+json\1[^>]*>([\s\S]*?)<\/script\s*>/gi;
  for (const match of text.matchAll(script)) {
    try { documents.push(JSON.parse(match[2])); } catch { /* Ignore invalid structured data and report an incomplete observation. */ }
  }
  if (!documents.length && /application\/ld\+json|application\/json/i.test(contentType)) {
    try { documents.push(JSON.parse(text)); } catch { /* No supported structured offer. */ }
  }
  const offers = documents.flatMap(values).filter(node => typed(node, "Product") || typed(node, "Service") || typed(node, "Offer"))
    .map(node => parseOfferNode(node, host)).filter((facts): facts is CompetitorOfferFacts => facts !== null);
  if (offers.length !== 1) return { facts: null, reason: offers.length > 1
    ? "The page has more than one supported offer." : "No single structured public offer was found." };
  return { facts: offers[0], reason: null };
}

export function isPublicCompetitorAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const parts = address.split(".").map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
        (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) || (a === 198 && (b === 18 || b === 19 || b === 51)) ||
        (a === 203 && b === 0 && parts[2] === 113) || (a === 192 && b === 88 && parts[2] === 99)) return false;
    return parts.every(value => Number.isInteger(value) && value >= 0 && value <= 255);
  }
  if (family !== 6) return false;
  const normalized = address.toLowerCase();
  if (normalized === "::" || normalized === "::1" || normalized.startsWith("fc") || normalized.startsWith("fd") ||
      /^fe[89ab]/.test(normalized) || normalized.startsWith("ff")) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped) return isPublicCompetitorAddress(mapped[1]);
  const [firstPart, secondPart] = normalized.split(":");
  const first = Number.parseInt(firstPart || "0", 16);
  const second = Number.parseInt(secondPart || "0", 16);
  if (first < 0x2000 || first > 0x3fff || (first === 0x2001 && second === 0x0db8) ||
      /^(?:2001:(?:0000|0|0002|2|0010|10|0020|20)|2002)(?::|$)/.test(normalized)) return false;
  return true;
}

function errorWith(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

async function lookupPublicAddress(host: string, timeoutMs: number, signal: AbortSignal): Promise<{ address: string; family: number }> {
  if (isIP(host)) throw errorWith("private_address");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort!: (reason: unknown) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(signal.reason ?? errorWith("aborted"));
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  const addresses = await Promise.race([
    lookup(host, { all: true, verbatim: true }),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(errorWith("timeout")), timeoutMs); }),
    aborted,
  ]).finally(() => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); });
  if (!addresses.length || addresses.some(row => !isPublicCompetitorAddress(row.address))) throw errorWith("private_address");
  return addresses.find(row => row.family === 4) ?? addresses[0];
}

export function pinnedCompetitorLookup(address: string, family: number): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

export async function readPublicCompetitorPage(exactUrl: string, signal: AbortSignal, stillAllowed: () => boolean = () => {
  try { return !process.env.ARCHIPELAGO_FIXTURE_URL && !fleetPaused() && commercialEnabled(); }
  catch { return false; }
}): Promise<CompetitorPage> {
  let url: URL;
  try {
    const validated = validateCompetitorSourceUrl(exactUrl);
    if (validated !== exactUrl) throw new Error("URL normalization changed the source.");
    url = new URL(validated);
  } catch { throw errorWith("blocked_url"); }
  if (isIP(url.hostname)) throw errorWith("blocked_url");
  const started = Date.now();
  const deadline = new AbortController();
  const deadlineTimer = setTimeout(() => deadline.abort(errorWith("timeout")), competitorLimits.timeoutMs);
  const boundedSignal = AbortSignal.any([signal, deadline.signal]);
  const assertAllowed = () => {
    if (boundedSignal.aborted) throw boundedSignal.reason ?? errorWith("aborted");
    try {
      if (process.env.ARCHIPELAGO_FIXTURE_URL || fleetPaused() || !stillAllowed()) throw errorWith("aborted");
    } catch (error) { throw error instanceof Error ? error : errorWith("aborted"); }
  };
  try {
    assertAllowed();
    const resolved = await lookupPublicAddress(url.hostname, competitorLimits.timeoutMs, boundedSignal);
    assertAllowed();
    const remaining = competitorLimits.timeoutMs - (Date.now() - started);
    if (remaining <= 0) throw errorWith("timeout");
    const pinnedLookup = pinnedCompetitorLookup(resolved.address, resolved.family);
    return await new Promise((resolve, reject) => {
      assertAllowed();
      let size = 0;
      const chunks: Buffer[] = [];
      const request = httpsRequest(url, {
        method: "GET", servername: url.hostname, lookup: pinnedLookup, timeout: remaining,
        headers: { accept: "text/html, application/xhtml+xml, application/ld+json", "user-agent": "Mako read-only competitor monitor" },
      }, response => {
        try { assertAllowed(); } catch (error) { request.destroy(error instanceof Error ? error : errorWith("aborted")); return; }
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) { request.destroy(errorWith("redirect_blocked")); return; }
        if (status !== 200) { request.destroy(errorWith("http_status")); return; }
        const length = Number(response.headers["content-length"] ?? 0);
        if (Number.isFinite(length) && length > competitorLimits.responseBytes) { request.destroy(errorWith("oversized")); return; }
        const contentType = String(response.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (!["text/html", "application/xhtml+xml", "application/ld+json"].includes(contentType)) {
          request.destroy(errorWith("unsupported_content")); return;
        }
        void (async () => {
          for await (const chunk of response) {
            try { assertAllowed(); }
            catch (error) { request.destroy(error instanceof Error ? error : errorWith("aborted")); throw error; }
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.byteLength;
            if (size > competitorLimits.responseBytes) { request.destroy(errorWith("oversized")); throw errorWith("oversized"); }
            chunks.push(bytes);
          }
          assertAllowed();
          return { contentType, body: Buffer.concat(chunks) };
        })().then(resolve, reject);
      });
      const abort = () => request.destroy(boundedSignal.reason instanceof Error ? boundedSignal.reason : errorWith("aborted"));
      boundedSignal.addEventListener("abort", abort, { once: true });
      request.once("error", reject);
      request.once("close", () => boundedSignal.removeEventListener("abort", abort));
      request.setTimeout(remaining, () => request.destroy(errorWith("timeout")));
      try { assertAllowed(); request.end(); }
      catch (error) { request.destroy(error instanceof Error ? error : errorWith("aborted")); }
    });
  } finally {
    clearTimeout(deadlineTimer);
  }
}

function safeErrorCode(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
  return ["timeout", "oversized", "redirect_blocked", "unsupported_content", "private_address", "blocked_url", "http_status"].includes(code)
    ? code : "unavailable";
}

export async function refreshCompetitorSources(options: {
  now: number;
  trigger: "wake" | "schedule";
  readPage: CompetitorPageReader;
  signal?: AbortSignal;
  readAllowed?: () => boolean;
}): Promise<CompetitorRefreshResult> {
  const { now, trigger, readPage } = options;
  const signal = options.signal ?? new AbortController().signal;
  const isFleetAllowed = () => {
    if (signal.aborted) return false;
    try {
      return !process.env.ARCHIPELAGO_FIXTURE_URL && !fleetPaused() &&
        (options.readAllowed?.() ?? true) && (readPage !== readPublicCompetitorPage || commercialEnabled());
    }
    catch { return false; }
  };
  const sources = runnableCompetitorSources();
  if (!isFleetAllowed()) return { checked: 0, unavailable: 0, skipped: sources.length, blocked: true };
  const capacity = competitorSourceCapacity();
  if (capacity.business > capacity.businessLimit || capacity.fleet > capacity.fleetLimit) {
    return { checked: 0, unavailable: 0, skipped: sources.length, blocked: true };
  }
  let checked = 0;
  let unavailable = 0;
  let skipped = 0;
  for (let index = 0; index < sources.length; index++) {
    const source = sources[index];
    if (!isFleetAllowed()) return { checked, unavailable, skipped: skipped + sources.length - index, blocked: true };
    if (signal.aborted) break;
    const reserved = await withFleetLock(fleetDirectory(), "competitor-monitor", async () =>
      reserveCompetitorAttempt(source.id, source.revision, now, trigger));
    if (!reserved) { skipped++; continue; }
    const controller = new AbortController();
    const key = activeReadKey(source.id);
    const controllers = activeReads.get(key) ?? new Set<AbortController>();
    controllers.add(controller);
    activeReads.set(key, controllers);
    const timeout = setTimeout(() => controller.abort(errorWith("timeout")), competitorLimits.timeoutMs);
    const combined = AbortSignal.any([signal, controller.signal]);
    const stillAllowed = () => {
      try { return isFleetAllowed() && competitorSourceIsCurrent(source.id, source.revision); }
      catch { return false; }
    };
    const gatePoll = setInterval(() => {
      if (!stillAllowed()) controller.abort(errorWith("aborted"));
    }, 250);
    try {
      if (!stillAllowed()) { skipped++; continue; }
      const page = await readPage(source.url, combined, stillAllowed);
      if (combined.aborted || !stillAllowed()) { skipped++; continue; }
      if (page.body.byteLength > competitorLimits.responseBytes) throw errorWith("oversized");
      if (!["text/html", "application/xhtml+xml", "application/ld+json"].includes(page.contentType.split(";")[0].trim().toLowerCase())) {
        throw errorWith("unsupported_content");
      }
      const parsed = parseCompetitorOffer(page.body, page.contentType, new URL(source.url).hostname);
      const digest = createHash("sha256").update(page.body).digest("hex");
      const committed = await withFleetLock(fleetDirectory(), "competitor-monitor", async () => {
        if (!stillAllowed()) return false;
        return recordCompetitorObservation({ sourceId: source.id, grantRevision: source.revision, capturedAt: now,
          digest, facts: parsed.facts, unavailableReason: parsed.reason });
      });
      if (committed) checked++; else skipped++;
    } catch (error) {
      if (signal.aborted || !stillAllowed() ||
          controller.signal.reason instanceof Error && ["Source grant changed.", "Fleet paused.", "aborted"].includes(controller.signal.reason.message)) {
        skipped++;
      } else {
        const code = safeErrorCode(error);
        const saved = await withFleetLock(fleetDirectory(), "competitor-monitor", async () =>
          failCompetitorAttempt(source.id, source.revision, now, code));
        if (saved) unavailable++; else skipped++;
      }
    } finally {
      clearTimeout(timeout);
      clearInterval(gatePoll);
      controllers.delete(controller);
      if (!controllers.size) activeReads.delete(key);
    }
  }
  return { checked, unavailable, skipped, blocked: false };
}

function automaticReadsAllowed(signal: AbortSignal): boolean {
  try { return !signal.aborted && !process.env.ARCHIPELAGO_FIXTURE_URL && !fleetPaused(); }
  catch { return false; }
}

export async function refreshDueCompetitorSources(signal: AbortSignal, now = Date.now(), readPage: CompetitorPageReader = readPublicCompetitorPage): Promise<CompetitorRefreshResult> {
  return refreshCompetitorSources({ now, trigger: "schedule", readPage, signal, readAllowed: () => automaticReadsAllowed(signal) });
}

export async function refreshCompetitorSourcesOnWake(signal: AbortSignal, now = Date.now(), readPage: CompetitorPageReader = readPublicCompetitorPage): Promise<CompetitorRefreshResult> {
  return refreshCompetitorSources({ now, trigger: "wake", readPage, signal, readAllowed: () => automaticReadsAllowed(signal) });
}
