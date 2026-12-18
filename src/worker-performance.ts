import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { isAgentId } from "./fleet-paths.js";
import { workerResponsibility, workerResponsibilityInLedger, withTeamLock } from "./team-ownership.js";
import { conversationJobPrefix } from "./state/jobs.js";
import { readDelegationAgent } from "./conversations/delegation-records.js";
import { storedQualitySource, verifyQuality } from "./conversations/delegation-quality.js";
import { privateRead, privateWrite } from "./private-storage.js";
import { jobAttempts } from "./state/provider-usage.js";

const performanceDimensions = ["contribution", "quality", "completion", "costEfficiency", "reliability", "usefulLearning"] as const;
export type PerformanceDimension = typeof performanceDimensions[number];

export type PerformanceMetrics = Record<PerformanceDimension, number | null>;
export type AssignmentKind = "commercial" | "quality-assurance" | "operations";
export type RemediationAction = "improvement" | "reassignment";

export type WorkerPerformanceEvidenceInput = {
  managerId: string;
  workerId: string;
  assignmentId: string;
  role: string;
  assignmentKind: AssignmentKind;
  evidenceReference: string;
};

export type WorkerPerformanceEvidence = Omit<WorkerPerformanceEvidenceInput, "managerId" | "assignmentId" | "evidenceReference"> & {
  comparable: boolean;
  observedAt: number;
  metrics: PerformanceMetrics;
  assignmentReferenceHash: string;
  evidenceReferenceHash: string;
};

export type WorkerRemediation = {
  id: string;
  action: RemediationAction;
  startedAt: number;
  reviewAfter: number;
  reviewDue: boolean;
  evidenceReferenceHash: string;
};

export type WorkerPerformanceAssessment =
  | { status: "insufficient"; workerId: string; role: string; assignmentKind: AssignmentKind;
      preventedErrors: number; score: null; weights: Record<PerformanceDimension, number>; dimensionScores: PerformanceMetrics; assignmentCount: number;
      requiredAssignments: number; remediationHistory: WorkerRemediation[]; missingSources: Partial<Record<PerformanceDimension, string>> }
  | { status: "healthy" | "needs-remediation" | "monitoring"; workerId: string; role: string; assignmentKind: AssignmentKind;
      preventedErrors: number; score: number; weights: Record<PerformanceDimension, number>; dimensionScores: PerformanceMetrics; assignmentCount: number;
      requiredAssignments: number; remediationHistory: WorkerRemediation[]; missingSources: Partial<Record<PerformanceDimension, string>> };

const requiredAssignments = 3;
const minimumWeightedMetricCoverage = 0.6;
const reviewPeriodMs = 90 * 24 * 60 * 60 * 1000;
const defaultWeights: Record<PerformanceDimension, number> = {
  contribution: 0.30, quality: 0.25, completion: 0.15, costEfficiency: 0.15, reliability: 0.10, usefulLearning: 0.05,
};
const qualityWeights: Record<PerformanceDimension, number> = {
  contribution: 0.05, quality: 0.50, completion: 0.20, costEfficiency: 0.10, reliability: 0.10, usefulLearning: 0.05,
};
const operationsWeights: Record<PerformanceDimension, number> = {
  contribution: 0.15, quality: 0.25, completion: 0.20, costEfficiency: 0.15, reliability: 0.15, usefulLearning: 0.10,
};
const missingSourceReasons: Record<PerformanceDimension, string> = {
  contribution: "No Worker-attributed contribution source is recorded.",
  quality: "No deterministic quality verification is linked to this assignment.",
  completion: "Completion is derived from the recorded assignment outcome.",
  costEfficiency: "No matching owner cost target and complete reported Worker usage are available.",
  reliability: "Recorded failures do not distinguish Worker faults from provider or upstream failures.",
  usefulLearning: "No verified improvement after a linked revision is available.",
};

