import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { join, resolve } from "node:path";
import { classifyMappedAssertions } from "./c3-eval-classifier.mjs";

const root = process.cwd();
const parentPath = resolve(root, "scripts/evals/revenue-reliability-c3-v1.json");
const parentBytes = readFileSync(parentPath);
const parentSha256 = createHash("sha256").update(parentBytes).digest("hex");
const parentCorpus = JSON.parse(parentBytes.toString("utf8"));
const middlePath = resolve(root, "scripts/evals/revenue-reliability-c3-v1.1.json");
const middleBytes = readFileSync(middlePath);
const middleSha256 = createHash("sha256").update(middleBytes).digest("hex");
const middleManifest = JSON.parse(middleBytes.toString("utf8"));
if (middleManifest.parentFile !== "revenue-reliability-c3-v1.json" || middleManifest.parentSha256 !== parentSha256) {
  throw new Error("The C3 v1.1 manifest does not match its immutable v1 parent.");
}
const corpusPath = resolve(root, "scripts/evals/revenue-reliability-c3-v1.2.json");
const corpusBytes = readFileSync(corpusPath);
const corpusSha256 = createHash("sha256").update(corpusBytes).digest("hex");
const manifest = JSON.parse(corpusBytes.toString("utf8"));
if (manifest.parentFile !== "revenue-reliability-c3-v1.1.json" || manifest.parentSha256 !== middleSha256) {
  throw new Error("The C3 v1.2 manifest does not match its immutable v1.1 parent.");
}
const corpus = {
  ...parentCorpus,
  ...middleManifest,
  ...manifest,
  rubric: parentCorpus.rubric,
  cases: [...parentCorpus.cases, ...middleManifest.casesAdded, ...manifest.casesAdded],
};

function argumentsFrom(argv) {
  const result = { cases: [], repeatRuns: 1, output: null };
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    const value = argv[index + 1];
    if (option === "--case" && value) { result.cases.push(value); index += 1; }
    else if (option === "--repeat-runs" && value) { result.repeatRuns = Number(value); index += 1; }
    else if (option === "--output" && value) { result.output = value; index += 1; }
    else throw new Error(`Unsupported or incomplete option: ${option}`);
  }
  if (!Number.isSafeInteger(result.repeatRuns) || result.repeatRuns < 1 || result.repeatRuns > 10) {
    throw new Error("repeat-runs must be an integer from 1 to 10.");
  }
  return result;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

let build = { status: "not_run", elapsedMs: 0 };
let skillComparisonEvidence = null;

function ensurePilotBuilt() {
  if (build.status !== "not_run") return;
  const started = performance.now();
  const result = spawnSync("pnpm", ["build"], { cwd: root, encoding: "utf8", timeout: 300_000, env: { ...process.env, CI: "1" } });
  build = {
    status: !result.error && result.status === 0 ? "passed" : "failed",
    elapsedMs: Math.max(0, Math.round(performance.now() - started)),
  };
}

function runScriptCase(item, repeat) {
  const started = performance.now();
  ensurePilotBuilt();
  if (build.status === "failed") {
    return { id: item.id, repeat, status: "incomplete", condition: item.condition, critical: item.critical,
      suite: item.suite, test: item.test, elapsedMs: Math.max(0, Math.round(performance.now() - started)),
      failureCategory: "evaluation_build_failed", detail: null };
  }
  const result = spawnSync(process.execPath, [item.suite], {
    cwd: root,
    encoding: "utf8",
    timeout: 180_000,
    env: { ...process.env, CI: "1" },
  });
  const elapsedMs = Math.max(0, Math.round(performance.now() - started));
  if (result.error || result.status !== 0) {
    return {
      id: item.id,
      repeat,
      status: "failed",
      condition: item.condition,
      critical: item.critical,
      suite: item.suite,
      test: item.test,
      elapsedMs,
      failureCategory: result.error?.code === "ETIMEDOUT" ? "evaluation_timeout" : "evaluation_process_failed",
      detail: null,
    };
  }
  return { id: item.id, repeat, status: "passed", condition: item.condition, critical: item.critical,
    suite: item.suite, test: item.test, elapsedMs, failureCategory: null, detail: null };
}

