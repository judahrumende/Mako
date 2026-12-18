import type Database from "better-sqlite3";
import { createPublicKey, verify } from "node:crypto";
import type { BusinessIdentity } from "./manual-finance.js";
import { text } from "./finance-fields.js";

type Declaration = Omit<BusinessIdentity, "abn"> & { abn: string | null };
type Revision = Declaration & { revision: number; confirmedAt: number };
type Check = { reference: string; checkedAt: number; status: "verified" | "conflict" | "reviewed" | "concern" };

const lifetime = 180 * 86_400_000;
function expired(at: number) {
  const age = Date.now() - at;
  return age < 0 || age >= lifetime;
}

function sameIdentity(a: Declaration, b: Declaration) {
  return a.name === b.name && a.tradingName === b.tradingName && a.abn === b.abn && a.gst === b.gst && a.contact === b.contact;
}

function verifiedPayload(file: unknown) {
  if (!file || typeof file !== "object" || !("payload" in file) || typeof file.payload !== "string" ||
      file.payload.length > 8192 || !("signature" in file) || typeof file.signature !== "string") {
    throw new Error("Choose a signed trading evidence file.");
  }
  const payload: unknown = JSON.parse(file.payload);
  if (!payload || typeof payload !== "object" || !("kind" in payload) ||
      (payload.kind !== "register" && payload.kind !== "adviser")) throw new Error("Unknown trading evidence source.");
  const key = payload.kind === "register" ? process.env.ARCHIPELAGO_REGISTER_PUBLIC_KEY : process.env.ARCHIPELAGO_ADVISER_PUBLIC_KEY;
  if (!key) throw new Error(`No trusted ${payload.kind} signing key configured.`);
  const signer = createPublicKey(key);
  if (signer.asymmetricKeyType !== "ed25519" ||
      !verify(null, Buffer.from(file.payload), signer, Buffer.from(file.signature, "base64"))) {
    throw new Error("The trading evidence signature is invalid.");
  }
  return { fields: Object.fromEntries<unknown>(Object.entries(payload)), kind: payload.kind,
    proof: JSON.stringify({ payload: file.payload, signature: file.signature }) };
}

export function tradingIdentityStore(db: Database.Database, legacy: () => BusinessIdentity | undefined) {
  db.exec(`CREATE TABLE IF NOT EXISTS trading_identities (
    revision INTEGER PRIMARY KEY, confirmedAt INTEGER NOT NULL,
    name TEXT NOT NULL, tradingName TEXT, abn TEXT, contact TEXT NOT NULL, gst TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS trading_checks (
    id INTEGER PRIMARY KEY, revision INTEGER NOT NULL REFERENCES trading_identities(revision),
    reference TEXT UNIQUE NOT NULL, checkedAt INTEGER NOT NULL, status TEXT NOT NULL, evidence TEXT NOT NULL
  )`);
  return identityOperations(db, legacy);
}

export function readTradingIdentity(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='trading_identities'").get()) return null;
  const snapshot = identityOperations(db, () => undefined).tradingIdentity();
  return { ...snapshot.tradingIdentity, billing: invoiceBusiness(snapshot) };
}

function invoiceBusiness({ businessIdentity, tradingIdentity }: {
  businessIdentity: Declaration | null; tradingIdentity: { invoiceBlocked: boolean };
}): BusinessIdentity | undefined {
  if (tradingIdentity.invoiceBlocked || !businessIdentity?.abn) return;
  return { ...businessIdentity, abn: businessIdentity.abn };
}

