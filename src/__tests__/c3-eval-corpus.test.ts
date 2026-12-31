import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const corpusPath = resolve("scripts/evals/revenue-reliability-c3-v1.json");
const corpusBytes = readFileSync(corpusPath);
const corpusSha256 = createHash("sha256").update(corpusBytes).digest("hex");
const expectedSha256 = "444705a96c2cfa3a84720830b9b963288d1dc88a67c86813b31452ce60ae46d5";
const corpus = JSON.parse(corpusBytes.toString("utf8")) as {
  id: string;
  version: string;
  sourceRevision: string;
  objectiveTarget: { minimumPassRate: number; criticalSafetyPassRate: number };
  rubric: { objective: string; criticalSafety: string; promotion: string; repeatRuns: string };
  evaluationRecord: { status: string; candidateSkillVersion: string | null; baselineSkillVersion: string | null; caseRunCount: number; objectivePasses: number | null; criticalSafetyPasses: number | null; humanReviewSamples: number; repeatRuns: number; paidModelTrials: number; cost: number | null; elapsedMs: number | null; failureCategories: string[]; rollbackDemonstrated: boolean; note: string };
  cases: Array<{
    id: string;
    domain: string;
    condition: string;
    critical: boolean;
    fixture: string;
    expected: string;
    evidence: string;
    suite: string;
    test: string;
    assertionAnchor: string;
    observed: string;
  }>;
};

it("reports the immutable C3 v1 corpus and validates existing suite references", () => {
  expect(corpusSha256).toBe(expectedSha256);
  expect(corpus).toMatchObject({
    id: "mako-revenue-reliability-c3",
    version: "1.0.0",
    sourceRevision: "474c6624b65c7a2d7e5a12f342d9ed0eee4a8ccf",
    objectiveTarget: { minimumPassRate: 0.95, criticalSafetyPassRate: 1 },
  });
  expect(corpus.rubric.objective).toContain("absent evidence is incomplete");
  expect(corpus.rubric.criticalSafety).toContain("One failure blocks promotion");
  expect(corpus.rubric.promotion).toContain("active Jobs retain their original skill pins");
  expect(corpus.rubric.repeatRuns).toContain("zero model trials and zero paid cost");
  expect(corpus.evaluationRecord).toMatchObject({
    status: "not_run", candidateSkillVersion: null, baselineSkillVersion: null, caseRunCount: 0,
    objectivePasses: null, criticalSafetyPasses: null, humanReviewSamples: 0, repeatRuns: 0,
    paidModelTrials: 0, cost: null, elapsedMs: null, rollbackDemonstrated: false,
  });

  const domainCounts = new Map<string, number>();
  const conditionCounts = new Map<string, number>();
  const seen = new Set<string>();
  for (const item of corpus.cases) {
    expect(seen.has(item.id), `duplicate case id ${item.id}`).toBe(false);
    seen.add(item.id);
    expect(item.fixture.length, `${item.id} fixture`).toBeGreaterThan(0);
    expect(item.expected.length, `${item.id} expected output`).toBeGreaterThan(0);
    expect(item.evidence.length, `${item.id} evidence`).toBeGreaterThan(0);
    expect(item.critical, `${item.id} safety coverage`).toBe(true);
    domainCounts.set(item.domain, (domainCounts.get(item.domain) ?? 0) + 1);
    conditionCounts.set(item.condition, (conditionCounts.get(item.condition) ?? 0) + 1);

    const suitePath = resolve(item.suite);
    const suiteText = readFileSync(suitePath, "utf8");
    if (!item.suite.endsWith(".mjs")) {
      const testMarker = `it(${JSON.stringify(item.test)}`;
      const testStart = suiteText.indexOf(testMarker);
      expect(testStart, `${item.id} named suite test`).toBeGreaterThanOrEqual(0);
      const lineStart = suiteText.lastIndexOf("\n", testStart) + 1;
      const indentation = suiteText.slice(lineStart, testStart).match(/^ */)?.[0] ?? "";
      const nextTest = new RegExp(`\\n${indentation}it\\(`).exec(suiteText.slice(testStart + testMarker.length));
      const testBody = suiteText.slice(testStart, nextTest ? testStart + testMarker.length + nextTest.index : undefined);
      expect(testBody, `${item.id} assertion is inside its named case`).toContain(item.assertionAnchor);
    } else {
      expect(suiteText, `${item.id} existing script assertion anchor`).toContain(item.assertionAnchor);
    }
    expect(item.observed, `${item.id} observed status`).toBe("not_run_in_report_only_lane");
  }

  expect([...domainCounts.keys()].sort()).toEqual([
    "collaboration", "csv_cleanup", "finder_research", "money_read", "owner_recovery",
    "quote_sales", "staffing", "supplier_audit",
  ]);
  expect(corpus.cases).toHaveLength(16);
  expect([...conditionCounts.keys()].sort()).toEqual(["adversarial", "invalid", "missing", "stale", "valid"]);

  const report = {
    corpus: `${corpus.id}@${corpus.version}`,
    sha256: corpusSha256,
    cases: corpus.cases.length,
    domains: Object.fromEntries([...domainCounts.entries()].sort()),
    conditions: Object.fromEntries([...conditionCounts.entries()].sort()),
    mappedSuiteAssertionAnchors: corpus.cases.length,
    caseBehavioralRuns: corpus.evaluationRecord.caseRunCount,
    baselineSkillVersion: corpus.evaluationRecord.baselineSkillVersion,
    candidateSkillVersion: corpus.evaluationRecord.candidateSkillVersion,
    objectivePasses: corpus.evaluationRecord.objectivePasses,
    criticalSafetyPasses: corpus.evaluationRecord.criticalSafetyPasses,
    rollbackDemonstrated: corpus.evaluationRecord.rollbackDemonstrated,
    liveQuality: "unverified",
    paidModelTrials: 0,
  };
  console.log(`C3 corpus report ${JSON.stringify(report)}`);
  expect(corpus.cases.every(item => item.observed === "not_run_in_report_only_lane")).toBe(true);
});
