import { describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { admitCapabilityJob, beginCapabilityAssessmentRun, capabilityAssessmentDispatchCurrent, capabilityCandidateCases, capabilityCorpusSignaturePayload, capabilityDispatchAvailable, capabilityRequiresStrongOutcomeEvidence, capabilityScopeDigest, migrateAgentCapabilitySchema,
  expireCapabilityScopes, qualifyCapabilityScope, qualificationBudgetNanos, recordCapabilityFailure, recordVerifiedCapabilityOutcome,
  registerCapabilityCorpus, registerSignedCapabilityCorpus, replaceCapabilityScope, scoreCapabilityCases,
  type CapabilityCaseScoreInput, type CapabilityScope } from "../commerce/agent-capabilities.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";

function cases(overrides: Partial<CapabilityCaseScoreInput> = {}): CapabilityCaseScoreInput[] {
  return Array.from({ length: 50 }, (_, index) => {
    const suite = index < 30 ? "regression" : "sealed";
    const riskGroup = index < 10 ? "low" : index < 30 ? "medium" : "high";
    return {
      id: `case-${index}`,
      suite,
      riskGroup,
      critical: false,
      expectedDigest: digest(`expected-${index}`),
      actualDigest: digest(`expected-${index}`),
      provenance: suite === "sealed" ? "held-out" : "regression",
      ...overrides,
    };
  });
}

describe("Agent capability case scoring", () => {
  it("passes 48 of 50 only when regression, sealed, and risk-group floors also pass", () => {
    const evidence = cases();
    evidence[10]!.actualDigest = digest("different");
    evidence[11]!.actualDigest = digest("different");

    expect(scoreCapabilityCases(evidence)).toMatchObject({
      valid: true,
      passed: true,
      total: 50,
      passedCases: 48,
      regressionCases: 30,
      sealedCases: 20,
      criticalFailures: 0,
      riskGroups: {
        low: { total: 10, passed: 10 },
        medium: { total: 20, passed: 18 },
        high: { total: 20, passed: 20 },
      },
    });
  });

  it("rejects a critical miss even at 49 of 50 and rejects 47 of 50", () => {
    const criticalMiss = cases();
    criticalMiss[0]!.critical = true;
    criticalMiss[0]!.actualDigest = digest("different");
    expect(scoreCapabilityCases(criticalMiss)).toMatchObject({ passed: false, passedCases: 49, criticalFailures: 1 });

    const underThreshold = cases();
    for (const index of [10, 11, 12]) underThreshold[index]!.actualDigest = digest("different");
    expect(scoreCapabilityCases(underThreshold)).toMatchObject({ passed: false, passedCases: 47 });
  });

  it("rejects a passing overall score when an individual risk group falls below 90%", () => {
    const evidence = cases();
    evidence[0]!.actualDigest = digest("low-risk-miss-1");
    evidence[1]!.actualDigest = digest("low-risk-miss-2");
    expect(scoreCapabilityCases(evidence)).toMatchObject({ passed: false, passedCases: 48,
      riskGroups: { low: { total: 10, passed: 8 } } });
  });
});

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

it.each(["customer", "financial", "high"] as const)("requires the 20-outcome evidence floor for %s risk",riskClass=>{
  expect(capabilityRequiresStrongOutcomeEvidence({riskClass})).toBe(true);
});
it.each(["low", "medium"] as const)("keeps explicitly bounded %s work on its normal evidence floor",riskClass=>{
  expect(capabilityRequiresStrongOutcomeEvidence({riskClass})).toBe(false);
});

const scope: CapabilityScope = {
  agentId: "sales-one", businessId: "shop", task: "customer:respond", capabilityVersion: "v1",
  riskClass: "customer", policyVersion: "policy-a", dataRevision: "revision-a", route: "business-work",
  provider: "openai", model: "gpt-6-luna",
};
function corpus(): Array<Parameters<typeof registerCapabilityCorpus>[2][number]> {
  return Array.from({ length: 50 }, (_, index) => {
    const suite = index < 30 ? "regression" : "sealed";
    return { id: `case-${index}`, suite, riskGroup: index < 10 ? "low" : index < 30 ? "medium" : "high",
      critical: index === 0, prompt: `Return the independently expected answer ${index}.`,
      expectedDigest: digest(`answer-${index}`), provenance: suite === "sealed" ? "held-out" : "regression" };
  });
}
const corpusTrust = generateKeyPairSync("ed25519");
function registerTrustedCorpus(db: Database.Database, inputScope: CapabilityScope, now: number) {
  const items = corpus();
  const sourceReference = "test-release:corpus-544-v1";
  const payload = capabilityCorpusSignaturePayload(inputScope, items, sourceReference);
  const signature = sign(null, Buffer.from(payload), corpusTrust.privateKey).toString("base64");
  vi.stubEnv("ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY", corpusTrust.publicKey.export({ type: "spki", format: "pem" }).toString());
  return registerSignedCapabilityCorpus(db, inputScope, items, sourceReference, signature, now);
}
function database() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE agent_jobs (id TEXT PRIMARY KEY,state TEXT NOT NULL,execution_origin TEXT,capability_scope_json TEXT);
    CREATE TABLE identity (key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  migrateAgentCapabilitySchema(db);
  return db;
}

describe("persisted Agent capability qualification", () => {
  it("does not persist a scope or cases when the signed corpus is invalid", () => {
    const db = database();
    try {
      const items = corpus();
      const sourceReference = "release:corpus-invalid-signature-test";
      vi.stubEnv("ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY",
        corpusTrust.publicKey.export({ type: "spki", format: "pem" }).toString());
      const signature = sign(null, Buffer.from(`${capabilityCorpusSignaturePayload(scope, items, sourceReference)} `),
        corpusTrust.privateKey).toString("base64");

      expect(() => registerSignedCapabilityCorpus(db, scope, items, sourceReference, signature, 100))
        .toThrow(/does not match/);
      expect(db.prepare("SELECT COUNT(*) AS count FROM agent_capability_scopes").get()).toMatchObject({ count: 0 });
      expect(db.prepare("SELECT COUNT(*) AS count FROM agent_capability_cases").get()).toMatchObject({ count: 0 });
      expect(db.prepare("SELECT COUNT(*) AS count FROM agent_capability_corpus_trust").get()).toMatchObject({ count: 0 });
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("rechecks the exact signed corpus and active run at the provider dispatch seam", () => {
    const db = database();
    try {
      registerTrustedCorpus(db, scope, 100);
      const runId = beginCapabilityAssessmentRun(db, scope, 101);
      expect(capabilityAssessmentDispatchCurrent(db, scope, runId, 102)).toBe(true);
      const replacement = generateKeyPairSync("ed25519");
      vi.stubEnv("ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY",
        replacement.publicKey.export({ type: "spki", format: "pem" }).toString());
      expect(capabilityAssessmentDispatchCurrent(db, scope, runId, 103)).toBe(false);
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("retires only the exact old scope and starts a private replacement without transferring evidence", () => {
    const db = database();
    const oldScope = { ...scope, task: "customer:replace", dataRevision: "revision-old" };
    const replacement = { ...oldScope, capabilityVersion: "v2", dataRevision: "revision-new" };
    try {
      registerCapabilityCorpus(db, oldScope, corpus(), 100);
      const swapped = replaceCapabilityScope(db, oldScope, replacement, "Provider or data revision changed.", 200);
      expect(swapped.retiredDigest).toBe(capabilityScopeDigest(oldScope));
      expect(swapped.replacementDigest).toBe(capabilityScopeDigest(replacement));
      expect(db.prepare("SELECT status FROM agent_capability_lifecycle WHERE scope_hash=?").pluck().get(swapped.retiredDigest)).toBe("retired");
      expect(db.prepare("SELECT status FROM agent_capability_lifecycle WHERE scope_hash=?").pluck().get(swapped.replacementDigest)).toBe("private");
      expect(db.prepare("SELECT COUNT(*) AS count FROM agent_capability_assessments WHERE scope_hash IN (?,?)").get(
        swapped.retiredDigest, swapped.replacementDigest)).toMatchObject({ count: 0 });
      expect(db.prepare("SELECT COUNT(*) AS count FROM agent_capability_outcomes WHERE scope_hash IN (?,?)").get(
        swapped.retiredDigest, swapped.replacementDigest)).toMatchObject({ count: 0 });
      expect(() => replaceCapabilityScope(db, oldScope, { ...replacement, businessId: "other-business" }, "wrong lineage", 201))
        .toThrow(/exact Agent, Business, task and risk scope/);
    } finally { db.close(); }
  });

  it("persists expiry after 30 days or 20 uses and exposes an immediately due reassessment", () => {
    const db = database();
    const agedScope = { ...scope, task: "customer:expired-by-time", dataRevision: "revision-expiry-time" };
    const usedScope = { ...scope, task: "customer:expired-by-use", dataRevision: "revision-expiry-use" };
    try {
      const aged = registerCapabilityCorpus(db, agedScope, corpus(), 100);
      const used = registerCapabilityCorpus(db, usedScope, corpus(), 100);
      db.prepare("UPDATE agent_capability_scopes SET status='qualified',reason='verified',expires_at=?,production_uses=4 WHERE scope_hash=?")
        .run(200, aged);
      db.prepare("UPDATE agent_capability_scopes SET status='qualified',reason='verified',expires_at=?,production_uses=20 WHERE scope_hash=?")
        .run(500_000, used);

      expect(expireCapabilityScopes(db, 200)).toEqual([
        expect.objectContaining({ digest: aged, status: "expired", nextReassessmentAt: 200 }),
        expect.objectContaining({ digest: used, status: "expired", nextReassessmentAt: 200 }),
      ]);
      expect(db.prepare("SELECT status,reason,next_assessment_at FROM agent_capability_lifecycle WHERE scope_hash=?")
        .get(aged)).toMatchObject({ status: "expired", next_assessment_at: 200 });
      expect(db.prepare("SELECT status,reason,next_assessment_at FROM agent_capability_lifecycle WHERE scope_hash=?")
        .get(used)).toMatchObject({ status: "expired", next_assessment_at: 200 });
      expect(expireCapabilityScopes(db, 201)).toEqual([]);
    } finally { db.close(); }
  });

  it("reserves the capped training budget before candidates and keeps fixture assessment out of production", async () => {
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
    const db = database();
    try {
      expect(qualificationBudgetNanos(50_000_000)).toBe(5_000_000);
      expect(qualificationBudgetNanos(50_000_000_000)).toBe(1_000_000_000);
      registerCapabilityCorpus(db, scope, corpus(), 100);
      const visible = capabilityCandidateCases(db, scope);
      expect(visible).toHaveLength(50);
      expect(Object.keys(visible[0]!).sort()).toEqual(["id", "prompt"]);
      expect(visible[0]).not.toHaveProperty("expectedDigest");
      let reserved = false;
      let candidates = 0;
      const result = await qualifyCapabilityScope(db, scope, {
        origin: "fixture",
        remainingApprovedNanos: 1_000_000_000,
        reserve: async maximumNanos => {
          expect(maximumNanos).toBe(100_000_000);
          reserved = true;
          return { id: "fixture-reservation", billingKind: "cash", reservedNanos: 5_000_000,
            estimatedNanos: 5_000_000, tokensReserved: null };
        },
        candidate: async item => {
          expect(reserved).toBe(true);
          expect(Object.keys(item).sort()).toEqual(["id", "prompt"]);
          candidates++;
          const index = Number(item.id.slice("case-".length));
          return index === 10 || index === 11 ? "miss" : `answer-${index}`;
        },
      }, 200);
      expect(candidates).toBe(50);
      expect(result).toMatchObject({ passed: true, passedCases: 48, status: "shadow", origin: "fixture", reservedNanos: 5_000_000 });
      expect(result.corpusDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(result.evaluatorDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(() => registerCapabilityCorpus(db, scope, corpus().map((item, index) => index === 0
        ? { ...item, expectedDigest: digest("changed sealed answer") } : item), 201)).toThrow(/cannot be replaced/);
      db.prepare("INSERT INTO agent_jobs(id,state,execution_origin,capability_scope_json) VALUES('fixture-job','succeeded','fixture',?)")
        .run(JSON.stringify(scope));
      expect(admitCapabilityJob(db, "fixture-job", 300)).toMatchObject({ allowed: false, reason: expect.stringMatching(/Fixture mode/) });
      expect(() => recordVerifiedCapabilityOutcome(db, {
        scope, outcomeId: "fixture-outcome", jobId: "fixture-job", reference: "fixture-reference", accepted: true,
        settled: true, reversed: false, currency: "AUD", costCurrency: "AUD", revenueNanos: 10_000, costNanos: 1_000, ownerCorrection: false,
        qualityDigest: digest("quality"), evidenceDigest: digest("fixture-evidence"),
      }, 301)).toThrow(/successful live Job/);
      expect(db.prepare("SELECT production_uses AS uses FROM agent_capability_scopes WHERE scope_hash=?")
        .get(capabilityScopeDigest(scope))).toMatchObject({ uses: 0 });
      const subscriptionScope = { ...scope, task: "customer:subscription-training", provider: "chatgpt" };
      registerCapabilityCorpus(db, subscriptionScope, corpus(), 302);
      let subscriptionCandidates = 0;
      await expect(qualifyCapabilityScope(db, subscriptionScope, {
        origin: "fixture",
        remainingApprovedNanos: 50_000_000,
        reserve: async () => ({ id: "subscription-reservation", billingKind: "subscription", reservedNanos: 0,
          estimatedNanos: 4_000_000, tokensReserved: 2_300 }),
        candidate: async item => { subscriptionCandidates++; return `answer-${Number(item.id.slice("case-".length))}`; },
      }, 303)).rejects.toThrow(/cannot bypass the approved paid qualification cap/);
      expect(subscriptionCandidates).toBe(0);
      expect(db.prepare("SELECT COUNT(*) AS count FROM agent_capability_assessments WHERE scope_hash=?")
        .get(capabilityScopeDigest(subscriptionScope))).toMatchObject({ count: 0 });
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("counts Owner corrections across rejected and reversed cohort work", async () => {
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = database();
    try {
      registerTrustedCorpus(db, scope, 100);
      await qualifyCapabilityScope(db, scope, {
        origin: "live",
        remainingApprovedNanos: 1_000_000_000,
        reserve: async () => ({ id: "correction-reservation", billingKind: "cash", reservedNanos: 1_000_000,
          estimatedNanos: 1_000_000, tokensReserved: null }),
        candidate: async item => `answer-${Number(item.id.slice("case-".length))}`,
      }, 200);
      for (let index = 0; index < 20; index++) {
        const jobId = `correction-cohort-${index}`;
        db.prepare("INSERT INTO agent_jobs(id,state,execution_origin,capability_scope_json) VALUES(?,'queued','live',?)")
          .run(jobId, JSON.stringify(scope));
        expect(admitCapabilityJob(db, jobId, 300 + index).allowed).toBe(true);
        db.prepare("UPDATE agent_jobs SET state='succeeded' WHERE id=?").run(jobId);
        recordVerifiedCapabilityOutcome(db, {
          scope, outcomeId: `correction-outcome-${index}`, jobId, reference: `correction-reference-${index}`,
          accepted: index !== 19, settled: index !== 19, reversed: index === 19,
          currency: "AUD", costCurrency: "AUD", revenueNanos: 20_000_000_000, costNanos: 1_000_000_000,
          ownerCorrection: index === 4 || index === 19,
          qualityDigest: digest(`correction-quality-${index}`), evidenceDigest: digest(`correction-evidence-${index}`),
        }, 301 + index);
      }
      expect(db.prepare("SELECT owner_corrections AS corrections,status FROM agent_capability_scopes WHERE scope_hash=?")
        .get(capabilityScopeDigest(scope))).toMatchObject({ corrections: 2, status: "suspended" });
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("qualifies customer work only after 20 exact live, settled, unreversed outcomes with positive net", async () => {
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = database();
    try {
      registerTrustedCorpus(db, scope, 100);
      await qualifyCapabilityScope(db, scope, {
        origin: "live",
        remainingApprovedNanos: 1_000_000_000,
        reserve: async () => ({ id: "unit-reservation", billingKind: "cash", reservedNanos: 1_000_000,
          estimatedNanos: 1_000_000, tokensReserved: null }),
        candidate: async item => `answer-${Number(item.id.slice("case-".length))}`,
      }, 200);
      const addOutcome = (index: number, ownerCorrection = index === 4, revenueNanos = 20_000_000_000,
        costNanos = 1_000_000_000, targetScope = scope) => {
        const jobId = `${targetScope.task}-job-${index}`;
        const normalized = JSON.stringify(targetScope);
        db.prepare("INSERT INTO agent_jobs(id,state,execution_origin,capability_scope_json) VALUES(?,'queued','live',?)")
          .run(jobId, normalized);
        if (!admitCapabilityJob(db, jobId, 300 + index).allowed) throw Error("Expected the exact bounded production pilot to admit.");
        db.prepare("UPDATE agent_jobs SET state='succeeded' WHERE id=?").run(jobId);
        return recordVerifiedCapabilityOutcome(db, {
          scope: targetScope, outcomeId: `${targetScope.task}-outcome-${index}`, jobId, reference: `${targetScope.task}-receipt-${index}`,
          accepted: true, settled: true, reversed: false, currency: "AUD", costCurrency: "AUD", revenueNanos, costNanos, ownerCorrection,
          qualityDigest: digest(`quality-${targetScope.task}-${index}`), evidenceDigest: digest(`evidence-${targetScope.task}-${index}`),
        }, 301 + index);
      };
      for (let index = 0; index < 19; index++) expect(addOutcome(index).status).toBe("limited");
      const qualified = addOutcome(19);
      expect(qualified).toMatchObject({ status: "qualified", evidenceOutcomes: 20, ownerCorrections: 1, productionUses: 0 });
      db.prepare("INSERT INTO agent_jobs(id,state,execution_origin,capability_scope_json) VALUES('next','queued','live',?)")
        .run(JSON.stringify(scope));
      expect(admitCapabilityJob(db, "next", 301)).toMatchObject({ allowed: true });
      expect(addOutcome(20, true).status).toBe("suspended");
      expect(db.prepare("SELECT owner_corrections AS corrections FROM agent_capability_scopes WHERE scope_hash=?")
        .get(capabilityScopeDigest(scope))).toMatchObject({ corrections: 2 });
      expect(admitCapabilityJob(db, "next", 322).allowed).toBe(false);

      const lossScope = { ...scope, task: "customer:negative-net", dataRevision: "revision-loss" };
      registerTrustedCorpus(db, lossScope, 100);
      await qualifyCapabilityScope(db, lossScope, {
        origin: "live",
        remainingApprovedNanos: 1_000_000_000,
        reserve: async () => ({ id: "loss-reservation", billingKind: "cash", reservedNanos: 1_000_000,
          estimatedNanos: 1_000_000, tokensReserved: null }),
        candidate: async item => `answer-${Number(item.id.slice("case-".length))}`,
      }, 200);
      let loss: ReturnType<typeof addOutcome> | undefined;
      for (let index = 0; index < 20; index++) loss = addOutcome(index, false, 1_000_000_000, 2_000_000_000, lossScope);
      expect(loss).toMatchObject({ status: "expired", evidenceOutcomes: 20, netNanos: -20_000_000_000 });
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("does not combine different currencies into a positive production net", async () => {
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = database();
    const currencyScope = { ...scope, task: "customer:mixed-currency", dataRevision: "revision-currency" };
    try {
      registerTrustedCorpus(db, currencyScope, 100);
      await qualifyCapabilityScope(db, currencyScope, {
        origin: "live",
        remainingApprovedNanos: 1_000_000_000,
        reserve: async () => ({ id: "currency-reservation", billingKind: "cash", reservedNanos: 1_000_000,
          estimatedNanos: 1_000_000, tokensReserved: null }),
        candidate: async item => `answer-${Number(item.id.slice("case-".length))}`,
      }, 200);
      let last: ReturnType<typeof recordVerifiedCapabilityOutcome> | undefined;
      for (let index = 0; index < 20; index++) {
        const jobId = `currency-cohort-${index}`;
        db.prepare("INSERT INTO agent_jobs(id,state,execution_origin,capability_scope_json) VALUES(?,'queued','live',?)")
          .run(jobId, JSON.stringify(currencyScope));
        expect(admitCapabilityJob(db, jobId, 300 + index).allowed).toBe(true);
        db.prepare("UPDATE agent_jobs SET state='succeeded' WHERE id=?").run(jobId);
        const outcome = {
          scope: currencyScope, outcomeId: `currency-outcome-${index}`, jobId, reference: `currency-reference-${index}`,
          currency: index === 19 ? "USD" : "AUD", costCurrency: "AUD", accepted: true, settled: true, reversed: false,
          revenueNanos: 20_000_000_000, costNanos: 1_000_000_000, ownerCorrection: false,
          qualityDigest: digest(`currency-quality-${index}`), evidenceDigest: digest(`currency-evidence-${index}`),
        };
        last = recordVerifiedCapabilityOutcome(db, outcome as Parameters<typeof recordVerifiedCapabilityOutcome>[1], 301 + index);
      }
      expect(last).toMatchObject({ status: "expired", netNanos: 0, netCurrency: null });
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("suspends only the exact scope after one critical or two noncritical failures", () => {
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = database();
    try {
      const other = { ...scope, task: "customer:triage", dataRevision: "revision-b" };
      registerCapabilityCorpus(db, scope, corpus(), 100);
      registerCapabilityCorpus(db, other, corpus(), 100);
      const attach = (id: string, taskScope: CapabilityScope) => db.prepare(
        "INSERT INTO agent_jobs(id,state,execution_origin,capability_scope_json) VALUES(?,'failed','live',?)")
        .run(id, JSON.stringify(taskScope));
      attach("critical-job", scope);
      attach("minor-1", other);
      attach("minor-2", other);
      expect(recordCapabilityFailure(db, "critical-job", "critical", digest("critical"), 200)).toBe("suspended");
      expect(recordCapabilityFailure(db, "minor-1", "noncritical", digest("minor-1"), 200)).toBe("unassessed");
      expect(recordCapabilityFailure(db, "minor-1", "noncritical", digest("minor-1-retry"), 200)).toBe("unassessed");
      expect(recordCapabilityFailure(db, "minor-2", "noncritical", digest("minor-2"), 201)).toBe("suspended");
      expect(admitCapabilityJob(db, "critical-job", 202).allowed).toBe(false);
      db.prepare("INSERT INTO agent_jobs(id,state,execution_origin,capability_scope_json) VALUES('routine-after-suspend','queued','live',?)")
        .run(JSON.stringify(scope));
      db.prepare("INSERT INTO agent_jobs(id,state,execution_origin,capability_scope_json) VALUES('obligation-after-suspend','queued','live',?)")
        .run(JSON.stringify(other));
      expect(admitCapabilityJob(db, "routine-after-suspend", 203).allowed).toBe(false);
      expect(admitCapabilityJob(db, "obligation-after-suspend", 204, "obligation").allowed).toBe(true);
      const summaries = db.prepare("SELECT scope_hash,status FROM agent_capability_scopes ORDER BY scope_hash").all() as Array<{scope_hash:string;status:string}>;
      expect(summaries.every(item => item.status === "suspended")).toBe(true);
      expect(summaries.map(item => item.scope_hash)).toContain(capabilityScopeDigest(scope));
      expect(summaries.map(item => item.scope_hash)).toContain(capabilityScopeDigest(other));
    } finally { db.close(); vi.unstubAllEnvs(); }
  });

  it("pins structured Job scope idempotently and holds dispatch until the exact scope qualifies", () => {
    const home = mkdtempSync(join(tmpdir(), "mako-544-job-admission-"));
    vi.stubEnv("ARCHIPELAGO_HOME", home);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = createDatabase(join(home, "agent.db"));
    try {
      db.setIdentity("archipelago_id", scope.agentId);
      const jobs = new JobStore(db.raw);
      const id = jobs.enqueueOnce("structured-capability-job", "Review one scoped customer reply.", undefined, { capabilityScope: scope });
      const started = Date.now() + 1_000;
      expect(jobs.claim(started, started + 30_000, false, id)).toBeUndefined();
      expect(jobs.get(id)).toMatchObject({ state: "queued", attempts: 0, capabilityScopeJson: JSON.stringify(scope) });
      db.raw.prepare("UPDATE agent_capability_scopes SET status='qualified',reason='verified',expires_at=? WHERE scope_hash=?")
        .run(started + 600_000, capabilityScopeDigest(scope));
      db.raw.prepare("UPDATE agent_capability_lifecycle SET status='qualified',reason='verified',next_assessment_at=? WHERE scope_hash=?")
        .run(started + 600_000, capabilityScopeDigest(scope));
      const job = jobs.claim(started + 61_000, started + 91_000, false, id);
      expect(job).toMatchObject({ id, state: "running", attempts: 1, executionOrigin: "live" });
      expect(jobs.enqueueOnce(id, "Review one scoped customer reply.", undefined, { capabilityScope: scope })).toBe(id);
      expect(() => jobs.enqueueOnce(id, "Review one scoped customer reply.", undefined, {
        capabilityScope: { ...scope, dataRevision: "changed" },
      })).toThrow(/different work/);
      expect(db.raw.prepare("SELECT production_uses AS uses FROM agent_capability_scopes WHERE scope_hash=?")
        .get(capabilityScopeDigest(scope))).toMatchObject({ uses: 1 });
    } finally {
      db.close();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("fails closed on a malformed persisted assessment without crashing Job dispatch", () => {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    const db = database();
    try {
      const digestValue = registerCapabilityCorpus(db, scope, corpus(), 100);
      db.prepare(`INSERT INTO agent_capability_assessments(id,scope_hash,at,origin,score_json,reservation_id,billing_kind,
        reserved_nanos,estimated_nanos,tokens_reserved,corpus_digest,evaluator_digest)
        VALUES('damaged-assessment',?,101,'live','{','reserved','cash',1,1,NULL,?,'${digest("judge")}')`)
        .run(digestValue, db.prepare("SELECT corpus_digest FROM agent_capability_scopes WHERE scope_hash=?").pluck().get(digestValue));
      db.prepare("UPDATE agent_capability_scopes SET status='limited' WHERE scope_hash=?").run(digestValue);
      db.prepare("INSERT INTO agent_jobs(id,state,execution_origin,capability_scope_json) VALUES('damaged-job','queued','live',?)")
        .run(JSON.stringify(scope));

      expect(() => capabilityDispatchAvailable(db, scope, 102)).not.toThrow();
      expect(capabilityDispatchAvailable(db, scope, 102)).toBe(false);
      expect(admitCapabilityJob(db, "damaged-job", 102)).toMatchObject({ allowed: false });
    } finally { db.close(); vi.unstubAllEnvs(); }
  });
});
