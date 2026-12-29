import { createHash } from "node:crypto";

/** Public-safe fixture contract only; it grants no owner or buyer authority. */
export type SupplierBuyerPublicCurrency = "USD" | "AUD";
export type SupplierBuyerPublicMapping = { sku: string; unit: string; price: string };
export type SupplierBuyerPublicContract = {
  version: 1;
  supplier: string;
  currency: SupplierBuyerPublicCurrency;
  rowLimit: number;
  before: SupplierBuyerPublicMapping;
  after: SupplierBuyerPublicMapping;
};
export type SupplierBuyerPublicOffer = {
  schema: "mako.supplier-buyer-public-offer";
  version: 1;
  offerRevision: string;
  seller: string;
  supplier: string;
  amountCents: number;
  currency: SupplierBuyerPublicCurrency;
  contract: SupplierBuyerPublicContract;
  retentionDays: number;
  supportedScope: string;
  exclusions: string[];
  remedy: { path: "owner-review" | "manual-correction"; automaticRefund: false; capCents: number };
  deliveryWindow: { text: string; evidenceRef: string; observedAt: number } | null;
  termsDigest: string;
};
export type SupplierBuyerAcceptanceFixture = {
  schema: "mako.supplier-buyer-acceptance-fixture";
  version: 1;
  orderId: string;
  requestId: string;
  requestDigest: string;
  buyerId: string;
  offerRevision: string;
  termsDigest: string;
  fixtureAcceptedAt: number;
  inputFingerprints: { basis: "source-bytes"; before: string; after: string };
  comparisonDigest: string;
  rowCounts: { before: number; after: number };
  changes: { changed: number; added: number; missing: number };
};

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function text(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error(`Enter the exact ${name}.`);
  }
  return value.trim();
}

function mapping(value: unknown): SupplierBuyerPublicMapping {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !exactKeys(value as Record<string, unknown>, ["sku", "unit", "price"])) throw new Error("Use the exact SKU, row-unit and price columns.");
  const fields = value as Record<string, unknown>;
  const result = { sku: text(fields.sku, "SKU column", 120), unit: text(fields.unit, "row-unit column", 120),
    price: text(fields.price, "price column", 120) };
  if (new Set(Object.values(result)).size !== 3 || Object.values(result).some(item => /[",]/.test(item))) {
    throw new Error("Use three distinct simple CSV column names.");
  }
  return result;
}

function contract(value: unknown): SupplierBuyerPublicContract {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !exactKeys(value as Record<string, unknown>, ["version", "supplier", "currency", "rowLimit", "before", "after"])) {
    throw new Error("Confirm the exact two-export comparison contract.");
  }
  const fields = value as Record<string, unknown>;
  if (fields.version !== 1 || (fields.currency !== "USD" && fields.currency !== "AUD") ||
      !Number.isSafeInteger(fields.rowLimit) || Number(fields.rowLimit) < 1 || Number(fields.rowLimit) > 1000) {
    throw new Error("Choose a supported supplier comparison version, currency and row limit.");
  }
  return { version: 1, supplier: text(fields.supplier, "supplier", 120), currency: fields.currency,
    rowLimit: Number(fields.rowLimit), before: mapping(fields.before), after: mapping(fields.after) };
}

function offerContent(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !exactKeys(input as Record<string, unknown>, ["version", "seller", "supplier", "amountCents", "currency", "contract",
        "retentionDays", "supportedScope", "exclusions", "remedy", "deliveryWindow"])) throw new Error("Enter the exact supplier offer terms.");
  const fields = input as Record<string, unknown>;
  const parsedContract = contract(fields.contract);
  if (fields.version !== 1 || !Number.isSafeInteger(fields.amountCents) || Number(fields.amountCents) <= 0 ||
      (fields.currency !== "USD" && fields.currency !== "AUD") || fields.currency !== parsedContract.currency ||
      fields.supplier !== parsedContract.supplier || !Number.isSafeInteger(fields.retentionDays) ||
      Number(fields.retentionDays) < 1 || Number(fields.retentionDays) > 365 || !Array.isArray(fields.exclusions) ||
      fields.exclusions.length < 1 || fields.exclusions.length > 30) throw new Error("Offer terms must match the exact two-export supplier contract.");
  const remedy = fields.remedy;
  if (!remedy || typeof remedy !== "object" || Array.isArray(remedy) ||
      !exactKeys(remedy as Record<string, unknown>, ["path", "automaticRefund", "capCents"])) {
    throw new Error("Supplier remedies require an exact Owner-review contract.");
  }
  const remedyFields = remedy as Record<string, unknown>;
  if ((remedyFields.path !== "owner-review" && remedyFields.path !== "manual-correction") ||
      remedyFields.automaticRefund !== false || !Number.isSafeInteger(remedyFields.capCents) || Number(remedyFields.capCents) < 0) {
    throw new Error("Supplier offers cannot grant automatic refund authority.");
  }
  const exclusions = fields.exclusions.map((item, index) => text(item, `exclusion ${index + 1}`, 400));
  if (new Set(exclusions).size !== exclusions.length) throw new Error("Offer exclusions must be unique.");
  let deliveryWindow: SupplierBuyerPublicOffer["deliveryWindow"] = null;
  if (fields.deliveryWindow !== null) {
    const evidence = fields.deliveryWindow;
    if (!evidence || typeof evidence !== "object" || Array.isArray(evidence) ||
        !exactKeys(evidence as Record<string, unknown>, ["text", "evidenceRef", "observedAt"]) ||
        !Number.isSafeInteger((evidence as Record<string, unknown>).observedAt) || Number((evidence as Record<string, unknown>).observedAt) < 0) {
      throw new Error("A delivery window needs exact dated evidence or an explicit null.");
    }
    const window = evidence as Record<string, unknown>;
    deliveryWindow = { text: text(window.text, "evidenced delivery window", 240),
      evidenceRef: text(window.evidenceRef, "delivery-window evidence reference", 200), observedAt: Number(window.observedAt) };
  }
  return { seller: text(fields.seller, "seller", 160), supplier: text(fields.supplier, "supplier", 120),
    amountCents: Number(fields.amountCents), currency: fields.currency as SupplierBuyerPublicCurrency,
    contract: parsedContract, retentionDays: Number(fields.retentionDays),
    supportedScope: text(fields.supportedScope, "supported scope", 1200), exclusions,
    remedy: { path: remedyFields.path as "owner-review" | "manual-correction", automaticRefund: false as const,
      capCents: Number(remedyFields.capCents) }, deliveryWindow };
}