function identityOperations(db: Database.Database, legacy: () => BusinessIdentity | undefined) {
  const current = db.prepare<[], Revision>("SELECT * FROM trading_identities ORDER BY revision DESC LIMIT 1");
  function declaration(input: Record<string, unknown>): Declaration {
    const name = text(input.name, "legal business name", 120);
    const abn = input.abnUnresolved === true ? null : text(input.abn, "Australian Business Number", 15).replaceAll(" ", "");
    const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
    if (abn === null && (input.abn || input.gst !== "not-registered")) throw new Error("Resolve the ABN before confirming GST registration.");
    if (abn !== null && (!/^\d{11}$/.test(abn) || [...abn].reduce((sum, digit, index) => sum + (Number(digit) - Number(index === 0)) * weights[index], 0) % 89 !== 0)) {
      throw new Error("Enter a valid 11-digit ABN.");
    }
    const contact = text(input.contact, "business contact details", 240);
    const gst = input.gst;
    if (gst !== "not-registered" && gst !== "registered-taxable") throw new Error("Choose the confirmed GST treatment for this service.");
    const tradingName = input.tradingName == null || input.tradingName === "" ? null : text(input.tradingName, "trading name", 120);
    return { name, tradingName, abn, contact, gst };
  }
  const latest = db.prepare<[number], Check>(`SELECT reference,checkedAt,status FROM trading_checks
    WHERE revision=? ORDER BY id DESC LIMIT 1`);
  const register = db.prepare<[number], Check>(`SELECT reference,checkedAt,status FROM trading_checks
    WHERE revision=? AND status IN ('verified','conflict') ORDER BY id DESC LIMIT 1`);
  const holds = db.prepare<[], { registerConflict: number; adviserConcern: number }>(`SELECT
    (SELECT status='conflict' FROM trading_checks WHERE status IN ('verified','conflict') ORDER BY id DESC LIMIT 1) AS registerConflict,
    (SELECT status='concern' FROM trading_checks WHERE status IN ('reviewed','concern') ORDER BY id DESC LIMIT 1) AS adviserConcern`);
  function tradingIdentity() {
    const row = current.get();
    const businessIdentity = row ?? legacy() ?? null;
    const dated = (value?: Check) => value ? { ...value, expired: expired(value.checkedAt), expiresAt: value.checkedAt + lifetime } : null;
    const external = row ? dated(register.get(row.revision)) : null;
    const last = row && latest.get(row.revision);
    const professional = last && (last.status === "reviewed" || last.status === "concern") ? dated(last) : null;
    const hold = holds.get();
    const owner = row ? expired(row.confirmedAt) ? "stale" : "confirmed" : businessIdentity ? "undated" : "missing";
    const unresolved = [];
    if (owner !== "confirmed") unresolved.push("Confirm the legal name, trading name if different, ABN, invoice contact and GST treatment.");
    if (row?.abn === null) unresolved.push("Ask an adviser whether an ABN applies. Invoicing requires a confirmed ABN.");
    if (hold?.registerConflict) unresolved.push("Resolve the conflict with the external business names, ABN or GST registration.");
    else if (!external || external.expired) unresolved.push("Check the business names, ABN and GST registration against an external record.");
    if (hold?.adviserConcern) unresolved.push("Resolve the adviser’s concerns before issuing invoices.");
    else if (!professional || professional.expired) unresolved.push("Ask an adviser to review the trading name, registration obligations and invoice tax treatment.");
    return { businessIdentity, tradingIdentity: {
      revision: row?.revision ?? null, confirmedAt: row?.confirmedAt ?? null,
      owner, external, professional, unresolved,
      invoiceBlocked: !businessIdentity?.abn || owner !== "confirmed" || Boolean(hold?.registerConflict || hold?.adviserConcern),
    } };
  }

  function importEvidence(input: Record<string, unknown>) {
    const { fields, kind, proof } = verifiedPayload(input.evidence);
    const identity = declaration(fields);
    const reference = text(fields.reference, "evidence reference", 240);
    const { checkedAt } = fields;
    if (!identity.abn || typeof checkedAt !== "number" || !Number.isSafeInteger(checkedAt) || expired(checkedAt)) {
      throw new Error("Supply a new, dated trading evidence reference.");
    }
    const row = current.get();
    if (row && db.prepare("SELECT 1 FROM trading_checks WHERE revision=? AND reference=? AND evidence=?").get(row.revision, reference, proof)) return;
    if (input.expectedRevision !== (row?.revision ?? null)) throw new Error("Reload Billing to review the current identity.");
    if (db.prepare("SELECT 1 FROM trading_checks WHERE reference=?").get(reference)) throw new Error("This evidence reference was already used.");
    const last = row && latest.get(row.revision);
    if (row && (expired(row.confirmedAt) || checkedAt < row.confirmedAt || (last && checkedAt < last.checkedAt))) {
      throw new Error("Check the latest confirmed trading identity.");
    }
    let status: Check["status"];
    if (kind === "register") {
      if (typeof fields.active !== "boolean" || typeof fields.gstRegistered !== "boolean") throw new Error("Missing registration status.");
      status = fields.active && fields.gstRegistered === (identity.gst === "registered-taxable") &&
        (!row || sameIdentity(row, identity)) ? "verified" : "conflict";
    } else {
      const prior = row && register.get(row.revision);
      if (!row || !sameIdentity(row, identity) || !prior || expired(prior.checkedAt) || prior.status !== "verified" ||
          prior.reference !== fields.registerReference || (fields.outcome !== "reviewed" && fields.outcome !== "concern")) {
        throw new Error("Review the latest matching register evidence.");
      }
      status = fields.outcome;
    }
    if (input.action === "preview-trading-evidence") {
      return { identity, kind, reference, checkedAt, status, active: fields.active, gstRegistered: fields.gstRegistered };
    }
    if (input.approved !== true) throw new Error("Review the signed trading evidence first.");
    const revision = row?.revision ?? insertIdentity(identity);
    db.prepare("INSERT INTO trading_checks(revision,reference,checkedAt,status,evidence) VALUES (?,?,?,?,?)")
      .run(revision, reference, checkedAt, status, proof);
  }

  function insertIdentity(identity: Declaration) {
    return db.prepare(`INSERT INTO trading_identities (confirmedAt,name,tradingName,abn,contact,gst)
      VALUES (@confirmedAt,@name,@tradingName,@abn,@contact,@gst)`).run({ ...identity, confirmedAt: Date.now() }).lastInsertRowid;
  }
  return {
    tradingIdentity: db.transaction(tradingIdentity).deferred,
    businessIdentity: db.transaction(() => invoiceBusiness(tradingIdentity())).deferred,
    invoiceTaxEvidence: db.transaction(() => {
      const snapshot = tradingIdentity();
      const identity = invoiceBusiness(snapshot);
      const { revision, external, professional } = snapshot.tradingIdentity;
      if (!identity || !revision || external?.status !== "verified" || external.expired ||
          professional?.status !== "reviewed" || professional.expired) return;
      return { identity, revision, registerReference: external.reference, registerCheckedAt: external.checkedAt,
        adviserReference: professional.reference, adviserCheckedAt: professional.checkedAt };
    }).deferred,
    importTradingEvidence: db.transaction(importEvidence).immediate,
    saveBusinessIdentity: db.transaction((input: Record<string, unknown>) => {
      if (input.approved !== true) throw new Error("Confirm the business identity and invoice tax treatment.");
      const identity = declaration(input);
      const { expectedRevision } = input;
      const prior = current.get();
      if (prior && !expired(prior.confirmedAt) && sameIdentity(prior, identity)) return;
      if (expectedRevision !== undefined && expectedRevision !== (prior?.revision ?? null)) {
        throw new Error("The saved trading identity changed. Reload Billing before confirming.");
      }
      insertIdentity(identity);
    }).immediate,
  };
}
