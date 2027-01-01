import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { admittedInference } from "../agent/execution-mode.js";
import { providerOptions } from "../agent/provider.js";
import { agentDirectory, fleetDirectory, loadAgent, stateFile } from "../local-config.js";
import { approvedModelSpending } from "../inference/approved-model-spending.js";
import { InferenceStop } from "../inference/client.js";
import { OPENAI_MODEL } from "../inference/openai-session.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { readUsage, remainingMonthlyAllowance } from "../state/provider-usage.js";
import { fleetPaused } from "../state/fleet-state.js";
import { withExecutionSlot, withProviderAccount, withWorkerLock, assertWorkerLease, type WorkerLease } from "../dispatch-lock.js";
import { agentIds } from "../fleet-paths.js";
import { JobStore } from "../state/jobs.js";
import { businessWorkMember } from "./team-dispatch.js";
import { commercialEnabled } from "./commercial-mandate.js";
import { capabilityPolicyVersion } from "./capability-authority.js";
import {
  capabilityAssessmentProviderJobId,
  capabilityAssessmentDispatchCurrent,
  capabilityCandidateCases,
  beginCapabilityAssessmentRun,
  capabilityAssessmentRunBudget,
  capabilityCorpusTrusted,
  capabilityRunCaseDigest,
  capabilityScopeDigest,
  dueCapabilityAssessmentScopes,
  finishCapabilityAssessmentRun,
  holdCapabilityAssessment,
  qualifyCapabilityScope,
  qualificationBudgetNanos,
  type CapabilityCandidateCase,
  type CapabilityReservation,
  type CapabilityScope,
} from "./agent-capabilities.js";

const liveAssessmentRunnerAuthority = Symbol("trusted live capability assessment runner");
type CapabilityAssessmentRunnerBase = {
  remainingApprovedNanos(scope: CapabilityScope): Promise<number> | number;
  spentForRun?(scope: CapabilityScope, runId: string): Promise<{ reservedNanos: number; estimatedNanos: number }> |
    { reservedNanos: number; estimatedNanos: number };
  reserve(scope: CapabilityScope, maximumNanos: number): Promise<CapabilityReservation>;
  candidate(scope: CapabilityScope, item: CapabilityCandidateCase,
    context: { runId: string; providerJobId: string; perRequestMaximumNanos: number }): Promise<string>;
};
export type CapabilityAssessmentRunner = CapabilityAssessmentRunnerBase & (
  | { origin: "fixture" }
  | { origin: "live"; readonly [liveAssessmentRunnerAuthority]: true }
);

export type CapabilitySchedulerResult =
  | { kind: "idle" }
  | { kind: "held"; scopeDigest: string; reason: string; nextReassessmentAt: number }
  | { kind: "assessed"; scopeDigest: string; status: string; passed: boolean; assessmentId: string };

