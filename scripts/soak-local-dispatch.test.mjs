import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const script = resolve("scripts/soak-local-dispatch.mjs");
const node = process.execPath;

test("bounded fixture soak runs scheduled and operator work across a supervisor restart", () => {
  const scratch = mkdtempSync(join(tmpdir(), "mako-soak-test-"));
  try {
    const evidence = join(scratch, "evidence.jsonl");
    const result = spawnSync(node, [script,
      "--duration-ms=90000", "--cadence-ms=300", "--restart-every=1", "--max-cycles=2", "--downtime-ms=20",
      "--slow-every=2", "--slow-latency-ms=30", "--seed=386",
      "--max-requests=12", "--max-rss-mb=2048", "--max-disk-mb=256", `--evidence=${evidence}`,
    ], { encoding: "utf8", timeout: 150_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(result.stdout.trim().split("\n").at(-1));
    assert.equal(report.fixtureOnly, true);
    assert.equal(report.isolation.supervisorObservedHome, true);
    assert.equal(report.isolation.supervisorHomeUnderDisposableScratch, true);
    assert.equal(report.isolation.supervisorHomeDistinctFromParent, true);
    assert.equal(report.isolation.supervisorHomeEmptyAtStart, true);
    assert.equal(report.isolation.supervisorHomePath, "supervisor-home");
    assert.deepEqual(report.isolation.worker, {
      homeOverride: false, loopbackGuard: false, state: "disposable-ARCHIPELAGO_HOME", providerTransport: "loopback-fixture-url",
    });
    assert.equal(report.stopReason, "cycle-limit");
    assert.equal(report.completedCycles, 2);
    assert.equal(report.operatorJobs, 1);
    assert.equal(report.failedCycles, 0);
    assert.equal(report.processRestarts, 2);
    assert.equal(report.scheduledWork.status, "observed");
    assert.equal(report.scheduledWork.count, 1);
    assert.equal(report.scheduledWork.completedCount, 1);
    assert.equal(report.scheduledWork.failedCount, 0);
    assert.equal(report.scheduledWork.unfinishedCount, 0);
    assert.equal(report.duplicateProviderAttempts, 0);
    assert.equal(report.providerAttempts, 2);
    assert.equal(report.effectEvidence.fixtureProviderAttempts, report.providerAttempts);
    assert.equal(report.effectEvidence.liveProviderRequests.status, "structurally-excluded-by-loopback-fixture");
    assert.equal(report.effectEvidence.customerEffects.status, "not-instrumented");
    assert.equal(report.effectEvidence.paymentEffects.status, "not-instrumented");
    assert.equal(report.effectEvidence.unauthorizedEffects.status, "not-instrumented");
    assert.equal("unauthorizedEffects" in report, false);
    assert.equal("liveProviderRequests" in report, false);
    assert.equal("customerEffects" in report, false);
    assert.equal("paymentEffects" in report, false);
    assert.equal(report.resources.rss.kind, "sampled-process-tree");
    assert.equal(report.resources.rss.hardOsLimit, false);
    assert.equal(report.resources.rss.workloadSampleErrors, "ignored");
    assert.equal(report.resources.disk.kind, "sampled-disposable-filesystem");
    assert.equal(report.resources.disk.hardOsLimit, false);
    assert.equal(report.resources.rss.stopThresholdBytes, 2_048 * 1024 * 1024);
    assert.equal(report.resources.disk.stopThresholdBytes, 256 * 1024 * 1024);
    assert.ok(report.notes.some(note => note.includes("not hard operating-system limits")));
    assert.equal(report.backupRestore.status, "verified", JSON.stringify(report.backupRestore));
    assert.ok(report.faultApplications >= 1);
    assert.ok(report.workloadDurationMs <= 81_000, "dispatch work must honor its wall-clock deadline");
    assert.ok(report.actualDurationMs <= 90_000, "the bounded regression should finish cleanup before its deadline");
    const events = readFileSync(evidence, "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.ok(events.some(event => event.type === "run-start"));
    assert.ok(events.some(event => event.type === "run-stop"));
    const journey = events.filter(event => ["job-admitted", "cycle-complete", "supervisor-restart"].includes(event.type));
    assert.deepEqual(journey.map(event => [event.type, event.cycle]), [
      ["job-admitted", 1], ["cycle-complete", 1], ["supervisor-restart", 1],
      ["job-admitted", 2], ["cycle-complete", 2], ["supervisor-restart", 2],
    ]);
    assert.equal(journey[1].scheduleId, "soak-recurring");
    assert.equal(journey[1].state, "succeeded");
    assert.equal(journey[3].trigger, "operator");
    assert.equal(journey[4].jobId, journey[3].jobId);
    assert.equal(journey[4].state, "succeeded");
    const ledger = readFileSync(report.fixtureLedgerPath, "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.ok(ledger.some(event => event.type === "provider-attempt"));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("soak rejects an unbounded or invalid duration before starting fixtures", () => {
  const result = spawnSync(node, [script, "--duration-ms=0"], { encoding: "utf8", timeout: 30_000 });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /duration/i);
});
