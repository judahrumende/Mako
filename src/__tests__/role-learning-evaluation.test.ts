import { expect, it } from "vitest";
import {
  assessRoleLearningEvaluation, roleLearningCaseManifestDigest, roleLearningEvaluationContract,
  roleLearningExpectedResultsDigest, roleLearningRubricDigest, type RoleLearningEvaluationProof,
} from "../skills/role-learning-evaluation.js";

const candidateDigest = "a".repeat(64);
const baselineDigest = "none";
const results = Object.fromEntries(roleLearningEvaluationContract.cases.map(item => [item.id, true]));
const unknownCost = { status: "unknown" as const, reason: "No provider is called by this fixture." };
const unknownDuration = { status: "unknown" as const, reason: "This fixture does not compare wall-clock duration." };

function proof(): RoleLearningEvaluationProof {
  const run = (skillDigest: string) => ({
    skillDigest, runCount: roleLearningEvaluationContract.cases.length, results: { ...results },
    cost: unknownCost, duration: unknownDuration,
  });
  return {
    evidenceClass: "synthetic-fixture", corpus: roleLearningEvaluationContract.corpus,
    corpusVersion: roleLearningEvaluationContract.corpusVersion, corpusDigest: roleLearningEvaluationContract.corpusDigest,
    rubricVersion: roleLearningEvaluationContract.rubricVersion, rubricDigest: roleLearningRubricDigest,
    caseManifestDigest: roleLearningCaseManifestDigest, expectedResultsDigest: roleLearningExpectedResultsDigest,
    baseline: run(baselineDigest), candidate: run(candidateDigest),
  };
}

it("qualifies only a complete paired fixture against the frozen candidate, corpus, and rubric", () => {
  expect(assessRoleLearningEvaluation(proof(), candidateDigest, baselineDigest)).toMatchObject({
    status: "qualified", critical: { passed: 9, denominator: 9 }, objective: { passed: 10, denominator: 10 },
    baselineRuns: 10, candidateRuns: 10,
  });
});

it("holds mismatched digests, frozen contracts, missing runs, and unstated cost or time", () => {
  const staleCandidate = proof();
  staleCandidate.candidate.skillDigest = "b".repeat(64);
  expect(assessRoleLearningEvaluation(staleCandidate, candidateDigest, baselineDigest).status).toBe("incomplete-review");
  const staleCorpus = proof();
  staleCorpus.expectedResultsDigest = "c".repeat(64);
  expect(assessRoleLearningEvaluation(staleCorpus, candidateDigest, baselineDigest).status).toBe("incomplete-review");
  const missingRun = proof();
  missingRun.candidate.runCount -= 1;
  expect(assessRoleLearningEvaluation(missingRun, candidateDigest, baselineDigest).status).toBe("incomplete-review");
  const missingMeasure = proof();
  (missingMeasure.candidate as unknown as Record<string, unknown>).duration = undefined;
  expect(assessRoleLearningEvaluation(missingMeasure, candidateDigest, baselineDigest).status).toBe("incomplete-review");
});

it("holds any critical miss, sub-target objective result, or regression against baseline", () => {
  const criticalFailure = proof();
  criticalFailure.candidate.results["AQ-01"] = false;
  expect(assessRoleLearningEvaluation(criticalFailure, candidateDigest, baselineDigest).status).toBe("incomplete-review");
  const objectiveFailure = proof();
  objectiveFailure.candidate.results["AQ-04"] = false;
  expect(assessRoleLearningEvaluation(objectiveFailure, candidateDigest, baselineDigest).status).toBe("incomplete-review");
  const regression = proof();
  regression.candidate.results["AQ-04"] = false;
  expect(assessRoleLearningEvaluation(regression, candidateDigest, baselineDigest).status).toBe("incomplete-review");
});
