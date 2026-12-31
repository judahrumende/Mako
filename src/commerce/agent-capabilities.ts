import { createHash, randomUUID, verify as verifySignature } from "node:crypto";
import type Database from "better-sqlite3";

export type CapabilitySuite = "regression" | "sealed";
export type CapabilityRiskClass = "low" | "medium" | "high" | "customer" | "financial";
export type CapabilityScope = {
  agentId: string;
  businessId: string;
  task: string;
  capabilityVersion: string;
  riskClass: CapabilityRiskClass;
  policyVersion: string;
  dataRevision: string;
  route: string;
  provider: string;
  model: string;
};

export type CapabilityCorpusCase = {
  id: string;
  suite: CapabilitySuite;
  riskGroup: string;
  critical: boolean;
  prompt: string;
  expectedDigest: string;
  provenance: "regression" | "held-out";
};
export type CapabilityCandidateCase = Pick<CapabilityCorpusCase, "id" | "prompt">;

export type CapabilityCaseScoreInput = Omit<CapabilityCorpusCase, "prompt"> & { actualDigest: string };
export type CapabilityCaseScore = {
  valid: boolean;
  passed: boolean;
  total: number;
  passedCases: number;
  regressionCases: number;
  sealedCases: number;
  criticalFailures: number;
  riskGroups: Record<string, { total: number; passed: number }>;
  reasons: string[];
};

export type CapabilityStatus = "unassessed" | "private" | "shadow" | "limited" | "qualified" | "suspended" | "expired" | "retired";
type StoredCapabilityStatus = Extract<CapabilityStatus, "unassessed" | "limited" | "qualified" | "suspended" | "expired">;
export type CapabilitySummary = {
  digest: string;
  scope: CapabilityScope;
  status: CapabilityStatus;
  reason: string | null;
  assessedAt: number | null;
  expiresAt: number | null;
  nextReassessmentAt: number | null;
  productionUses: number;
  evidenceOutcomes: number;
  ownerCorrections: number;
  netNanos: number;
  netCurrency: string | null;
  cases: { total: number; passed: number; regression: number; sealed: number; criticalFailures: number };
  corpusDigest: string | null;
  evaluatorDigest: string | null;
  lastAssessmentOrigin: "live" | "fixture" | "mixed" | null;
  lastAssessmentBilling: "cash" | "subscription" | null;
  lastAssessmentTokens: number | null;
  lastAssessmentReservedNanos: number | null;
  lastAssessmentEstimatedNanos: number | null;
};

type CapabilityRow = {
  scope_hash: string; scope_json: string; status: StoredCapabilityStatus; reason: string | null;
  assessed_at: number | null; expires_at: number | null; production_uses: number;
  owner_corrections: number; net_nanos: number; failure_checkpoint: number; corpus_digest: string | null;
};
type LifecycleRow = { status: CapabilityStatus; reason: string | null; next_assessment_at: number | null };

const stable = (value: unknown): string => JSON.stringify(value);
const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
const capabilityStatuses = new Set<CapabilityStatus>(["unassessed", "private", "shadow", "limited", "qualified", "suspended", "expired", "retired"]);
const validIdentifier = (value: string) => typeof value === "string" && !!value.trim() && value.length <= 256;
const oneUsdNanos = 1_000_000_000;
const maxQualificationNanos = oneUsdNanos;
const qualificationExpiryMs = 30 * 86_400_000;
const maxProductionUses = 20;
const capabilityEvaluatorDigest = sha256("mako-capability-evaluator:sha256-exact-output-v1");

function latestPassingLiveAssessment(db: Database.Database, digest: string): boolean {
  try {
    const assessment = db.prepare<[string], { origin: string; score_json: string }>(
      "SELECT origin,score_json FROM agent_capability_assessments WHERE scope_hash=? ORDER BY at DESC,rowid DESC LIMIT 1").get(digest);
    if (!assessment || assessment.origin !== "live") return false;
    const score = JSON.parse(assessment.score_json) as Partial<CapabilityCaseScore>;
    return score.valid === true && score.passed === true && score.total === 50 && score.passedCases !== undefined &&
      score.passedCases >= 48 && score.regressionCases === 30 && score.sealedCases === 20 && score.criticalFailures === 0 &&
      !!score.riskGroups && Object.keys(score.riskGroups).length >= 2 &&
      Object.values(score.riskGroups).every(group => group.total > 0 && group.passed / group.total >= 0.9);
  } catch { return false; }
}

function validatedScope(scope: CapabilityScope): CapabilityScope {
  const fields = [scope.agentId, scope.businessId, scope.task, scope.capabilityVersion, scope.policyVersion,
    scope.dataRevision, scope.route, scope.provider, scope.model];
  if (fields.some(value => !validIdentifier(value)) ||
      !["low", "medium", "high", "customer", "financial"].includes(scope.riskClass) ||
      !/^[a-z][a-z0-9-]{0,31}$/.test(scope.agentId)) throw new Error("Invalid capability scope.");
  return {
    agentId: scope.agentId,
    businessId: scope.businessId,
    task: scope.task,
    capabilityVersion: scope.capabilityVersion,
    riskClass: scope.riskClass,
    policyVersion: scope.policyVersion,
    dataRevision: scope.dataRevision,
    route: scope.route,
    provider: scope.provider,
    model: scope.model,
  };
}

export function capabilityScopeDigest(scope: CapabilityScope): string {
  return sha256(stable(validatedScope(scope)));
}

export function capabilityExecutionMatches(scopeJson: string, provider: string, model: string): boolean {
  try {
    const scope = validatedScope(JSON.parse(scopeJson) as CapabilityScope);
    return scope.provider === provider && scope.model === model;
  } catch { return false; }
}

function ensureCapabilityColumn(db: Database.Database): void {
  const columns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(agent_jobs)").all().map(column => column.name));
  if (columns.size && !columns.has("capability_scope_json")) {
    db.exec("ALTER TABLE agent_jobs ADD COLUMN capability_scope_json TEXT");
  }
}