/** One persisted assessment attempt. Injected runners stand in for external provider I/O in tests. */
export async function runDueCapabilityAssessment(db: Database.Database, runner: CapabilityAssessmentRunner,
  now = Date.now()): Promise<CapabilitySchedulerResult> {
  if (runner.origin === "live" && runner[liveAssessmentRunnerAuthority] !== true) {
    throw new Error("Only the trusted live capability runner can record live assessment evidence.");
  }
  const due = dueCapabilityAssessmentScopes(db, now)[0];
  if (!due) return { kind: "idle" };
  if (!capabilityCorpusTrusted(db, due.scope)) {
    const reason = "Assessment held: a trusted signed corpus is not available for this exact scope.";
    return { kind: "held", scopeDigest: due.digest, reason,
      nextReassessmentAt: holdCapabilityAssessment(db, due.scope, reason, now) };
  }
  const runId = beginCapabilityAssessmentRun(db, due.scope, now);
  try {
    const remaining = await runner.remainingApprovedNanos(due.scope);
    const fullBudgetNanos = capabilityAssessmentRunBudget(db, runId, qualificationBudgetNanos(remaining));
    const priorSpend = await runner.spentForRun?.(due.scope, runId) ?? { reservedNanos: 0, estimatedNanos: 0 };
    if (!Number.isSafeInteger(priorSpend.reservedNanos) || priorSpend.reservedNanos < 0 || priorSpend.reservedNanos > fullBudgetNanos ||
        !Number.isSafeInteger(priorSpend.estimatedNanos) || priorSpend.estimatedNanos < 0 || priorSpend.estimatedNanos > priorSpend.reservedNanos) {
      throw new Error("Assessment held: previous provider reservations exhaust or exceed the run cap.");
    }
    const remainingCases = capabilityCandidateCases(db, due.scope)
      .filter(item => !capabilityRunCaseDigest(db, runId, item.id)).length;
    if (remainingCases && priorSpend.reservedNanos >= fullBudgetNanos) {
      throw new Error("Assessment held: prior provider reservations exhaust the run cap.");
    }
    const maximumNanos = Math.min(fullBudgetNanos - priorSpend.reservedNanos, qualificationBudgetNanos(remaining));
    const perRequestMaximumNanos = remainingCases ? Math.floor(maximumNanos / remainingCases) : 0;
    if (remainingCases && (maximumNanos < 1 || perRequestMaximumNanos < 1)) {
      throw new Error("Assessment held: approved paid headroom is below the per-case cap.");
    }
    const result = await qualifyCapabilityScope(db, due.scope, {
      origin: runner.origin,
      remainingApprovedNanos: remaining,
      maximumAssessmentNanos: fullBudgetNanos,
      maximumNanos,
      priorSpentNanos: priorSpend.reservedNanos,
      priorEstimatedNanos: priorSpend.estimatedNanos,
      runId,
      reserve: maximum => runner.reserve(due.scope, maximum),
      candidate: (item, context) => runner.candidate(due.scope, item, {
        runId: context.runId, providerJobId: context.providerJobId, perRequestMaximumNanos,
      }),
      measureRunSpend: () => runner.spentForRun?.(due.scope, runId) ?? {
        reservedNanos: priorSpend.reservedNanos, estimatedNanos: priorSpend.estimatedNanos,
      },
    }, now);
    return { kind: "assessed", scopeDigest: due.digest, status: result.status,
      passed: result.passed, assessmentId: result.assessmentId };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "provider or evidence is unavailable.";
    const reason = detail.startsWith("Assessment held:") ? detail : `Assessment held: ${detail}`;
    finishCapabilityAssessmentRun(db, runId, "held", reason, now);
    return { kind: "held", scopeDigest: due.digest, reason,
      nextReassessmentAt: holdCapabilityAssessment(db, due.scope, reason, now) };
  }
}

function providerAttemptAlreadyAnswered(db: Database.Database, providerJobId: string): boolean {
  const exists = db.prepare<[], { name: string }>(
    "SELECT name FROM sqlite_schema WHERE type='table' AND name='provider_usage'").get();
  if (!exists) return false;
  return Boolean(db.prepare<[string], { one: number }>(
    "SELECT 1 AS one FROM provider_usage WHERE job_id=? AND status='actual' AND answered=1 LIMIT 1").get(providerJobId));
}

function currentAssessmentAllowance(db: Database.Database, directory: string, scope: CapabilityScope): number {
  const config = loadAgent(directory);
  const policy = approvedModelSpending(config);
  const monetary = policy.monetary;
  if (!config.unattended || typeof config.unattended !== "object" || !monetary?.automatic ||
      monetary.provider !== scope.provider || scope.provider === "openai" && scope.model !== OPENAI_MODEL ||
      scope.provider === "openrouter" && scope.model !== OPENROUTER_MODEL) {
    throw new InferenceStop("auth", "Pinned provider, model or approved unattended spending no longer matches this Agent.");
  }
  if (monetary.provider === "openai") return remainingMonthlyAllowance(db, monetary.budget);
  const all = readUsage(db);
  const today = readUsage(db, new Date().toISOString().slice(0, 10));
  return Math.max(0, Math.min(config.dailyLimitNanos - today.costNanos, config.lifetimeLimitNanos - all.costNanos));
}