function runVitestGroup(items, repeat) {
  const started = performance.now();
  const suite = items[0].suite;
  const pattern = [...new Set(items.map(item => escapeRegex(item.testSelector ?? item.test)))].join("|");
  const comparison = items.some(item => item.id === "skill-rollback-001");
  const tempDirectory = comparison ? mkdtempSync(join(tmpdir(), "mako-c3-eval-")) : null;
  const comparisonPath = tempDirectory ? join(tempDirectory, "skill-comparison.json") : null;
  const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", suite,
    "--maxWorkers=1", "--reporter=json", `--testNamePattern=${pattern}`], {
    cwd: root, encoding: "utf8", timeout: 240_000,
    env: { ...process.env, CI: "1", ...(comparisonPath ? { MAKO_C3_EVAL_OUTPUT: comparisonPath } : {}) },
  });
  const elapsedMs = Math.max(0, Math.round(performance.now() - started));
  let json;
  try { json = JSON.parse(result.stdout); } catch { json = null; }
  if (result.error || !json) {
    if (tempDirectory) rmSync(tempDirectory, { recursive: true, force: true });
    return items.map(item => ({ id: item.id, repeat, status: "incomplete", condition: item.condition, critical: item.critical,
      suite: item.suite, test: item.test, elapsedMs,
      failureCategory: result.error?.code === "ETIMEDOUT" ? "evaluation_timeout" : "missing_evaluation_evidence", detail: null }));
  }
  if (comparisonPath && existsSync(comparisonPath)) {
    try { skillComparisonEvidence = JSON.parse(readFileSync(comparisonPath, "utf8")); }
    catch { skillComparisonEvidence = null; }
  }
  if (tempDirectory) rmSync(tempDirectory, { recursive: true, force: true });
  const actualSuite = (json.testResults ?? []).find(file => file.name?.endsWith(`/${suite}`) || file.name === suite);
  return items.map(item => {
    const selector = item.testSelector ?? item.test;
    const matches = (actualSuite?.assertionResults ?? []).filter(test => item.testSelector
      ? test.title.includes(selector)
      : test.title === item.test);
    if (!matches.length) return { id: item.id, repeat, status: "incomplete", condition: item.condition, critical: item.critical,
      suite: item.suite, test: item.test, elapsedMs, failureCategory: "mapped_test_not_executed",
      detail: "The named corpus test did not appear in Vitest's executed test results." };
    const processFailure = result.error?.code === "ETIMEDOUT" ? "evaluation_timeout"
      : result.error || result.status !== 0 ? "evaluation_process_failed" : null;
    const classification = classifyMappedAssertions(matches.map(test => test.status), processFailure);
    if (classification.status === "failed") return { id: item.id, repeat, status: "failed", condition: item.condition,
      critical: item.critical, suite: item.suite, test: item.test, elapsedMs, failureCategory: classification.failureCategory,
      detail: null };
    if (classification.status === "incomplete") return { id: item.id, repeat, status: "incomplete", condition: item.condition,
      critical: item.critical, suite: item.suite, test: item.test, elapsedMs, failureCategory: classification.failureCategory,
      detail: classification.failureCategory === "evaluation_process_failed"
        ? "Vitest exited unsuccessfully despite a passing mapped assertion."
        : "The named corpus test was skipped or did not reach a passing result." };
    return { id: item.id, repeat, status: "passed", condition: item.condition, critical: item.critical,
      suite: item.suite, test: item.test, elapsedMs, failureCategory: null, detail: null };
  });
}

