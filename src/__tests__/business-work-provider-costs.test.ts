import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase, type AutomatonDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { confirmOpenAiCharge, reconcileUsage, remainingMonthlyAllowance, spendingTotals } from "../state/provider-usage.js";
import { createBusinessWorkEvidenceStore } from "../commerce/business-work-evidence-binding.js";
import { capabilityScopeDigest, pinCapabilityScope, type CapabilityScope } from "../commerce/agent-capabilities.js";
import { readBusinessWorkProviderCosts } from "../commerce/business-work-provider-costs.js";
import type { BusinessEffectBinding, WorkClaim } from "../commerce/work-claims.js";
import Database from "better-sqlite3";

const scope: CapabilityScope = {
  agentId: "mira", businessId: "store-a", task: "catalog:audit", capabilityVersion: "catalog-audit-v3",
  riskClass: "customer", policyVersion: "policy-v2", dataRevision: "source-r7", route: "business-work",
  provider: "openai", model: "gpt-6-luna",
};
const output = "Verified catalog report.";
const qualityDigest = createHash("sha256").update(output).digest("hex");
const outcomeId = "effect-8:4";

let dir: string;
let operations: Database.Database;
let open: AutomatonDatabase[] = [];
let databasePath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "provider-costs-"));
  databasePath = join(dir, "automaton.db");
  operations = new Database(join(dir, "commercial-operation.db"));
  open = [];
});
afterEach(() => {
  operations.close();
  for (const database of open) if (database.raw.open) database.raw.close();
  rmSync(dir, { recursive: true, force: true });
});

function openStore(): AutomatonDatabase {
  const database = createDatabase(databasePath);
  open.push(database);
  return database;
}

/** Creates a succeeded live Job with the exact scope pinned, through the real stores. */
function liveJob(database: AutomatonDatabase, pinned: CapabilityScope = scope): string {
  const jobId = new JobStore(database.raw).enqueue("Audit the catalog.");
  pinCapabilityScope(database.raw, jobId, pinned);
  database.raw.prepare("UPDATE agent_jobs SET state='succeeded', output=?, execution_origin='live' WHERE id=?").run(output, jobId);
  return jobId;
}

/** Records the exact evidence reference through the real binding store. */
function recordEvidence(jobId: string, pinned: CapabilityScope = scope) {
  const claim: WorkClaim = {
    key: "work-8", businessId: "store-a", subject: { kind: "catalog", id: "batch-3" }, action: "audit",
    revision: "source-r7", eligible: ["mira"], claimant: "mira", generation: 4, expiresAt: null, state: "completed",
    jobId, effectId: "effect-8", progress: "done", output, outputSha256: "", contract: undefined,
  };
  const binding: BusinessEffectBinding & { effectId: string } = {
    effectId: "effect-8", provider: "openai", account: "merchant-a", operationId: "operation-12",
    reservationId: "reservation-5", executorId: "mira", intentHash: "a".repeat(64),
  };
  const receipt = {
    version: 1, origin: "live", agentId: "mira", businessId: "store-a", workKey: "work-8", effectId: "effect-8",
    generation: 4, jobId, reference: "receipt-12", operationId: "operation-12", reservationId: "reservation-5",
    provider: "openai", account: "merchant-a", executorId: "mira", intentHash: "a".repeat(64),
    scopeDigest: capabilityScopeDigest(pinned), qualityDigest,
  };
  const recorded = createBusinessWorkEvidenceStore(operations).record({
    agentId: "mira", claim, scope: pinned,
    job: { id: jobId, state: "succeeded", output, capabilityScopeJson: JSON.stringify(pinned), executionOrigin: "live" },
    effect: { effectId: "effect-8", generation: 4, state: "confirmed", receipt: JSON.stringify(receipt) },
    binding,
  });
  expect(recorded).toBeDefined();
  return recorded!;
}

