import type { compareSupplierExports } from "./skills/supplier-export.js";

type QuoteTerms = {
  id: string;
  buyer: string;
  source: string;
  mappingId: string;
  scope: string;
  priceCents: number;
  maxCostCents: number;
  requireReceipt?: true;
};

type Quote = QuoteTerms & (
  | { kind: "audit"; rail: "card" | "bank"; nextUpdateOn?: string; previousOrderId?: string; replacementFor?: string }
  | { kind: "implementation"; rail: "escrow" }
);
type Evidence = { ref: string };
type MoneyEvidence = Evidence & { cents: number };
type ReceiptDetails = { rail: Quote["rail"]; invoiceRef: string; receivedOn: string; receivedAt?: string; currency: "USD"; mode: "live" };
type CostCategory = "data" | "delivery" | "fees" | "labor" | "other";
type Event =
  | (MoneyEvidence & { kind: "funding" | "refund" })
  | (MoneyEvidence & { kind: "payment"; milestoneRef?: string; receipt?: ReceiptDetails })
  | (MoneyEvidence & { kind: "reversal" })
  | (Evidence & { kind: "hold" | "resolve-hold" })
  | (Evidence & { kind: "correction-request" })
  | (Evidence & { kind: "invoice" })
  | (Evidence & { kind: "quote-void" })
  | (Evidence & { kind: "funding-cancelled" })
  | (MoneyEvidence & { kind: "cost" } & ({ category: "review"; minutes: number } | { category: CostCategory }))
  | (Evidence & { kind: "delivery" | "correction-delivery"; fingerprint: string })
  | (Evidence & { kind: "acceptance"; accepted: boolean })
  | (Evidence & { kind: "follow-up"; note: string });

export type PilotQuote = Quote;
export type PilotEvent = Event;
export type SupplierResult = ReturnType<typeof compareSupplierExports> & {
  sourceDigest?: string; sources?: { before: string; after: string };
};

const orderIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const referencePattern = /^[\w.-]+:[\w.:-]+$/;

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
  return Object.fromEntries(Object.entries(value));
}

function text(value: unknown, name: string, limit = 200): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit || /\p{Cc}/u.test(value)) {
    throw new Error(`Provide valid ${name} text of up to ${limit} characters.`);
  }
  return value.trim();
}