export function assertCapabilityAssessmentDispatchAuthority(db: Database.Database, id: string, directory: string, scope: CapabilityScope,
  runId: string, providerJobId: string, perRequestMaximumNanos: number, lease: WorkerLease): void {
  assertWorkerLease(lease, stateFile(directory));
  if (fleetPaused() || new JobStore(db, false).pauseReason()) {
    throw new InferenceStop("auth", "Capability assessment authority was revoked by a fleet or Agent pause.");
  }
  if (!capabilityAssessmentDispatchCurrent(db, scope, runId)) {
    throw new InferenceStop("auth", "The exact signed capability scope or assessment run changed before provider dispatch.");
  }
  const priorCheckpoint = db.prepare<[string, string], { case_id: string }>(
    "SELECT case_id FROM agent_capability_run_cases WHERE run_id=? AND provider_job_id=?").get(runId, providerJobId);
  if (priorCheckpoint) throw new InferenceStop("usage", "This case already has a durable output checkpoint.");
  const config = loadAgent(directory);
  const policy = approvedModelSpending(config);
  if (scope.route === "business-work") {
    const policyVersion = capabilityPolicyVersion(config);
    if (policyVersion !== scope.policyVersion || !commercialEnabled() || !businessWorkMember(scope.businessId, id)) {
      throw new InferenceStop("auth", "The Business, commercial mandate or current provider authority no longer matches this capability scope.");
    }
  }
  const monetary = policy.monetary;
  if (!config.unattended || typeof config.unattended !== "object" || !monetary?.automatic || monetary.provider !== scope.provider ||
      scope.provider === "openai" && (monetary.provider !== "openai" || scope.model !== OPENAI_MODEL ||
        perRequestMaximumNanos > monetary.budget.maxRequestNanos) ||
      scope.provider === "openrouter" && (monetary.provider !== "openrouter" || scope.model !== OPENROUTER_MODEL ||
        perRequestMaximumNanos > config.unattended.maxRequestNanos)) {
    throw new InferenceStop("auth", "The approved provider, model or per-request cap changed before provider dispatch.");
  }
  const remaining = currentAssessmentAllowance(db, directory, scope);
  if (!Number.isSafeInteger(remaining) || remaining < 0) throw new InferenceStop("budget", "Approved provider headroom is unavailable.");
  const runBudget = capabilityAssessmentRunBudget(db, runId, qualificationBudgetNanos(remaining));
  const candidates = capabilityCandidateCases(db, scope);
  const runSpend = candidates.reduce((total, item) => {
    const jobId = capabilityAssessmentProviderJobId(capabilityScopeDigest(scope), runId, item.id);
    const row = db.prepare<[string], { reserved: number; estimated: number }>(`SELECT
      COALESCE(SUM(COALESCE(reserved_cost_nanos,cost_nanos,0)),0) AS reserved,
      COALESCE(SUM(COALESCE(cost_nanos,reserved_cost_nanos,0)),0) AS estimated
      FROM provider_usage WHERE job_id=? AND status<>'rejected'`).get(jobId);
    return { reserved: total.reserved + (row?.reserved ?? 0), estimated: total.estimated + (row?.estimated ?? 0) };
  }, { reserved: 0, estimated: 0 });
  const caseReservation = db.prepare<[string], { reserved: number; estimated: number }>(`SELECT
    COALESCE(SUM(COALESCE(reserved_cost_nanos,cost_nanos,0)),0) AS reserved,
    COALESCE(SUM(COALESCE(cost_nanos,reserved_cost_nanos,0)),0) AS estimated
    FROM provider_usage WHERE job_id=? AND status<>'rejected'`).get(providerJobId);
  if (!Number.isSafeInteger(runBudget) || runBudget < 0 || runSpend.reserved > runBudget || runSpend.estimated > runSpend.reserved ||
      (caseReservation?.reserved ?? 0) > perRequestMaximumNanos || (caseReservation?.estimated ?? 0) > (caseReservation?.reserved ?? 0)) {
    throw new InferenceStop("budget", "Durable capability reservations exceed the current run or per-case ceiling.");
  }
}