export function createSupplierBuyerPublicOffer(input: unknown): SupplierBuyerPublicOffer {
  const content = offerContent(input);
  const offerRevision = sha256(JSON.stringify(["mako.supplier-buyer-public-offer", 1, content]));
  return { schema: "mako.supplier-buyer-public-offer", version: 1, offerRevision, ...content,
    termsDigest: sha256(JSON.stringify(["mako.supplier-buyer-public-terms", offerRevision, content])) };
}

function cells(line: string): string[] {
  return line.split(",").map(cell => {
    const value = cell.startsWith('"') && cell.endsWith('"') ? cell.slice(1, -1) : cell;
    if (value.includes('"')) throw new Error("Quoted CSV fields with embedded quotes are unsupported.");
    return value;
  });
}

function unit(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  const aliases: Record<string, string> = { ea: "each", unit: "each", units: "each", piece: "each", pieces: "each",
    g: "g", gram: "g", grams: "g", kg: "kg", kilogram: "kg", kilograms: "kg", lb: "lb", lbs: "lb",
    pound: "lb", pounds: "lb", oz: "oz", ounce: "oz", ounces: "oz" };
  const result = aliases[normalized] ?? normalized;
  if (!/^[a-z0-9][a-z0-9 ]{0,39}$/.test(result)) throw new Error("Use a supported, comparable row unit.");
  return result;
}

function priceCents(value: string, currency: SupplierBuyerPublicCurrency): number {
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(value)) throw new Error(`Use a valid ${currency} unit price.`);
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) throw new Error("Unit price exceeds the supported scale.");
  return cents;
}

function parseExport(source: string, mappingFields: SupplierBuyerPublicMapping, currency: SupplierBuyerPublicCurrency,
  rowLimit: number): Map<string, { unit: string; priceCents: number }> {
  if (Buffer.byteLength(source) > 256 * 1024) throw new Error("Each supplier export must stay within 256 KiB.");
  const lines = source.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  const header = cells(lines.shift() ?? "");
  if (lines.length < 1 || lines.length > rowLimit || header.length !== 3 ||
      header.filter(value => value === mappingFields.sku).length !== 1 ||
      header.filter(value => value === mappingFields.unit).length !== 1 ||
      header.filter(value => value === mappingFields.price).length !== 1) {
    throw new Error("Each export must contain exactly the three approved SKU, row-unit and price columns.");
  }
  const skuIndex = header.indexOf(mappingFields.sku), unitIndex = header.indexOf(mappingFields.unit), priceIndex = header.indexOf(mappingFields.price);
  const rows = new Map<string, { unit: string; priceCents: number }>();
  for (const [index, line] of lines.entries()) {
    const row = cells(line);
    if (row.length !== 3 || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(row[skuIndex])) {
      throw new Error(`Export row ${index + 2} does not match the exact three-column contract.`);
    }
    const sku = row[skuIndex];
    if (rows.has(sku)) throw new Error(`Duplicate SKU on export row ${index + 2}.`);
    rows.set(sku, { unit: unit(row[unitIndex]), priceCents: priceCents(row[priceIndex], currency) });
  }
  return rows;
}

