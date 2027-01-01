import { createHash } from "node:crypto";
import { readStoredBusinessWorkReference, type BusinessWorkEvidenceReference } from "./business-work-evidence-binding.js";
import type Database from "better-sqlite3";
import { capabilityScopeDigest, type CapabilityScope } from "./agent-capabilities.js";

/**
 * Read-only provider cost evidence for one bound Business work outcome.
 *
 * Costs come only from the provider_usage rows of the exact Job named by the
 * evidence reference, after the active database identity and the pinned scope
 * match that reference. Pending, unresolved, partial, uncharged-but-unreconciled
 * or mismatched attempts are never counted as zero. The provider subtotal is
 * reported separately from complete costs, which this module does not assess.
 * Nothing here records a VerifiedCapabilityOutcome or changes authority.
 */

const maximumNanos = 1_000_000_000_000;

export type ProviderCostGap =
  | "pending"
  | "unresolved-usage"
  | "charge-unconfirmed"
  | "reconciliation-mismatch"
  | "invalid-cost"
  /** OpenAI calculated price recorded without a reconciliation row: an estimate, never confirmed spend. */
  | "estimate-unreconciled"
  /** Provider name is not one this ledger recognises, so its cost cannot be trusted either way. */
  | "unknown-provider";

/** Providers written to provider_usage. Any other value is unresolved, never counted. */
const knownProviders: ReadonlySet<string> = new Set(["openrouter", "openai", "chatgpt"]);

export type ProviderCostAttempt =
  | { attemptId: string; state: "confirmed"; source: "provider-reported" | "reconciled"; costNanos: number }
  | { attemptId: string; state: "not-charged" }
  | { attemptId: string; state: "unresolved"; gap: ProviderCostGap };

export type BusinessWorkProviderCosts =
  | { status: "unresolved"; outcomeId: string; reason: string }
  | {
      status: "provider-subtotal";
      outcomeId: string;
      jobId: string;
      executorId: string;
      businessId: string;
      evidenceDigest: string;
      currency: "USD";
      providerSubtotal: {
        /** complete: every attempt is confirmed or definitively not charged. partial: at least one gap. unrecorded: no attempts. */
        status: "complete" | "partial" | "unrecorded";
        /** Set only when complete. */
        totalNanos: number | null;
        /** Sum of confirmed attempts only. Null when no charge or rejection is confirmed. Never stands in for a gap. */
        knownConfirmedNanos: number | null;
        attempts: number;
        confirmed: number;
        notCharged: number;
        unresolved: number;
      };
      attempts: ProviderCostAttempt[];
      completeCosts: { status: "not-assessed"; reason: string };
    };

type JobRow = {
  output: string | null;
  id: string;
  state: string;
  execution_origin: string | null;
  capability_scope_json: string | null;
};

type UsageRow = {
  attempt_id: string;
  provider: string;
  status: string;
  cost_nanos: number | null;
  reconciled: number;
  reconciled_nanos: number | null;
};

const unresolvedReadout = (outcomeId: string, reason: string): BusinessWorkProviderCosts =>
  ({ status: "unresolved", outcomeId, reason });

/**
 * Reads provider cost evidence for the exact Job bound to an outcome. Every
 * failure, including a missing table or an unreadable row, returns unresolved
 * rather than a zero subtotal. Only SELECT statements run; no table is created.
 */
export function readBusinessWorkProviderCosts(operations: Database.Database, db: Database.Database, outcomeId: string): BusinessWorkProviderCosts {
  try {
    const ref = readStoredBusinessWorkReference(operations, outcomeId);
    if (!ref) return unresolvedReadout(outcomeId, "No exact Business work evidence reference is recorded.");
    return db.transaction(() => readExact(db, ref))();
  } catch {
    return unresolvedReadout(outcomeId, "Provider cost evidence could not be read exactly.");
  }
}

