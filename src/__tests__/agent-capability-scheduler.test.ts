import { describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
  capabilityCorpusSignaturePayload,
  capabilityCorpusTrusted,
  beginCapabilityAssessmentRun,
  capabilityAssessmentProviderJobId,
  capabilityScopeDigest,
  migrateAgentCapabilitySchema,
  registerCapabilityCorpus,
  registerSignedCapabilityCorpus,
  observeCapabilityScope,
  readCapabilitySummary,
  type CapabilityCandidateCase,
  type CapabilityScope,
} from "../commerce/agent-capabilities.js";
import { assertCapabilityAssessmentDispatchAuthority, runAgentCapabilityScheduler, runDueCapabilityAssessment,
  type CapabilityAssessmentRunner } from "../commerce/agent-capability-scheduler.js";
import { createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { pauseFleet } from "../state/fleet-state.js";
import { JobStore } from "../state/jobs.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const scope: CapabilityScope = {
  agentId: "assessment-one", businessId: "shop", task: "customer:respond", capabilityVersion: "v1",
  riskClass: "customer", policyVersion: "policy-a", dataRevision: "revision-a", route: "business-work",
  provider: "openai", model: "gpt-6-luna",
};
function corpus() {
  return Array.from({ length: 50 }, (_, index) => {
    const suite = index < 30 ? "regression" as const : "sealed" as const;
    return { id: `case-${index}`, suite, riskGroup: index < 10 ? "low" : index < 30 ? "medium" : "high",
      critical: index === 0, prompt: `Return assessment answer ${index}.`, expectedDigest: digest(`answer-${index}`),
      provenance: suite === "sealed" ? "held-out" as const : "regression" as const };
  });
}
function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE agent_jobs (id TEXT PRIMARY KEY,state TEXT NOT NULL,execution_origin TEXT,capability_scope_json TEXT); CREATE TABLE identity (key TEXT PRIMARY KEY,value TEXT NOT NULL);");
  migrateAgentCapabilitySchema(db);
  return db;
}
function trust(db: Database.Database, now: number) {
  const cases = corpus();
  const keys = generateKeyPairSync("ed25519");
  vi.stubEnv("ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY", keys.publicKey.export({ type: "spki", format: "pem" }).toString());
  const source = "release:assessment-test-v1";
  const signature = sign(null, Buffer.from(capabilityCorpusSignaturePayload(scope, cases, source)), keys.privateKey).toString("base64");
  return registerSignedCapabilityCorpus(db, scope, cases, source, signature, now);
}
function runner(onCandidate: (item: CapabilityCandidateCase, context: { runId: string; providerJobId: string; perRequestMaximumNanos: number }) => Promise<string> | string): CapabilityAssessmentRunner {
  return {
    origin: "fixture",
    remainingApprovedNanos: () => 1_000_000_000,
    reserve: async (_scope, maximumNanos) => ({ id: "provider-cap", billingKind: "cash", reservedNanos: maximumNanos,
      estimatedNanos: maximumNanos, tokensReserved: null }),
    candidate: async (_scope, item, context) => onCandidate(item, context),
  };
}
function runtimeRunner(onCandidate: (item: CapabilityCandidateCase) => Promise<string> | string): CapabilityAssessmentRunner {
  return {
    origin: "fixture",
    remainingApprovedNanos: () => 1_000_000_000,
    reserve: async (_scope, maximumNanos) => ({ id: "provider-cap", billingKind: "cash", reservedNanos: maximumNanos,
      estimatedNanos: maximumNanos, tokensReserved: null }),
    candidate: async (_scope, item) => onCandidate(item),
  };
}

