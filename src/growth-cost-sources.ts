import { createHash } from "node:crypto";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, agentIds } from "./fleet-paths.js";
import { businessSalesStatus } from "./integrations/business-sales.js";
import { unmatchedOverrun } from "./state/provider-commitments.js";

type ProviderCost = {
  attemptId: string; startedAt: string; jobId: string | null; provider: string; status: string;
  reservedNanos: number | null; estimatedNanos: number | null; reportedNanos?: number;
  creditable: number; actualNanos: number | null; creditNanos: number; costNanos: number | null;
};

export function growthCostSources() {
  const rejections = new Map<string, ProviderCost[]>();
  const usage = agentIds({ order: "locale" }).flatMap(agent => {
    const file = path.join(agentDirectory(agent), "state.db");
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const attempts = db.prepare<[], ProviderCost>(`
        SELECT *, actualNanos - creditNanos AS costNanos FROM (
          SELECT u.attempt_id AS attemptId, started_at AS startedAt, job_id AS jobId, provider, status, reserved_cost_nanos AS reservedNanos,
            CASE WHEN provider='openai' AND r.attempt_id IS NULL THEN u.cost_nanos ELSE estimated_nanos END AS estimatedNanos,
            CASE WHEN provider='openrouter' AND ${unmatchedOverrun} THEN u.cost_nanos END AS reportedNanos,
            CASE WHEN status='actual' AND (r.cost_nanos=u.cost_nanos OR
              (provider='openrouter' AND r.attempt_id IS NULL AND NOT ${unmatchedOverrun}))
              THEN u.cost_nanos END AS actualNanos,
            CASE WHEN provider='openrouter' AND status='actual' AND billing_account IS NOT NULL
              AND u.cost_nanos>0 AND r.attempt_id IS NULL AND NOT ${unmatchedOverrun} THEN 1 ELSE 0 END AS creditable,
            COALESCE(credit_nanos, 0) AS creditNanos
          FROM provider_usage u LEFT JOIN usage_reconciliations r USING(attempt_id)
          WHERE status <> 'rejected' OR (u.cost_nanos IS NULL AND r.attempt_id IS NULL
            AND request_id IS NULL AND reported_request_id IS NULL AND answered=0)
        ) ORDER BY attemptId`).all().map(({ reportedNanos, ...charge }) =>
          reportedNanos === null ? charge : { ...charge, reportedNanos });
      const rejected = attempts.filter(row => row.status === "rejected");
      if (rejected.length) rejections.set(agent, rejected);
      const charges = attempts.filter(row => row.status !== "rejected");
      return charges.length ? [{ agent, charges }] : [];
    } finally {
      db.close();
    }
  });
  const business = businessSalesStatus();
  const { reservedMills, reportedMills, unreportedCalls, pending, unreportedReadCalls, inboxReview,
    statementMills, creditMills, reportedCharges, unmatchedReservations, research, emailCosts: email, outstandingInboxCharges } = business;
  return { usage, rejections, reservedMills, reportedMills, unreportedCalls, pending, unreportedReadCalls, inboxReview,
    statementMills, creditMills, reportedCharges, unmatchedReservations, research, email, outstandingInboxCharges,
    businessEligibility: {
      connected: business.connected, enabled: business.enabled, allowanceMills: business.allowanceMills,
      searchMills: business.costs.search, pending: business.pending != null,
    } };
}

export function netToolNanos({ reportedMills, statementMills, creditMills }: ReturnType<typeof growthCostSources>) {
  return (BigInt(reportedMills) + BigInt(statementMills) - BigInt(creditMills)) * 1_000_000n;
}

export function readGrowthCostSources() {
  try {
    return growthCostSources();
  } catch {
    return null;
  }
}

export function growthCostFingerprint(source = readGrowthCostSources()): string | null {
  if (!source) return null;
  const { unreportedReadCalls, rejections, businessEligibility: _, ...costs } = source;
  const { pending, usage, reservedMills, unreportedCalls } = costs;
  if (pending || unreportedCalls || unreportedReadCalls || usage.some(agent => agent.charges.some(charge =>
    charge.status !== "actual" || charge.costNanos === null || !Number.isSafeInteger(charge.costNanos) ||
    charge.costNanos < 0 || charge.creditNanos < 0))) return null;
  const hash = createHash("sha256").update(JSON.stringify(costs)).digest("hex");
  return `${reservedMills || costs.reportedMills || usage.length ? "activity" : "empty"}:${hash}`;
}
