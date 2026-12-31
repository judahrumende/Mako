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
    "--latency-ms=0",
  ], { encoding: "utf8", timeout: 120_000 });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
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
});
