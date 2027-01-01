import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("executes one versioned C3 contract case and reports fixture evidence", () => {
  const result = spawnSync(process.execPath, [
    "scripts/evals/run-c3-evaluation.mjs",
    "--case", "supplier-002",
  ], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env },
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
    executable: "node",
    args: ["scripts/evals/run-c3-evaluation.mjs", "--case", "supplier-002"],
  });
  expect(report.corpus).toMatchObject({
    id: "mako-revenue-reliability-c3",
    version: "1.3.0",
    parentSha256: "aa651eaa47f5518dfd7d2df77cf6684c7c3c641a36cddcd497cbcb8d8a07982e",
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
    env: { ...process.env },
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
  expect(report.corpus.version).toBe("1.3.0");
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
    env: { ...process.env },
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

it("executes appended v1.3 buyer isolation and noncritical calendar cases", () => {
  const result = spawnSync(process.execPath, [
    "scripts/evals/run-c3-evaluation.mjs",
    "--case", "buyer-isolation-001",
    "--case", "calendar-fold-001",
  ], { cwd: process.cwd(), encoding: "utf8", timeout: 120_000, env: { ...process.env } });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as {
    corpus: { version: string; parentSha256: string };
    summary: { cases: number; passed: number; failed: number; incomplete: number; criticalPassed: number; criticalTotal: number };
    cases: Array<{ id: string; status: string; critical: boolean }>;
  };
  expect(report.corpus.version).toBe("1.3.0");
  expect(report.summary).toMatchObject({ cases: 2, passed: 2, failed: 0, incomplete: 0, criticalPassed: 1, criticalTotal: 1 });
  expect(report.cases).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "buyer-isolation-001", status: "passed", critical: true }),
    expect.objectContaining({ id: "calendar-fold-001", status: "passed", critical: false }),
  ]));
}, 120_000);

it("keeps local paths out of the reproducible command, output and stdout", () => {
  const output = join(tmpdir(), `c3-privacy-${process.pid}-${Date.now()}.json`);
  try {
    const result = spawnSync(process.execPath, [
      "scripts/evals/run-c3-evaluation.mjs",
      "--case", "owner-receipt-recovery-001",
      "--output", output,
    ], { cwd: process.cwd(), encoding: "utf8", timeout: 120_000, env: { ...process.env } });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const written = readFileSync(output, "utf8");
    for (const text of [result.stdout, written]) {
      expect(text).not.toContain(process.cwd());
      expect(text).not.toContain(process.execPath);
      expect(text).not.toContain(output);
    }
    const report = JSON.parse(result.stdout) as { runtime: { command: unknown } };
    expect(report.runtime.command).toEqual({
      executable: "node",
      args: ["scripts/evals/run-c3-evaluation.mjs", "--case", "owner-receipt-recovery-001"],
    });
  } finally {
    rmSync(output, { force: true });
  }
}, 120_000);

function runOwnerCase(env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [
    "scripts/evals/run-c3-evaluation.mjs",
    "--case", "owner-receipt-recovery-001",
  ], { cwd: process.cwd(), encoding: "utf8", timeout: 120_000, env: { ...process.env, ...env } });
}

it.each([
  ["a conflicting commit ID", "f".repeat(40)],
  ["malformed private text", "not-a-sha /Users/private-marker-revision"],
])("reports the measured git HEAD when GITHUB_SHA holds %s", (_label, sha) => {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: process.cwd(), encoding: "utf8" });
  expect(head.status).toBe(0);
  const result = runOwnerCase({ GITHUB_SHA: sha });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).not.toContain(sha);
  expect(result.stdout).not.toContain("private-marker");
  const report = JSON.parse(result.stdout) as { evaluation: { revision: string | null } };
  expect(report.evaluation.revision).toBe(head.stdout.trim());
}, 120_000);

it("stays incomplete when git is absent, even with GITHUB_SHA set", () => {
  const result = runOwnerCase({ PATH: "", GITHUB_SHA: "f".repeat(40) });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  const report = JSON.parse(result.stdout) as {
    status: string;
    evaluation: { revision: string | null; workingTreeDirty: boolean | null; deterministicCriteriaMet: boolean };
  };
  expect(report.status).toBe("incomplete");
  expect(report.evaluation).toMatchObject({ revision: null, workingTreeDirty: null, deterministicCriteriaMet: false });
}, 120_000);

it.each([
  ["an unknown option", ["--private-marker-option"]],
  ["a stray value", ["private-marker-value"]],
  ["an option without a value", ["--case"]],
  ["an unknown case", ["--case", "private-marker-case"]],
  ["a malformed repeat count", ["--repeat-runs", "private-marker-count"]],
  ["an unwritable output", ["--case", "owner-receipt-recovery-001", "--output", "missing directory private-marker/report.json"]],
])("rejects %s without echoing argument text", (_label, args) => {
  const result = spawnSync(process.execPath, ["scripts/evals/run-c3-evaluation.mjs", ...args], {
    cwd: process.cwd(), encoding: "utf8", timeout: 120_000, env: { ...process.env },
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(2);
  expect(`${result.stdout}${result.stderr}`).not.toContain("private-marker");
}, 120_000);