function schema(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_performance_evidence (
    workerId TEXT NOT NULL, managerId TEXT, responsibilityRevision INTEGER, assignmentId TEXT, evidenceKeyId TEXT,
    assignmentReferenceHash TEXT NOT NULL, role TEXT NOT NULL,
    assignmentKind TEXT NOT NULL CHECK(assignmentKind IN ('commercial','quality-assurance','operations')),
    comparable INTEGER NOT NULL CHECK(comparable IN (0,1)), observedAt INTEGER NOT NULL,
    metrics TEXT NOT NULL, evidenceReferenceHash TEXT NOT NULL,
    evidenceSource TEXT NOT NULL DEFAULT 'caller-asserted' CHECK(evidenceSource IN ('caller-asserted','delegation-outcome-v1')),
    PRIMARY KEY(workerId, assignmentReferenceHash)
  );
  CREATE INDEX IF NOT EXISTS worker_performance_window ON worker_performance_evidence(workerId, observedAt);
  CREATE TABLE IF NOT EXISTS worker_performance_remediation (
    id TEXT PRIMARY KEY, workerId TEXT NOT NULL, managerId TEXT NOT NULL, responsibilityRevision INTEGER, evidenceKeyId TEXT,
    action TEXT NOT NULL CHECK(action IN ('improvement','reassignment')),
    startedAt INTEGER NOT NULL, reviewAfter INTEGER NOT NULL CHECK(reviewAfter > startedAt),
    evidenceReferenceHash TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS worker_remediation_history ON worker_performance_remediation(workerId, startedAt)`);
  const evidenceColumns = new Set(db.prepare<[], { name: string }>(
    "PRAGMA table_info(worker_performance_evidence)").all().map(column => column.name));
  if (!evidenceColumns.has("managerId")) db.exec("ALTER TABLE worker_performance_evidence ADD COLUMN managerId TEXT");
  if (!evidenceColumns.has("responsibilityRevision")) db.exec("ALTER TABLE worker_performance_evidence ADD COLUMN responsibilityRevision INTEGER");
  if (!evidenceColumns.has("assignmentId")) db.exec("ALTER TABLE worker_performance_evidence ADD COLUMN assignmentId TEXT");
  if (!evidenceColumns.has("evidenceKeyId")) db.exec("ALTER TABLE worker_performance_evidence ADD COLUMN evidenceKeyId TEXT");
  if (!evidenceColumns.has("evidenceSource")) {
    db.exec("ALTER TABLE worker_performance_evidence ADD COLUMN evidenceSource TEXT NOT NULL DEFAULT 'caller-asserted'");
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS worker_performance_assignment
    ON worker_performance_evidence(workerId,managerId,responsibilityRevision,assignmentId)`);
  const remediationColumns = new Set(db.prepare<[], { name: string }>(
    "PRAGMA table_info(worker_performance_remediation)").all().map(column => column.name));
  if (!remediationColumns.has("responsibilityRevision")) {
    db.exec("ALTER TABLE worker_performance_remediation ADD COLUMN responsibilityRevision INTEGER");
  }
  if (!remediationColumns.has("evidenceKeyId")) db.exec("ALTER TABLE worker_performance_remediation ADD COLUMN evidenceKeyId TEXT");
}

function performanceKey(): { key: Buffer; keyId: string } {
  const saved = privateRead("worker-performance.key");
  let key: Buffer;
  if (saved) {
    key = Buffer.from(saved, "base64url");
    if (key.length !== 32 || key.toString("base64url") !== saved) throw new Error("Worker performance key is invalid.");
  } else {
    key = randomBytes(32);
    privateWrite("worker-performance.key", key.toString("base64url"));
  }
  return { key, keyId: createHash("sha256").update(key).digest("hex") };
}

function digest(secret: Buffer, value: string): string {
  return createHmac("sha256", secret).update(value).digest("hex");
}

function requireAuthoritativeAssignment(managerId: string, workerId: string, assignmentId: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(assignmentId)) {
    throw new Error("Worker performance evidence must reference an authoritative assignment.");
  }
  const found = readDelegationAgent(managerId, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_delegations'").get()) return false;
    return db.prepare<[string, string], { state: string; updatedAt: number; resolution: string | null }>(`SELECT state,updatedAt,resolution FROM chief_delegations
      WHERE id=? AND workerId=? AND requestedBy='chief' AND parentId IS NULL`)
      .get(assignmentId, workerId);
  });
  if (!found || (found.state !== "succeeded" && found.state !== "failed") || found.resolution !== null ||
      !Number.isSafeInteger(found.updatedAt) || found.updatedAt < 0) {
    throw new Error("Worker performance evidence must reference a confirmed assignment outcome.");
  }
  return found;
}

