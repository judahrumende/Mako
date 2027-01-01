import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { cpuSamplerSource, idleSupervisorCpu, requestCpuSample } from "./benchmark-idle-cpu.mjs";

const sample = (userUs, systemUs, atNs) => ({ userUs, systemUs, atNs: String(atNs) });
const window = {
  start: sample(900_000, 100_000, 7_000_000_000n),
  end: sample(930_000, 120_000, 12_000_000_000n),
  jobsDrained: true,
  activeWorkObserved: false,
};

test("reports only the CPU used between the two idle samples", () => {
  assert.deepEqual(idleSupervisorCpu(window), {
    known: true, userMs: 30, systemMs: 20, totalMs: 50, intervalMs: 5_000, percentOfOneCore: 1,
  });
});

for (const [name, change, reason] of [
  ["jobs never drained", { jobsDrained: false }, "jobs_not_drained"],
  ["a Worker was still running", { activeWorkObserved: true }, "active_work_observed"],
  ["the first sample is missing", { start: null }, "supervisor_sample_unavailable"],
  ["the last sample is missing", { end: null }, "supervisor_sample_unavailable"],
  ["user CPU went backwards", { end: sample(899_999, 120_000, 12_000_000_000n) }, "negative_cpu_delta"],
  ["system CPU went backwards", { end: sample(930_000, 99_999, 12_000_000_000n) }, "negative_cpu_delta"],
  ["a CPU counter is missing", { end: { userUs: 930_000, atNs: "12000000000" } }, "malformed_supervisor_sample"],
  ["a CPU counter is not a number", { start: sample("900000", 100_000, 7_000_000_000n) }, "malformed_supervisor_sample"],
  ["a CPU counter is negative", { start: sample(-1, 100_000, 7_000_000_000n) }, "malformed_supervisor_sample"],
  ["a timestamp is unreadable", { end: sample(930_000, 120_000, "soon") }, "malformed_supervisor_sample"],
  ["a process snapshot was invalid", { invalidProcessSnapshot: true }, "invalid_process_snapshot"],
  ["the clock did not advance", { end: window.start }, "invalid_idle_interval"],
]) {
  test(`reports idle CPU as unavailable, not zero, when ${name}`, () => {
    assert.deepEqual(idleSupervisorCpu({ ...window, ...change }), { known: false, reason });
  });
}

const sampledChild = program => spawn(process.execPath, [
  "--import", `data:text/javascript,${encodeURIComponent(cpuSamplerSource)}`, "--eval", program,
], { stdio: ["ignore", "pipe", "inherit", "ipc"] });

test("a sampled process excludes the CPU it spent before the idle window", async () => {
  const child = sampledChild(`
    const until = process.cpuUsage().user + 400_000;
    while (process.cpuUsage().user < until);
    console.log("busy work done");
    setInterval(() => {}, 1_000);
  `);
  try {
    await once(child.stdout, "data");
    const start = await requestCpuSample(child);
    await delay(500);
    const end = await requestCpuSample(child);
    const cpu = idleSupervisorCpu({ start, end, jobsDrained: true, activeWorkObserved: false });
    assert.equal(cpu.known, true);
    assert.ok(start.userUs >= 400_000, "busy work happened in the sampled process");
    assert.ok(cpu.totalMs < 200, `idle window used ${cpu.totalMs} ms`);
    assert.ok(cpu.intervalMs >= 450);
  } finally {
    child.kill("SIGKILL");
  }
});

test("a process that has exited yields no sample", async () => {
  const child = sampledChild("");
  await once(child, "close");
  assert.equal(await requestCpuSample(child), null);
});

test("a process that never answers yields no sample", async () => {
  const child = spawn(process.execPath, ["--eval", "process.on('message', () => {})"], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  try {
    assert.equal(await requestCpuSample(child, 200), null);
  } finally {
    child.kill("SIGKILL");
  }
});
