import { commercialPilot } from "../commercial-pilot.js";
import { openPilotLedger } from "../commercial-pilot-storage.js";
import { parsePilotEvent, parsePilotQuote, pilotApprovalRef, pilotOrderId } from "../commercial-pilot-input.js";
import { compareSupplierExports } from "../skills/supplier-export.js";

const draftFields = ["buyer", "source", "mappingId", "scope", "price", "budget", "rail", "nextUpdateOn"];

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Send a work action.");
  return Object.fromEntries(Object.entries(value));
}

export function compareWorkFiles(before: unknown, after: unknown) {
  if (typeof before !== "string" || typeof after !== "string") throw new Error("Choose an old and a new CSV.");
  for (const [name, text] of Object.entries({ "Old file": before, "New file": after })) {
    const rowCount = text.trimEnd().split(/\r?\n/).length - 1;
    if (Buffer.byteLength(text) > 256 * 1024 || rowCount < 1 || rowCount > 1000) {
      throw new Error(`${name} must have 1 to 1,000 item rows and use no more than 256 KB.`);
    }
  }
  return compareSupplierExports(before, after);
}

export function commercialWork(payload?: unknown) {
  const action = payload === undefined ? undefined : object(payload);
  if (action?.kind === "check-files") {
    compareWorkFiles(action.before, action.after);
    return { valid: true };
  }
  const db = openPilotLedger();
  try {
    const work = commercialPilot(db);
    const readDraft = db.prepare<[string], { id: string; payload: string; revision: number }>(
      "SELECT id, payload, revision FROM pilot_drafts WHERE id = ?",
    );
    if (!action) {
      const drafts = db.prepare<[], { id: string; payload: string; revision: number }>(
        "SELECT id, payload, revision FROM pilot_drafts ORDER BY rowid DESC",
      ).all().map(({ id, payload, revision }) => ({ id, revision, ...object(JSON.parse(payload)) }));
      return { orders: work.list(), drafts };
    }
    if (action.kind === "save-draft") {
      const id = pilotOrderId(action.id);
      const { destination, sourceOrder } = action;
      if (destination !== "new" && destination !== "implementation" && destination !== "repeat" && destination !== "replace") {
        throw new Error("Choose an audit or implementation draft.");
      }
      const source = destination === "repeat" || destination === "replace" ? pilotOrderId(sourceOrder) : undefined;
      const incoming = object(action.fields);
      const fields = Object.fromEntries(draftFields.flatMap(key => {
        const value = incoming[key];
        if (value === undefined) return [];
        if (typeof value !== "string" || value.length > 1000 || /\p{Cc}/u.test(value)) {
          throw new Error("Use plain text up to 1,000 characters for draft fields.");
        }
        return [[key, value]];
      }));
      const payload = JSON.stringify({ destination, sourceOrder: source, fields });
      return db.transaction(() => {
        if (db.prepare("SELECT 1 FROM pilot_orders WHERE id = ?").get(id)) {
          throw new Error("This quote is already saved. Open it under Your orders.");
        }
        const prior = readDraft.get(id);
        if (prior?.payload === payload) return { id, revision: prior.revision };
        if ((prior?.revision ?? 0) !== action.revision) {
          throw new Error("This draft changed in another tab. Reopen it from Work.");
        }
        const revision = (prior?.revision ?? 0) + 1;
        db.prepare("INSERT OR REPLACE INTO pilot_drafts (id, payload, revision) VALUES (?, ?, ?)")
          .run(id, payload, revision);
        return { id, revision };
      }).immediate();
    }
    if (action.kind === "open") {
      const quote = parsePilotQuote({ ...object(action.quote), requireReceipt: true });
      const revision = action.draftRevision;
      if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
        throw new Error("Open the draft in Work before saving the quote.");
      }
      if (quote.kind === "implementation") return work.open(quote, null, revision);
      if (action.approvedFiles !== true) throw new Error("Confirm the files use the same supplier, USD currency, and unit.");
      return work.open(quote, compareWorkFiles(action.before, action.after), revision);
    }
    const id = pilotOrderId(action.id);
    const state = work.show(id);
    if (action.kind === "record") {
      const entry = parsePilotEvent(action.entry);
      if (entry.kind === "payment" && !entry.receipt) throw new Error("Record the confirmed live USD receipt details.");
      if (action.confirmed !== true) throw new Error("Review the details and confirm the action.");
      if (state.order.kind === "audit" && (entry.kind === "delivery" || entry.kind === "correction-delivery") && !state.structuredPayment) {
        throw new Error("This legacy receipt was recorded through the CLI. Continue the legacy delivery there.");
      }
      return work.record(id, entry);
    }
    if (action.kind === "prepare" || action.kind === "revise") {
      if (state.order.kind === "audit" && !state.structuredPayment) {
        throw new Error(state.money.collectedCents
          ? "This legacy receipt was recorded through the CLI. Continue the legacy delivery there."
          : "Record a full confirmed payment before opening the report.");
      }
      if (action.kind === "revise") {
        if (action.approvedFiles !== true) throw new Error("Confirm that the corrected files match the agreed units.");
        return work.revise(id, pilotApprovalRef(action.approvalRef), () => compareWorkFiles(action.before, action.after));
      }
      if (action.before === undefined && action.after === undefined) return work.prepare(id);
      if (action.approvedFiles !== true) throw new Error("Confirm the handoff files use the agreed supplier and units.");
      return work.prepare(id, () => compareWorkFiles(action.before, action.after));
    }
    throw new Error("Choose a work action.");
  } finally {
    db.close();
  }
}
