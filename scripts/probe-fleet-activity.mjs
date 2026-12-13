import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { workspaceActivity, workspaceJobPreviews } from "../src/jobs/workspace-reads.ts";
import { createDatabase } from "../src/state/database.ts";
import { JobStore } from "../src/state/jobs.ts";
import { agentDirectory } from "../src/fleet-paths.ts";
import { dispatchQueue } from "../src/supervisor.ts";

function check(size, running, at) {
  const activity = workspaceActivity(at);
  assert.deepEqual(activity.partial, []);
  assert.equal(activity.dispatcher.agents.length, size);
  assert.equal(activity.summary.running, running);
  assert.equal(activity.summary.queued, running);
  assert.equal(activity.summary.unconfirmed, 0);
  assert.equal(activity.summary.scheduled, 0);
  assert.equal(activity.summary.review, 0);
  assert.equal(activity.working.length, running);
  return activity.dispatcher.agents.map(agent => agent.agentId);
}

function range(samples) {
  const sorted = samples.sort((a, b) => a - b);
  return [sorted[0], sorted[2], sorted[4]].map(ms => Number(ms.toFixed(2)));
}

async function probe(busy) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-activity-"));
  process.env.ARCHIPELAGO_HOME = home;
  try {
    const template = path.join(home, "template.db");
    const db = createDatabase(template);
    const at = Date.now();
    let id;
    try {
      if (busy) {
        const jobs = new JobStore(db.raw);
        id = jobs.enqueue("Current", at);
        assert(jobs.claim(at, at + 600_000));
        jobs.enqueue("Pending", at);
      }
    } finally { db.close(); }
    let count = 0;
    for (const size of [25, 100, 250, 500]) {
      while (count < size) {
        const name = `lab-${++count}`;
        const directory = agentDirectory(name);
        assert.equal(path.dirname(directory), path.join(home, "agents"));
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, "agent.json"), JSON.stringify({
          name, instructions: "Offline", keyEnv: "ARCHIPELAGO_KEY_FIXTURE",
          lifetimeLimitNanos: 1_000_000, dailyLimitNanos: 1_000_000, maxTurns: 1,
        }));
        fs.copyFileSync(template, path.join(directory, "state.db"));
      }
      const delays = [], inspections = [], dispatch = [];
      const start = performance.now();
      const ids = check(size, busy ? size : 0, at);
      const firstMs = Math.round(performance.now() - start);
      const checkDispatch = async () => {
        const before = performance.now();
        const queue = await dispatchQueue(ids, "supervisor");
        const elapsed = performance.now() - before;
        assert.deepEqual(queue.unavailable, []);
        assert.deepEqual(queue.ids, busy ? ids : []);
        return elapsed;
      };
      const firstDispatchMs = Math.round(await checkDispatch());
      for (let i = 1; i <= 5; i++) {
        await turn();
        const queued = performance.now();
        const delay = turn().then(() => performance.now() - queued);
        check(size, busy ? size : 0, at + i);
        delays.push(await delay);
        dispatch.push(await checkDispatch());
        if (id) {
          const before = performance.now();
          const result = workspaceJobPreviews([{ agentId: "lab-1", id }]);
          inspections.push(performance.now() - before);
          assert.equal(result.jobs[0]?.id, id);
        }
      }
      const queueMs = range(delays);
      console.log({ busy, size, firstMs, queueMs, inspectMs: id ? range(inspections) : null,
        firstDispatchMs, dispatchMs: range(dispatch),
        rssMiB: Math.round(process.memoryUsage().rss / 2 ** 20) });
      if (queueMs[1] >= 100) return false;
      const profile = path.join(agentDirectory("lab-1"), "agent.json");
      fs.renameSync(profile, `${profile}.saved`);
      const partial = workspaceActivity(at + 6);
      assert.deepEqual(partial.partial, ["lab-1"]);
      assert.equal(partial.summary.complete, false);
      assert.equal(partial.summary.running, busy ? size - 1 : 0);
      assert.equal(partial.summary.queued, busy ? size - 1 : 0);
      fs.renameSync(`${profile}.saved`, profile);
      check(size, busy ? size : 0, at + 7);
      const restart = spawnSync(process.execPath, ["--import", "tsx", process.argv[1],
        "restart", String(size), String(busy ? size : 0), String(at)], { stdio: "inherit" });
      assert.equal(restart.status, 0);
    }
    return true;
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

if (process.argv[2] === "restart") {
  assert(process.env.ARCHIPELAGO_HOME?.startsWith(path.join(os.tmpdir(), "fleet-activity-")));
  const [size, running, at] = process.argv.slice(3).map(Number);
  const start = performance.now();
  check(size, running, at);
  console.log({ restartReadMs: Math.round(performance.now() - start) });
  const stale = workspaceActivity(at + 20_000);
  assert.equal(stale.summary.complete, true);
  assert.equal(stale.summary.running, 0);
  assert.equal(stale.summary.unconfirmed, running);
  assert.equal(stale.summary.queued, running);
  assert.equal(stale.working.length, 0);
} else {
  const idle = await probe(false);
  const busy = await probe(true);
  assert(idle && busy, "Median event-loop delay reached 100 ms");
}
