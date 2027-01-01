import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("100-profile fixture benchmark reports active and idle provider evidence", () => {
  const result = spawnSync(process.execPath, [
    "scripts/benchmark-local-dispatch.mjs",
    "--workers=1",
    "--profiles=100",
    "--history=0",
    "--samples=1",
    "--warmup=0",
    // Holds the Worker alive across several 250ms process snapshots.
    "--latency-ms=2000",
  ], { encoding: "utf8", timeout: 120_000 });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.ok(report.evidence.workerStatsSamples > 0, "the running Worker is observed in a process snapshot");
  assert.ok(report.evidence.sampledWorkerRssBytesPeak > 0, "the observed Worker reports its memory");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim().length > 0;
  assert.equal(report.candidateRevision, head);
  assert.equal(report.candidateWorkingTreeDirty, dirty);
  assert.equal(report.seed.applies, false);
  assert.match(report.seed.reason, /no seeded PRNG/i);
  assert.equal(report.environment.activeProfiles, 1);
  assert.equal(report.environment.idleProfiles, 99);
  assert.equal(report.evidence.providerUsageCounts.active.actualRows, 1);
  assert.equal(report.evidence.providerUsageCounts.idle.reservationRows, 0);
  assert.equal(report.evidence.stateDatabaseBytes.active.profiles, 1);
  assert.equal(report.evidence.stateDatabaseBytes.idle.profiles, 99);
  const idle = report.evidence.idleSupervisorBaseline;
  assert.equal(idle.cpu.known, true, idle.cpu.reason);
  assert.equal(report.evidence.invalidProcessSnapshots, 0);
  assert.equal(idle.postDrainRssBytes.n, 20);
  assert.ok(idle.cpu.intervalMs >= 5_000, "idle window spans a supervisor heartbeat");
  assert.ok(idle.cpu.totalMs > 0, "a scanning supervisor uses some CPU");
  assert.ok(idle.cpu.totalMs < report.evidence.supervisorTotalProcessCpuMs);
});

test("4-worker burst benchmark reports profile queue and completion distribution", () => {
  const result = spawnSync(process.execPath, [
    "scripts/benchmark-local-dispatch.mjs",
    "--workers=4",
    "--profiles=16",
    "--history=0",
    "--samples=8",
    "--warmup=0",
    "--latency-ms=0",
  ], { encoding: "utf8", timeout: 120_000 });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  const distribution = report.evidence.workerDistribution;
  assert.equal(distribution.unit, "active_profile");
  assert.equal(distribution.profiles.length, 4);
  assert.equal(new Set(distribution.profiles.map(row => row.profile)).size, 4);
  assert.equal(distribution.totals.measuredJobs, 8);
  assert.equal(distribution.totals.completedJobs, report.evidence.completedJobs);
  assert.equal(distribution.profiles.reduce((sum, row) => sum + row.measuredJobs, 0), 8);
  assert.equal(distribution.profiles.reduce((sum, row) => sum + row.completedJobs, 0), report.evidence.completedJobs);
  for (const row of distribution.profiles) {
    assert.equal(row.measuredJobs, 2);
    assert.equal(row.completedJobs, 2);
    assert.equal(row.queueDelayMs.n, 2);
    assert.equal(row.admissionToTerminalMs.n, 2);
  }
});
