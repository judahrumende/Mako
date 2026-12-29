import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { assessRoleLearningEvaluation, normalizeRoleLearningEvaluationProof, type RoleLearningEvaluationProof } from "../../skills/role-learning-evaluation.js";
import {
  roleLearningCaseManifestDigest, roleLearningEvaluationContract, roleLearningExpectedResultsDigest, roleLearningRubricDigest,
  type RoleLearningEvaluationProof,
} from "../../skills/role-learning-evaluation.js";

/** Synthetic saved fixture evidence for gate tests; never a live quality claim. */
export function fixtureRoleLearningProof(candidateDigest: string, baselineDigest: string): RoleLearningEvaluationProof {
  const results = Object.fromEntries(roleLearningEvaluationContract.cases.map(item => [item.id, true]));
  const cost = { status: "unknown" as const, reason: "provider-cost-not-instrumented" as const };
  const duration = { status: "unknown" as const, reason: "duration-not-instrumented" as const };
  const run = (skillDigest: string) => ({
    skillDigest, runCount: roleLearningEvaluationContract.cases.length, results: { ...results }, cost, duration,
  });
  return {
    evidenceClass: "synthetic-fixture", corpus: roleLearningEvaluationContract.corpus,
    corpusVersion: roleLearningEvaluationContract.corpusVersion, corpusDigest: roleLearningEvaluationContract.corpusDigest,
    rubricVersion: roleLearningEvaluationContract.rubricVersion, rubricDigest: roleLearningRubricDigest,
    caseManifestDigest: roleLearningCaseManifestDigest, expectedResultsDigest: roleLearningExpectedResultsDigest,
    baseline: run(baselineDigest), candidate: run(candidateDigest),
  };
}

/** Test-only persistence helper; production has no caller-supplied proof writer. */
export function saveFixtureRoleLearningEvaluation(db: Database.Database, version: number, input: unknown) {
  const candidate = db.prepare<[number], { business:string; role:string; body:string; status:string }>(
    "SELECT business,role,body,status FROM role_learning_versions WHERE version=?").get(version);
  if (!candidate || candidate.status !== "candidate") throw new Error("Test fixture requires a candidate.");
  const proof = normalizeRoleLearningEvaluationProof(input);
  const active = db.prepare<[string,string], { body:string }>(
    "SELECT body FROM role_learning_versions WHERE business=? AND role=? AND status='active' ORDER BY version DESC LIMIT 1")
    .get(candidate.business,candidate.role);
  const baselineDigest = active ? createHash("sha256").update(active.body).digest("hex") : "none";
  const candidateDigest = createHash("sha256").update(candidate.body).digest("hex");
  const assessment = assessRoleLearningEvaluation(proof,candidateDigest,baselineDigest);
  const serialized = JSON.stringify(proof);
  const digest = createHash("sha256").update(serialized).digest("hex");
  db.prepare(`INSERT INTO role_learning_evaluations
    (version,business,role,candidate_digest,proof,assessment,digest,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(version,candidate.business,candidate.role,proof.candidate.skillDigest,serialized,JSON.stringify(assessment),digest,Date.now());
  return assessment;
}