function integer(value: unknown, name: string, min = 1, max = 100_000_000): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Use a whole number for ${name}, from ${min} to ${max}.`);
  }
  return value;
}

function reference(value: unknown) {
  const ref = text(value, "payment evidence reference");
  if (!referencePattern.test(ref)) throw new Error("Use a namespaced evidence reference such as account:transaction.");
  return ref;
}

function fingerprint(value: unknown) {
  const hash = text(value, "fingerprint");
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Use the fingerprint returned by prepare.");
  return hash;
}

export function pilotOrderId(value: unknown): string {
  if (typeof value !== "string" || !orderIdPattern.test(value)) throw new Error("Use a lowercase order ID with letters, digits, or hyphens.");
  return value;
}

export function pilotApprovalRef(value: unknown): string {
  return text(value, "correction approval reference");
}

export function pilotDate(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Use a date in YYYY-MM-DD format.");
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || !date.toISOString().startsWith(`${value}T`)) throw new Error("Invalid calendar date.");
  return value;
}

export function parsePilotQuote(value: unknown): Quote {
  const { id, buyer, source, mappingId, scope, priceCents, maxCostCents, kind, rail, previousOrderId, nextUpdateOn,
    requireReceipt, replacementFor } = fields(value);
  const terms = {
    id: pilotOrderId(id), buyer: text(buyer, "buyer reference"), source: text(source, "source reference"),
    mappingId: text(mappingId, "supplier mapping ID"), scope: text(scope, "scope", 1000), priceCents: integer(priceCents, "priceCents"),
    maxCostCents: integer(maxCostCents, "maxCostCents", 0),
    requireReceipt: requireReceipt === true ? true as const : undefined,
  };
  if (terms.priceCents <= terms.maxCostCents) throw new Error("The quoted price must exceed the direct-cost ceiling.");
  if (kind === "audit" && (rail === "card" || rail === "bank")) {
    return {
      ...terms, kind, rail,
      previousOrderId: previousOrderId === undefined ? undefined : pilotOrderId(previousOrderId),
      replacementFor: replacementFor === undefined ? undefined : pilotOrderId(replacementFor),
      nextUpdateOn: nextUpdateOn === undefined ? undefined : pilotDate(nextUpdateOn),
    };
  }
  if (kind === "implementation" && rail === "escrow" && previousOrderId === undefined && nextUpdateOn === undefined && replacementFor === undefined) {
    return { ...terms, kind, rail };
  }
  throw new Error("Choose a card or bank audit, or an escrow-funded implementation.");
}

export function parsePilotEvent(value: unknown): Event {
  const entry = fields(value);
  const { kind } = entry;
  switch (kind) {
    case "funding":
    case "refund":
    case "reversal":
      return { kind, ref: reference(entry.ref), cents: integer(entry.cents, "cents") };
    case "payment": {
      const receipt = entry.receipt === undefined ? undefined : parseReceiptDetails(entry.receipt);
      return {
        kind, ref: reference(entry.ref), cents: integer(entry.cents, "cents"),
        milestoneRef: entry.milestoneRef === undefined ? undefined : reference(entry.milestoneRef),
        receipt,
      };
    }
    case "funding-cancelled":
    case "hold":
    case "resolve-hold":
      return { kind, ref: reference(entry.ref) };
    case "correction-request":
      return { kind, ref: text(entry.ref, "buyer correction reference") };
    case "invoice":
      return { kind, ref: text(entry.ref, "invoice reference") };
    case "quote-void":
      return { kind, ref: text(entry.ref, "voided invoice or quote reference") };
    case "cost": {
      const { category } = entry;
      const terms = { kind, ref: text(entry.ref, "cost reference"), cents: integer(entry.cents, "cents", 0) } as const;
      if (category === "review") return { ...terms, category, minutes: integer(entry.minutes, "review minutes", 1, 60_000) };
      if (category === "data" || category === "delivery" || category === "fees" || category === "labor" || category === "other") {
        return { ...terms, category };
      }
      throw new Error("Choose a cost category: review, data, delivery, fees, labor, or other.");
    }
    case "delivery":
    case "correction-delivery":
      return { kind, ref: text(entry.ref, "delivery evidence"), fingerprint: fingerprint(entry.fingerprint) };
    case "acceptance":
      if (typeof entry.accepted !== "boolean") throw new Error("Set accepted to true or false.");
      return { kind, ref: text(entry.ref, "buyer response reference"), accepted: entry.accepted };
    case "follow-up":
      return { kind, ref: text(entry.ref, "follow-up evidence"), note: text(entry.note, "follow-up note", 1000) };
    default:
      throw new Error("Unknown commercial pilot entry type.");
  }
}

function parseReceiptDetails(value: unknown): ReceiptDetails {
  const { rail, invoiceRef, receivedOn, receivedAt, currency, mode } = fields(value);
  if (currency !== "USD" || mode !== "live" || (rail !== "card" && rail !== "bank" && rail !== "escrow")) {
    throw new Error("Use confirmed live USD payment evidence for the selected payment method.");
  }
  const date = pilotDate(receivedOn);
  if (receivedAt !== undefined && (typeof receivedAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(receivedAt) || !receivedAt.startsWith(`${date}T`) ||
      !Number.isFinite(Date.parse(receivedAt)) || new Date(receivedAt).toISOString() !== receivedAt)) {
    throw new Error("Provide the actual UTC date and time of the receipt.");
  }
  return { rail, invoiceRef: text(invoiceRef, "invoice or milestone reference"),
    receivedOn: date, receivedAt, currency, mode };
}
