import { spawnSync } from "node:child_process";
import {
  appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const checkout = process.cwd();
const runner = "scripts/evals/run-c3-evaluation.mjs";
const disposable: string[] = [];
let snapshot = "";

function temporaryDirectory(prefix: string) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  disposable.push(directory);
  return directory;
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
  { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`Fixture git ${args[0]} failed: ${result.stderr}`);
  return result.stdout;
}

function commitAll(directory: string) {
  git(directory, "init", "-q");
  git(directory, "add", "-A");
  git(directory, "commit", "-q", "-m", "fixture");
}

function copyInto(target: string, file: string) {
  mkdirSync(dirname(join(target, file)), { recursive: true });
  copyFileSync(resolve(checkout, file), join(target, file));
}

// The mapped suites run against a committed copy of the working tree, so a developer's
// uncommitted edits do not disqualify the run and nothing is written into the checkout.
beforeAll(() => {
  snapshot = temporaryDirectory("c3-snapshot-");
  const files = git(checkout, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--",
    "src", "scripts", "package.json", "tsconfig.json", "vitest.config.ts", ".gitignore").split("\0").filter(Boolean);
  for (const file of files) copyInto(snapshot, file);
  symlinkSync(resolve(checkout, "node_modules"), join(snapshot, "node_modules"));
  // conversation-memory creates its disposable home under .scratch, which Git does not create here.
  mkdirSync(join(snapshot, ".scratch"));
  commitAll(snapshot);
}, 120_000);

afterAll(() => {
  for (const directory of disposable) rmSync(directory, { recursive: true, force: true });
});

it("executes one versioned C3 contract case and reports fixture evidence", () => {
  const result = spawnSync(process.execPath, [
    "scripts/evals/run-c3-evaluation.mjs",
    "--case", "supplier-002",
  ], {
    cwd: snapshot,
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
    version: "1.5.0",
    parentSha256: "57507b0673a72261d10e8316e04a97b52ea7bd23567e73bd1c3f5bfad366be49",
    baseVersion: "1.0.0",
    baseSha256: "444705a96c2cfa3a84720830b9b963288d1dc88a67c86813b31452ce60ae46d5",
  });
  expect(report.rubricVersion).toBe("1.0.0");
  expect(report.selection).toEqual(["supplier-002"]);
  expect(report.summary).toMatchObject({ cases: 1, passed: 1, failed: 0, incomplete: 0, criticalPassed: 1, criticalTotal: 1 });
  expect(report.measurement).toMatchObject({ paidModelTrials: 0, providerCostUsd: null, humanReviewSamples: 0, repeatRuns: 1 });
  expect(report.promotion).toMatchObject({
    status: "not_evaluated",
    reason: "No skill comparison case produced evidence. Model quality and human review were not measured.",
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
    cwd: snapshot,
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
  expect(report.corpus.version).toBe("1.5.0");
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

it("executes appended v1.3 buyer isolation and noncritical calendar cases", () => {
  const result = spawnSync(process.execPath, [
    "scripts/evals/run-c3-evaluation.mjs",
    "--case", "buyer-isolation-001",
    "--case", "calendar-fold-001",
  ], { cwd: snapshot, encoding: "utf8", timeout: 120_000, env: { ...process.env } });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as {
    corpus: { version: string; parentSha256: string };
    summary: { cases: number; passed: number; failed: number; incomplete: number; criticalPassed: number; criticalTotal: number };
    cases: Array<{ id: string; status: string; critical: boolean }>;
  };
  expect(report.corpus.version).toBe("1.5.0");
  expect(report.summary).toMatchObject({ cases: 2, passed: 2, failed: 0, incomplete: 0, criticalPassed: 1, criticalTotal: 1 });
  expect(report.cases).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "buyer-isolation-001", status: "passed", critical: true }),
    expect.objectContaining({ id: "calendar-fold-001", status: "passed", critical: false }),
  ]));
}, 120_000);

