import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { join, resolve } from "node:path";
import { classifyMappedAssertions } from "./c3-eval-classifier.mjs";

// Only messages raised as EvaluationError are printed. Any other failure gets a fixed
// message, so paths, manifest contents and argument text never reach the output.
class EvaluationError extends Error {}

let root;

// Published manifests are hashed exactly as stored. Each later manifest must
// name its immediate parent's file and digest, so an edited parent fails closed.
const chainFiles = [
  "revenue-reliability-c3-v1.json",
  "revenue-reliability-c3-v1.1.json",
  "revenue-reliability-c3-v1.2.json",
  "revenue-reliability-c3-v1.3.json",
  "revenue-reliability-c3-v1.4.json",
  "revenue-reliability-c3-v1.5.json",
];

function loadCorpus() {
  try {
    const chain = chainFiles.map(file => {
      const bytes = readFileSync(resolve(root, "scripts/evals", file));
      return { file, sha256: createHash("sha256").update(bytes).digest("hex"), json: JSON.parse(bytes.toString("utf8")) };
    });
    for (let index = 1; index < chain.length; index += 1) {
      const link = chain[index];
      if (link.json.parentFile !== chain[index - 1].file || link.json.parentSha256 !== chain[index - 1].sha256) {
        throw new Error("Manifest chain mismatch.");
      }
    }
    const base = chain[0];
    const latest = chain[chain.length - 1];
    const cases = [...base.json.cases, ...chain.slice(1).flatMap(link => link.json.casesAdded)];
    const corpus = {
      ...base.json,
      ...chain.slice(1).reduce((merged, link) => ({ ...merged, ...link.json }), {}),
      rubric: base.json.rubric,
      cases,
    };
    const wellFormed = cases.every(item => typeof item?.id === "string" && typeof item.suite === "string" &&
      typeof item.test === "string") && Number.isFinite(corpus.objectiveTarget?.minimumPassRate) &&
      Number.isFinite(corpus.objectiveTarget.criticalSafetyPassRate);
    if (!wellFormed) throw new Error("Manifest shape mismatch.");
    return { base, immediateParent: chain[chain.length - 2], latest, corpus };
  } catch {
    throw new EvaluationError("The C3 corpus manifests could not be read or validated.");
  }
}

// Untracked files mark the tree dirty; only changes to tracked files disqualify a run.
function gitEvidence() {
  const revision = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=normal"],
    { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const text = (revision.stdout ?? "").trim();
  const entries = !status.error && status.status === 0 ? status.stdout.split("\n").filter(Boolean) : null;
  return {
    head: !revision.error && revision.status === 0 && /^[0-9a-f]{40}$/.test(text) ? text : null,
    dirty: entries ? entries.length > 0 : null,
    trackedModified: entries ? entries.some(entry => !entry.startsWith("??")) : null,
  };
}

// A flag is true if either observation saw it, and unknown if either observation is missing.
function eitherObservation(before, after) {
  return before === null || after === null ? null : before || after;
}

function argumentsFrom(argv) {
  const result = { cases: [], repeatRuns: 1, output: null, commandArguments: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    const value = argv[index + 1];
    if (option === "--case" && value) { result.cases.push(value); result.commandArguments.push("--case", value); index += 1; }
    else if (option === "--repeat-runs" && value) { result.repeatRuns = Number(value); index += 1; }
    else if (option === "--output" && value) { result.output = value; index += 1; }
    else throw new EvaluationError("Unsupported or incomplete option.");
  }
  if (!Number.isSafeInteger(result.repeatRuns) || result.repeatRuns < 1 || result.repeatRuns > 10) {
    throw new EvaluationError("repeat-runs must be an integer from 1 to 10.");
  }
  // Only the validated repeat count is reproducible; the output path is local and is never reported.
  if (result.repeatRuns !== 1) result.commandArguments.push("--repeat-runs", String(result.repeatRuns));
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
  root = process.cwd();
  const { base, immediateParent, latest, corpus } = loadCorpus();
  const options = argumentsFrom(process.argv.slice(2));
  const requested = options.cases.length ? [...new Set(options.cases)] : corpus.cases.map(item => item.id);
  const unknown = requested.filter(id => !corpus.cases.some(item => item.id === id));
  if (unknown.length) throw new EvaluationError("Unknown corpus case.");
  const selected = corpus.cases.filter(item => requested.includes(item.id));
  // Observed before and after the cases run, so a moved HEAD or a temporary edit cannot qualify.
  const before = gitEvidence();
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
  // Missing git evidence is not a clean tree or a known revision, so the run cannot be complete.
  // Only the measured HEAD identifies the evaluated tree; environment values such as GITHUB_SHA are ignored.
  const after = gitEvidence();
  const revision = before.head !== null && before.head === after.head ? before.head : null;
  const workingTreeDirty = eitherObservation(before.dirty, after.dirty);
  const trackedTreeModified = eitherObservation(before.trackedModified, after.trackedModified);
  const evidenceComplete = revision !== null && trackedTreeModified === false;
  const criteriaMet = evidenceComplete && failed === 0 && incomplete === 0 &&
    objectivePassRate >= corpus.objectiveTarget.minimumPassRate &&
    criticalSafetyPassRate === corpus.objectiveTarget.criticalSafetyPassRate && selected.length === corpus.cases.length;
  const report = {
    schemaVersion: "1.0.0",
    status: failed || incomplete || !evidenceComplete ? "incomplete" : "complete",
    runtime: {
      nodeVersion: process.version,
      command: { executable: "node", args: ["scripts/evals/run-c3-evaluation.mjs", ...options.commandArguments] },
    },
    corpus: { id: corpus.id, version: corpus.version, sha256: latest.sha256, parentSha256: immediateParent.sha256,
      baseVersion: base.json.version, baseSha256: base.sha256, sourceRevision: corpus.sourceRevision },
    rubricVersion: latest.json.rubricVersion,
    selection: requested,
    evaluation: {
      revision,
      workingTreeDirty,
      trackedTreeModified,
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
      reason: skillComparisonEvidence
        ? "This is an injected, candidate-instruction-bound fixture regression demonstration, not a real model quality comparison or approved skill version evaluation; human review scores are not collected."
        : "No skill comparison case produced evidence. Model quality and human review were not measured.",
      fixtureRegressionDemonstration: skillComparisonEvidence,
      humanReviewScores: "not_run",
      automaticPromotion: false,
    },
    cases: results,
  };
  const output = `${JSON.stringify(report, null, 2)}\n`;
  if (options.output) {
    try { writeFileSync(resolve(root, options.output), output, { mode: 0o600 }); }
    catch { throw new EvaluationError("The report output file could not be written."); }
  }
  process.stdout.write(output);
  if (failed || incomplete || !evidenceComplete) process.exitCode = 1;
}

try { main(); }
catch (error) {
  process.stderr.write(`${error instanceof EvaluationError ? error.message : "The C3 evaluation could not complete."}\n`);
  process.exitCode = 2;
}
