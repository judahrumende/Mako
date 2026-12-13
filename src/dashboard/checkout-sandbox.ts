import Database from "better-sqlite3";
import { commercialPilot } from "../commercial-pilot.js";
import { compareWorkFiles } from "../skills/supplier-export.js";

const priceCents = 29_900;
const lifetime = 30 * 60_000;

export function checkoutSandbox() {
  const sessions = new Map<string, { db: Database.Database; expiresAt: number }>();

  function run(value: unknown) {
    if (!value || typeof value !== "object" || !("action" in value)) throw new Error("Choose a practice checkout step.");
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (session.expiresAt > now) continue;
      session.db.close();
      sessions.delete(id);
    }
    if (value.action === "open") {
      if (!("id" in value) || typeof value.id !== "string" || !/^[a-f0-9-]{36}$/.test(value.id)) {
        throw new Error("Restart practice to get a new checkout reference.");
      }
      if (!("before" in value) || !("after" in value) || !("approved" in value) || value.approved !== true) {
        throw new Error("Choose both example exports and confirm that the units match.");
      }
      const result = compareWorkFiles(Object.fromEntries(Object.entries(value)));
      const id = value.id;
      const existing = sessions.get(id);
      if (!existing && sessions.size >= 24) throw new Error("Too many practice checkouts are open. Try again in a few minutes.");
      const db = existing?.db ?? new Database(":memory:");
      try {
        commercialPilot(db).open({
          id, kind: "audit", rail: "card", buyer: "Practice only", source: "sandbox",
          mappingId: "same-supplier-usd", scope: "Compare two sample exports", priceCents, maxCostCents: 0,
        }, result);
        sessions.set(id, { db, expiresAt: now + lifetime });
      } catch (error) {
        if (!existing) db.close();
        throw error;
      }
      return { id, priceCents, currency: "USD", sandbox: true };
    }
    if (!("id" in value) || typeof value.id !== "string") throw new Error("Open the practice checkout first.");
    const session = sessions.get(value.id);
    if (!session) throw new Error("This practice checkout expired. Reload the page to start again.");
    const id = value.id;
    const orders = commercialPilot(session.db);
    if (value.action === "pay") {
      const report = session.db.transaction(() => {
        orders.record(id, { kind: "payment", ref: `sandbox:${id}`, cents: priceCents });
        const artifact = orders.prepare(id);
        orders.record(id, { kind: "delivery", ref: `sandbox-delivery:${id}`, fingerprint: artifact.fingerprint });
        return artifact;
      }).immediate();
      return { sandbox: true, report, delivered: true };
    }
    if (value.action === "report") {
      const report = orders.prepare(id);
      return { sandbox: true, report, delivered: true };
    }
    throw new Error("Choose a practice checkout step.");
  }

  function close() {
    for (const { db } of sessions.values()) db.close();
    sessions.clear();
  }
  return { run, close };
}
