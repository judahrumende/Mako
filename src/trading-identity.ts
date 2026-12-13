import type Database from "better-sqlite3";
import type { BusinessIdentity } from "./manual-finance.js";

type Declaration = Omit<BusinessIdentity, "abn"> & { abn: string | null };
type Revision = Declaration & { revision: number; confirmedAt: number };
type RegisterCheck = Pick<BusinessIdentity, "name" | "tradingName" | "abn"> & {
  revision: number;
  active: boolean; gstRegistered: boolean; reference: string; checkedAt: number;
};
type Review = {
  revision: number; registerReference: string; reference: string; reviewedAt: number; outcome: "reviewed" | "concern";
};
type Check = { reference: string; checkedAt: number; status: "verified" | "conflict" | "reviewed" | "concern" };

function expired(at: number) {
  const age = Date.now() - at;
  return age < 0 || age >= 180 * 86_400_000;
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
  return identityOperations(db, () => undefined).tradingIdentity().tradingIdentity;
}

function identityOperations(db: Database.Database, legacy: () => BusinessIdentity | undefined) {
  const current = db.prepare<[], Revision>("SELECT * FROM trading_identities ORDER BY revision DESC LIMIT 1");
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
    const external = row ? register.get(row.revision) ?? null : null;
    const last = row && latest.get(row.revision);
    const professional = last && last.reference !== external?.reference ? last : null;
    const hold = holds.get();
    const owner = row ? expired(row.confirmedAt) ? "stale" : "confirmed" : businessIdentity ? "undated" : "missing";
    const unresolved = [];
    if (owner !== "confirmed") unresolved.push("Confirm the legal name, trading name if different, ABN, invoice contact and GST treatment.");
    if (row?.abn === null) unresolved.push("Ask an adviser whether an ABN applies. Invoicing requires a confirmed ABN.");
    if (hold?.registerConflict) unresolved.push("Resolve the conflict with the external business names, ABN or GST registration.");
    else if (!external || expired(external.checkedAt)) unresolved.push("Check the business names, ABN and GST registration against an external record.");
    if (hold?.adviserConcern) unresolved.push("Resolve the adviser’s concerns before issuing invoices.");
    else if (!professional || expired(professional.checkedAt)) unresolved.push("Ask an adviser to review the trading name, registration obligations and invoice tax treatment.");
    return { businessIdentity, tradingIdentity: {
      revision: row?.revision ?? null, confirmedAt: row?.confirmedAt ?? null,
      owner, external, professional, unresolved,
      invoiceBlocked: !businessIdentity?.abn || owner !== "confirmed" || Boolean(hold?.registerConflict || hold?.adviserConcern),
    } };
  }

  function record(input: RegisterCheck | Review, status: Check["status"], checkedAt: number) {
    const evidence = JSON.stringify(input);
    const last = latest.get(input.revision);
    if (db.prepare("SELECT 1 FROM trading_checks WHERE reference=? AND evidence=?").get(input.reference, evidence)) return;
    if (typeof input.reference !== "string" || !/^[^\x00-\x1f\x7f]{1,240}$/.test(input.reference) || !input.reference.trim() ||
        !Number.isSafeInteger(checkedAt) || expired(checkedAt) || (last && last.checkedAt > checkedAt)) {
      throw new Error("Supply a new, dated trading evidence reference.");
    }
    db.prepare("INSERT INTO trading_checks(revision,reference,checkedAt,status,evidence) VALUES (?,?,?,?,?)")
      .run(input.revision, input.reference, checkedAt, status, evidence);
  }

  function requireCurrent(revision: number, at: number) {
    const row = current.get();
    if (!row || row.revision !== revision || expired(row.confirmedAt) || at < row.confirmedAt) {
      throw new Error("Check the latest confirmed trading identity.");
    }
    return row;
  }
  return {
    tradingIdentity: db.transaction(tradingIdentity).deferred,
    businessIdentity: db.transaction((): BusinessIdentity | undefined => {
      const { businessIdentity, tradingIdentity: checks } = tradingIdentity();
      if (checks.invoiceBlocked || !businessIdentity?.abn) return;
      return { ...businessIdentity, abn: businessIdentity.abn };
    }).deferred,
    recordRegisterCheck: db.transaction((input: RegisterCheck) => {
      const row = requireCurrent(input.revision, input.checkedAt);
      const matches = input.active === true && row.abn !== null && row.abn === input.abn && row.name === input.name &&
        row.tradingName === input.tradingName && input.gstRegistered === (row.gst === "registered-taxable");
      record(input, matches ? "verified" : "conflict", input.checkedAt);
    }).immediate,
    recordProfessionalReview: db.transaction((input: Review) => {
      requireCurrent(input.revision, input.reviewedAt);
      const prior = register.get(input.revision);
      if (!prior || prior.status !== "verified" || prior.reference !== input.registerReference ||
          (input.outcome !== "reviewed" && input.outcome !== "concern")) throw new Error("Review the latest matching register evidence.");
      record(input, input.outcome, input.reviewedAt);
    }).immediate,
    confirmIdentity: db.transaction((identity: Declaration, expectedRevision: unknown) => {
      const prior = current.get();
      if (prior && !expired(prior.confirmedAt) && prior.name === identity.name && prior.tradingName === identity.tradingName &&
          prior.abn === identity.abn && prior.gst === identity.gst && prior.contact === identity.contact) return;
      if (expectedRevision !== undefined && expectedRevision !== (prior?.revision ?? null)) {
        throw new Error("The saved trading identity changed. Reload Billing before confirming.");
      }
      db.prepare(`INSERT INTO trading_identities (confirmedAt,name,tradingName,abn,contact,gst)
        VALUES (@confirmedAt,@name,@tradingName,@abn,@contact,@gst)`).run({ ...identity, confirmedAt: Date.now() });
    }).immediate,
  };
}
