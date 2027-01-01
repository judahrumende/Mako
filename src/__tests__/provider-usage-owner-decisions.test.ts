import { expect, it } from "vitest";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { recordOwnerUsageReconciliation, ownerProviderUsageDecisions } from "../state/provider-usage.js";

function fixture() {
  const db = createDatabase(":memory:");
  const job = new JobStore(db.raw).enqueue("Fixture owner review");
  db.raw.prepare(`INSERT INTO provider_usage
    (attempt_id,started_at,job_id,purpose,provider,model,status,reserved_cost_nanos,reserved_tokens)
    VALUES (?,?,?,?,?,?,?,?,?)`).run("attempt-1", "2026-12-30T10:11:12.000Z", job,
      "agent_turn", "openai", "gpt-6-luna", "unresolved", 20_000_000, 900);
  return { db, job };
}

it("projects one stable, explicit unknown decision with bounded reservation and existing action", () => {
  const { db, job } = fixture();
  try {
    const first = ownerProviderUsageDecisions(db.raw, "alpha", "Alex", Date.now());
    const refreshed = ownerProviderUsageDecisions(db.raw, "alpha", "Alex", Date.now());
    expect(first).toHaveLength(1);
    expect(refreshed).toMatchObject([{
      id: first[0]?.id,
      cause: "provider-usage-unverified",
      affected: [{ kind: "attempt", id: "attempt-1" }, { kind: "job", id: job }],
      risk: expect.stringContaining("unknown"),
      reservation: expect.stringContaining("USD 0.02"),
      reconciliation: "Not yet checked by the Owner.",
      evidenceNeeded: expect.stringContaining("exact attempt"),
      action: { href: "/agents/alpha?tab=jobs#reviews" },
    }]);
  } finally { db.close(); }
});

it("records only fixed Owner reconciliation outcomes on the stable agent and attempt identity", () => {
  const { db } = fixture();
  try {
    const attemptedAt = Date.now() - 1_000;
    recordOwnerUsageReconciliation(db.raw, "alpha", "attempt-1", "confirmed-no-charge", attemptedAt);
    const confirmed = ownerProviderUsageDecisions(db.raw, "alpha", "Alex", Date.now())[0]?.id;
    recordOwnerUsageReconciliation(db.raw, "alpha", "attempt-1", "inconclusive", attemptedAt + 1);
    expect(ownerProviderUsageDecisions(db.raw, "alpha", "Alex", Date.now())[0]).toMatchObject({
      id: confirmed,
      cause: "provider-usage-reconciled",
      reconciliation: `Last Owner check: confirmed no charge (${new Date(attemptedAt).toISOString()}).`,
      evidenceNeeded: "No further provider check is needed for this recorded outcome.",
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS count FROM owner_usage_reconciliations").get()).toEqual({ count: 1 });
  } finally { db.close(); }
});

it("keeps the attempt decision stable when its recorded state changes and upgrades older agent databases", () => {
  const { db } = fixture();
  try {
    const before = ownerProviderUsageDecisions(db.raw, "alpha", "Alex")[0]?.id;
    db.raw.prepare("UPDATE provider_usage SET status='actual' WHERE attempt_id='attempt-1'").run();
    expect(ownerProviderUsageDecisions(db.raw, "alpha", "Alex")[0]).toMatchObject({
      id: before, cause: "provider-usage-unverified", risk: "Usage was recorded, but the provider charge is unverified.",
    });
    db.raw.exec("DROP TABLE owner_usage_reconciliations");
    new JobStore(db.raw);
    expect(db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='owner_usage_reconciliations'").get())
      .toEqual({ name: "owner_usage_reconciliations" });
  } finally { db.close(); }
});

it("keeps distinct attempt scopes separate and hides provider payload fields", () => {
  const { db, job } = fixture();
  try {
    db.raw.prepare(`INSERT INTO provider_usage
      (attempt_id,started_at,job_id,purpose,provider,model,status,reserved_cost_nanos,failure_reason)
      VALUES (?,?,?,?,?,?,?,?,?)`).run("attempt-2", "2026-12-30T10:11:13.000Z", job,
        "agent_turn", "openai", "gpt-6-luna", "unresolved", null, "private provider payload marker");
    const decisions = ownerProviderUsageDecisions(db.raw, "alpha", "Alex", Date.now());
    expect(decisions).toHaveLength(2);
    expect(decisions.map(item => item.id)).not.toEqual([decisions[0]?.id, decisions[0]?.id]);
    expect(JSON.stringify(decisions)).not.toContain("private provider payload marker");
  } finally { db.close(); }
});