/** Inserts one provider_usage attempt with the real column set. */
function attempt(raw: Database.Database, row: {
  id: string; jobId?: string | null; status: "pending" | "actual" | "rejected" | "unresolved";
  cost?: number | null; provider?: string; reserved?: number | null;
}) {
  raw.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, provider, model,
    requested_model, answered, status, cost_nanos, reserved_cost_nanos)
    VALUES (?, ?, ?, 'agent_turn', ?, 'gpt-6-luna', 'gpt-6-luna', 0, ?, ?, ?)`)
    .run(row.id, new Date().toISOString(), row.jobId === undefined ? null : row.jobId, row.provider ?? "openrouter",
      row.status, row.cost ?? null, row.reserved ?? 10_000);
}

/** Records the active database identity as the evidence Agent, as a real install does. */
function activeIdentity(raw: Database.Database, agentId: string) {
  raw.prepare("INSERT OR REPLACE INTO identity(key,value) VALUES('archipelago_id',?)").run(agentId);
}

function fixture() {
  const database = openStore();
  activeIdentity(database.raw, "mira");
  const jobId = liveJob(database);
  recordEvidence(jobId);
  return { database, raw: database.raw, jobId };
}

describe("readBusinessWorkProviderCosts", () => {
  it("reports a complete subtotal from confirmed, reconciled and definitively uncharged attempts", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "a-openrouter", jobId, status: "actual", cost: 7_500 });
    attempt(raw, { id: "a-chatgpt", jobId, status: "actual", cost: null, provider: "chatgpt" });
    reconcileUsage(raw, "a-chatgpt", 2_500);
    attempt(raw, { id: "a-rejected", jobId, status: "rejected" });

    const result = readBusinessWorkProviderCosts(operations, raw, outcomeId);
    expect(result).toMatchObject({
      status: "provider-subtotal", outcomeId, jobId, executorId: "mira", businessId: "store-a",
      providerSubtotal: { status: "complete", totalNanos: 10_000, knownConfirmedNanos: 10_000, attempts: 3, confirmed: 2, notCharged: 1, unresolved: 0 },
      completeCosts: { status: "not-assessed" },
    });
    expect(result.status === "provider-subtotal" && result.attempts).toEqual([
      { attemptId: "a-openrouter", state: "confirmed", source: "provider-reported", costNanos: 7_500 },
      { attemptId: "a-chatgpt", state: "confirmed", source: "reconciled", costNanos: 2_500 },
      { attemptId: "a-rejected", state: "not-charged" },
    ]);
  });

  it("keeps a mixed job partial: confirmed spend is known, pending and unresolved attempts are never zero", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "m-confirmed", jobId, status: "actual", cost: 7_500 });
    attempt(raw, { id: "m-pending", jobId, status: "pending", cost: null, reserved: 20_000 });
    attempt(raw, { id: "m-unresolved", jobId, status: "unresolved", cost: null, reserved: 20_000 });
    attempt(raw, { id: "m-rejected", jobId, status: "rejected" });

    const result = readBusinessWorkProviderCosts(operations, raw, outcomeId);
    expect(result.status === "provider-subtotal" && result.providerSubtotal).toEqual({
      status: "partial", totalNanos: null, knownConfirmedNanos: 7_500, attempts: 4, confirmed: 1, notCharged: 1, unresolved: 2,
    });
    expect(result.status === "provider-subtotal" && result.attempts).toEqual([
      { attemptId: "m-confirmed", state: "confirmed", source: "provider-reported", costNanos: 7_500 },
      { attemptId: "m-pending", state: "unresolved", gap: "pending" },
      { attemptId: "m-unresolved", state: "unresolved", gap: "unresolved-usage" },
      { attemptId: "m-rejected", state: "not-charged" },
    ]);
  });

  it("reports unrecorded, not zero, when the Job has no provider attempts", () => {
    const { raw } = fixture();
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      status: "provider-subtotal",
      providerSubtotal: { status: "unrecorded", totalNanos: null, knownConfirmedNanos: null, attempts: 0 },
    });
  });

  it("treats an only-rejected Job as complete zero because rejection is a definitive no-charge", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "r-only", jobId, status: "rejected" });
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      providerSubtotal: { status: "complete", totalNanos: 0, knownConfirmedNanos: 0, notCharged: 1, unresolved: 0 },
    });
  });

  it("does not count a subscription attempt with an unconfirmed cash charge as zero", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "s-chatgpt", jobId, status: "actual", cost: null, provider: "chatgpt" });
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      providerSubtotal: { status: "partial", totalNanos: null, knownConfirmedNanos: null, confirmed: 0, unresolved: 1 },
      attempts: [{ attemptId: "s-chatgpt", state: "unresolved", gap: "charge-unconfirmed" }],
    });
  });

  it("flags a stale reconciliation whose recorded cost has since drifted", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "stale-1", jobId, status: "actual", cost: null, provider: "chatgpt" });
    reconcileUsage(raw, "stale-1", 5_000);
    raw.prepare("UPDATE provider_usage SET cost_nanos=6000 WHERE attempt_id='stale-1'").run();
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      providerSubtotal: { status: "partial", knownConfirmedNanos: null, unresolved: 1 },
      attempts: [{ attemptId: "stale-1", state: "unresolved", gap: "reconciliation-mismatch" }],
    });
  });

  it("flags a reconciled attempt that was reopened to pending", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "reopened", jobId, status: "actual", cost: null, provider: "chatgpt" });
    reconcileUsage(raw, "reopened", 4_000);
    raw.prepare("UPDATE provider_usage SET status='pending' WHERE attempt_id='reopened'").run();
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      attempts: [{ attemptId: "reopened", state: "unresolved", gap: "reconciliation-mismatch" }],
    });
  });

  it("rejects an impossible stored cost instead of summing it", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "negative", jobId, status: "actual", cost: 1_000 });
    raw.prepare("UPDATE provider_usage SET cost_nanos=-1 WHERE attempt_id='negative'").run();
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      providerSubtotal: { status: "partial", knownConfirmedNanos: null, unresolved: 1 },
      attempts: [{ attemptId: "negative", state: "unresolved", gap: "invalid-cost" }],
    });
  });

  it("isolates attempts to the exact evidence Job and ignores other Jobs' spend", () => {
    const { database, raw, jobId } = fixture();
    const other = liveJob(database);
    attempt(raw, { id: "this-job", jobId, status: "actual", cost: 1_000 });
    attempt(raw, { id: "other-job", jobId: other, status: "actual", cost: 99_999 });
    attempt(raw, { id: "no-job", jobId: null, status: "pending" });
    const result = readBusinessWorkProviderCosts(operations, raw, outcomeId);
    expect(result.status === "provider-subtotal" && result.providerSubtotal).toMatchObject({
      status: "complete", totalNanos: 1_000, attempts: 1, confirmed: 1,
    });
  });

  it("does not use a reconciled attempt whose reconciliation row exists but the attempt is unresolved", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "orphan-reconciled", jobId, status: "unresolved", cost: null });
    raw.prepare("INSERT INTO usage_reconciliations VALUES ('orphan-reconciled', ?, 3000)").run(new Date().toISOString());
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      attempts: [{ attemptId: "orphan-reconciled", state: "unresolved", gap: "reconciliation-mismatch" }],
    });
  });
});

describe("readBusinessWorkProviderCosts identity and scope", () => {
  it("returns unresolved for an unknown outcome", () => {
    const { raw } = fixture();
    expect(readBusinessWorkProviderCosts(operations, raw, "effect-missing:1")).toMatchObject({ status: "unresolved" });
  });

  it("returns unresolved when the active database belongs to another Agent", () => {
    const { raw, jobId } = fixture();
    activeIdentity(raw, "lee");
    attempt(raw, { id: "identity-a", jobId, status: "actual", cost: 1_000 });
    const result = readBusinessWorkProviderCosts(operations, raw, outcomeId);
    expect(result).toMatchObject({ status: "unresolved", reason: "Active database identity does not match the evidence Agent." });
    expect(result).not.toHaveProperty("providerSubtotal");
  });

  it("returns unresolved when the active identity is not recorded", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "identity-missing", jobId, status: "actual", cost: 1_000 });
    raw.prepare("DELETE FROM identity WHERE key='archipelago_id'").run();
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({ status: "unresolved" });
  });

  it("returns unresolved when the Job is not the live succeeded Job bound by the evidence", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "job-state", jobId, status: "actual", cost: 1_000 });
    raw.prepare("UPDATE agent_jobs SET execution_origin='fixture' WHERE id=?").run(jobId);
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({ status: "unresolved" });
    raw.prepare("UPDATE agent_jobs SET execution_origin='live', state='failed' WHERE id=?").run(jobId);
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({ status: "unresolved" });
  });

  it("returns unresolved when the pinned scope has drifted from the recorded digest", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "scope-drift", jobId, status: "actual", cost: 1_000 });
    raw.prepare("UPDATE agent_jobs SET capability_scope_json=? WHERE id=?")
      .run(JSON.stringify({ ...scope, riskClass: "financial" }), jobId);
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      status: "unresolved", reason: "The pinned scope does not match the evidence Agent, Business or digest.",
    });
  });

  it("returns unresolved when the pinned scope belongs to another Agent", () => {
    const database = openStore();
    activeIdentity(database.raw, "mira");
    const jobId = liveJob(database);
    recordEvidence(jobId);
    database.raw.prepare("UPDATE agent_jobs SET capability_scope_json=? WHERE id=?")
      .run(JSON.stringify({ ...scope, agentId: "lee" }), jobId);
    expect(readBusinessWorkProviderCosts(operations, database.raw, outcomeId)).toMatchObject({ status: "unresolved" });
  });

  it("returns unresolved, never zero, when the Job row is missing from this database", () => {
    const { raw, jobId } = fixture();
    raw.pragma("foreign_keys = OFF");
    raw.prepare("DELETE FROM agent_jobs WHERE id=?").run(jobId);
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      status: "unresolved", reason: "The evidence Job is not in the active database.",
    });
  });
});

describe("readBusinessWorkProviderCosts on an incomplete store", () => {
  it("returns unresolved and creates nothing when the evidence table is absent", () => {
    const database = openStore();
    expect(readBusinessWorkProviderCosts(operations, database.raw, outcomeId)).toMatchObject({ status: "unresolved" });
    const tables = operations.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='business_work_evidence_references'").all();
    expect(tables).toEqual([]);
  });

  it("returns unresolved, not zero, when usage reconciliation storage is missing", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "missing-table", jobId, status: "actual", cost: 1_000 });
    raw.exec("DROP TABLE usage_reconciliations");
    const result = readBusinessWorkProviderCosts(operations, raw, outcomeId);
    expect(result).toMatchObject({ status: "unresolved" });
    expect(result).not.toHaveProperty("providerSubtotal");
  });

  it("reads the same subtotal after the store is reopened from disk", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "durable", jobId, status: "actual", cost: 4_200 });
    raw.close();
    open = [];
    operations.close();
    operations = new Database(join(dir, "commercial-operation.db"), { readonly: true });
    const reopened = openStore();
    expect(readBusinessWorkProviderCosts(operations, reopened.raw, outcomeId)).toMatchObject({
      providerSubtotal: { status: "complete", totalNanos: 4_200, confirmed: 1 },
    });
  });
});

describe("readBusinessWorkProviderCosts provider confirmation", () => {
  it("confirms only a matching operator charge and replays without changing usage or budget", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "estimate", jobId, status: "actual", cost: 6000, provider: "openai" });
    raw.exec("UPDATE provider_usage SET request_id='req', reported_request_id='req' WHERE attempt_id='estimate'");
    const snapshot = () => ({
      rows: raw.prepare("SELECT * FROM provider_usage").all(),
      totals: spendingTotals(raw, 10000),
      remaining: remainingMonthlyAllowance(raw, { monthlyLimitNanos: 100000, maxRequestNanos: 10000 }),
    });
    const original = snapshot();
    const confirm = () => confirmOpenAiCharge(raw, "estimate", "req", 6000);
    expect(() => reconcileUsage(raw, "estimate", 6000)).toThrow();
    expect(() => confirmOpenAiCharge(raw, "estimate", "other", 6000)).toThrow();
    expect(() => confirmOpenAiCharge(raw, "estimate", "req", 5999)).toThrow();
    expect(() => confirmOpenAiCharge(raw, "other", "req", 6000)).toThrow();
    const jobs = new JobStore(raw);
    const other = jobs.enqueue("Keep the worker busy.");
    const now = Date.now() + 1000;
    const running = jobs.claim(now, now + 300000, true, other)!;
    expect(running).toBeDefined();
    expect(confirm).toThrow(/worker/);
    jobs.complete(running, "Finished.");
    expect(raw.prepare("SELECT * FROM usage_reconciliations").all()).toEqual([]);
    confirm();
    const saved = raw.prepare("SELECT * FROM usage_reconciliations").all();
    expect(saved).toHaveLength(1);
    confirm();
    expect(raw.prepare("SELECT * FROM usage_reconciliations").all()).toEqual(saved);
    expect(snapshot()).toEqual(original);
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      providerSubtotal: { status: "complete", totalNanos: 6000 },
      attempts: [{ state: "confirmed", source: "reconciled" }],
    });
  });

  it.each(["openrouter", "chatgpt"])("refuses OpenAI confirmation for %s", provider => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "other", jobId, status: "actual", cost: 6000, provider });
    raw.exec("UPDATE provider_usage SET request_id='req', reported_request_id='req' WHERE attempt_id='other'");
    expect(() => confirmOpenAiCharge(raw, "other", "req", 6000)).toThrow();
    expect(raw.prepare("SELECT * FROM usage_reconciliations").all()).toEqual([]);
  });

  it("does not count an unreconciled OpenAI calculated price as confirmed spend", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "openai-estimate", jobId, status: "actual", cost: 6_000, provider: "openai" });
    const result = readBusinessWorkProviderCosts(operations, raw, outcomeId);
    expect(result).toMatchObject({
      providerSubtotal: { status: "partial", totalNanos: null, knownConfirmedNanos: null, confirmed: 0, unresolved: 1 },
      attempts: [{ attemptId: "openai-estimate", state: "unresolved", gap: "estimate-unreconciled" }],
    });
  });

  it("keeps an unreconciled OpenAI estimate out of a mixed subtotal while preserving reported spend", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "reported", jobId, status: "actual", cost: 3_000, provider: "openrouter" });
    attempt(raw, { id: "estimate", jobId, status: "actual", cost: 6_000, provider: "openai" });
    const result = readBusinessWorkProviderCosts(operations, raw, outcomeId);
    expect(result.status === "provider-subtotal" && result.providerSubtotal).toEqual({
      status: "partial", totalNanos: null, knownConfirmedNanos: 3_000, attempts: 2, confirmed: 1, notCharged: 0, unresolved: 1,
    });
  });

  it("confirms a reconciled OpenAI charge only when the reconciled cost matches", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "openai-settled", jobId, status: "actual", cost: null, provider: "openai" });
    reconcileUsage(raw, "openai-settled", 6_000);
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      providerSubtotal: { status: "complete", totalNanos: 6_000, knownConfirmedNanos: 6_000, confirmed: 1 },
      attempts: [{ attemptId: "openai-settled", state: "confirmed", source: "reconciled", costNanos: 6_000 }],
    });
  });

  it("flags a reconciled OpenAI charge whose stored cost drifted from the reconciliation", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "openai-drift", jobId, status: "actual", cost: null, provider: "openai" });
    reconcileUsage(raw, "openai-drift", 6_000);
    raw.prepare("UPDATE provider_usage SET cost_nanos=6500 WHERE attempt_id='openai-drift'").run();
    expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({
      providerSubtotal: { status: "partial", knownConfirmedNanos: null, unresolved: 1 },
      attempts: [{ attemptId: "openai-drift", state: "unresolved", gap: "reconciliation-mismatch" }],
    });
  });

  it("rejects an attempt from an unknown provider even when it reports a cost", () => {
    const { raw, jobId } = fixture();
    attempt(raw, { id: "unknown-actual", jobId, status: "actual", cost: 9_000, provider: "mystery-gateway" });
    attempt(raw, { id: "unknown-rejected", jobId, status: "rejected", provider: "mystery-gateway" });
    const result = readBusinessWorkProviderCosts(operations, raw, outcomeId);
    expect(result).toMatchObject({
      providerSubtotal: { status: "partial", totalNanos: null, knownConfirmedNanos: null, confirmed: 0, notCharged: 0, unresolved: 2 },
      attempts: [
        { attemptId: "unknown-actual", state: "unresolved", gap: "unknown-provider" },
        { attemptId: "unknown-rejected", state: "unresolved", gap: "unknown-provider" },
      ],
    });
  });
});

it("rejects changed Job output even when the pinned scope still matches", () => {
  const { raw, jobId } = fixture();
  attempt(raw, { id: "changed-output", jobId, status: "actual", cost: 1700 });
  raw.prepare("UPDATE agent_jobs SET output=? WHERE id=?").run("Other output", jobId);
  expect(readBusinessWorkProviderCosts(operations, raw, outcomeId)).toMatchObject({ status: "unresolved" });
});
