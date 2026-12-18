import { createHash, createPublicKey, verify } from "node:crypto";
import type Database from "better-sqlite3";
import { privateRead } from "../private-storage.js";

export type SignedSale = {
  reference: string; organization: string; at: number; source: "live";
  independence: string; agreement: string; settlement: string; delivery: string; acceptance: string;
  reversed: boolean; contributionCents: number | null;
};
export type SignedDay = {
  at: number; source: "live"; continuous: boolean; intervention: boolean;
  commitmentsMet: boolean; profitCents: number | null;
};
const day = 86_400_000;
export const commercialEvidenceFile = "commercial-evidence.signed.json";

// The independent attestor receives this binding and signs the exact payload
// bytes. No signing key or evidence creation endpoint exists in the application.
export function commercialBusinessBinding(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='trading_identities'").get()) return null;
  const identity = db.prepare<[], { name: string; abn: string | null }>(
    "SELECT name,abn FROM trading_identities ORDER BY revision DESC LIMIT 1").get();
  if (!identity?.name || !identity.abn || !/^\d{11}$/.test(identity.abn)) return null;
  return createHash("sha256").update(JSON.stringify(["commercial-v1", identity.name, identity.abn])).digest("hex");
}

function validText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 500;
}
function validMoney(value: unknown) {
  return value === null || Number.isSafeInteger(value) && Math.abs(value as number) <= 100_000_000;
}

export function readSignedCommercialEvidence(db: Database.Database, now: number) {
  const raw = privateRead(commercialEvidenceFile);
  if (!raw) return null;
  const key = process.env.ARCHIPELAGO_COMMERCIAL_ATTESTOR_PUBLIC_KEY;
  if (!key || raw.length > 64_000) throw new Error("No trusted commercial attestor.");
  const envelope = JSON.parse(raw) as { payload?: unknown; signature?: unknown };
  if (typeof envelope.payload !== "string" || envelope.payload.length > 60_000 ||
      typeof envelope.signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature)) {
    throw new Error("Invalid commercial evidence envelope.");
  }
  const signer = createPublicKey(key);
  if (signer.asymmetricKeyType !== "ed25519" ||
      !verify(null, Buffer.from(envelope.payload), signer, Buffer.from(envelope.signature, "base64"))) {
    throw new Error("Invalid commercial evidence signature.");
  }
  const value = JSON.parse(envelope.payload) as {
    kind: unknown; source: unknown; business: unknown; issuedAt: number; expiresAt: number;
    sales: SignedSale[]; days: SignedDay[];
  };
  const binding = commercialBusinessBinding(db);
  if (!binding || value.kind !== "commercial-evidence-v1" || value.source !== "live" || value.business !== binding ||
      !Number.isSafeInteger(value.issuedAt) || !Number.isSafeInteger(value.expiresAt) ||
      value.issuedAt <= 0 || value.issuedAt > now || value.expiresAt <= now ||
      value.expiresAt <= value.issuedAt || value.expiresAt - value.issuedAt > day ||
      !Array.isArray(value.sales) || value.sales.length > 100 || !Array.isArray(value.days) || value.days.length > 366) {
    throw new Error("Commercial evidence is unbound or stale.");
  }
  const references = new Set<string>(), dates = new Set<number>();
  for (const sale of value.sales) {
    if (!sale || sale.source !== "live" || !Number.isSafeInteger(sale.at) || sale.at <= 0 || sale.at > value.issuedAt ||
        ![sale.reference, sale.organization, sale.independence, sale.agreement, sale.settlement, sale.delivery, sale.acceptance].every(validText) ||
        typeof sale.reversed !== "boolean" || !validMoney(sale.contributionCents) || references.has(sale.reference)) {
      throw new Error("Invalid commercial sale evidence.");
    }
    references.add(sale.reference);
  }
  for (const row of value.days) {
    if (!row || row.source !== "live" || !Number.isSafeInteger(row.at) || row.at <= 0 || row.at % day !== 0 ||
        row.at + day > value.issuedAt || row.at < Math.floor(now / day) * day - 366 * day ||
        typeof row.continuous !== "boolean" || typeof row.intervention !== "boolean" ||
        typeof row.commitmentsMet !== "boolean" || !validMoney(row.profitCents) || dates.has(row.at)) {
      throw new Error("Invalid commercial day evidence.");
    }
    dates.add(row.at);
  }
  return { sales: value.sales, days: value.days };
}