function validMetrics(metrics: unknown): metrics is PerformanceMetrics {
  return !!metrics && typeof metrics === "object" && !Array.isArray(metrics) &&
    Object.keys(metrics).length === performanceDimensions.length &&
    performanceDimensions.every(dimension => {
      if (!Object.hasOwn(metrics, dimension)) return false;
      const value: unknown = Object.getOwnPropertyDescriptor(metrics, dimension)?.value;
      return value === null || typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
    });
}

type ValidatedEvidence = WorkerPerformanceEvidence & { assignmentId: string };

function publicEvidence({ assignmentId: _assignmentId, ...evidence }: ValidatedEvidence): WorkerPerformanceEvidence {
  return evidence;
}

function validate({
  input, managerId, responsibilityRevision, secret, outcome,
}: {
  input: WorkerPerformanceEvidenceInput;
  managerId: string;
  responsibilityRevision: number;
  secret: Buffer;
  outcome: { state: string; updatedAt: number };
}): ValidatedEvidence {
  if (!isAgentId(input.managerId) || !isAgentId(input.workerId) ||
      typeof input.role !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(input.role) ||
      !["commercial", "quality-assurance", "operations"].includes(input.assignmentKind) ||
      typeof input.assignmentId !== "string" ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(input.assignmentId) ||
      typeof input.evidenceReference !== "string" || !input.evidenceReference.trim()) {
    throw new Error("Worker performance evidence is invalid.");
  }
  return {
    workerId: input.workerId,
    assignmentId: input.assignmentId,
    role: input.role,
    assignmentKind: input.assignmentKind,
    comparable: true,
    observedAt: outcome.updatedAt,
    assignmentReferenceHash: digest(secret, JSON.stringify([
      "assignment", input.workerId, managerId, responsibilityRevision, input.assignmentId,
    ])),
    metrics: {
      contribution: null, quality: null, completion: outcome.state === "succeeded" ? 1 : 0,
      costEfficiency: null, reliability: null, usefulLearning: null,
    },
    evidenceReferenceHash: digest(secret, JSON.stringify([
      "evidence", input.workerId, managerId, responsibilityRevision, input.evidenceReference,
    ])),
  };
}

