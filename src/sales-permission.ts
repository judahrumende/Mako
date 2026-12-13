import type Database from "better-sqlite3";
import { commercialMailAddressKey } from "./sales-retention.js";
import { salesDate, withSales } from "./sales-store.js";

export function withdrawn(text: string) {
  return /\b(?:unsubscribe|opt[ -]?out|stop (?:emailing|contacting|sending)|(?:do not|don['’]t) (?:contact|email|message)|not interested|remove me|no more emails)\b|^\s*(?:please\s+)?stop[.!\s]*$/im.test(text);
}

export function suppressed(db: Database.Database, email: string) {
  const key = commercialMailAddressKey(email);
  if (db.prepare("SELECT 1 FROM sales_suppressed WHERE email=?").get(key)) return true;
  return key.endsWith("@gmail.com") && db.prepare<[], { email: string }>(
    "SELECT email FROM sales_suppressed WHERE email LIKE '%@gmail.com' OR email LIKE '%@googlemail.com'"
  ).all().some(row => commercialMailAddressKey(row.email) === key);
}

export function recipientAddresses(db: Database.Database, email: string) {
  const key = commercialMailAddressKey(email);
  return db.prepare<[], { email: string }>(`SELECT email FROM sales_leads WHERE email IS NOT NULL
    UNION SELECT "from" AS email FROM sales_inbound`).all()
    .filter(row => commercialMailAddressKey(row.email) === key);
}

export function suppressContact(db: Database.Database, email: string, receivedAt: number) {
  const key = commercialMailAddressKey(email);
  const addresses = new Set([email, key]);
  if (key.endsWith("@gmail.com")) {
    for (const row of recipientAddresses(db, email)) addresses.add(row.email);
  }
  const suppress = db.prepare("INSERT OR IGNORE INTO sales_suppressed VALUES (?,?)");
  const decline = db.prepare("UPDATE sales_leads SET stage='declined' WHERE email=? OR sourceUrl=?");
  for (const address of addresses) {
    suppress.run(address, receivedAt);
    decline.run(address, `mailto:${address}`);
  }
}

export function withdrawPermission(contact: { leadId: string; email: string }) {
  withSales(db => db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM sales_leads WHERE id=? AND email=?").get(contact.leadId, contact.email)) {
      throw new Error("Record unavailable");
    }
    suppressContact(db, contact.email, Date.now());
  }).immediate());
}

export function permissionTiming(requestedAt: unknown, expiry?: unknown) {
  const now = Date.now();
  if (typeof requestedAt !== "number" || !Number.isSafeInteger(requestedAt) || requestedAt <= 0 || requestedAt > now) {
    throw new Error("Record when the buyer gave permission.");
  }
  let expiresAt = requestedAt + 30 * 86_400_000;
  if (expiry !== undefined && expiry !== "") {
    const value = salesDate(expiry, "permission expiry date");
    expiresAt = Math.min(expiresAt, Date.parse(value) + 86_400_000);
  }
  if (expiresAt <= now) throw new Error("The recipient's permission has expired.");
  return { requestedAt, expiresAt };
}
