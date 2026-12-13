import { createHash } from "node:crypto";
import path from "node:path";
import type Database from "better-sqlite3";
import { withSales } from "../sales-store.js";

export function billingDigest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function claimModelCost(db: Database.Database, attempt: string, statement?: { line: unknown; cost: number; credit: number }) {
  const usage = db.prepare<[string], { account: string | null; request: string | null; provider: string }>(`
    SELECT provider, billing_account AS account, COALESCE(request_id, reported_request_id) AS request
    FROM provider_usage WHERE attempt_id = ?`).get(attempt);
  if (!usage) throw new Error("The original model attempt is unavailable.");
  if (!usage.account && statement?.line === undefined && !usage.request) return;
  const account = usage.account ?? billingDigest("legacy", usage.provider);
  const { request } = usage;
  const reference = billingDigest(path.basename(path.dirname(db.name)), attempt);
  const keys: [string, string][] = [];
  if (request) keys.push([billingDigest(account, "request", request), reference]);
  if (statement) {
    const { line, cost, credit } = statement;
    if (typeof line !== "string" || !line.trim() || line.length > 256) throw new Error("Enter the provider statement line ID.");
    keys.push([billingDigest(account, "statement", line.trim()), billingDigest(reference, String(cost), String(credit))]);
  }
  withSales(fleet => fleet.transaction(() => {
    const claim = fleet.prepare(`INSERT INTO model_billing_claims (digest, reference) VALUES (?, ?)
      ON CONFLICT(digest) DO UPDATE SET reference=excluded.reference WHERE reference=excluded.reference`);
    for (const key of keys) {
      if (!claim.run(...key).changes) throw new Error("This provider charge is already matched to another attempt.");
    }
  }).immediate());
}