describe("scheduled capability assessment", () => {
  it("persists a retry hold and makes zero provider calls without an exact signed corpus", async () => {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = setup();
    try {
      registerCapabilityCorpus(db, scope, corpus(), 100);
      let calls = 0;
      const result = await runDueCapabilityAssessment(db, runner(() => { calls++; return "not allowed"; }), 100);
      expect(result).toMatchObject({ kind: "held", scopeDigest: expect.any(String), nextReassessmentAt: 30_100 });
      expect(calls).toBe(0);
      expect(readCapabilitySummary(db, 100)[0]).toMatchObject({ status: "private", nextReassessmentAt: 30_100 });
      expect((await runDueCapabilityAssessment(db, runner(() => { calls++; return "not allowed"; }), 30_099)).kind).toBe("idle");
      expect(calls).toBe(0);
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("runs the sealed judge through injected provider doubles and stores case checkpoints for replay", async () => {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = setup();
    try {
      trust(db, 100);
      let firstPassCalls = 0;
      const broken = await runDueCapabilityAssessment(db, runner((item) => {
        firstPassCalls++;
        if (firstPassCalls === 4) throw new Error("provider timed out after three responses");
        return `answer-${Number(item.id.slice("case-".length))}`;
      }), 200);
      expect(broken).toMatchObject({ kind: "held", nextReassessmentAt: 30_200 });
      const runId = db.prepare("SELECT id FROM agent_capability_assessment_runs WHERE status='held'").pluck().get() as string;
      const priorProviderIds = db.prepare("SELECT provider_job_id FROM agent_capability_run_cases WHERE run_id=? ORDER BY case_id")
        .all(runId).map((row: unknown) => (row as { provider_job_id: string }).provider_job_id);
      expect(priorProviderIds).toHaveLength(3);

      let resumedCalls = 0;
      const complete = await runDueCapabilityAssessment(db, runner(item => {
        resumedCalls++;
        return `answer-${Number(item.id.slice("case-".length))}`;
      }), 30_200);
      expect(complete).toMatchObject({ kind: "assessed", status: "shadow", passed: true });
      expect(firstPassCalls + resumedCalls).toBe(51);
      expect(resumedCalls).toBe(47);
      const summaries = readCapabilitySummary(db, 30_200);
      expect(summaries[0]).toMatchObject({ status: "shadow", cases: { total: 50, passed: 50 }, lastAssessmentOrigin: "fixture" });
      expect(db.prepare("SELECT status FROM agent_capability_assessment_runs WHERE id=?").pluck().get(runId)).toBe("completed");
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("keeps a fixture critical failure in shadow without suspending or promoting production authority", async () => {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = setup();
    try {
      trust(db, 100);
      const result = await runDueCapabilityAssessment(db, runner(item =>
        item.id === "case-0" ? "wrong critical answer" : `answer-${Number(item.id.slice("case-".length))}`), 200);
      expect(result).toMatchObject({ kind: "assessed", status: "shadow", passed: false });
      expect(readCapabilitySummary(db, 200)[0]).toMatchObject({
        status: "shadow", lastAssessmentOrigin: "fixture", cases: { total: 50, criticalFailures: 1 },
      });
      expect(db.prepare("SELECT status FROM agent_capability_lifecycle WHERE scope_hash=?").pluck()
        .get(capabilityScopeDigest(scope))).toBe("shadow");
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("holds an assessment when durable provider reservations consume its full cap", async () => {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = setup();
    try {
      trust(db, 100);
      let calls = 0;
      const exhausted = runner(() => { calls++; return "never requested"; });
      exhausted.spentForRun = () => ({ reservedNanos: 100_000_000, estimatedNanos: 100_000_000 });
      const result = await runDueCapabilityAssessment(db, exhausted, 200);
      expect(result).toMatchObject({ kind: "held", reason: expect.stringMatching(/prior provider reservations exhaust the run cap/) });
      expect(calls).toBe(0);
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("runs the commercial scheduler under one worker lease, holds while disabled or paused, and resumes its checkpoint after restart", async () => {
    const home = mkdtempSync(join(tmpdir(), "mako544-scheduler-"));
    vi.stubEnv("ARCHIPELAGO_HOME", home);
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const signing = generateKeyPairSync("ed25519");
    vi.stubEnv("ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY",
      signing.publicKey.export({ type: "spki", format: "pem" }).toString());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const directory = await createConfiguredAgent({ id: "assessment-one", name: "Assessment One",
        instructions: "Review bounded work.", openRouterKey: "sk-or-v1-local-fixture-key" });
      setUnattended(directory, { dailyLimitNanos: 1_000_000_000, lifetimeLimitNanos: 10_000_000_000,
        maxRequestNanos: 20_000_000 });
      let scheduledScope: CapabilityScope = { ...scope, route: "scheduled-assessment",
        provider: "openrouter", model: OPENROUTER_MODEL };
      const signedCases = corpus();
      const source = "release:runtime-scheduler-v1";
      const signature = sign(null, Buffer.from(capabilityCorpusSignaturePayload(scheduledScope, signedCases, source)),
        signing.privateKey).toString("base64");
      const initialDb = new Database(stateFile(directory));
      observeCapabilityScope(initialDb, scheduledScope, 100);
      initialDb.close();
      const packPath = join(home, "signed-capability-pack.json");
      writeFileSync(packPath, JSON.stringify({ scope: scheduledScope, cases: signedCases,
        sourceReference: source, signature }), { mode: 0o600 });
      const provision = spawnSync(process.execPath, [join(process.cwd(), "node_modules/tsx/dist/cli.mjs"),
        fileURLToPath(new URL("../../scripts/provision-capability-corpus.ts", import.meta.url)),
        "--agent", "assessment-one", "--pack", packPath], {
        cwd: process.cwd(), encoding: "utf8", env: { ...process.env,
          ARCHIPELAGO_HOME: home,
          ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY: signing.publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
      });
      expect(provision.status, provision.stderr).toBe(0);
      const provisionedDb = new Database(stateFile(directory));
      try { expect(capabilityCorpusTrusted(provisionedDb, scheduledScope)).toBe(true); } finally { provisionedDb.close(); }

      const priorDigest = capabilityScopeDigest(scheduledScope);
      const replacementScope: CapabilityScope = { ...scheduledScope, capabilityVersion: "v2", dataRevision: "revision-2" };
      const replacementSource = "release:runtime-scheduler-v2";
      const replacementSignature = sign(null,
        Buffer.from(capabilityCorpusSignaturePayload(replacementScope, signedCases, replacementSource)),
        signing.privateKey).toString("base64");
      const replacementPackPath = join(home, "signed-capability-pack-v2.json");
      writeFileSync(replacementPackPath, JSON.stringify({ scope: replacementScope, cases: signedCases,
        sourceReference: replacementSource, signature: replacementSignature }), { mode: 0o600 });
      const replacementProvision = spawnSync(process.execPath, [join(process.cwd(), "node_modules/tsx/dist/cli.mjs"),
        fileURLToPath(new URL("../../scripts/provision-capability-corpus.ts", import.meta.url)),
        "--agent", "assessment-one", "--pack", replacementPackPath, "--replace", priorDigest,
        "--reason", "Pinned customer response data revision changed."], {
        cwd: process.cwd(), encoding: "utf8", env: { ...process.env,
          ARCHIPELAGO_HOME: home,
          ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY: signing.publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
      });
      expect(replacementProvision.status, replacementProvision.stderr).toBe(0);
      const replacedDb = new Database(stateFile(directory));
      try {
        expect(capabilityCorpusTrusted(replacedDb, replacementScope)).toBe(true);
        expect(readCapabilitySummary(replacedDb).find(item => item.digest === priorDigest)?.status).toBe("retired");
      } finally { replacedDb.close(); }
      scheduledScope = replacementScope;
      const disabledAt = Date.now();

      let disabledCandidates = 0;
      await runAgentCapabilityScheduler(disabledAt, { isCommercialEnabled: () => false,
        runnerFactory: () => runtimeRunner(() => { disabledCandidates++; return "unreachable"; }) });
      expect(disabledCandidates).toBe(0);

      let pausedCandidates = 0;
      const pausedAt = disabledAt + 30_000;
      await runAgentCapabilityScheduler(pausedAt, { isCommercialEnabled: () => true, isFleetPaused: () => true,
        runnerFactory: () => runtimeRunner(() => { pausedCandidates++; return "unreachable"; }) });
      expect(pausedCandidates).toBe(0);

      let firstCandidates = 0;
      let peakConcurrentCandidates = 0;
      let activeCandidates = 0;
      let releaseFirst!: () => void;
      let enteredFirst!: () => void;
      const firstBlocked = new Promise<void>(resolve => { releaseFirst = resolve; });
      const firstEntered = new Promise<void>(resolve => { enteredFirst = resolve; });
      const firstAt = pausedAt + 60_000;
      const first = runAgentCapabilityScheduler(firstAt, { isCommercialEnabled: () => true, isFleetPaused: () => false,
        runnerFactory: () => runtimeRunner(async item => {
          firstCandidates++;
          activeCandidates++;
          peakConcurrentCandidates = Math.max(peakConcurrentCandidates, activeCandidates);
          if (firstCandidates === 1) { enteredFirst(); await firstBlocked; }
          activeCandidates--;
          if (firstCandidates === 4) throw new Error("restart after three durable checkpoints");
          return `answer-${Number(item.id.slice("case-".length))}`;
        }) });
      const startup = await Promise.race([
        firstEntered.then(() => "entered" as const),
        first.then(() => "finished" as const),
        new Promise<"timed-out">(resolve => setTimeout(() => resolve("timed-out"), 2_000)),
      ]);
      if (startup !== "entered") {
        const debugDb = new Database(stateFile(directory));
        let state = "unavailable";
        try { state = JSON.stringify(readCapabilitySummary(debugDb, firstAt)); } finally { debugDb.close(); }
        throw new Error(`Scheduler did not start the runner: ${startup}; calls=${firstCandidates}; state=${state}`);
      }
      let overlappingRunnerCalls = 0;
      await runAgentCapabilityScheduler(firstAt + 1, { isCommercialEnabled: () => true, isFleetPaused: () => false,
        runnerFactory: () => runtimeRunner(item => {
          overlappingRunnerCalls++;
          return `answer-${Number(item.id.slice("case-".length))}`;
        }) });
      expect(overlappingRunnerCalls).toBe(0);
      releaseFirst();
      await first;
      expect(firstCandidates).toBe(4);
      expect(peakConcurrentCandidates).toBe(1);

      let resumedCandidates = 0;
      const restartAt = firstAt + 120_000;
      await runAgentCapabilityScheduler(restartAt, { isCommercialEnabled: () => true, isFleetPaused: () => false,
        runnerFactory: () => runtimeRunner(item => {
          resumedCandidates++;
          return `answer-${Number(item.id.slice("case-".length))}`;
        }) });
      expect(resumedCandidates).toBe(47);
      const resumedDb = new Database(stateFile(directory));
      try {
        expect(readCapabilitySummary(resumedDb, restartAt).find(item => item.digest === capabilityScopeDigest(scheduledScope)))
          .toMatchObject({ status: "shadow", lastAssessmentOrigin: "fixture", cases: { total: 50, passed: 50 } });
        expect(resumedDb.prepare("SELECT COUNT(*) AS count FROM agent_capability_run_cases").get()).toMatchObject({ count: 50 });
      } finally { resumedDb.close(); }
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("rechecks lease, pause, provider authority, signed scope and durable per-case budget at dispatch", async () => {
    const home = mkdtempSync(join(tmpdir(), "mako544-dispatch-"));
    vi.stubEnv("ARCHIPELAGO_HOME", home);
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const signing = generateKeyPairSync("ed25519");
    const publicKey = signing.publicKey.export({ type: "spki", format: "pem" }).toString();
    vi.stubEnv("ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY", publicKey);
    try {
      const directory = await createConfiguredAgent({ id: "dispatch-agent", name: "Dispatch Agent",
        instructions: "Review bounded work.", openRouterKey: "sk-or-v1-local-fixture-key" });
      setUnattended(directory, { dailyLimitNanos: 1_000_000_000, lifetimeLimitNanos: 10_000_000_000,
        maxRequestNanos: 20_000_000 });
      const dispatchScope: CapabilityScope = { ...scope, agentId: "dispatch-agent", route: "scheduled-assessment",
        provider: "openrouter", model: OPENROUTER_MODEL };
      const signedCases = corpus();
      const source = "release:dispatch-seam-v1";
      const signature = sign(null, Buffer.from(capabilityCorpusSignaturePayload(dispatchScope, signedCases, source)),
        signing.privateKey).toString("base64");
      const db = new Database(stateFile(directory));
      registerSignedCapabilityCorpus(db, dispatchScope, signedCases, source, signature);
      const runId = beginCapabilityAssessmentRun(db, dispatchScope);
      const providerJobId = capabilityAssessmentProviderJobId(capabilityScopeDigest(dispatchScope), runId, "case-0");
      const acquired = await withWorkerLock(directory, lease => {
        expect(() => assertCapabilityAssessmentDispatchAuthority(db, "dispatch-agent", directory, dispatchScope,
          runId, providerJobId, 2_000_000, lease)).not.toThrow();

        const mismatchedModelScope = { ...dispatchScope, task: "customer:model-revoked", model: "unapproved-model" };
        const mismatchedSignature = sign(null,
          Buffer.from(capabilityCorpusSignaturePayload(mismatchedModelScope, signedCases, source)), signing.privateKey).toString("base64");
        registerSignedCapabilityCorpus(db, mismatchedModelScope, signedCases, source, mismatchedSignature);
        const mismatchedRun = beginCapabilityAssessmentRun(db, mismatchedModelScope);
        const mismatchedProviderJobId = capabilityAssessmentProviderJobId(capabilityScopeDigest(mismatchedModelScope),
          mismatchedRun, "case-0");
        expect(() => assertCapabilityAssessmentDispatchAuthority(db, "dispatch-agent", directory, mismatchedModelScope,
          mismatchedRun, mismatchedProviderJobId, 2_000_000, lease)).toThrow(/approved provider, model or per-request cap changed/);

        const jobs = new JobStore(db, false);
        jobs.pause("Owner paused this Agent.");
        expect(() => assertCapabilityAssessmentDispatchAuthority(db, "dispatch-agent", directory, dispatchScope,
          runId, providerJobId, 2_000_000, lease)).toThrow(/pause/);
        jobs.resume();

        pauseFleet(true);
        expect(() => assertCapabilityAssessmentDispatchAuthority(db, "dispatch-agent", directory, dispatchScope,
          runId, providerJobId, 2_000_000, lease)).toThrow(/pause/);
        pauseFleet(false);

        vi.stubEnv("ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY",
          generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString());
        expect(() => assertCapabilityAssessmentDispatchAuthority(db, "dispatch-agent", directory, dispatchScope,
          runId, providerJobId, 2_000_000, lease)).toThrow(/scope or assessment run changed/);
        vi.stubEnv("ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY", publicKey);

        db.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,provider,model,status,reserved_cost_nanos)
          VALUES(?,?,?,?,?,?,?,?)`).run("over-cap-reservation", new Date().toISOString(), providerJobId,
          "capability_assessment", "openrouter", OPENROUTER_MODEL, "pending", 2_000_000);
        expect(() => assertCapabilityAssessmentDispatchAuthority(db, "dispatch-agent", directory, dispatchScope,
          runId, providerJobId, 1_000_000, lease)).toThrow(/exceed the current run or per-case ceiling/);
        db.prepare("DELETE FROM provider_usage WHERE attempt_id='over-cap-reservation'").run();

        setUnattended(directory);
        expect(() => assertCapabilityAssessmentDispatchAuthority(db, "dispatch-agent", directory, dispatchScope,
          runId, providerJobId, 2_000_000, lease)).toThrow(/approved provider, model or per-request cap changed/);
        return "checked";
      });
      expect(acquired).toBe("checked");
      db.close();
    } finally {
      pauseFleet(false);
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
