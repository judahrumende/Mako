import assert from "node:assert/strict";
import test from "node:test";
import { parseProcessSnapshot } from "./benchmark-process-snapshot.mjs";

const node = "/opt/homebrew/bin/node /repo/dist/index.js";
const twoRuns = `
  100    50   1.0  2000 ${node} supervise
  101   100   2.5  1000 ${node} work bench-profile-01 --unattended
  200    60   9.0  8000 ${node} supervise
  201   200  80.0  4000 ${node} work bench-profile-01 --unattended
  202   200  70.0  3000 ${node} work bench-profile-02 --unattended
`;

test("reports only the Workers and RSS of the requested supervisor when two runs overlap", () => {
  assert.deepEqual(parseProcessSnapshot(twoRuns, 100), {
    supervisorRssBytes: 2_048_000, workerCount: 1, workerCpuPercent: 2.5, workerRssBytes: 1_024_000,
  });
  assert.deepEqual(parseProcessSnapshot(twoRuns, 200), {
    supervisorRssBytes: 8_192_000, workerCount: 2, workerCpuPercent: 150, workerRssBytes: 7_168_000,
  });
});

for (const [name, text] of [
  ["a Worker row has unreadable CPU", `100 50 1.0 2000 ${node} supervise\n101 100 ? 1000 ${node} work bench-profile-01`],
  ["a Worker row is truncated", `100 50 1.0 2000 ${node} supervise\n101 100 2.5`],
  ["the supervisor row has unreadable RSS", `100 50 1.0 - ${node} supervise`],
  ["the supervisor row is absent", `200 60 9.0 8000 ${node} supervise`],
  ["the output is empty", ""],
]) {
  test(`rejects the whole snapshot when ${name}`, () => {
    assert.equal(parseProcessSnapshot(text, 100), null);
  });
}

test("ignores malformed rows that belong to other processes", () => {
  const text = `garbage continuation line\n201 200 ? ? x\n100 50 0.0 2000 ${node} supervise`;
  assert.equal(parseProcessSnapshot(text, 100).workerCount, 0);
});