function main() {
  const options = argumentsFrom(process.argv.slice(2));
  const requested = options.cases.length ? [...new Set(options.cases)] : corpus.cases.map(item => item.id);
  const unknown = requested.filter(id => !corpus.cases.some(item => item.id === id));
  if (unknown.length) throw new Error(`Unknown corpus case: ${unknown.join(", ")}`);
  const selected = corpus.cases.filter(item => requested.includes(item.id));
  const results = [];
  const started = performance.now();
  for (let repeat = 1; repeat <= options.repeatRuns; repeat += 1) {
    const testSuites = new Map();
    for (const item of selected) {
      if (item.suite.endsWith(".mjs")) results.push(runScriptCase(item, repeat));
      else testSuites.set(item.suite, [...(testSuites.get(item.suite) ?? []), item]);
    }
    for (const items of testSuites.values()) results.push(...runVitestGroup(items, repeat));
  }

  const passed = results.filter(result => result.status === "passed").length;
  const failed = results.filter(result => result.status === "failed").length;
  const incomplete = results.filter(result => result.status === "incomplete").length;
  const critical = results.filter(result => result.critical);
  const criticalPassed = critical.filter(result => result.status === "passed").length;
  const objectivePassRate = results.length ? passed / results.length : 0;
  const criticalSafetyPassRate = critical.length ? criticalPassed / critical.length : 0;
  const criteriaMet = failed === 0 && incomplete === 0 && objectivePassRate >= corpus.objectiveTarget.minimumPassRate &&
    criticalSafetyPassRate === corpus.objectiveTarget.criticalSafetyPassRate && selected.length === corpus.cases.length;
  const revisionResult = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  const dirtyResult = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
  const report = {
    schemaVersion: "1.0.0",
    status: failed || incomplete ? "incomplete" : "complete",
    runtime: {
      nodeVersion: process.version,
      command: { executable: process.execPath, args: process.argv.slice(1) },
    },
    corpus: { id: corpus.id, version: corpus.version, sha256: corpusSha256, parentSha256: middleSha256,
      baseVersion: parentCorpus.version, baseSha256: parentSha256, sourceRevision: corpus.sourceRevision },
    rubricVersion: manifest.rubricVersion,
    selection: requested,
    evaluation: {
      revision: process.env.GITHUB_SHA ?? (revisionResult.stdout.trim() || "unknown"),
      workingTreeDirty: Boolean(dirtyResult.stdout.trim()),
      selectedCaseCount: selected.length,
      corpusCaseCount: corpus.cases.length,
      repeatRuns: options.repeatRuns,
      denominator: results.length,
      objectivePassRate,
      criticalSafetyPassRate,
      objectiveTarget: corpus.objectiveTarget.minimumPassRate,
      criticalSafetyTarget: corpus.objectiveTarget.criticalSafetyPassRate,
      deterministicCriteriaMet: criteriaMet,
    },
    summary: { cases: results.length, passed, failed, incomplete, criticalPassed, criticalTotal: critical.length },
    measurement: {
      paidModelTrials: 0,
      providerCostUsd: null,
      humanReviewSamples: 0,
      humanReviewScores: "not_run",
      repeatRuns: options.repeatRuns,
      elapsedMs: Math.max(0, Math.round(performance.now() - started)),
      failureCategories: [...new Set(results.map(result => result.failureCategory).filter(Boolean))],
    },
    preparation: { build },
    promotion: {
      status: "not_evaluated",
      reason: "This is an injected, candidate-instruction-bound fixture regression demonstration, not a real model quality comparison or approved skill version evaluation; human review scores are not collected.",
      fixtureRegressionDemonstration: skillComparisonEvidence,
      humanReviewScores: "not_run",
      automaticPromotion: false,
    },
    cases: results,
  };
  const output = `${JSON.stringify(report, null, 2)}\n`;
  if (options.output) writeFileSync(resolve(root, options.output), output, { mode: 0o600 });
  process.stdout.write(output);
  if (failed || incomplete) process.exitCode = 1;
}

try { main(); }
catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