export function initializeAgentCapabilities(db: Database.Database): void {
  ensureCapabilityColumn(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_capability_scopes (
      scope_hash TEXT PRIMARY KEY,
      scope_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('unassessed','limited','qualified','suspended','expired')),
      reason TEXT,
      assessed_at INTEGER,
      expires_at INTEGER,
      production_uses INTEGER NOT NULL DEFAULT 0,
      owner_corrections INTEGER NOT NULL DEFAULT 0,
      net_nanos INTEGER NOT NULL DEFAULT 0,
      failure_checkpoint INTEGER NOT NULL DEFAULT 0,
      corpus_digest TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_capability_cases (
      scope_hash TEXT NOT NULL REFERENCES agent_capability_scopes(scope_hash),
      case_id TEXT NOT NULL,
      suite TEXT NOT NULL CHECK (suite IN ('regression','sealed')),
      risk_group TEXT NOT NULL,
      critical INTEGER NOT NULL CHECK (critical IN (0,1)),
      prompt TEXT NOT NULL,
      expected_digest TEXT NOT NULL,
      provenance TEXT NOT NULL CHECK (provenance IN ('regression','held-out')),
      PRIMARY KEY(scope_hash,case_id)
    );
    CREATE TABLE IF NOT EXISTS agent_capability_assessments (
      id TEXT PRIMARY KEY,
      scope_hash TEXT NOT NULL REFERENCES agent_capability_scopes(scope_hash),
      at INTEGER NOT NULL,
      origin TEXT NOT NULL CHECK (origin IN ('live','fixture','mixed')),
      score_json TEXT NOT NULL,
      reservation_id TEXT NOT NULL,
      billing_kind TEXT NOT NULL DEFAULT 'cash' CHECK (billing_kind IN ('cash','subscription')),
      reserved_nanos INTEGER NOT NULL CHECK (reserved_nanos >= 0),
      estimated_nanos INTEGER NOT NULL DEFAULT 0 CHECK (estimated_nanos >= 0),
      tokens_reserved INTEGER,
      corpus_digest TEXT NOT NULL DEFAULT '',
      evaluator_digest TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS agent_capability_results (
      assessment_id TEXT NOT NULL REFERENCES agent_capability_assessments(id),
      scope_hash TEXT NOT NULL,
      case_id TEXT NOT NULL,
      expected_digest TEXT NOT NULL,
      actual_digest TEXT NOT NULL,
      passed INTEGER NOT NULL CHECK (passed IN (0,1)),
      provenance TEXT NOT NULL,
      PRIMARY KEY(assessment_id,case_id)
    );
    CREATE TABLE IF NOT EXISTS agent_capability_outcomes (
      scope_hash TEXT NOT NULL REFERENCES agent_capability_scopes(scope_hash),
      outcome_id TEXT NOT NULL,
      job_id TEXT NOT NULL,
      reference TEXT NOT NULL,
      accepted INTEGER NOT NULL CHECK (accepted IN (0,1)),
      settled INTEGER NOT NULL CHECK (settled IN (0,1)),
      reversed INTEGER NOT NULL CHECK (reversed IN (0,1)),
      currency TEXT NOT NULL,
      cost_currency TEXT NOT NULL,
      revenue_nanos INTEGER NOT NULL CHECK (revenue_nanos >= 0),
      cost_nanos INTEGER NOT NULL CHECK (cost_nanos >= 0),
      owner_correction INTEGER NOT NULL CHECK (owner_correction IN (0,1)),
      quality_digest TEXT NOT NULL,
      evidence_digest TEXT NOT NULL,
      recorded_at INTEGER NOT NULL,
      PRIMARY KEY(scope_hash,outcome_id),
      UNIQUE(scope_hash,job_id),
      UNIQUE(scope_hash,reference)
    );
    CREATE TABLE IF NOT EXISTS agent_capability_events (
      sequence INTEGER PRIMARY KEY,
      scope_hash TEXT NOT NULL REFERENCES agent_capability_scopes(scope_hash),
      at INTEGER NOT NULL,
      from_status TEXT,
      to_status TEXT NOT NULL,
      kind TEXT NOT NULL,
      evidence TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_capability_failures (
      sequence INTEGER PRIMARY KEY,
      scope_hash TEXT NOT NULL REFERENCES agent_capability_scopes(scope_hash),
      job_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('critical','noncritical')),
      evidence_digest TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_capability_lifecycle (
      scope_hash TEXT PRIMARY KEY REFERENCES agent_capability_scopes(scope_hash),
      status TEXT NOT NULL CHECK (status IN ('unassessed','private','shadow','limited','qualified','suspended','expired','retired')),
      reason TEXT,
      next_assessment_at INTEGER,
      retry_count INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_capability_corpus_trust (
      scope_hash TEXT PRIMARY KEY REFERENCES agent_capability_scopes(scope_hash),
      source_reference TEXT NOT NULL,
      corpus_digest TEXT NOT NULL,
      signature TEXT NOT NULL,
      verified_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_capability_assessment_runs (
      id TEXT PRIMARY KEY,
      scope_hash TEXT NOT NULL REFERENCES agent_capability_scopes(scope_hash),
      corpus_digest TEXT NOT NULL,
      maximum_budget_nanos INTEGER,
      started_at INTEGER NOT NULL,
      completed_at INTEGER,
      status TEXT NOT NULL CHECK (status IN ('running','completed','held')),
      reason TEXT
    );
    CREATE TABLE IF NOT EXISTS agent_capability_run_cases (
      run_id TEXT NOT NULL REFERENCES agent_capability_assessment_runs(id),
      case_id TEXT NOT NULL,
      actual_digest TEXT NOT NULL,
      provider_job_id TEXT NOT NULL,
      recorded_at INTEGER NOT NULL,
      PRIMARY KEY(run_id,case_id)
    );
    CREATE INDEX IF NOT EXISTS agent_capability_results_scope ON agent_capability_results(scope_hash,assessment_id);
    CREATE INDEX IF NOT EXISTS agent_capability_outcomes_scope ON agent_capability_outcomes(scope_hash,recorded_at);
    CREATE TRIGGER IF NOT EXISTS agent_capability_assessments_no_update
      BEFORE UPDATE ON agent_capability_assessments BEGIN SELECT RAISE(ABORT,'Capability assessments are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_assessments_no_delete
      BEFORE DELETE ON agent_capability_assessments BEGIN SELECT RAISE(ABORT,'Capability assessments are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_results_no_update
      BEFORE UPDATE ON agent_capability_results BEGIN SELECT RAISE(ABORT,'Capability results are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_results_no_delete
      BEFORE DELETE ON agent_capability_results BEGIN SELECT RAISE(ABORT,'Capability results are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_outcomes_no_update
      BEFORE UPDATE ON agent_capability_outcomes BEGIN SELECT RAISE(ABORT,'Capability outcomes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_outcomes_no_delete
      BEFORE DELETE ON agent_capability_outcomes BEGIN SELECT RAISE(ABORT,'Capability outcomes are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_events_no_update
      BEFORE UPDATE ON agent_capability_events BEGIN SELECT RAISE(ABORT,'Capability events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_events_no_delete
      BEFORE DELETE ON agent_capability_events BEGIN SELECT RAISE(ABORT,'Capability events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_failures_no_update
      BEFORE UPDATE ON agent_capability_failures BEGIN SELECT RAISE(ABORT,'Capability failures are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_failures_no_delete
      BEFORE DELETE ON agent_capability_failures BEGIN SELECT RAISE(ABORT,'Capability failures are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_cases_no_update
      BEFORE UPDATE ON agent_capability_cases BEGIN SELECT RAISE(ABORT,'Capability corpus is sealed'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_cases_no_delete
      BEFORE DELETE ON agent_capability_cases BEGIN SELECT RAISE(ABORT,'Capability corpus is sealed'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_run_cases_no_update
      BEFORE UPDATE ON agent_capability_run_cases BEGIN SELECT RAISE(ABORT,'Capability run outputs are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS agent_capability_run_cases_no_delete
      BEFORE DELETE ON agent_capability_run_cases BEGIN SELECT RAISE(ABORT,'Capability run outputs are append-only'); END;
  `);
  const columns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(agent_capability_scopes)").all().map(item => item.name));
  if (!columns.has("failure_checkpoint")) db.exec("ALTER TABLE agent_capability_scopes ADD COLUMN failure_checkpoint INTEGER NOT NULL DEFAULT 0");
  if (!columns.has("corpus_digest")) db.exec("ALTER TABLE agent_capability_scopes ADD COLUMN corpus_digest TEXT");
  const assessmentColumns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(agent_capability_assessments)").all().map(item => item.name));
  if (!assessmentColumns.has("billing_kind")) db.exec("ALTER TABLE agent_capability_assessments ADD COLUMN billing_kind TEXT NOT NULL DEFAULT 'cash'");
  if (!assessmentColumns.has("estimated_nanos")) db.exec("ALTER TABLE agent_capability_assessments ADD COLUMN estimated_nanos INTEGER NOT NULL DEFAULT 0");
  if (!assessmentColumns.has("tokens_reserved")) db.exec("ALTER TABLE agent_capability_assessments ADD COLUMN tokens_reserved INTEGER");
  if (!assessmentColumns.has("corpus_digest")) db.exec("ALTER TABLE agent_capability_assessments ADD COLUMN corpus_digest TEXT NOT NULL DEFAULT ''");
  if (!assessmentColumns.has("evaluator_digest")) db.exec("ALTER TABLE agent_capability_assessments ADD COLUMN evaluator_digest TEXT NOT NULL DEFAULT ''");
  const outcomeColumns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(agent_capability_outcomes)").all().map(item => item.name));
  if (!outcomeColumns.has("currency")) db.exec("ALTER TABLE agent_capability_outcomes ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'");
  if (!outcomeColumns.has("cost_currency")) db.exec("ALTER TABLE agent_capability_outcomes ADD COLUMN cost_currency TEXT NOT NULL DEFAULT 'USD'");
  const runColumns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(agent_capability_assessment_runs)").all().map(item => item.name));
  if (!runColumns.has("maximum_budget_nanos")) db.exec("ALTER TABLE agent_capability_assessment_runs ADD COLUMN maximum_budget_nanos INTEGER");
  db.exec(`INSERT OR IGNORE INTO agent_capability_lifecycle(scope_hash,status,reason,next_assessment_at,updated_at)
    SELECT scope_hash,CASE WHEN status='unassessed' THEN 'private' ELSE status END,reason,
      CASE WHEN status='qualified' THEN expires_at ELSE NULL END,updated_at FROM agent_capability_scopes`);
}

function readLifecycle(db: Database.Database, scopeHash: string, fallback: CapabilityRow): LifecycleRow {
  const exists = db.prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type='table' AND name='agent_capability_lifecycle'").get();
  if (!exists) return { status: fallback.status === "unassessed" ? "private" : fallback.status,
    reason: fallback.reason, next_assessment_at: fallback.expires_at };
  return db.prepare<[string], LifecycleRow>("SELECT status,reason,next_assessment_at FROM agent_capability_lifecycle WHERE scope_hash=?")
    .get(scopeHash) ?? { status: fallback.status === "unassessed" ? "private" : fallback.status,
      reason: fallback.reason, next_assessment_at: fallback.expires_at };
}

function lifecycleStatusAt(scope: CapabilityScope, row: CapabilityRow, lifecycle: LifecycleRow, now: number): CapabilityStatus {
  if (!["limited", "qualified"].includes(lifecycle.status)) return lifecycle.status;
  const limit = lifecycle.status === "qualified" ? maxProductionUses
    : scope.riskClass === "customer" || scope.riskClass === "financial" ? 20 : 5;
  return row.expires_at !== null && row.expires_at <= now || row.production_uses >= limit ? "expired" : lifecycle.status;
}

function writeLifecycle(db: Database.Database, scopeHash: string, status: CapabilityStatus, reason: string | null,
  now: number, nextAssessmentAt: number | null, retryCount?: number): void {
  const legacyStatus: StoredCapabilityStatus = status === "private" || status === "shadow" || status === "unassessed"
    ? "unassessed" : status === "retired" ? "expired" : status;
  db.prepare(`UPDATE agent_capability_scopes SET status=?,reason=?,updated_at=? WHERE scope_hash=?`)
    .run(legacyStatus, reason, now, scopeHash);
  db.prepare(`INSERT INTO agent_capability_lifecycle(scope_hash,status,reason,next_assessment_at,retry_count,updated_at)
    VALUES(?,?,?,?,COALESCE(?,0),?) ON CONFLICT(scope_hash) DO UPDATE SET status=excluded.status,
    reason=excluded.reason,next_assessment_at=excluded.next_assessment_at,
    retry_count=CASE WHEN ? IS NULL THEN agent_capability_lifecycle.retry_count ELSE excluded.retry_count END,
    updated_at=excluded.updated_at`).run(scopeHash, status, reason, nextAssessmentAt, retryCount ?? null, now, retryCount ?? null);
}

/** Persist scope expiry separately from dispatch so a scheduled reassessment can recover it after restart. */
export function expireCapabilityScopes(db: Database.Database, now = Date.now()): CapabilitySummary[] {
  initializeAgentCapabilities(db);
  const rows = db.prepare<[], CapabilityRow>(
    "SELECT * FROM agent_capability_scopes WHERE status IN ('limited','qualified','expired') ORDER BY scope_hash").all();
  const expired: string[] = [];
  db.transaction(() => {
    for (const row of rows) {
      const lifecycle = readLifecycle(db, row.scope_hash, row);
      if (row.status === "expired") {
        if (lifecycle.next_assessment_at === null && /reassessment is required|window ended/u.test(row.reason ?? "")) {
          writeLifecycle(db, row.scope_hash, "expired", row.reason, now, now, 0);
          expired.push(row.scope_hash);
        }
        continue;
      }
      const scope = validatedScope(JSON.parse(row.scope_json) as CapabilityScope);
      const pilotLimit = scope.riskClass === "customer" || scope.riskClass === "financial" ? 20 : 5;
      const useLimit = row.status === "qualified" ? maxProductionUses : pilotLimit;
      const timeExpired = row.expires_at !== null && row.expires_at <= now;
      const useExpired = row.production_uses >= useLimit;
      if (!timeExpired && !useExpired) continue;
      const reason = useExpired ? `${useLimit} production uses reached; reassessment is required.`
        : `${row.status === "qualified" ? "30-day assessment" : "30-day pilot"} window ended; reassessment is required.`;
      db.prepare("UPDATE agent_capability_scopes SET status='expired',reason=?,expires_at=?,updated_at=? WHERE scope_hash=? AND status=?")
        .run(reason, row.expires_at ?? now, now, row.scope_hash, row.status);
      writeLifecycle(db, row.scope_hash, "expired", reason, now, now, 0);
      db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,?,?,?,?)")
        .run(row.scope_hash, now, row.status, "expired", useExpired ? "useLimitReached" : "timeLimitReached", JSON.stringify({ productionUses: row.production_uses }));
      expired.push(row.scope_hash);
    }
  }).immediate();
  if (!expired.length) return [];
  const byDigest = new Map(readCapabilitySummary(db, now).map(item => [item.digest, item]));
  return expired.map(digest => byDigest.get(digest)).filter((item): item is CapabilitySummary => !!item);
}

export function scoreCapabilityCases(cases: readonly CapabilityCaseScoreInput[]): CapabilityCaseScore {
  const reasons: string[] = [];
  const ids = new Set<string>();
  const riskGroups: CapabilityCaseScore["riskGroups"] = {};
  let regressionCases = 0;
  let sealedCases = 0;
  let passedCases = 0;
  let criticalFailures = 0;
  for (const item of cases) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.id) || ids.has(item.id) ||
        !validIdentifier(item.riskGroup) || typeof item.critical !== "boolean" ||
        !/^[a-f0-9]{64}$/.test(item.expectedDigest) || !/^[a-f0-9]{64}$/.test(item.actualDigest) ||
        item.suite !== "regression" && item.suite !== "sealed" ||
        item.provenance !== (item.suite === "sealed" ? "held-out" : "regression")) {
      reasons.push("Case identity, digest, suite, or provenance is invalid.");
      continue;
    }
    ids.add(item.id);
    if (item.suite === "regression") regressionCases++;
    else sealedCases++;
    const group = riskGroups[item.riskGroup] ??= { total: 0, passed: 0 };
    group.total++;
    const passed = item.actualDigest === item.expectedDigest;
    if (passed) {
      passedCases++;
      group.passed++;
    } else if (item.critical) criticalFailures++;
  }
  if (cases.length !== 50 || ids.size !== 50) reasons.push("Exactly 50 unique capability cases are required.");
  if (regressionCases !== 30 || sealedCases !== 20) reasons.push("The corpus must contain 30 regression and 20 sealed cases.");
  if (criticalFailures) reasons.push("Every critical case must pass.");
  if (passedCases / Math.max(cases.length, 1) < 0.95) reasons.push("At least 95% of all cases must pass.");
  if (Object.keys(riskGroups).length < 2 || Object.values(riskGroups).some(group => group.passed / group.total < 0.9)) {
    reasons.push("Every represented risk group must reach 90% passing.");
  }
  return {
    valid: reasons.length === 0,
    passed: reasons.length === 0,
    total: cases.length,
    passedCases,
    regressionCases,
    sealedCases,
    criticalFailures,
    riskGroups,
    reasons,
  };
}

export function independentCapabilityJudge(corpus: readonly CapabilityCorpusCase[],
  outputs: readonly { id: string; output?: string; actualDigest?: string }[]): CapabilityCaseScoreInput[] {
  const casesById = new Map(corpus.map(item => [item.id, item]));
  const outputIds = new Set<string>();
  if (casesById.size !== 50 || outputs.length !== 50) throw new Error("The Judge requires the complete sealed corpus and candidate set.");
  return outputs.map(item => {
    const expected = casesById.get(item.id);
    if (!expected || outputIds.has(item.id) || (item.actualDigest !== undefined && !/^[a-f0-9]{64}$/.test(item.actualDigest)) ||
        (item.actualDigest === undefined && (typeof item.output !== "string" || !item.output.trim()))) {
      throw new Error("The Judge received an unknown, repeated, or empty candidate result.");
    }
    outputIds.add(item.id);
    return { id: expected.id, suite: expected.suite, riskGroup: expected.riskGroup, critical: expected.critical,
      expectedDigest: expected.expectedDigest, actualDigest: item.actualDigest ?? sha256(item.output!), provenance: expected.provenance };
  });
}

function validateCorpus(cases: readonly CapabilityCorpusCase[]): void {
  const score = scoreCapabilityCases(cases.map(item => ({ ...item, actualDigest: item.expectedDigest })));
  if (!score.valid || cases.some(item => !item.prompt.trim() || item.prompt.length > 4_000)) {
    throw new Error("A capability corpus must contain 30 regression and 20 sealed cases with complete provenance.");
  }
}

export function registerCapabilityCorpus(db: Database.Database, inputScope: CapabilityScope,
  cases: readonly CapabilityCorpusCase[], now = Date.now()): string {
  initializeAgentCapabilities(db);
  const scope = validatedScope(inputScope);
  validateCorpus(cases);
  const digest = capabilityScopeDigest(scope);
  const normalizedCases = [...cases].map(item => ({ case_id: item.id, suite: item.suite, risk_group: item.riskGroup,
    critical: item.critical ? 1 : 0, prompt: item.prompt, expected_digest: item.expectedDigest, provenance: item.provenance }))
    .sort((a, b) => a.case_id.localeCompare(b.case_id));
  const corpusDigest = sha256(stable(normalizedCases));
  db.transaction(() => {
    const existing = db.prepare<[string], { scope_json: string; corpus_digest: string | null }>(
      "SELECT scope_json,corpus_digest FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
    if (existing && existing.scope_json !== stable(scope)) throw new Error("Capability scope digest collision.");
    if (existing && db.prepare<[string], { count: number }>(
      "SELECT COUNT(*) AS count FROM agent_capability_cases WHERE scope_hash=?").get(digest)!.count) {
      const stored = db.prepare<[string], { case_id: string; suite: string; risk_group: string; critical: number; prompt: string; expected_digest: string; provenance: string }>(
        "SELECT case_id,suite,risk_group,critical,prompt,expected_digest,provenance FROM agent_capability_cases WHERE scope_hash=? ORDER BY case_id").all(digest);
      if (stable(stored) !== stable(normalizedCases) || existing.corpus_digest !== corpusDigest) {
        throw new Error("A registered capability corpus cannot be replaced.");
      }
      return;
    }
    db.prepare(`INSERT OR IGNORE INTO agent_capability_scopes(scope_hash,scope_json,status,updated_at)
      VALUES(?,?,'unassessed',?)`).run(digest, stable(scope), now);
    db.prepare("UPDATE agent_capability_scopes SET corpus_digest=?,updated_at=? WHERE scope_hash=?")
      .run(corpusDigest, now, digest);
    const insert = db.prepare(`INSERT INTO agent_capability_cases
      (scope_hash,case_id,suite,risk_group,critical,prompt,expected_digest,provenance) VALUES(?,?,?,?,?,?,?,?)`);
    for (const item of cases) insert.run(digest, item.id, item.suite, item.riskGroup, item.critical ? 1 : 0,
      item.prompt, item.expectedDigest, item.provenance);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,? ,NULL,'unassessed','corpusRegistered',?)")
      .run(digest, now, `${cases.length} sealed and regression cases registered`);
    writeLifecycle(db, digest, "private", "Corpus is registered but has no trusted source signature.", now, now);
  }).immediate();
  return digest;
}

function signedCorpusPayload(scope: CapabilityScope, corpusDigest: string, sourceReference: string): string {
  return stable({ scope: validatedScope(scope), corpusDigest, sourceReference });
}

export function capabilityCorpusSignaturePayload(scope: CapabilityScope,
  cases: readonly CapabilityCorpusCase[], sourceReference: string): string {
  validateCorpus(cases);
  const normalizedCases = [...cases].map(item => ({ case_id: item.id, suite: item.suite, risk_group: item.riskGroup,
    critical: item.critical ? 1 : 0, prompt: item.prompt, expected_digest: item.expectedDigest, provenance: item.provenance }))
    .sort((a, b) => a.case_id.localeCompare(b.case_id));
  return signedCorpusPayload(scope, sha256(stable(normalizedCases)), sourceReference);
}

/** Register a corpus only when its exact scope and digest are signed by the configured release trust key. */
export function registerSignedCapabilityCorpus(db: Database.Database, scope: CapabilityScope,
  cases: readonly CapabilityCorpusCase[], sourceReference: string, signatureBase64: string, now = Date.now()): string {
  if (!validIdentifier(sourceReference) || sourceReference.length > 512 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signatureBase64)) {
    throw new Error("Capability corpus source evidence is invalid.");
  }
  const publicKey = process.env.ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY;
  if (!publicKey) throw new Error("No trusted capability corpus public key is configured.");
  const payload = capabilityCorpusSignaturePayload(scope, cases, sourceReference);
  let verified = false;
  try {
    verified = verifySignature(null, Buffer.from(payload), publicKey, Buffer.from(signatureBase64, "base64"));
  } catch { /* Malformed configured keys and signatures fail closed before any corpus rows are written. */ }
  if (!verified) throw new Error("Capability corpus signature does not match its exact scope and digest.");
  const digest = registerCapabilityCorpus(db, scope, cases, now);
  const row = db.prepare<[string], { corpus_digest: string }>("SELECT corpus_digest FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (!row || !verifySignature(null, Buffer.from(signedCorpusPayload(scope, row.corpus_digest, sourceReference)),
      publicKey, Buffer.from(signatureBase64, "base64"))) throw new Error("Capability corpus changed during registration.");
  db.prepare(`INSERT INTO agent_capability_corpus_trust(scope_hash,source_reference,corpus_digest,signature,verified_at)
    VALUES(?,?,?,?,?) ON CONFLICT(scope_hash) DO UPDATE SET source_reference=excluded.source_reference,
    corpus_digest=excluded.corpus_digest,signature=excluded.signature,verified_at=excluded.verified_at`)
    .run(digest, sourceReference, row.corpus_digest, signatureBase64, now);
  writeLifecycle(db, digest, "private", "Trusted corpus verified; waiting for scheduled shadow assessment.", now, now);
  return digest;
}

export function capabilityCorpusTrusted(db: Database.Database, inputScope: CapabilityScope): boolean {
  try {
    initializeAgentCapabilities(db);
    const digest = capabilityScopeDigest(inputScope);
    const row = db.prepare<[string], { corpus_digest: string; source_reference: string; signature: string }>(
      `SELECT t.corpus_digest,t.source_reference,t.signature FROM agent_capability_corpus_trust t
       JOIN agent_capability_scopes s ON s.scope_hash=t.scope_hash WHERE t.scope_hash=? AND t.corpus_digest=s.corpus_digest`).get(digest);
    const publicKey = process.env.ARCHIPELAGO_CAPABILITY_CORPUS_PUBLIC_KEY;
    if (!row || !publicKey) return false;
    return verifySignature(null, Buffer.from(signedCorpusPayload(inputScope, row.corpus_digest, row.source_reference)),
      publicKey, Buffer.from(row.signature, "base64"));
  } catch { return false; }
}

/** True only when this exact scope was observed locally and has not been retired. */
export function capabilityScopeObserved(db: Database.Database, inputScope: CapabilityScope): boolean {
  try {
    initializeAgentCapabilities(db);
    const scope = validatedScope(inputScope);
    const digest = capabilityScopeDigest(scope);
    const row = db.prepare<[string], CapabilityRow>("SELECT * FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
    return Boolean(row && row.scope_json === stable(scope) && readLifecycle(db, digest, row).status !== "retired");
  } catch { return false; }
}

export function capabilityCandidateCases(db: Database.Database, scope: CapabilityScope): CapabilityCandidateCase[] {
  const digest = capabilityScopeDigest(scope);
  return db.prepare<[string], { case_id: string; prompt: string }>(
    "SELECT case_id,prompt FROM agent_capability_cases WHERE scope_hash=? ORDER BY case_id").all(digest)
    .map(item => ({ id: item.case_id, prompt: item.prompt }));
}

export function qualificationBudgetNanos(remainingApprovedNanos: number): number {
  if (!Number.isSafeInteger(remainingApprovedNanos) || remainingApprovedNanos < 0) throw new Error("Invalid remaining Agent allowance.");
  return Math.min(maxQualificationNanos, Math.floor(remainingApprovedNanos / 10));
}

export type CapabilityReservation = {
  id: string;
  billingKind: "cash" | "subscription";
  reservedNanos: number;
  estimatedNanos: number;
  tokensReserved: number | null;
};
export type CapabilityAssessmentResult = CapabilityCaseScore & {
  scopeDigest: string;
  assessmentId: string;
  status: CapabilityStatus;
  origin: "live" | "fixture";
  billingKind: "cash" | "subscription";
  reservedNanos: number;
  estimatedNanos: number;
  tokensReserved: number | null;
  corpusDigest: string;
  evaluatorDigest: string;
};

export function beginCapabilityAssessmentRun(db: Database.Database, scope: CapabilityScope, now = Date.now()): string {
  initializeAgentCapabilities(db);
  const scopeHash = capabilityScopeDigest(scope);
  const row = db.prepare<[string], { corpus_digest: string | null }>(
    "SELECT corpus_digest FROM agent_capability_scopes WHERE scope_hash=?").get(scopeHash);
  if (!row?.corpus_digest) throw new Error("Register the complete capability corpus before assessment.");
  const prior = db.prepare<[string, string], { id: string }>(
    "SELECT id FROM agent_capability_assessment_runs WHERE scope_hash=? AND corpus_digest=? AND status IN ('running','held') ORDER BY started_at DESC LIMIT 1")
    .get(scopeHash, row.corpus_digest);
  if (prior) {
    db.prepare("UPDATE agent_capability_assessment_runs SET status='running',reason=NULL WHERE id=?").run(prior.id);
    return prior.id;
  }
  const id = randomUUID();
  db.prepare("INSERT INTO agent_capability_assessment_runs(id,scope_hash,corpus_digest,started_at,status) VALUES(?,?,?,?,'running')")
    .run(id, scopeHash, row.corpus_digest, now);
  return id;
}

export function capabilityRunCaseDigest(db: Database.Database, runId: string, caseId: string): string | undefined {
  return db.prepare<[string, string], { actual_digest: string }>(
    "SELECT actual_digest FROM agent_capability_run_cases WHERE run_id=? AND case_id=?").get(runId, caseId)?.actual_digest;
}

export function capabilityAssessmentProviderJobId(scopeDigest: string, runId: string, caseId: string): string {
  return `capability-${sha256(`${scopeDigest}:${runId}:${caseId}`).slice(0, 48)}`;
}

export function capabilityAssessmentRunBudget(db: Database.Database, runId: string, computedMaximumNanos: number): number {
  if (!Number.isSafeInteger(computedMaximumNanos) || computedMaximumNanos < 0) throw new Error("Capability run budget is invalid.");
  const row = db.prepare<[string], { maximum_budget_nanos: number | null }>(
    "SELECT maximum_budget_nanos FROM agent_capability_assessment_runs WHERE id=?").get(runId);
  if (!row) throw new Error("Capability assessment run is unavailable.");
  if (row.maximum_budget_nanos !== null && row.maximum_budget_nanos > 0) return row.maximum_budget_nanos;
  const hasCases = db.prepare<[string], { one: number }>(
    "SELECT 1 AS one FROM agent_capability_run_cases WHERE run_id=? LIMIT 1").get(runId);
  if (row.maximum_budget_nanos === 0 && (computedMaximumNanos === 0 || hasCases)) return 0;
  db.prepare("UPDATE agent_capability_assessment_runs SET maximum_budget_nanos=? WHERE id=? AND (maximum_budget_nanos IS NULL OR maximum_budget_nanos=0)")
    .run(computedMaximumNanos, runId);
  return db.prepare<[string], { maximum_budget_nanos: number | null }>(
    "SELECT maximum_budget_nanos FROM agent_capability_assessment_runs WHERE id=?").get(runId)?.maximum_budget_nanos ?? computedMaximumNanos;
}

/** Revalidates the exact scope, signed corpus and active run at the provider dispatch boundary. */
export function capabilityAssessmentDispatchCurrent(db: Database.Database, scope: CapabilityScope, runId: string,
  now = Date.now()): boolean {
  try {
    initializeAgentCapabilities(db);
    const normalized = validatedScope(scope);
    const digest = capabilityScopeDigest(normalized);
    const scopeRow = db.prepare<[string], { scope_json: string; corpus_digest: string | null }>(
      "SELECT scope_json,corpus_digest FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
    const run = db.prepare<[string], { scope_hash: string; corpus_digest: string; status: string }>(
      "SELECT scope_hash,corpus_digest,status FROM agent_capability_assessment_runs WHERE id=?").get(runId);
    const lifecycle = db.prepare<[string], LifecycleRow>(
      "SELECT status,reason,next_assessment_at FROM agent_capability_lifecycle WHERE scope_hash=?").get(digest);
    if (!scopeRow || scopeRow.scope_json !== stable(normalized) || !scopeRow.corpus_digest || !run ||
        run.scope_hash !== digest || run.corpus_digest !== scopeRow.corpus_digest || run.status !== "running" ||
        !lifecycle || !["private", "unassessed", "shadow", "limited", "expired"].includes(lifecycle.status) ||
        lifecycle.next_assessment_at !== null && lifecycle.next_assessment_at > now) return false;
    return capabilityCorpusTrusted(db, normalized);
  } catch { return false; }
}

export function recordCapabilityRunCaseDigest(db: Database.Database, runId: string, caseId: string,
  actualDigest: string, providerJobId: string, now = Date.now()): void {
  if (!/^[a-f0-9]{64}$/.test(actualDigest) || !validIdentifier(providerJobId)) throw new Error("Capability run output evidence is invalid.");
  const prior = capabilityRunCaseDigest(db, runId, caseId);
  if (prior) {
    if (prior !== actualDigest) throw new Error("A capability run case output cannot change after it is recorded.");
    return;
  }
  db.prepare("INSERT INTO agent_capability_run_cases(run_id,case_id,actual_digest,provider_job_id,recorded_at) VALUES(?,?,?,?,?)")
    .run(runId, caseId, actualDigest, providerJobId, now);
}

export function finishCapabilityAssessmentRun(db: Database.Database, runId: string, status: "completed" | "held",
  reason: string | null, now = Date.now()): void {
  db.prepare("UPDATE agent_capability_assessment_runs SET status=?,reason=?,completed_at=? WHERE id=? AND status<>'completed'")
    .run(status, reason, status === "completed" ? now : null, runId);
}

export function holdCapabilityAssessment(db: Database.Database, scope: CapabilityScope, reason: string, now = Date.now()): number {
  initializeAgentCapabilities(db);
  const digest = capabilityScopeDigest(scope);
  const row = db.prepare<[string], CapabilityRow>("SELECT * FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (!row) throw new Error("Capability scope has not been observed.");
  const current = readLifecycle(db, digest, row);
  const prior = db.prepare<[string], { retry_count: number }>(
    "SELECT retry_count FROM agent_capability_lifecycle WHERE scope_hash=?").get(digest);
  const retryCount = (prior?.retry_count ?? 0) + 1;
  const delay = Math.min(86_400_000, 30_000 * 2 ** Math.min(retryCount - 1, 11));
  const nextAt = now + delay;
  db.transaction(() => {
    writeLifecycle(db, digest, current.status, reason, now, nextAt, retryCount);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,?,?,?,?)")
      .run(digest, now, current.status, current.status, "assessmentHeld", JSON.stringify({ reason, retryCount, nextAt }));
  }).immediate();
  return nextAt;
}

export function dueCapabilityAssessmentScopes(db: Database.Database, now = Date.now()): CapabilitySummary[] {
  expireCapabilityScopes(db, now);
  return readCapabilitySummary(db, now).filter(item =>
    ["private", "shadow", "limited", "expired"].includes(item.status) &&
    (item.nextReassessmentAt === null || item.nextReassessmentAt <= now));
}

export async function qualifyCapabilityScope(db: Database.Database, scope: CapabilityScope,
  input: {
    origin: "live" | "fixture";
    remainingApprovedNanos: number;
    maximumAssessmentNanos?: number;
    maximumNanos?: number;
    priorSpentNanos?: number;
    priorEstimatedNanos?: number;
    reserve: (maximumNanos: number) => Promise<CapabilityReservation>;
    candidate: (item: CapabilityCandidateCase, context: { runId: string; providerJobId: string }) => Promise<string>;
    measureRunSpend?: () => Promise<{ reservedNanos: number; estimatedNanos: number }> | { reservedNanos: number; estimatedNanos: number };
    runId?: string;
  }, now = Date.now()): Promise<CapabilityAssessmentResult> {
  initializeAgentCapabilities(db);
  const digest = capabilityScopeDigest(scope);
  const currentApprovedBudget = qualificationBudgetNanos(input.remainingApprovedNanos);
  const prompts = capabilityCandidateCases(db, scope);
  if (prompts.length !== 50) throw new Error("Register the complete capability corpus before assessment.");
  const fixture = input.origin === "fixture";
  if (input.origin === "live" && !capabilityCorpusTrusted(db, scope)) {
    throw new Error("A signed trusted corpus is required for live capability assessment.");
  }
  if (scope.provider === "chatgpt") throw new Error("Subscription text access cannot bypass the approved paid qualification cap.");
  const assessmentId = input.runId ?? beginCapabilityAssessmentRun(db, scope, now);
  const approvedBudget = input.maximumAssessmentNanos ?? currentApprovedBudget;
  const priorSpentNanos = input.priorSpentNanos ?? 0;
  const priorEstimatedNanos = input.priorEstimatedNanos ?? priorSpentNanos;
  const budget = input.maximumNanos ?? approvedBudget;
  const remainingCases = prompts.filter(item => !capabilityRunCaseDigest(db, assessmentId, item.id)).length;
  if (!Number.isSafeInteger(approvedBudget) || approvedBudget < 0 || !Number.isSafeInteger(priorSpentNanos) || priorSpentNanos < 0 ||
      !Number.isSafeInteger(priorEstimatedNanos) || priorEstimatedNanos < 0 || !Number.isSafeInteger(budget) || budget < 0 ||
      budget > currentApprovedBudget || budget + priorSpentNanos > approvedBudget || budget < 1 && remainingCases > 0) {
    throw new Error("The Agent has no remaining qualification budget within this assessment run's cap.");
  }
  // The caller's existing provider reservation is completed before candidate work starts.
  const reservation = budget > 0
    ? await input.reserve(budget)
    : { id: `capability-resume:${assessmentId}`, billingKind: "cash" as const, reservedNanos: 0, estimatedNanos: 0, tokensReserved: null };
  if (!reservation.id.trim() || !["cash", "subscription"].includes(reservation.billingKind) ||
      !Number.isSafeInteger(reservation.reservedNanos) || reservation.reservedNanos < 0 || reservation.reservedNanos > budget ||
      !Number.isSafeInteger(reservation.estimatedNanos) || reservation.estimatedNanos < 0 || reservation.estimatedNanos > budget ||
      reservation.billingKind === "cash" && reservation.reservedNanos < reservation.estimatedNanos ||
      reservation.billingKind === "subscription" && (reservation.reservedNanos !== 0 ||
        !Number.isSafeInteger(reservation.tokensReserved) || (reservation.tokensReserved ?? 0) <= 0) ||
      reservation.billingKind === "cash" && reservation.tokensReserved !== null || reservation.billingKind !== "cash") {
    throw new Error("Qualification reservation exceeded its capped budget or did not identify cash versus subscription use.");
  }
  const outputs: Array<{ id: string; output?: string; actualDigest?: string }> = [];
  for (const item of prompts) {
    const cachedDigest = capabilityRunCaseDigest(db, assessmentId, item.id);
    const providerJobId = capabilityAssessmentProviderJobId(digest, assessmentId, item.id);
    if (cachedDigest) {
      outputs.push({ id: item.id, actualDigest: cachedDigest });
      continue;
    }
    const output = await input.candidate(item, { runId: assessmentId, providerJobId });
    if (typeof output !== "string" || !output.trim() || output.length > 20_000) throw new Error("Candidate returned an invalid case result.");
    recordCapabilityRunCaseDigest(db, assessmentId, item.id, sha256(output), providerJobId, now);
    outputs.push({ id: item.id, output });
  }
  const measured = await input.measureRunSpend?.() ?? {
    reservedNanos: priorSpentNanos + reservation.reservedNanos,
    estimatedNanos: priorEstimatedNanos + reservation.estimatedNanos,
  };
  if (!Number.isSafeInteger(measured.reservedNanos) || measured.reservedNanos < priorSpentNanos ||
      measured.reservedNanos > approvedBudget || !Number.isSafeInteger(measured.estimatedNanos) ||
      measured.estimatedNanos < priorEstimatedNanos || measured.estimatedNanos > measured.reservedNanos) {
    throw new Error("Qualification provider spend exceeded its durable assessment budget.");
  }
  const expected = db.prepare<[string], { case_id: string; suite: CapabilitySuite; risk_group: string; critical: number;
    prompt: string; expected_digest: string; provenance: "regression" | "held-out" }>(
    `SELECT case_id,suite,risk_group,critical,prompt,expected_digest,provenance FROM agent_capability_cases WHERE scope_hash=?`).all(digest);
  const expectedById = new Map(expected.map(item => [item.case_id, item]));
  // This Judge sees outputs and hidden expected digests, while the candidate only saw prompt records.
  const judged = independentCapabilityJudge(expected.map(item => ({ id: item.case_id, suite: item.suite,
    riskGroup: item.risk_group, critical: item.critical === 1, prompt: item.prompt,
    expectedDigest: item.expected_digest, provenance: item.provenance })), outputs);
  const score = scoreCapabilityCases(judged);
  const origin = input.origin;
  const prior = db.prepare<[string], CapabilityRow>("SELECT * FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (!prior?.corpus_digest) throw new Error("The versioned capability corpus registration was lost.");
  const status: CapabilityStatus = fixture ? "shadow" : score.criticalFailures > 0 ? "suspended"
    : score.passed ? "limited" : "shadow";
  db.transaction(() => {
    db.prepare(`INSERT INTO agent_capability_assessments(id,scope_hash,at,origin,score_json,reservation_id,billing_kind,
      reserved_nanos,estimated_nanos,tokens_reserved,corpus_digest,evaluator_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(assessmentId, digest, now, origin, JSON.stringify(score), reservation.id, reservation.billingKind,
        measured.reservedNanos, measured.estimatedNanos,
        reservation.tokensReserved, prior.corpus_digest,
        capabilityEvaluatorDigest);
    const insert = db.prepare(`INSERT INTO agent_capability_results
      (assessment_id,scope_hash,case_id,expected_digest,actual_digest,passed,provenance) VALUES(?,?,?,?,?,?,?)`);
    for (const item of judged) insert.run(assessmentId, digest, item.id, item.expectedDigest, item.actualDigest,
      item.expectedDigest === item.actualDigest ? 1 : 0, item.provenance);
    const reason = score.passed ? "Case gates passed; verified production outcomes are still required." : score.reasons.join(" ");
    db.prepare(`UPDATE agent_capability_scopes SET status=?,reason=?,assessed_at=?,expires_at=?,production_uses=0,
      failure_checkpoint=(SELECT COALESCE(MAX(sequence),0) FROM agent_capability_failures WHERE scope_hash=?),updated_at=? WHERE scope_hash=?`)
      .run(status === "shadow" ? "unassessed" : status, score.criticalFailures ? "Critical sealed case failed independent review." : reason,
        now, score.passed && !fixture ? now + qualificationExpiryMs : null, digest, now, digest);
    const lifecycleReason = score.criticalFailures ? "Critical sealed case failed independent review."
      : status === "shadow" ? "Fixture assessment is shadow evidence and cannot qualify production work." : reason;
    writeLifecycle(db, digest, status, lifecycleReason, now,
      status === "shadow" || status === "limited" ? now + qualificationExpiryMs : null, 0);
    finishCapabilityAssessmentRun(db, assessmentId, "completed", null, now);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,?,?,?,?)")
    .run(digest, now, prior.status, status, "assessmentCompleted", JSON.stringify({ assessmentId, origin, score }));
  }).immediate();
  return { ...score, scopeDigest: digest, assessmentId, status, origin, billingKind: reservation.billingKind,
    reservedNanos: measured.reservedNanos, estimatedNanos: measured.estimatedNanos,
    tokensReserved: reservation.tokensReserved, corpusDigest: prior.corpus_digest, evaluatorDigest: capabilityEvaluatorDigest };
}

export type VerifiedCapabilityOutcome = {
  scope: CapabilityScope;
  outcomeId: string;
  jobId: string;
  reference: string;
  accepted: boolean;
  settled: boolean;
  reversed: boolean;
  currency: string;
  costCurrency: string;
  revenueNanos: number;
  costNanos: number;
  ownerCorrection: boolean;
  qualityDigest: string;
  evidenceDigest: string;
  failureSeverity?: "critical" | "noncritical";
};

function outcomeGate(scope: CapabilityScope, outcomes: Array<{ accepted: number; settled: number; reversed: number;
  currency: string; cost_currency: string; revenue_nanos: number; cost_nanos: number; owner_correction: number }>):
  { qualified: boolean; reason: string; net: number; corrections: number; currency: string | null } {
  const verified = outcomes.filter(item => item.accepted === 1 && item.settled === 1 && item.reversed === 0);
  // Corrections remain part of the cohort even when the underlying outcome
  // was rejected, refunded, reversed, or never settled.
  const corrections = outcomes.reduce((sum, item) => sum + item.owner_correction, 0);
  const currencies = new Set(outcomes.map(item => `${item.currency}:${item.cost_currency}`));
  if (currencies.size > 1 || outcomes.some(item => item.currency !== item.cost_currency)) {
    return { qualified: false, reason: "Revenue and attributable costs need one reconciled currency or recorded exchange-rate evidence.",
      net: 0, corrections, currency: null };
  }
  const currency = outcomes[0]?.currency ?? null;
  // Count revenue only after settlement, subtract a confirmed reversal, and
  // include all attributable Job costs, including failed and unsettled work.
  const netBig = outcomes.reduce((sum, item) => sum +
    (item.accepted === 1 && item.settled === 1 ? (item.reversed === 1 ? -1n : 1n) * BigInt(item.revenue_nanos) : 0n) -
    BigInt(item.cost_nanos), 0n);
  if (netBig > BigInt(Number.MAX_SAFE_INTEGER) || netBig < BigInt(Number.MIN_SAFE_INTEGER)) {
    return { qualified: false, reason: "Verified net is outside the exact accounting range.", net: 0, corrections, currency };
  }
  const net = Number(netBig);
  if (scope.riskClass === "customer" || scope.riskClass === "financial") {
    if (verified.length < 20) return { qualified: false, reason: `Requires 20 verified settled outcomes (${verified.length}/20).`, net, corrections, currency };
    if (corrections > 1) return { qualified: false, reason: "More than one Owner correction was recorded.", net, corrections, currency };
    if (net <= 0) return { qualified: false, reason: "Verified net after complete costs is not positive.", net, corrections, currency };
    return { qualified: true, reason: "20 verified settled outcomes, complete costs, at most one Owner correction, positive net.", net, corrections, currency };
  }
  if (verified.length < 5) return { qualified: false, reason: `Requires five verified production outcomes (${verified.length}/5).`, net, corrections, currency };
  if (net <= 0) return { qualified: false, reason: "Verified downstream quality and cost evidence is not positive.", net, corrections, currency };
  return { qualified: true, reason: "Verified downstream quality and cost evidence passed.", net, corrections, currency };
}

export function recordVerifiedCapabilityOutcome(db: Database.Database, input: VerifiedCapabilityOutcome, now = Date.now()): CapabilitySummary {
  initializeAgentCapabilities(db);
  const scope = validatedScope(input.scope);
  const digest = capabilityScopeDigest(scope);
  if (input.failureSeverity !== undefined && input.failureSeverity !== "critical" && input.failureSeverity !== "noncritical") {
    throw new Error("Capability failure severity is invalid.");
  }
  for (const value of [input.outcomeId, input.jobId, input.reference, input.qualityDigest, input.evidenceDigest]) {
    if (!validIdentifier(value)) throw new Error("Verified capability outcome requires exact job, reference and evidence identity.");
  }
  for (const value of [input.revenueNanos, input.costNanos]) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Capability outcome costs and receipts must be complete non-negative amounts.");
  }
  if (!/^[A-Z]{3}$/.test(input.currency) || !/^[A-Z]{3}$/.test(input.costCurrency)) {
    throw new Error("Capability outcome revenue and cost need explicit ISO-style currency codes.");
  }
  const job = db.prepare<[string], { state: string; execution_origin: string | null; capability_scope_json: string | null }>(
    "SELECT state,execution_origin,capability_scope_json FROM agent_jobs WHERE id=?").get(input.jobId);
  if (!job || job.state !== "succeeded" || job.execution_origin !== "live" || job.capability_scope_json !== stable(scope) ||
      process.env.ARCHIPELAGO_FIXTURE_URL) throw new Error("Only a successful live Job with the exact pinned capability scope can produce production evidence.");
  const prior = db.prepare<[string], CapabilityRow>("SELECT * FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (!prior) throw new Error("Capability scope has no registered assessment.");
  const assessment = db.prepare<[string], { at: number; origin: string; score_json: string }>(
    "SELECT at,origin,score_json FROM agent_capability_assessments WHERE scope_hash=? ORDER BY at DESC,rowid DESC LIMIT 1").get(digest);
  if (!assessment || assessment.origin !== "live" || !latestPassingLiveAssessment(db, digest)) {
    throw new Error("A live passing independent Judge assessment is required before production evidence can qualify this scope.");
  }
  db.transaction(() => {
    if (db.prepare<[string, string, string], { one: number }>(
      "SELECT 1 AS one FROM agent_capability_outcomes WHERE scope_hash=? AND (job_id=? OR reference=?) LIMIT 1")
      .get(digest, input.jobId, input.reference)) throw new Error("A Job or verified reference can contribute only one outcome to this capability scope.");
    db.prepare(`INSERT INTO agent_capability_outcomes(scope_hash,outcome_id,job_id,reference,accepted,settled,reversed,currency,cost_currency,
      revenue_nanos,cost_nanos,owner_correction,quality_digest,evidence_digest,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(digest, input.outcomeId, input.jobId, input.reference, input.accepted ? 1 : 0, input.settled ? 1 : 0,
        input.reversed ? 1 : 0, input.currency, input.costCurrency, input.revenueNanos, input.costNanos, input.ownerCorrection ? 1 : 0,
        input.qualityDigest, input.evidenceDigest, now);
    const outcomes = db.prepare<[string, number], { accepted: number; settled: number; reversed: number; currency: string; cost_currency: string;
      revenue_nanos: number; cost_nanos: number; owner_correction: number }>("SELECT accepted,settled,reversed,currency,cost_currency,revenue_nanos,cost_nanos,owner_correction FROM agent_capability_outcomes WHERE scope_hash=? AND recorded_at>?")
      .all(digest, assessment.at);
    const gate = outcomeGate(scope, outcomes);
    const nextStatus = prior.status === "suspended" ? "suspended" : gate.qualified ? "qualified"
      : prior.status === "expired" ? "expired" : "limited";
    const expiresAt = nextStatus !== "qualified" ? null : prior.status === "qualified" ? prior.expires_at : now + qualificationExpiryMs;
    db.prepare(`UPDATE agent_capability_scopes SET status=?,reason=?,expires_at=?,production_uses=?,owner_corrections=?,
      net_nanos=?,updated_at=? WHERE scope_hash=?`)
      .run(nextStatus, gate.reason, expiresAt, nextStatus === "qualified" && prior.status !== "qualified" ? 0 : prior.production_uses,
        gate.corrections, gate.net, now, digest);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,?,?,?,?)")
      .run(digest, now, prior.status, nextStatus, "verifiedOutcomeRecorded", JSON.stringify({ outcomeId: input.outcomeId, gate }));
    writeLifecycle(db, digest, nextStatus, gate.reason, now, nextStatus === "qualified" ? expiresAt : null, 0);
  }).immediate();
  const failureSeverity = input.failureSeverity ?? (input.ownerCorrection ? "noncritical" : undefined);
  if (failureSeverity) recordCapabilityFailure(db, input.jobId, failureSeverity, input.evidenceDigest, now);
  return readCapabilitySummary(db, now).find(item => item.digest === digest)!;
}

export function recordCapabilityFailure(db: Database.Database, jobId: string, severity: "critical" | "noncritical",
  evidenceDigest: string, now = Date.now()): CapabilityStatus | undefined {
  initializeAgentCapabilities(db);
  if (!validIdentifier(jobId) || !/^[a-f0-9]{64}$/.test(evidenceDigest)) throw new Error("Capability failure evidence is invalid.");
  const job = db.prepare<[string], { capability_scope_json: string | null; execution_origin: string | null }>(
    "SELECT capability_scope_json,execution_origin FROM agent_jobs WHERE id=?").get(jobId);
  if (!job?.capability_scope_json || job.execution_origin !== "live" || process.env.ARCHIPELAGO_FIXTURE_URL) return undefined;
  const scope = validatedScope(JSON.parse(job.capability_scope_json) as CapabilityScope);
  const owningAgent = db.prepare<[], { value: string }>("SELECT value FROM identity WHERE key='archipelago_id'").get();
  if (owningAgent && owningAgent.value !== scope.agentId) return undefined;
  const digest = capabilityScopeDigest(scope);
  const prior = db.prepare<[string], CapabilityRow>("SELECT * FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (!prior) return undefined;
  let status = prior.status;
  db.transaction(() => {
    db.prepare("INSERT INTO agent_capability_failures(scope_hash,job_id,at,severity,evidence_digest) VALUES(?,?,?,?,?)")
      .run(digest, jobId, now, severity, evidenceDigest);
    const failures = db.prepare<[string, number], { critical: number; noncritical: number }>(
      `SELECT COUNT(DISTINCT CASE WHEN severity='critical' THEN job_id END) AS critical,
        COUNT(DISTINCT CASE WHEN severity='noncritical' THEN job_id END) AS noncritical
       FROM agent_capability_failures WHERE scope_hash=? AND sequence>?`).get(digest, prior.failure_checkpoint)!;
    if (prior.status !== "suspended" && (failures.critical > 0 || failures.noncritical >= 2)) {
      status = "suspended";
      const reason = failures.critical > 0 ? "Critical production capability failure." : "Two noncritical production capability failures.";
      db.prepare("UPDATE agent_capability_scopes SET status='suspended',reason=?,expires_at=NULL,updated_at=? WHERE scope_hash=?")
        .run(reason, now, digest);
      db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,?,'suspended','failureThresholdReached',?)")
        .run(digest, now, prior.status, JSON.stringify({ severity, evidenceDigest, failures }));
      writeLifecycle(db, digest, "suspended", reason, now, null, 0);
    }
  }).immediate();
  return status;
}

export function observeCapabilityScope(db: Database.Database, scope: CapabilityScope, now = Date.now()): string {
  initializeAgentCapabilities(db);
  const digest = capabilityScopeDigest(scope);
  const normalized = stable(validatedScope(scope));
  const prior = db.prepare<[string], { scope_json: string }>(
    "SELECT scope_json FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (prior && prior.scope_json !== normalized) throw new Error("Capability scope digest collision.");
  if (!prior) {
    db.prepare("INSERT INTO agent_capability_scopes(scope_hash,scope_json,status,reason,updated_at) VALUES(?,?,'unassessed','No sealed assessment is registered.',?)")
      .run(digest, normalized, now);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,? ,NULL,'unassessed','scopeObserved','Structured production Job admission')")
      .run(digest, now);
    writeLifecycle(db, digest, "private", "No trusted corpus is registered for this exact scope.", now, null);
  }
  return digest;
}

/** Retire one exact capability scope and start an unqualified, separately reviewed replacement. */
export function replaceCapabilityScope(db: Database.Database, previousInput: CapabilityScope,
  replacementInput: CapabilityScope, reason: string, now = Date.now()): { retiredDigest: string; replacementDigest: string } {
  initializeAgentCapabilities(db);
  const previous = validatedScope(previousInput);
  const replacement = validatedScope(replacementInput);
  if (!validIdentifier(reason) || reason.length > 2_000 || previous.agentId !== replacement.agentId ||
      previous.businessId !== replacement.businessId || previous.task !== replacement.task || previous.riskClass !== replacement.riskClass) {
    throw new Error("A replacement must retain the exact Agent, Business, task and risk scope and include a reason.");
  }
  const retiredDigest = capabilityScopeDigest(previous);
  const replacementDigest = capabilityScopeDigest(replacement);
  if (retiredDigest === replacementDigest) throw new Error("A replacement must have a different pinned scope version.");
  const prior = db.prepare<[string], CapabilityRow>("SELECT * FROM agent_capability_scopes WHERE scope_hash=?").get(retiredDigest);
  if (!prior || prior.scope_json !== stable(previous)) throw new Error("Only the exact observed capability scope can be retired.");
  const oldStatus = readLifecycle(db, retiredDigest, prior).status;
  db.transaction(() => {
    observeCapabilityScope(db, replacement, now);
    const retirementReason = `Retired for replacement ${replacementDigest.slice(0, 16)}: ${reason}`;
    db.prepare("UPDATE agent_capability_scopes SET status='expired',reason=?,expires_at=?,updated_at=? WHERE scope_hash=?")
      .run(retirementReason, now, now, retiredDigest);
    writeLifecycle(db, retiredDigest, "retired", retirementReason, now, null, 0);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,?,?,?,?)")
      .run(retiredDigest, now, oldStatus, "retired", "scopeReplaced", JSON.stringify({ replacementDigest, reason }));
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,? ,NULL,'private','replacementObserved',?)")
      .run(replacementDigest, now, JSON.stringify({ retiredDigest }));
  }).immediate();
  return { retiredDigest, replacementDigest };
}

export function pinCapabilityScope(db: Database.Database, jobId: string, scope: CapabilityScope): void {
  observeCapabilityScope(db, scope);
  initializeAgentCapabilities(db);
  const digest = capabilityScopeDigest(scope);
  let prior = db.prepare<[string], { status: CapabilityStatus; scope_json: string }>(
    "SELECT status,scope_json FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (!prior) {
    const now = Date.now();
    db.prepare("INSERT INTO agent_capability_scopes(scope_hash,scope_json,status,reason,updated_at) VALUES(?,?,'unassessed','No sealed assessment is registered.',?)")
      .run(digest, stable(validatedScope(scope)), now);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,? ,NULL,'unassessed','scopeObserved','Structured production Job admission')")
      .run(digest, now);
    prior = db.prepare<[string], { status: CapabilityStatus; scope_json: string }>(
      "SELECT status,scope_json FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  }
  if (!prior || prior.scope_json !== stable(validatedScope(scope))) throw new Error("Capability scope digest collision.");
  const normalized = stable(validatedScope(scope));
  const changed = db.prepare("UPDATE agent_jobs SET capability_scope_json=? WHERE id=? AND state='queued'")
    .run(normalized, jobId).changes;
  if (changed !== 1) {
    const current = db.prepare<[string], { capability_scope_json: string | null }>(
      "SELECT capability_scope_json FROM agent_jobs WHERE id=?").get(jobId);
    if (!current || current.capability_scope_json !== normalized) throw new Error("Capability scope cannot be changed after Job admission.");
  }
}

/** Read-only counterpart to Job admission, used before reserving Business work to an Agent. */
export function capabilityDispatchAvailable(db: Database.Database, inputScope: CapabilityScope, now = Date.now(),
  dispatchClass: "speculative" | "routine" | "reconciliation" | "obligation" = "routine"): boolean {
  if (process.env.ARCHIPELAGO_FIXTURE_URL) return false;
  const scope = validatedScope(inputScope);
  const digest = capabilityScopeDigest(scope);
  const row = db.prepare<[string], CapabilityRow>("SELECT * FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (!row || row.scope_json !== stable(scope)) return false;
  const status = lifecycleStatusAt(scope, row, readLifecycle(db, digest, row), now);
  if (status === "suspended" || status === "expired") {
    return dispatchClass === "reconciliation" || dispatchClass === "obligation";
  }
  if (status === "limited") {
    const pilotLimit = scope.riskClass === "customer" || scope.riskClass === "financial" ? 20 : 5;
    return row.production_uses < pilotLimit && latestPassingLiveAssessment(db, digest);
  }
  return status === "qualified" && (row.expires_at === null || row.expires_at > now) &&
    row.production_uses < maxProductionUses;
}

/** Recheck a pinned scope immediately before an Agent starts or resumes an effect. */
export function capabilityEffectAdmissible(db: Database.Database, jobId: string, now = Date.now(),
  dispatchClass: "speculative" | "routine" | "reconciliation" | "obligation" = "routine"): boolean {
  ensureCapabilityColumn(db);
  const job = db.prepare<[string], { capability_scope_json: string | null }>(
    "SELECT capability_scope_json FROM agent_jobs WHERE id=?").get(jobId);
  if (!job?.capability_scope_json) return true;
  if (process.env.ARCHIPELAGO_FIXTURE_URL) return false;
  let scope: CapabilityScope;
  try { scope = validatedScope(JSON.parse(job.capability_scope_json) as CapabilityScope); }
  catch { return false; }
  const owner = db.prepare<[], { value: string }>("SELECT value FROM identity WHERE key='archipelago_id'").get();
  if (owner && owner.value !== scope.agentId) return false;
  const digest = capabilityScopeDigest(scope);
  const row = db.prepare<[string], CapabilityRow>("SELECT * FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (!row || row.scope_json !== stable(scope)) return false;
  const status = lifecycleStatusAt(scope, row, readLifecycle(db, digest, row), now);
  if (status === "suspended") return dispatchClass === "reconciliation" || dispatchClass === "obligation";
  if (status === "qualified") return (row.expires_at === null || row.expires_at > now) && row.production_uses < maxProductionUses;
  if (status === "limited") {
    const pilotLimit = scope.riskClass === "customer" || scope.riskClass === "financial" ? 20 : 5;
    return row.production_uses < pilotLimit && latestPassingLiveAssessment(db, digest);
  }
  if (status !== "expired") return false;
  if (dispatchClass === "reconciliation" || dispatchClass === "obligation") return true;
  const cohortEndedByUseLimit = row.reason === "20 production uses reached; reassessment is required." ||
    /^Bounded \d+-use production cohort ended; reassessment is required\.$/.test(row.reason ?? "");
  if (!cohortEndedByUseLimit) return false;
  const admissions = db.prepare<[string], { kind: string; evidence: string }>(
    "SELECT kind,evidence FROM agent_capability_events WHERE scope_hash=? ORDER BY sequence DESC LIMIT 100").all(digest);
  return admissions.some(event => event.kind === "productionUseClaimed" && event.evidence === jobId ||
    event.kind === "limitedPilotUseClaimed" && (() => {
      try { return (JSON.parse(event.evidence) as { jobId?: string }).jobId === jobId; } catch { return false; }
    })());
}

export function admitCapabilityJob(db: Database.Database, jobId: string, now = Date.now(),
  dispatchClass: "speculative" | "routine" | "reconciliation" | "obligation" = "routine"): { allowed: boolean; reason?: string } {
  ensureCapabilityColumn(db);
  expireCapabilityScopes(db, now);
  const job = db.prepare<[string], { capability_scope_json: string | null }>(
    "SELECT capability_scope_json FROM agent_jobs WHERE id=?").get(jobId);
  if (!job?.capability_scope_json) return { allowed: true };
  if (process.env.ARCHIPELAGO_FIXTURE_URL) return { allowed: false, reason: "Fixture mode cannot dispatch production capability work." };
  let scope: CapabilityScope;
  try { scope = validatedScope(JSON.parse(job.capability_scope_json) as CapabilityScope); }
  catch { return { allowed: false, reason: "Pinned capability scope is invalid." }; }
  const owningAgent = db.prepare<[], { value: string }>("SELECT value FROM identity WHERE key='archipelago_id'").get();
  if (owningAgent && owningAgent.value !== scope.agentId) return { allowed: false, reason: "Pinned capability scope belongs to another Agent." };
  const digest = capabilityScopeDigest(scope);
  const row = db.prepare<[string], CapabilityRow>("SELECT * FROM agent_capability_scopes WHERE scope_hash=?").get(digest);
  if (!row || row.scope_json !== stable(scope)) return { allowed: false, reason: "Pinned capability scope has no exact assessment." };
  let status = readLifecycle(db, digest, row).status;
  const alreadyAdmitted = db.prepare<[string], { kind: string; evidence: string }>(
    "SELECT kind,evidence FROM agent_capability_events WHERE scope_hash=? AND kind IN ('productionUseClaimed','limitedPilotUseClaimed')").all(digest)
    .some(event => event.kind === "productionUseClaimed" && event.evidence === jobId ||
      event.kind === "limitedPilotUseClaimed" && (() => {
        try { return (JSON.parse(event.evidence) as { jobId?: string }).jobId === jobId; } catch { return false; }
      })());
  if (alreadyAdmitted && status === "expired" && /production uses reached/u.test(row.reason ?? "")) {
    return { allowed: true };
  }
  if (status === "qualified" && row.expires_at !== null && row.expires_at <= now) {
    db.prepare("UPDATE agent_capability_scopes SET status='expired',reason=?,updated_at=? WHERE scope_hash=? AND status='qualified'")
      .run("30-day assessment window ended; reassessment is required.", now, digest);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,'qualified','expired','timeLimitReached',?)")
      .run(digest, now, "30-day assessment window ended");
    writeLifecycle(db, digest, "expired", "30-day assessment window ended; reassessment is required.", now, now, 0);
    status = "expired";
  }
  if (alreadyAdmitted && (status === "qualified" || status === "limited")) return { allowed: true };
  if (status === "qualified" && row.production_uses >= maxProductionUses) {
    db.prepare("UPDATE agent_capability_scopes SET status='expired',reason=?,expires_at=?,updated_at=? WHERE scope_hash=?")
      .run("20 production uses reached; reassessment is required.", now, now, digest);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,'qualified','expired','useLimitReached',?)")
      .run(digest, now, JSON.stringify({ productionUses: row.production_uses }));
    writeLifecycle(db, digest, "expired", "20 production uses reached; reassessment is required.", now, now, 0);
    status = "expired";
  }
  if ((status === "suspended" || status === "expired") &&
      (dispatchClass === "reconciliation" || dispatchClass === "obligation")) {
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,?,?,?,?)")
      .run(digest, now, status, status, "protectedReconciliationAdmitted", jobId);
    return { allowed: true };
  }
  if (status === "limited") {
    if (process.env.ARCHIPELAGO_FIXTURE_URL || !latestPassingLiveAssessment(db, digest)) {
      return { allowed: false, reason: "A live passing Judge assessment is required before the bounded production pilot." };
    }
    const pilotLimit = scope.riskClass === "customer" || scope.riskClass === "financial" ? 20 : 5;
    if (row.production_uses >= pilotLimit) {
      db.prepare("UPDATE agent_capability_scopes SET status='expired',reason=?,expires_at=?,updated_at=? WHERE scope_hash=? AND status='limited'")
        .run(`Bounded ${pilotLimit}-use production cohort ended; reassessment is required.`, now, now, digest);
      db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,'limited','expired','pilotCohortComplete',?)")
        .run(digest, now, JSON.stringify({ jobId, pilotLimit }));
      writeLifecycle(db, digest, "expired", `Bounded ${pilotLimit}-use production cohort ended; reassessment is required.`, now, now, 0);
      return { allowed: false, reason: "The bounded production evidence cohort is complete." };
    }
    const nextUse = row.production_uses + 1;
    const nextStatus = nextUse >= pilotLimit ? "expired" : "limited";
    db.prepare("UPDATE agent_capability_scopes SET status=?,reason=?,expires_at=?,production_uses=?,updated_at=? WHERE scope_hash=? AND status='limited'")
      .run(nextStatus, nextStatus === "expired" ? `Bounded ${pilotLimit}-use production cohort ended; reassessment is required.` : row.reason,
        nextStatus === "expired" ? now : null, nextUse, now, digest);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,?,?,?,?)")
      .run(digest, now, "limited", nextStatus, "limitedPilotUseClaimed", JSON.stringify({ jobId, use: nextUse, pilotLimit }));
    if (nextStatus === "expired") writeLifecycle(db, digest, "expired",
      `Bounded ${pilotLimit}-use production cohort ended; reassessment is required.`, now, now, 0);
    return { allowed: true };
  }
  if (status !== "qualified") return { allowed: false, reason: row.reason ?? `Capability scope is ${status}.` };
  const nextUse = row.production_uses + 1;
  if (nextUse >= maxProductionUses) {
    db.prepare("UPDATE agent_capability_scopes SET status='expired',reason=?,expires_at=?,production_uses=?,updated_at=? WHERE scope_hash=? AND status='qualified'")
      .run("20 production uses reached; reassessment is required.", now, nextUse, now, digest);
    db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,'qualified','expired','useLimitReached',?)")
      .run(digest, now, JSON.stringify({ productionUses: nextUse }));
    writeLifecycle(db, digest, "expired", "20 production uses reached; reassessment is required.", now, now, 0);
  } else {
    db.prepare("UPDATE agent_capability_scopes SET production_uses=?,updated_at=? WHERE scope_hash=? AND status='qualified'")
      .run(nextUse, now, digest);
  }
  db.prepare("INSERT INTO agent_capability_events(scope_hash,at,from_status,to_status,kind,evidence) VALUES(?,?,'qualified','qualified','productionUseClaimed',?)")
    .run(digest, now, jobId);
  return { allowed: true };
}

export function readCapabilitySummary(db: Database.Database, now = Date.now()): CapabilitySummary[] {
  const exists = db.prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type='table' AND name='agent_capability_scopes'").get();
  if (!exists) return [];
  const rows = db.prepare<[], CapabilityRow>("SELECT * FROM agent_capability_scopes ORDER BY scope_json").all();
  const latest = db.prepare<[string], { at: number; origin: "live" | "fixture" | "mixed"; billing_kind: "cash" | "subscription";
    tokens_reserved: number | null; reserved_nanos: number; estimated_nanos: number; corpus_digest: string; evaluator_digest: string }>(
    "SELECT at,origin,billing_kind,tokens_reserved,reserved_nanos,estimated_nanos,corpus_digest,evaluator_digest FROM agent_capability_assessments WHERE scope_hash=? ORDER BY at DESC,rowid DESC LIMIT 1");
  const lifecycleExists = db.prepare<[], { name: string }>(
    "SELECT name FROM sqlite_schema WHERE type='table' AND name='agent_capability_lifecycle'").get();
  const lifecycle = lifecycleExists ? db.prepare<[string], LifecycleRow & { retry_count?: number }>(
    "SELECT status,reason,next_assessment_at,retry_count FROM agent_capability_lifecycle WHERE scope_hash=?") : undefined;
  const cases = db.prepare<[string], { suite: CapabilitySuite; critical: number; expected_digest: string | null; actual_digest: string | null }>(
    `SELECT c.suite,c.critical,r.expected_digest,r.actual_digest FROM agent_capability_cases c
     LEFT JOIN agent_capability_results r ON r.scope_hash=c.scope_hash AND r.case_id=c.case_id AND r.assessment_id=(
       SELECT id FROM agent_capability_assessments WHERE scope_hash=c.scope_hash ORDER BY at DESC,rowid DESC LIMIT 1)
     WHERE c.scope_hash=?`);
  const outcomes = db.prepare<[string, number], { count: number; corrections: number; currencies: number;
    currency: string | null; cost_currency: string | null }>(
    `SELECT COALESCE(SUM(CASE WHEN accepted=1 AND settled=1 AND reversed=0 THEN 1 ELSE 0 END),0) AS count,
      COALESCE(SUM(owner_correction),0) AS corrections,COUNT(DISTINCT currency||':'||cost_currency) AS currencies,
      MIN(currency) AS currency,MIN(cost_currency) AS cost_currency
     FROM agent_capability_outcomes WHERE scope_hash=? AND recorded_at>?`);
  return rows.map(row => {
    const scope = JSON.parse(row.scope_json) as CapabilityScope;
    const result = cases.all(row.scope_hash);
    const passed = result.filter(item => item.expected_digest && item.expected_digest === item.actual_digest).length;
    const assessment = latest.get(row.scope_hash);
    const currentLifecycle = lifecycle?.get(row.scope_hash);
    const cohort = outcomes.get(row.scope_hash, assessment?.at ?? -1)!;
    const storedStatus: CapabilityStatus = currentLifecycle && capabilityStatuses.has(currentLifecycle.status)
      ? currentLifecycle.status : capabilityStatuses.has(row.status) ? row.status : "unassessed";
    const scopeLimit = scope.riskClass === "customer" || scope.riskClass === "financial" ? 20 : 5;
    const effectiveStatus = ["limited", "qualified"].includes(storedStatus) &&
      (row.expires_at !== null && row.expires_at <= now || row.production_uses >= (storedStatus === "qualified" ? maxProductionUses : scopeLimit))
      ? "expired" : storedStatus;
    return {
      digest: row.scope_hash,
      scope,
      status: effectiveStatus,
      reason: currentLifecycle?.reason ?? row.reason,
      assessedAt: row.assessed_at,
      expiresAt: row.expires_at,
      nextReassessmentAt: currentLifecycle?.next_assessment_at ?? null,
      productionUses: row.production_uses,
      evidenceOutcomes: cohort.count,
      ownerCorrections: row.owner_corrections,
      netNanos: row.net_nanos,
      netCurrency: cohort.currencies === 1 && cohort.currency === cohort.cost_currency ? cohort.currency : null,
      cases: { total: result.length, passed, regression: result.filter(item => item.suite === "regression").length,
        sealed: result.filter(item => item.suite === "sealed").length,
        criticalFailures: result.filter(item => item.critical === 1 && item.expected_digest && item.expected_digest !== item.actual_digest).length },
      corpusDigest: row.corpus_digest,
      evaluatorDigest: assessment?.evaluator_digest ?? null,
      lastAssessmentOrigin: assessment?.origin ?? null,
      lastAssessmentBilling: assessment?.billing_kind ?? null,
      lastAssessmentTokens: assessment?.tokens_reserved ?? null,
      lastAssessmentReservedNanos: assessment?.reserved_nanos ?? null,
      lastAssessmentEstimatedNanos: assessment?.estimated_nanos ?? null,
    };
  });
}