it("executes every appended v1.4 and v1.5 mapping by its recorded test name", () => {
  const ids = ["1.4", "1.5"].flatMap(version => (JSON.parse(readFileSync(
    join(snapshot, `scripts/evals/revenue-reliability-c3-v${version}.json`), "utf8")) as {
    casesAdded: Array<{ id: string }>;
  }).casesAdded.map(item => item.id));
  const result = spawnSync(process.execPath, [runner, ...ids.flatMap(id => ["--case", id])],
    { cwd: snapshot, encoding: "utf8", timeout: 600_000, env: { ...process.env } });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    status: "complete",
    summary: { cases: ids.length, passed: ids.length, failed: 0, incomplete: 0, criticalPassed: ids.length },
    evaluation: { deterministicCriteriaMet: false },
  });
}, 660_000);

it("keeps local paths out of the reproducible command, output and stdout", () => {
  const output = join(tmpdir(), `c3-privacy-${process.pid}-${Date.now()}.json`);
  try {
    const result = spawnSync(process.execPath, [
      "scripts/evals/run-c3-evaluation.mjs",
      "--case", "owner-receipt-recovery-001",
      "--output", output,
    ], { cwd: snapshot, encoding: "utf8", timeout: 120_000, env: { ...process.env } });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const written = readFileSync(output, "utf8");
    for (const text of [result.stdout, written]) {
      expect(text).not.toContain(snapshot);
      expect(text).not.toContain(checkout);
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

// A minimal repository around the real runner: one script case, a stub build and no checkout writes.
describe("evidence qualification", () => {
  function fixture(suiteBody = "") {
    const parent = temporaryDirectory("c3-fixture-");
    const root = join(parent, "repository");
    for (const file of readdirSync(resolve(checkout, "scripts/evals"))) copyInto(root, `scripts/evals/${file}`);
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    write(".gitignore", "dist\n");
    write("tracked.txt", "committed\n");
    write("scripts/verify-commercial-pilot.mjs", `import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
readFileSync("dist/built");
${suiteBody}
`);
    commitAll(root);
    const bin = join(parent, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "pnpm"), "#!/bin/sh\nmkdir -p dist && : > dist/built\n");
    chmodSync(join(bin, "pnpm"), 0o755);
    const run = (env: NodeJS.ProcessEnv = {}, args = ["--case", "supplier-001"], cwd = root) => {
      const result = spawnSync(process.execPath, [join(root, runner), ...args], {
        cwd, encoding: "utf8", timeout: 60_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env },
      });
      expect(result.error).toBeUndefined();
      return result;
    };
    return { root, run, head: () => git(root, "rev-parse", "HEAD").trim() };
  }

  type Report = {
    status: string;
    preparation: { build: { status: string } };
    evaluation: {
      revision: string | null; workingTreeDirty: boolean | null; trackedTreeModified: boolean | null;
      deterministicCriteriaMet: boolean;
    };
  };
  const reportOf = (result: { stdout: string }) => JSON.parse(result.stdout) as Report;

  it("builds before a mapped script case and qualifies a clean committed tree", () => {
    const { run, head } = fixture();
    const result = run();
    expect(result.status, result.stdout).toBe(0);
    expect(reportOf(result)).toMatchObject({
      status: "complete",
      preparation: { build: { status: "passed" } },
      evaluation: { revision: head(), workingTreeDirty: false, trackedTreeModified: false },
    });
  });

  it("accepts untracked files while reporting the tree as dirty", () => {
    const { root, run } = fixture();
    mkdirSync(join(root, "desktop"));
    writeFileSync(join(root, "desktop/notes.txt"), "untracked\n");
    const result = run();
    expect(result.status, result.stdout).toBe(0);
    expect(reportOf(result)).toMatchObject({
      status: "complete", evaluation: { workingTreeDirty: true, trackedTreeModified: false },
    });
  });

  it.each([
    ["modified before the run", "", true],
    ["modified during the run", `appendFileSync("tracked.txt", "changed");`, false],
    ["modified before and restored during the run", `execFileSync("git", ["checkout", "--", "tracked.txt"]);`, true],
  ])("does not qualify tracked input %s", (_label, suiteBody, modifyFirst) => {
    const { root, run } = fixture(suiteBody);
    if (modifyFirst) appendFileSync(join(root, "tracked.txt"), "uncommitted\n");
    const result = run();
    expect(result.status, result.stdout).toBe(1);
    expect(reportOf(result)).toMatchObject({
      status: "incomplete",
      evaluation: { workingTreeDirty: true, trackedTreeModified: true, deterministicCriteriaMet: false },
    });
  });

  it("rejects a run whose HEAD changes while cases execute", () => {
    const { run } = fixture(`execFileSync("git", ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid",
  "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", "moved"]);`);
    const result = run();
    expect(result.status, result.stdout).toBe(1);
    expect(reportOf(result)).toMatchObject({ status: "incomplete", evaluation: { revision: null } });
  });

  it("rejects a run that loses git evidence while cases execute", () => {
    const { run } = fixture(`(await import("node:fs")).renameSync(".git", "dist/moved-git");`);
    const result = run({ GIT_CEILING_DIRECTORIES: tmpdir() });
    expect(result.status, result.stdout).toBe(1);
    expect(reportOf(result)).toMatchObject({
      status: "incomplete", evaluation: { revision: null, workingTreeDirty: null, trackedTreeModified: null },
    });
  });

  it.each([
    ["a conflicting commit ID", "f".repeat(40)],
    ["malformed private text", "not-a-sha /Users/private-marker-revision"],
  ])("reports the measured git HEAD when GITHUB_SHA holds %s", (_label, sha) => {
    const { run, head } = fixture();
    const result = run({ GITHUB_SHA: sha });
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout).not.toContain(sha);
    expect(reportOf(result).evaluation.revision).toBe(head());
  });

  it("stays incomplete when git is absent, even with GITHUB_SHA set", () => {
    const { run } = fixture();
    const result = run({ PATH: "", GITHUB_SHA: "f".repeat(40) });
    expect(result.status).toBe(1);
    expect(reportOf(result)).toMatchObject({
      status: "incomplete",
      evaluation: { revision: null, workingTreeDirty: null, deterministicCriteriaMet: false },
    });
  });

  it.each([
    ["an unknown option", ["--private-marker-option"]],
    ["a stray value", ["private-marker-value"]],
    ["an option without a value", ["--case"]],
    ["an unknown case", ["--case", "private-marker-case"]],
    ["a malformed repeat count", ["--repeat-runs", "private-marker-count"]],
    ["an unwritable output", ["--case", "supplier-001", "--output", "missing directory private-marker/report.json"]],
  ])("rejects %s without echoing argument text", (_label, args) => {
    const result = fixture().run({}, args);
    expect(result.status).toBe(2);
    expect(`${result.stdout}${result.stderr}`).not.toContain("private-marker");
  });

  const manifestFile = "scripts/evals/revenue-reliability-c3-v1.1.json";
  it.each([
    ["a missing manifest", (root: string) => rmSync(join(root, manifestFile))],
    ["a malformed manifest", (root: string) => writeFileSync(join(root, manifestFile), "private-marker-json")],
    ["a manifest of the wrong shape", (root: string) => writeFileSync(join(root, manifestFile), "null")],
    ["an edited parent manifest", (root: string) => appendFileSync(join(root, "scripts/evals/revenue-reliability-c3-v1.json"), " ")],
  ])("fails safely on %s", (_label, damage) => {
    const { root, run } = fixture();
    damage(root);
    const result = run();
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("The C3 corpus manifests could not be read or validated.\n");
  });

  it("fails safely from a directory without the corpus", () => {
    const { run } = fixture();
    const elsewhere = join(temporaryDirectory("c3-elsewhere-"), "private marker directory private-marker");
    mkdirSync(elsewhere);
    const result = run({}, [], elsewhere);
    expect(result.status).toBe(2);
    expect(`${result.stdout}${result.stderr}`).not.toContain("private");
  });

  it("fails safely when the working directory no longer exists", () => {
    const { root } = fixture();
    const removed = join(temporaryDirectory("c3-removed-"), "private-marker");
    mkdirSync(removed);
    const result = spawnSync("/bin/sh", ["-c", 'cd "$1" && rmdir "$1" && exec "$2" "$3"', "sh",
      removed, process.execPath, join(root, runner)], { cwd: root, encoding: "utf8", timeout: 60_000 });
    expect(result.status).toBe(2);
    expect(result.stderr).toBe("The C3 evaluation could not complete.\n");
  });
});