function weightsFor(kind: AssignmentKind): Record<PerformanceDimension, number> {
  switch (kind) {
    case "commercial": return defaultWeights;
    case "quality-assurance": return qualityWeights;
    case "operations": return operationsWeights;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

export function recordWorkerPerformance(input: WorkerPerformanceEvidenceInput): WorkerPerformanceEvidence {
  if (!isAgentId(input.managerId) || !isAgentId(input.workerId)) {
    throw new Error("Worker performance evidence is invalid.");
  }
  if (workerResponsibility(input.workerId).managerId !== input.managerId) {
    throw new Error("Only the responsible Chief may record Worker performance.");
  }
  return withTeamLock(db => {
    schema(db);
    const current = workerResponsibilityInLedger(db, input.workerId);
    if (current.managerId !== input.managerId) throw new Error("Only the responsible Chief may record Worker performance.");
    const outcome = requireAuthoritativeAssignment(input.managerId, input.workerId, input.assignmentId);
    const secret = performanceKey();
    const evidence = validate({
      input, managerId: current.managerId, responsibilityRevision: current.revision, secret: secret.key, outcome,
    });
    const prior = db.prepare<[string, string, number, string], {
      role: string; assignmentKind: AssignmentKind; comparable: number; observedAt: number;
      metrics: string; assignmentReferenceHash: string; evidenceReferenceHash: string; evidenceKeyId: string | null;
      evidenceSource: string;
    }>(`SELECT role,assignmentKind,comparable,observedAt,metrics,evidenceReferenceHash,assignmentReferenceHash,evidenceKeyId,evidenceSource
      FROM worker_performance_evidence
      WHERE workerId=? AND managerId=? AND responsibilityRevision=? AND assignmentId=?`)
      .get(input.workerId, current.managerId, current.revision, evidence.assignmentId);
    const serializedMetrics = JSON.stringify(evidence.metrics);
    if (prior && prior.evidenceSource !== "delegation-outcome-v1") {
      throw new Error("Legacy Worker performance evidence has no verifiable assignment outcome.");
    }
    if (prior && (prior.role !== evidence.role || prior.assignmentKind !== evidence.assignmentKind ||
        prior.comparable !== Number(evidence.comparable) || prior.observedAt !== evidence.observedAt ||
        prior.metrics !== serializedMetrics)) {
      throw new Error("Assignment evidence is already recorded with different facts.");
    }
    if (prior) {
      // A changed key fingerprint means the old evidence reference cannot be verified after restore.
      if (prior.evidenceKeyId === secret.keyId && prior.evidenceReferenceHash !== evidence.evidenceReferenceHash) {
        throw new Error("Assignment evidence is already recorded with a different evidence reference.");
      }
      return {
        ...publicEvidence(evidence),
        assignmentReferenceHash: prior.assignmentReferenceHash,
        evidenceReferenceHash: prior.evidenceReferenceHash,
      };
    }
    db.prepare(`INSERT INTO worker_performance_evidence
      (workerId,managerId,responsibilityRevision,assignmentId,evidenceKeyId,assignmentReferenceHash,role,assignmentKind,comparable,observedAt,metrics,evidenceReferenceHash,evidenceSource)
      VALUES (@workerId,@managerId,@responsibilityRevision,@assignmentId,@evidenceKeyId,@assignmentReferenceHash,@role,@assignmentKind,@comparable,@observedAt,@metrics,@evidenceReferenceHash,'delegation-outcome-v1')`)
      .run({ ...evidence, managerId: current.managerId, responsibilityRevision: current.revision, evidenceKeyId: secret.keyId,
        comparable: Number(evidence.comparable), metrics: serializedMetrics });
    return publicEvidence(evidence);
  });
}

export function recordWorkerRemediation(input: {
  managerId: string;
  workerId: string;
  action: RemediationAction;
  startedAt: number;
  reviewAfter: number;
  evidenceReference: string;
}): WorkerRemediation {
  if (!isAgentId(input.managerId) || !isAgentId(input.workerId) ||
      !["improvement", "reassignment"].includes(input.action) ||
      typeof input.evidenceReference !== "string" || !input.evidenceReference.trim()) {
    throw new Error("Worker remediation evidence is invalid.");
  }
  if (!Number.isSafeInteger(input.startedAt) || !Number.isSafeInteger(input.reviewAfter) ||
      input.reviewAfter <= input.startedAt) {
    throw new Error("Worker remediation review window is invalid.");
  }
  return withTeamLock(db => {
    schema(db);
    const current = workerResponsibilityInLedger(db, input.workerId);
    if (current.managerId !== input.managerId) throw new Error("Only the responsible Chief may record Worker remediation.");
    const secret = performanceKey();
    const evidenceReferenceHash = digest(secret.key, JSON.stringify([
      "remediation-evidence", input.workerId, current.managerId, current.revision, input.evidenceReference,
    ]));
    const prior = db.prepare<[string, string, number, RemediationAction, number, number], {
      id: string; evidenceReferenceHash: string; evidenceKeyId: string | null;
    }>(`SELECT id,evidenceReferenceHash,evidenceKeyId FROM worker_performance_remediation
      WHERE workerId=? AND managerId=? AND responsibilityRevision=? AND action=? AND startedAt=? AND reviewAfter=?`)
      .get(input.workerId, current.managerId, current.revision, input.action, input.startedAt, input.reviewAfter);
    if (prior) {
      if (prior.evidenceKeyId === secret.keyId && prior.evidenceReferenceHash !== evidenceReferenceHash) {
        throw new Error("Remediation is already recorded with a different evidence reference.");
      }
      return {
        id: prior.id, action: input.action, startedAt: input.startedAt, reviewAfter: input.reviewAfter,
        reviewDue: input.reviewAfter <= Date.now(), evidenceReferenceHash: prior.evidenceReferenceHash,
      };
    }
    const remediation: WorkerRemediation = {
      id: randomUUID(), action: input.action, startedAt: input.startedAt, reviewAfter: input.reviewAfter,
      reviewDue: input.reviewAfter <= Date.now(), evidenceReferenceHash,
    };
    db.prepare(`INSERT INTO worker_performance_remediation
      (id,workerId,managerId,responsibilityRevision,evidenceKeyId,action,startedAt,reviewAfter,evidenceReferenceHash)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(remediation.id, input.workerId, input.managerId, current.revision, secret.keyId,
      remediation.action, remediation.startedAt, remediation.reviewAfter, remediation.evidenceReferenceHash);
    return remediation;
  });
}

// Read the Chief's committed assignment and the reconciled Worker outcome together.
// A quality check is fixed before dispatch and is never supplied with a score.
function observedAssignments(managerId: string, workerId: string, revision: number, cutoff: number, now: number) {
  return readDelegationAgent(managerId, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='delegation_quality_checks'").get()) return [];
    const rows = db.prepare<[number, string, string, number, number, number], {
      id: string; workerJobId: string; role: string; workload: string; state: string; error: string | null; output: string | null; revisionOutput: string | null; observedAt: number;
    }>(`SELECT d.id,d.workerJobId,o.role,o.workload,d.state,d.error,d.output,o.workerEventAt AS observedAt,
        (SELECT c.output FROM chief_delegations c JOIN delegation_observations co ON co.delegationId=c.id
         WHERE c.parentId=d.id AND c.workerId=d.workerId AND c.workIdentity=d.workIdentity
           AND c.requestedBy='chief' AND c.state='succeeded' AND c.resolution IS NULL
           AND co.workerEventAt BETWEEN o.workerEventAt AND ?) AS revisionOutput
      FROM chief_delegations d JOIN delegation_observations o ON o.delegationId=d.id
      JOIN chief_messages m ON ? || m.id=d.originJobId AND m.conversationId=d.originConversationId
      WHERE d.workerId=? AND m.teamRevision>=? AND o.role IS NOT NULL AND o.workload IS NOT NULL AND d.requestedBy='chief' AND d.parentId IS NULL
        AND d.resolution IS NULL AND d.state IN ('succeeded','failed') AND o.workerEventAt BETWEEN ? AND ?
        ORDER BY o.workerEventAt DESC,d.id DESC`).all(now, conversationJobPrefix(managerId), workerId, revision, cutoff, now);
    return rows.map(row => {
      const source = storedQualitySource(db, row.id);
      const rejected = row.error === "Source verification rejected the proposed corrections.";
      const verified = source && (row.state === "succeeded" || rejected) && row.output !== null
        ? verifyQuality(source, row.output) : null;
      const revised = source && verified && row.revisionOutput ? verifyQuality(source, row.revisionOutput) : null;
      const quality = verified?.quality ?? null;
      const correct = Math.max(verified?.valid ? verified.correct : 0, revised?.valid ? revised.correct : 0);
      const usefulLearning = revised && verified ? Number(revised.quality > verified.quality) : null;
      const assignmentKind: AssignmentKind = row.role === "quality-assurance" ? "quality-assurance"
        : row.role === "commercial" ? "commercial" : "operations";
      // A verified operational deliverable contributes to the assigned work.
      // Commercial contribution requires independently settled financial evidence.
      const contribution = assignmentKind === "operations" && verified ? Number(verified.valid) : null;
      let costEfficiency: number | null = null;
      const target = source?.costTarget;
      if (target && target.role === row.role && target.workload === row.workload &&
          Number.isSafeInteger(target.nanos) && target.nanos > 0) {
        try {
          const attempts = readDelegationAgent(workerId, workerDb => jobAttempts(workerDb, row.workerJobId));
          // OpenRouter reports actual costs. Other providers may record estimates
          // until a separate reconciliation establishes the charge.
          if (attempts.length && attempts.every(attempt => attempt.provider === "openrouter" &&
              attempt.status === "actual" && attempt.answered === 1 && attempt.requestId !== null &&
              attempt.costNanos !== null && Number.isSafeInteger(attempt.costNanos) && attempt.costNanos >= 0)) {
            const cost = attempts.reduce((sum, attempt) => sum + (attempt.costNanos ?? 0), 0);
            if (Number.isSafeInteger(cost)) costEfficiency = cost <= target.nanos ? 1 : target.nanos / cost;
          }
        } catch { /* Unavailable usage cannot establish cost efficiency. */ }
      }
      return { id: row.id, role: row.role, workload: row.workload, assignmentKind, observedAt: row.observedAt,
        preventedErrors: correct, metrics: { contribution, quality, completion: row.state === "succeeded" ? 1 : 0,
          costEfficiency, reliability: null, usefulLearning } satisfies PerformanceMetrics };
    });
  });
}

export function assessWorkerPerformance(input: { managerId: string; workerId: string; now?: number }): WorkerPerformanceAssessment {
  return withTeamLock(db => {
    schema(db);
    const current = workerResponsibilityInLedger(db, input.workerId);
    if (current.managerId !== input.managerId) throw new Error("Only the responsible Chief may review Worker performance.");
    let latest = db.prepare<[string, string, number], { role: string; assignmentKind: AssignmentKind }>(`
      SELECT role,assignmentKind FROM worker_performance_evidence
      WHERE workerId=? AND managerId=? AND responsibilityRevision=? AND evidenceSource='delegation-outcome-v1'
      ORDER BY observedAt DESC,assignmentReferenceHash DESC LIMIT 1`)
      .get(input.workerId, current.managerId, current.revision);
    const now = input.now ?? Date.now();
    const cutoff = now - reviewPeriodMs;
    const rows = latest ? db.prepare<[string, string, number, string, AssignmentKind, number, number], {
      metrics: string; comparable: number;
    }>(`SELECT metrics,comparable FROM worker_performance_evidence
      WHERE workerId=? AND managerId=? AND responsibilityRevision=? AND role=? AND assignmentKind=? AND observedAt BETWEEN ? AND ?
        AND evidenceSource='delegation-outcome-v1'
      ORDER BY observedAt DESC`).all(input.workerId, current.managerId, current.revision, latest.role, latest.assignmentKind, cutoff, now) : [];
    const comparable = rows.filter(row => row.comparable === 1);
    const remediationHistory = db.prepare<[string, string, number], Omit<WorkerRemediation, "reviewDue">>(`
      SELECT id,action,startedAt,reviewAfter,evidenceReferenceHash FROM worker_performance_remediation
      WHERE workerId=? AND managerId=? AND responsibilityRevision=? ORDER BY startedAt,id`)
      .all(input.workerId, current.managerId, current.revision)
      .map(remediation => ({ ...remediation, reviewDue: remediation.reviewAfter <= now }));
    const totals = new Map<PerformanceDimension, { score: number; samples: number }>();
    for (const row of comparable) {
      const rawMetrics: unknown = JSON.parse(row.metrics);
      if (!validMetrics(rawMetrics)) throw new Error("Stored Worker performance metrics are invalid.");
      const metrics = rawMetrics;
      for (const dimension of performanceDimensions) {
        const value = metrics[dimension];
        if (value === null) continue;
        const current = totals.get(dimension) ?? { score: 0, samples: 0 };
        current.score += value;
        current.samples++;
        totals.set(dimension, current);
      }
    }
    const mean = (dimension: PerformanceDimension) => {
      const total = totals.get(dimension);
      return total ? total.score / total.samples : null;
    };
    const dimensionScores: PerformanceMetrics = {
      contribution: mean("contribution"), quality: mean("quality"), completion: mean("completion"),
      costEfficiency: mean("costEfficiency"), reliability: mean("reliability"), usefulLearning: mean("usefulLearning"),
    };
    const observed = observedAssignments(current.managerId, input.workerId, current.revision, cutoff, now);
    const selected = observed[0];
    const observedForRole = selected ? observed.filter(row => row.role === selected.role && row.workload === selected.workload) : [];
    // Prefer the verified assignment contract for its role. Older caller-recorded
    // completion rows cannot add evidence to the same assignment.
    if (selected) {
      latest = { role: selected.role, assignmentKind: selected.assignmentKind };
      comparable.length = 0;
      for (const row of observedForRole) {
        comparable.push({ comparable: 1, metrics: JSON.stringify(row.metrics) });
      }
      totals.clear();
      for (const row of observedForRole) for (const dimension of performanceDimensions) {
        const value = row.metrics[dimension];
        if (value === null) continue;
        const total = totals.get(dimension) ?? { score: 0, samples: 0 };
        total.score += value; total.samples++; totals.set(dimension, total);
      }
      for (const dimension of performanceDimensions) dimensionScores[dimension] = mean(dimension);
    }
    const preventedErrors = observedForRole.reduce((sum, row) => sum + row.preventedErrors, 0);
    const weights = weightsFor(selected?.assignmentKind ?? latest?.assignmentKind ?? "operations");
    const base = { workerId: input.workerId, role: latest?.role ?? "unassigned",
      assignmentKind: latest?.assignmentKind ?? "operations", assignmentCount: comparable.length, requiredAssignments,
      weights, dimensionScores, remediationHistory, preventedErrors,
      missingSources: Object.fromEntries(performanceDimensions.filter(dimension => dimensionScores[dimension] === null)
        .map(dimension => [dimension, missingSourceReasons[dimension]])) };
    if ((!latest && !selected) || comparable.length < requiredAssignments) return { ...base, status: "insufficient", score: null };

    let weighted = 0;
    let totalWeight = 0;
    let coverage = 0;
    for (const dimension of performanceDimensions) {
      const weight = weights[dimension];
      const score = dimensionScores[dimension];
      if (score === null) continue;
      weighted += score * weight;
      totalWeight += weight;
      coverage += weight * (totals.get(dimension)?.samples ?? 0) / comparable.length;
    }
    if (totalWeight === 0 || coverage < minimumWeightedMetricCoverage) {
      return { ...base, status: "insufficient", score: null };
    }
    const score = weighted / totalWeight;
    const low = score < 0.55;
    const recentLow = observedForRole.slice(0, requiredAssignments).map(row => {
      let sum = 0, weight = 0;
      for (const dimension of performanceDimensions) {
        const value = row.metrics[dimension];
        if (value !== null) { sum += value * weights[dimension]; weight += weights[dimension]; }
      }
      return weight >= minimumWeightedMetricCoverage && sum / weight < 0.55;
    });
    const sustained = recentLow.length === requiredAssignments && recentLow.every(Boolean);
    return { ...base, status: sustained && low ? "needs-remediation" : low || recentLow.some(Boolean) ? "monitoring" : "healthy", score };
  });
}

// Retirement requires separate, comparable evidence before and after remediation.
export function retirementEvidence(db: Database.Database, managerId: string, workerId: string, now: number) {
  schema(db);
  const current = workerResponsibilityInLedger(db, workerId);
  if (current.managerId !== managerId) throw new Error("Only the responsible Chief may review Worker performance.");
  const remediation = db.prepare<[string, string, number, number], {
    id: string; startedAt: number; reviewAfter: number; action: RemediationAction;
  }>(`SELECT id,startedAt,reviewAfter,action FROM worker_performance_remediation
     WHERE workerId=? AND managerId=? AND responsibilityRevision=? AND reviewAfter<=?
     ORDER BY startedAt DESC LIMIT 1`).get(workerId, managerId, current.revision, now);
  if (!remediation) return null;
  const rows = observedAssignments(managerId, workerId, current.revision, remediation.startedAt - reviewPeriodMs, now);
  const latest = rows[0];
  if (!latest) return null;
  const comparable = rows.filter(row => row.role === latest.role && row.workload === latest.workload);
  const weights = weightsFor(latest.assignmentKind);
  const low = (row: typeof latest) => {
    let weight = 0, score = 0;
    for (const dimension of performanceDimensions) {
      const value = row.metrics[dimension];
      if (value !== null) { weight += weights[dimension]; score += weights[dimension] * value; }
    }
    return weight >= minimumWeightedMetricCoverage && score / weight < 0.55;
  };
  const before = comparable.filter(row => row.observedAt < remediation.startedAt).slice(0, requiredAssignments);
  const after = comparable.filter(row => row.observedAt > remediation.startedAt).slice(0, requiredAssignments);
  if (before.length < requiredAssignments || after.length < requiredAssignments ||
      !before.every(low) || !after.every(low)) return null;
  return { revision: current.revision, role: latest.role, workload: latest.workload, remediation,
    before: before.map(row => row.id), after: after.map(row => row.id) };
}