function readExact(db: Database.Database, ref: BusinessWorkEvidenceReference): BusinessWorkProviderCosts {
  const { outcomeId } = ref;
  const owner = db.prepare<[], { value: string }>("SELECT value FROM identity WHERE key='archipelago_id'").get();
  if (!owner) return unresolvedReadout(outcomeId, "Active database identity is not recorded.");
  if (owner.value !== ref.executorId) {
    return unresolvedReadout(outcomeId, "Active database identity does not match the evidence Agent.");
  }

  const job = db.prepare<[string], JobRow>(`SELECT id,state,execution_origin,capability_scope_json,output
    FROM agent_jobs WHERE id=?`).get(ref.jobId);
  if (!job || job.id !== ref.jobId) return unresolvedReadout(outcomeId, "The evidence Job is not in the active database.");
  if (job.state !== "succeeded" || job.execution_origin !== "live") {
    return unresolvedReadout(outcomeId, "The evidence Job is not a live succeeded Job.");
  }
  if (!job.output || createHash("sha256").update(job.output).digest("hex") !== ref.qualityDigest)
    return unresolvedReadout(outcomeId, "The Job output no longer matches the evidence.");
  if (!job.capability_scope_json) return unresolvedReadout(outcomeId, "The evidence Job has no pinned capability scope.");
  const scope = JSON.parse(job.capability_scope_json) as CapabilityScope;
  if (scope.agentId !== ref.executorId || scope.businessId !== ref.businessId ||
    capabilityScopeDigest(scope) !== ref.scopeDigest) {
    return unresolvedReadout(outcomeId, "The pinned scope does not match the evidence Agent, Business or digest.");
  }

  const rows = db.prepare<[string], UsageRow>(`SELECT p.attempt_id AS attempt_id, p.provider AS provider, p.status AS status,
    p.cost_nanos AS cost_nanos, (r.attempt_id IS NOT NULL) AS reconciled, r.cost_nanos AS reconciled_nanos
    FROM provider_usage p LEFT JOIN usage_reconciliations r ON r.attempt_id = p.attempt_id
    WHERE p.job_id = ? ORDER BY p.rowid`).all(ref.jobId);

  const attempts = rows.map(classify);
  const confirmed = attempts.filter(attempt => attempt.state === "confirmed");
  const unresolved = attempts.filter(attempt => attempt.state === "unresolved").length;
  const notCharged = attempts.filter(attempt => attempt.state === "not-charged").length;
  const knownConfirmedNanos = !confirmed.length && !notCharged ? null
    : confirmed.reduce((sum, attempt) => sum + (attempt.state === "confirmed" ? attempt.costNanos : 0), 0);
  if (knownConfirmedNanos !== null && !Number.isSafeInteger(knownConfirmedNanos))
    return unresolvedReadout(outcomeId, "Provider cost subtotal exceeds the safe integer range.");
  const status = attempts.length === 0 ? "unrecorded" : unresolved > 0 ? "partial" : "complete";

  return {
    status: "provider-subtotal",
    outcomeId,
    jobId: ref.jobId,
    executorId: ref.executorId,
    businessId: ref.businessId,
    evidenceDigest: ref.evidenceDigest,
    currency: "USD",
    providerSubtotal: {
      status,
      totalNanos: status === "complete" ? knownConfirmedNanos : null,
      knownConfirmedNanos,
      attempts: attempts.length,
      confirmed: confirmed.length,
      notCharged,
      unresolved,
    },
    attempts,
    completeCosts: {
      status: "not-assessed",
      reason: "Provider usage excludes connector, fulfilment and other business costs.",
    },
  };
}

function classify(row: UsageRow): ProviderCostAttempt {
  const id = row.attempt_id;
  const cost = row.cost_nanos;
  const reconciled = row.reconciled === 1;
  const costValid = cost === null || (Number.isSafeInteger(cost) && cost >= 0 && cost <= maximumNanos);
  if (!knownProviders.has(row.provider)) return { attemptId: id, state: "unresolved", gap: "unknown-provider" };
  if (row.status === "rejected") {
    return !reconciled && cost === null ? { attemptId: id, state: "not-charged" } : { attemptId: id, state: "unresolved", gap: "invalid-cost" };
  }
  if (!costValid) return { attemptId: id, state: "unresolved", gap: "invalid-cost" };
  if (reconciled && (row.status !== "actual" || cost === null || cost !== row.reconciled_nanos)) {
    return { attemptId: id, state: "unresolved", gap: "reconciliation-mismatch" };
  }
  if (row.status === "pending") return { attemptId: id, state: "unresolved", gap: "pending" };
  if (row.status !== "actual") return { attemptId: id, state: "unresolved", gap: "unresolved-usage" };
  if (cost === null) return { attemptId: id, state: "unresolved", gap: "charge-unconfirmed" };
  // Matches profile-finance: an OpenAI calculated price is only an estimate until reconciled.
  if (row.provider === "openai" && !reconciled) return { attemptId: id, state: "unresolved", gap: "estimate-unreconciled" };
  return { attemptId: id, state: "confirmed", source: reconciled ? "reconciled" : "provider-reported", costNanos: cost };
}