function trustedCorpusRunner(db: Database.Database, id: string, directory: string, config: ReturnType<typeof loadAgent>,
  scope: CapabilityScope, runId: string, lease: WorkerLease): CapabilityAssessmentRunner {
  const policy = approvedModelSpending(config);
  const monetary = policy.monetary;
  if (!config.unattended || typeof config.unattended !== "object" || !monetary?.automatic || monetary.provider !== scope.provider ||
      scope.provider === "openai" && scope.model !== OPENAI_MODEL ||
      scope.provider === "openrouter" && scope.model !== OPENROUTER_MODEL) {
    throw new InferenceStop("auth", "Pinned provider, model or approved unattended spending no longer matches this Agent.");
  }
  return {
    origin: "live",
    [liveAssessmentRunnerAuthority]: true,
    remainingApprovedNanos: () => currentAssessmentAllowance(db, directory, scope),
    spentForRun: (_scope, assessmentRunId) => {
      const table = db.prepare<[], { name: string }>(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name='provider_usage'").get();
      if (!table) return { reservedNanos: 0, estimatedNanos: 0 };
      const candidates = capabilityCandidateCases(db, scope);
      return candidates.reduce((total, item) => {
        const providerJobId = capabilityAssessmentProviderJobId(capabilityScopeDigest(scope), assessmentRunId, item.id);
        const prior = db.prepare<[string], { reserved: number }>(
          "SELECT COALESCE(SUM(COALESCE(reserved_cost_nanos,cost_nanos,0)),0) AS reserved FROM provider_usage WHERE job_id=? AND status<>'rejected'")
          .get(providerJobId);
        const estimated = db.prepare<[string], { estimated: number }>(
          "SELECT COALESCE(SUM(COALESCE(cost_nanos,reserved_cost_nanos,0)),0) AS estimated FROM provider_usage WHERE job_id=? AND status<>'rejected'")
          .get(providerJobId);
        return { reservedNanos: total.reservedNanos + (prior?.reserved ?? 0),
          estimatedNanos: total.estimatedNanos + (estimated?.estimated ?? 0) };
      }, { reservedNanos: 0, estimatedNanos: 0 });
    },
    // Provider clients reserve each request against this total ceiling; dividing it across 50 cases prevents aggregate overrun.
    reserve: async (_scope, _maximumNanos) => ({ id: `capability-run:${runId}`, billingKind: "cash",
      reservedNanos: 0, estimatedNanos: 0, tokensReserved: null }),
    candidate: async (candidateScope, item, context) => {
      const recheckDispatch = () => assertCapabilityAssessmentDispatchAuthority(db, id, directory, candidateScope,
        context.runId, context.providerJobId, context.perRequestMaximumNanos, lease);
      recheckDispatch();
      if (providerAttemptAlreadyAnswered(db, context.providerJobId)) {
        throw new Error("A provider answered this case before its local output checkpoint; owner reconciliation is required.");
      }
      const currentConfig = loadAgent(directory);
      const cappedConfig = { ...currentConfig, unattended: {
        maxRequestNanos: Math.min((currentConfig.unattended as { maxRequestNanos: number }).maxRequestNanos,
          context.perRequestMaximumNanos),
      } };
      const cappedPolicy = approvedModelSpending(cappedConfig);
      if (cappedPolicy.monetary?.provider === "openai") {
        cappedPolicy.monetary.budget.maxRequestNanos = Math.min(cappedPolicy.monetary.budget.maxRequestNanos, context.perRequestMaximumNanos);
      }
      const { inference, providerId } = admittedInference({
        id, directory, config: cappedConfig, policy: cappedPolicy,
        mode: { kind: "capability", scopeDigest: capabilityScopeDigest(candidateScope) }, unattended: true,
        openRouterProvider: () => providerOptions(cappedConfig, directory), active: recheckDispatch,
        request: { db, jobId: context.providerJobId, beforeDispatch: recheckDispatch },
      });
      if (providerId !== candidateScope.provider || inference.getDefaultModel() !== candidateScope.model) {
        throw new Error("Provider selected a different model than the pinned capability scope.");
      }
      const response = await inference.chat([{ role: "user", content: item.prompt }],
        { purpose: "capability_assessment", maxTokens: 256, temperature: 0 });
      if (response.model !== candidateScope.model || !response.message.content.trim()) {
        throw new Error("Provider returned an empty answer or a different pinned model.");
      }
      return response.message.content;
    },
  };
}

export type CapabilitySchedulerDependencies = {
  isCommercialEnabled?: () => boolean;
  isFleetPaused?: () => boolean;
  runnerFactory?: (input: { db: Database.Database; id: string; directory: string; config: ReturnType<typeof loadAgent>;
    scope: CapabilityScope; runId: string; lease: WorkerLease }) => CapabilityAssessmentRunner;
};

/** Expiry checks always run; paid reassessment runs only for due scopes with owner-authorized provider headroom. */
export async function runAgentCapabilityScheduler(now = Date.now(), dependencies: CapabilitySchedulerDependencies = {}): Promise<void> {
  if (process.env.ARCHIPELAGO_FIXTURE_URL) return;
  const isCommercialEnabled = dependencies.isCommercialEnabled ?? commercialEnabled;
  const isFleetPaused = dependencies.isFleetPaused ?? fleetPaused;
  for (const id of agentIds()) {
    const directory = agentDirectory(id);
    await withWorkerLock(directory, async lease => {
      const db = new Database(stateFile(directory), { fileMustExist: true, timeout: 0 });
      let scope: CapabilityScope | undefined;
      try {
        const due = dueCapabilityAssessmentScopes(db, now);
        scope = due[0]?.scope;
        if (!scope) return;
        const currentScope = scope;
        if (!isCommercialEnabled()) {
          holdCapabilityAssessment(db, currentScope, "Assessment held while the commercial operation is disabled.", now);
          return;
        }
        if (isFleetPaused()) {
          holdCapabilityAssessment(db, currentScope, "Assessment held while the fleet is paused.", now);
          return;
        }
        if (!capabilityCorpusTrusted(db, currentScope)) {
          holdCapabilityAssessment(db, currentScope, "Assessment held: a trusted signed corpus is not available for this exact scope.", now);
          return;
        }
        const config = loadAgent(directory);
        const policy = approvedModelSpending(config);
        const run = async () => withExecutionSlot(fleetDirectory(), async () => {
          const runId = beginCapabilityAssessmentRun(db, currentScope, now);
          const runner = dependencies.runnerFactory?.({ db, id, directory, config, scope: currentScope, runId, lease }) ??
            trustedCorpusRunner(db, id, directory, config, currentScope, runId, lease);
          const result = await runDueCapabilityAssessment(db, runner, now);
          if (result.kind === "held") console.warn(`Capability assessment held for ${id}: ${result.reason}`);
        });
        const sharedAccount = policy.monetary?.provider === "openai";
        if (sharedAccount) await withProviderAccount(fleetDirectory(), "read", run);
        else await run();
      } catch (error) {
        if (scope) {
          const reason = error instanceof Error ? `Assessment held: ${error.message}` : "Assessment held: provider or configuration is unavailable.";
          holdCapabilityAssessment(db, scope, reason, now);
          console.warn(`Capability assessment held for ${id}: ${reason}`);
        }
      } finally { db.close(); }
    });
  }
}