function unitFingerprints(rows: Map<string, { unit: string; priceCents: number }>) {
  return [...rows.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

/** Synthetic test constructor only; fixtureAcceptedAt and accepted do not prove identity, consent or authority. */
export function createSupplierBuyerAcceptanceFixture(input: {
  requestId: unknown; buyerId: unknown; offer: SupplierBuyerPublicOffer; termsDigest: unknown;
  accepted: unknown; fixtureAcceptedAt: unknown; files: unknown;
}): SupplierBuyerAcceptanceFixture {
  if (input.accepted !== true) throw new Error("Explicit acceptance of the exact supplier offer is required.");
  if (typeof input.requestId !== "string" || !input.requestId.trim() || input.requestId.length > 120 ||
      typeof input.buyerId !== "string" || !input.buyerId.trim() || input.buyerId.length > 200 ||
      !Number.isSafeInteger(input.fixtureAcceptedAt) || Number(input.fixtureAcceptedAt) < 0) throw new Error("Use exact fixture Buyer identity, request identity and fixture time.");
  const offer = createSupplierBuyerPublicOffer({ version: input.offer.version, seller: input.offer.seller,
    supplier: input.offer.supplier, amountCents: input.offer.amountCents, currency: input.offer.currency,
    contract: input.offer.contract, retentionDays: input.offer.retentionDays, supportedScope: input.offer.supportedScope,
    exclusions: input.offer.exclusions, remedy: input.offer.remedy, deliveryWindow: input.offer.deliveryWindow });
  if (JSON.stringify(offer) !== JSON.stringify(input.offer) || input.termsDigest !== offer.termsDigest) {
    throw new Error("Accepted terms do not match the exact displayed supplier offer revision.");
  }
  if (!input.files || typeof input.files !== "object" || Array.isArray(input.files) ||
      !exactKeys(input.files as Record<string, unknown>, ["before", "after"]) ||
      typeof (input.files as Record<string, unknown>).before !== "string" ||
      typeof (input.files as Record<string, unknown>).after !== "string") throw new Error("Both exact supplier exports are required.");
  const files = input.files as { before: string; after: string };
  const before = parseExport(files.before, offer.contract.before, offer.currency, offer.contract.rowLimit);
  const after = parseExport(files.after, offer.contract.after, offer.currency, offer.contract.rowLimit);
  let changed = 0, added = 0, missing = 0;
  for (const sku of new Set([...before.keys(), ...after.keys()])) {
    const oldRow = before.get(sku), newRow = after.get(sku);
    if (oldRow && newRow && oldRow.unit !== newRow.unit) throw new Error(`Shared SKU ${sku} has non-equivalent row units.`);
    if (!oldRow) added++;
    else if (!newRow) missing++;
    else if (oldRow.priceCents !== newRow.priceCents) changed++;
  }
  const inputFingerprints = { basis: "source-bytes" as const, before: sha256(files.before), after: sha256(files.after) };
  const comparisonDigest = sha256(JSON.stringify(["supplier-buyer-public-comparison-v1", offer.offerRevision,
    unitFingerprints(before), unitFingerprints(after)]));
  const requestId = input.requestId.trim(), buyerId = input.buyerId.trim();
  const requestDigest = sha256(JSON.stringify([buyerId, offer.offerRevision, offer.termsDigest, inputFingerprints]));
  return { schema: "mako.supplier-buyer-acceptance-fixture", version: 1,
    orderId: `supplier-${sha256(requestId).slice(0, 32)}`, requestId, requestDigest, buyerId,
    offerRevision: offer.offerRevision, termsDigest: offer.termsDigest, fixtureAcceptedAt: Number(input.fixtureAcceptedAt),
    inputFingerprints, comparisonDigest, rowCounts: { before: before.size, after: after.size }, changes: { changed, added, missing } };
}

export function replaySupplierBuyerAcceptanceFixture(saved: SupplierBuyerAcceptanceFixture, proposed: SupplierBuyerAcceptanceFixture) {
  const keys = ["schema", "version", "orderId", "requestId", "requestDigest", "buyerId", "offerRevision", "termsDigest",
    "fixtureAcceptedAt", "inputFingerprints", "comparisonDigest", "rowCounts", "changes"];
  if (!exactKeys(saved as unknown as Record<string, unknown>, keys) ||
      !exactKeys(proposed as unknown as Record<string, unknown>, keys) ||
      saved.schema !== "mako.supplier-buyer-acceptance-fixture" || saved.version !== 1 ||
      proposed.schema !== "mako.supplier-buyer-acceptance-fixture" || proposed.version !== 1 ||
      saved.orderId !== proposed.orderId || saved.requestId !== proposed.requestId ||
      saved.requestDigest !== proposed.requestDigest || saved.buyerId !== proposed.buyerId ||
      saved.offerRevision !== proposed.offerRevision || saved.termsDigest !== proposed.termsDigest ||
      JSON.stringify(saved.inputFingerprints) !== JSON.stringify(proposed.inputFingerprints) ||
      saved.comparisonDigest !== proposed.comparisonDigest || JSON.stringify(saved.rowCounts) !== JSON.stringify(proposed.rowCounts) ||
      JSON.stringify(saved.changes) !== JSON.stringify(proposed.changes)) {
    throw new Error("This public supplier order identity already belongs to different accepted terms or source exports.");
  }
  return saved;
}

export function supplierBuyerPublicAvailability() {
  return { available: false as const, state: "held" as const,
    reason: "Owner approval, settlement, release and remedy authority are not connected on this public build." };
}
