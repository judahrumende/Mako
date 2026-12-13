import { createHash } from "node:crypto";
import path from "node:path";
import type Database from "better-sqlite3";
import { withSales } from "../sales-store.js";

export function billingDigest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function checkBillingScope(db: Database.Database, table: "sales_billing_statements" | "model_billing_claims",
  digest: string, legacyDigest: string) {
  const legacyClaim = db.prepare(`SELECT 1 FROM ${table} WHERE digest=?`).get(legacyDigest);
  const conflict = digest !== legacyDigest
    ? legacyClaim
    : !legacyClaim && db.prepare(`SELECT 1 FROM ${table} WHERE legacyDigest IS NULL OR legacyDigest=?`).get(legacyDigest);
  if (conflict) throw new Error("The original account is unknown. This evidence may already have been used.");
}

export function claimModelCost(db: Database.Database, attempt: string, statement?: { line: unknown; cost: number; credit: number }) {
  const usage = db.prepare<[string], { account: string | null; request: string | null; provider: string }>(`
    SELECT provider, billing_account AS account, COALESCE(request_id, reported_request_id) AS request
    FROM provider_usage WHERE attempt_id = ?`).get(attempt);
  if (!usage) throw new Error("The original model attempt is unavailable.");
  const legacy = billingDigest("legacy", usage.provider);
  const account = usage.account ?? legacy;
  const { request } = usage;
  const reference = billingDigest(path.basename(path.dirname(db.name)), attempt);
  const keys: { kind: "request" | "statement"; value: string; reference: string }[] = [];
  if (request) keys.push({ kind: "request", value: request, reference });
  if (statement) {
    const { line, cost, credit } = statement;
    if (typeof line !== "string" || !line.trim() || line.length > 256) throw new Error("Enter the provider statement line ID.");
    keys.push({ kind: "statement", value: line.trim(), reference: billingDigest(reference, String(cost), String(credit)) });
  }
  withSales(fleet => fleet.transaction(() => {
    const claim = fleet.prepare(`INSERT INTO model_billing_claims (digest, reference, legacyDigest) VALUES (?, ?, ?)
      ON CONFLICT(digest) DO UPDATE SET legacyDigest=excluded.legacyDigest WHERE reference=excluded.reference`);
    for (const key of keys) {
      const digest = billingDigest(account, key.kind, key.value);
      const legacyDigest = billingDigest(legacy, key.kind, key.value);
      checkBillingScope(fleet, "model_billing_claims", digest, legacyDigest);
      if (!claim.run(digest, key.reference, legacyDigest).changes) {
        throw new Error("This provider charge is already matched to another attempt.");
      }
    }
  }).immediate());
}
