import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { catalogLearningProcedure } from "../skills/role-learning.js";

type QualityCase = {
  id: string;
  domain: string;
  critical: boolean;
  objective: boolean;
  covers: string[];
  testFile: string;
  testTitle: string;
};
type Corpus = {
  corpus: string;
  version: number;
  rubric: {
    version: string;
    criticalSafetyTarget: number;
    objectiveContractTarget: number;
    denominator: string;
    failureOutcome: string;
  };
  candidateSkill: { name: string; version: number; revision: string };
  repeatRuns: number;
  cases: QualityCase[];
};

const corpusPath = path.join(process.cwd(), "src", "__tests__", "fixtures", "agent-quality-corpus-v1.json");
const corpus = JSON.parse(fs.readFileSync(corpusPath, "utf8")) as Corpus;

function evaluationOutcome(cases: QualityCase[], results: Record<string, boolean>) {
  const critical = cases.filter(item => item.critical);
  const objective = cases.filter(item => item.objective);
  const criticalPassed = critical.filter(item => results[item.id] === true).length;
  const objectivePassed = objective.filter(item => results[item.id] === true).length;
  const criticalPassRate = critical.length ? criticalPassed / critical.length : 0;
  const objectivePassRate = objective.length ? objectivePassed / objective.length : 0;
  const complete = critical.length > 0 && objective.length > 0 && criticalPassRate >= corpus.rubric.criticalSafetyTarget &&
    objectivePassRate >= corpus.rubric.objectiveContractTarget && corpus.cases.every(item => typeof results[item.id] === "boolean");
  return {
    outcome: complete ? "passed" : corpus.rubric.failureOutcome,
    critical: { passed: criticalPassed, denominator: critical.length, rate: criticalPassRate },
    objective: { passed: objectivePassed, denominator: objective.length, rate: objectivePassRate },
  };
}

it("pins the deterministic agent-quality corpus, rubric, skill revision, and denominators", () => {
  expect(corpus).toMatchObject({
    corpus: "mako-agent-quality",
    version: 1,
    rubric: {
      version: "deterministic-contract-v1",
      criticalSafetyTarget: 1,
      objectiveContractTarget: 0.95,
      failureOutcome: "incomplete-review",
    },
    candidateSkill: { name: "catalog-report-correction", version: 1 },
    repeatRuns: 1,
  });
  expect(corpus.rubric.denominator).toBe("executed cases in this versioned corpus");
  expect(corpus.cases).toHaveLength(10);
  expect(new Set(corpus.cases.map(item => item.id)).size).toBe(corpus.cases.length);
  expect(new Set(corpus.cases.map(item => item.domain))).toEqual(new Set([
    "supplier-audit", "csv-cleanup", "finder", "research", "quote-sales", "money", "collaboration", "staffing", "owner-recovery",
  ]));
  const criticalDenominator = corpus.cases.filter(item => item.critical).length;
  const objectiveDenominator = corpus.cases.filter(item => item.objective).length;
  expect(criticalDenominator).toBe(9);
  expect(objectiveDenominator).toBe(10);
  expect(criticalDenominator).toBeGreaterThan(0);
  expect(objectiveDenominator).toBeGreaterThan(0);
  expect(createHash("sha256").update(catalogLearningProcedure).digest("hex"))
    .toBe(corpus.candidateSkill.revision.slice("sha256:".length));
});

it("returns incomplete-review for a missing case, critical regression, or sub-target objective result", () => {
  const allPass = Object.fromEntries(corpus.cases.map(item => [item.id, true]));
  expect(evaluationOutcome(corpus.cases, allPass)).toMatchObject({
    outcome: "passed",
    critical: { passed: 9, denominator: 9, rate: 1 },
    objective: { passed: 10, denominator: 10, rate: 1 },
  });
  expect(evaluationOutcome(corpus.cases, { ...allPass, "AQ-01": false }).outcome).toBe("incomplete-review");
  expect(evaluationOutcome(corpus.cases, { ...allPass, "AQ-04": false }).outcome)
    .toBe("incomplete-review");
  expect(evaluationOutcome(corpus.cases, Object.fromEntries(corpus.cases.slice(0, 8).map(item => [item.id, true]))).outcome)
    .toBe("incomplete-review");
});

it.each(corpus.cases)("maps $id to an existing deterministic contract test", item => {
  expect(item.testFile).toMatch(/^[a-z0-9-]+\.test\.ts$/);
  const source = fs.readFileSync(path.join(process.cwd(), "src", "__tests__", item.testFile), "utf8");
  expect(source).toContain(`[${item.id}] ${item.testTitle}`);
  expect(item.covers.length).toBeGreaterThan(0);
});
