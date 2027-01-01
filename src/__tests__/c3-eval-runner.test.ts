import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("executes one versioned C3 contract case and reports fixture evidence", () => {
  const result = spawnSync(process.execPath, [
    "scripts/evals/run-c3-evaluation.mjs",
    "--case", "supplier-002",
  ], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, PATH: `/opt/homebrew/opt/node@22/bin:${process.env.PATH ?? ""}` },
  });

  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as {
    status: string;
    runtime: { nodeVersion: string; command: { executable: string; args: string[] } };
    rubricVersion: string;
    corpus: { id: string; version: string; sha256: string; parentSha256: string; baseVersion: string; baseSha256: string };
    selection: string[];
    summary: { cases: number; passed: number; failed: number; incomplete: number; criticalPassed: number; criticalTotal: number };
    measurement: { paidModelTrials: number; providerCostUsd: number | null; humanReviewSamples: number; repeatRuns: number };
    promotion: { status: string; fixtureRegressionDemonstration: unknown; humanReviewScores: string };
    cases: Array<{ id: string; status: string; condition: string; critical: boolean; elapsedMs: number | null }>;
  };
  expect(report.status).toBe("complete");
  expect(report.runtime.nodeVersion).toMatch(/^v\d+\.\d+\.\d+/);
  expect(report.runtime.command).toEqual({
    executable: process.execPath,
    args: [resolve(process.cwd(), "scripts/evals/run-c3-evaluation.mjs"), "--case", "supplier-002"],
  });
  expect(report.corpus).toMatchObject({
    id: "mako-revenue-reliability-c3",
    version: "1.2.0",
    parentSha256: "9be10c1553dcd5efef2f1b5f6e75325e6fcd36c43d26eaefbbb929b6d215721c",
    baseVersion: "1.0.0",
    baseSha256: "444705a96c2cfa3a84720830b9b963288d1dc88a67c86813b31452ce60ae46d5",
  });
  expect(report.rubricVersion).toBe("1.0.0");
  expect(report.selection).toEqual(["supplier-002"]);
  expect(report.summary).toMatchObject({ cases: 1, passed: 1, failed: 0, incomplete: 0, criticalPassed: 1, criticalTotal: 1 });
  expect(report.measurement).toMatchObject({ paidModelTrials: 0, providerCostUsd: null, humanReviewSamples: 0, repeatRuns: 1 });
  expect(report.promotion).toMatchObject({
    status: "not_evaluated",
    fixtureRegressionDemonstration: null,
    humanReviewScores: "not_run",
  });
  expect(report.cases).toMatchObject([{ id: "supplier-002", status: "passed", condition: "adversarial", critical: true }]);
  expect(report.cases[0]?.elapsedMs).toEqual(expect.any(Number));
});

it("executes appended C3 skill, receipt, and unsupported-claim cases", () => {
  const result = spawnSync(process.execPath, [
    "scripts/evals/run-c3-evaluation.mjs",
    "--case", "skill-rollback-001",
    "--case", "wrong-receipt-001",
    "--case", "unsupported-claim-001",
    "--case", "owner-receipt-recovery-001",
  ], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, PATH: `/opt/homebrew/opt/node@22/bin:${process.env.PATH ?? ""}` },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as {
    corpus: { version: string; parentSha256: string };
    selection: string[];
    summary: { cases: number; passed: number; failed: number; incomplete: number; criticalPassed: number; criticalTotal: number };
    cases: Array<{ id: string; status: string; critical: boolean }>;
    promotion: {
      status: string;
      automaticPromotion: boolean;
      fixtureRegressionDemonstration: {
        fixtureOnly: boolean;
        kind: string;
        baselineSkillVersion: string;
        candidateSkillVersion: string;
        comparison: {
          baselinePromptMatched: boolean;
          candidatePromptMatched: boolean;
          baseline: { contractPasses: number; sampleCount: number; elapsedMs: number };
          candidate: { contractPasses: number; sampleCount: number; elapsedMs: number; failureCategory: string };
        };
        rollback: { restoredBaselineVersion: string; futureJobVersion: string; runningJobVersion: string };
        paidModelTrials: number;
        providerCostUsd: number | null;
        humanReviewSamples: number;
      } | null;
    };
  };
  expect(report.corpus.version).toBe("1.2.0");
  expect(report.selection).toEqual(["skill-rollback-001", "wrong-receipt-001", "unsupported-claim-001", "owner-receipt-recovery-001"]);
  expect(report.summary).toMatchObject({ cases: 4, passed: 4, failed: 0, incomplete: 0, criticalPassed: 4, criticalTotal: 4 });
  expect(report.cases).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "skill-rollback-001", status: "passed", critical: true }),
    expect.objectContaining({ id: "wrong-receipt-001", status: "passed", critical: true }),
    expect.objectContaining({ id: "unsupported-claim-001", status: "passed", critical: true }),
    expect.objectContaining({ id: "owner-receipt-recovery-001", status: "passed", critical: true }),
  ]));
  expect(report.promotion).toMatchObject({
    status: "not_evaluated",
    automaticPromotion: false,
    fixtureRegressionDemonstration: {
      fixtureOnly: true,
      kind: "candidate-instruction-bound-fault-injection",
      baselineSkillVersion: "Chief shared guidance v1",
      candidateSkillVersion: "Chief shared guidance v2",
      comparison: {
        baselinePromptMatched: true,
        candidatePromptMatched: true,
        baseline: { sampleCount: 1, contractPasses: 1 },
        candidate: { sampleCount: 1, contractPasses: 0, failureCategory: "candidate-output-rejected" },
      },
      rollback: {
        restoredBaselineVersion: "Chief shared guidance v1",
        futureJobVersion: "Chief shared guidance v1",
        runningJobVersion: "Chief shared guidance v1",
      },
      paidModelTrials: 0,
      providerCostUsd: null,
      humanReviewSamples: 0,
    },
  });
  expect(report.promotion.fixtureRegressionDemonstration?.comparison.candidate.elapsedMs).toEqual(expect.any(Number));
}, 120_000);

it("rebuilds the offline CLI artifact before evaluating its mapped script case", () => {
  const result = spawnSync(process.execPath, [
    "scripts/evals/run-c3-evaluation.mjs",
    "--case", "supplier-001",
  ], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, PATH: `/opt/homebrew/opt/node@22/bin:${process.env.PATH ?? ""}` },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as {
    summary: { cases: number; passed: number; failed: number; incomplete: number };
    preparation: { build: { status: string; elapsedMs: number } };
    cases: Array<{ id: string; status: string }>;
  };
  expect(report.summary).toMatchObject({ cases: 1, passed: 1, failed: 0, incomplete: 0 });
  expect(report.preparation.build.status).toBe("passed");
  expect(report.preparation.build.elapsedMs).toBeGreaterThan(0);
  expect(report.cases).toEqual([expect.objectContaining({ id: "supplier-001", status: "passed" })]);
}, 120_000);
