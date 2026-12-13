import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { workspaceActivity, workspaceJobPreviews } from "../src/jobs/workspace-reads.ts";
import { createDatabase } from "../src/state/database.ts";
import { JobStore } from "../src/state/jobs.ts";
import { agentDirectory } from "../src/fleet-paths.ts";
import { dispatchQueue } from "../src/supervisor.ts";
import { initializeAgent, stateFile } from "../src/local-config.ts";
import { work } from "../src/agent/worker.ts";
import { createDashboardServer } from "../src/dashboard/server.ts";

async function listen(server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function routes(ids) {
  const runner = "lab-1";
  const db = createDatabase(stateFile(agentDirectory(runner)));
  const jobs = new JobStore(db.raw);
  let calls = 0;
  let requestedAt;
  const provider = createServer((request, response) => {
    requestedAt = performance.now();
    request.resume();
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      id: `probe-${ids.length}-${++calls}`, model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: "Local fixture completed." } }],
    }));
  });
  process.env.ARCHIPELAGO_ALLOW_PAID = "0";
  process.env.ARCHIPELAGO_FIXTURE_URL = await listen(provider);
  const dashboard = createDashboardServer();
  try {
    const origin = await listen(dashboard);
    const read = async route => {
      const response = await fetch(origin + route);
      assert.equal(response.status, 200);
      return response.json();
    };
    const overview = "/api/chief/overview", feed = "/api/live/feed";
    const chief = [], live = [], notifications = [], queue = [], completion = [];
    await read(overview);
    await read(feed);
    await read("/api/notifications");
    for (let i = 1; i <= 5; i++) {
      const id = jobs.enqueue("Reply with a short confirmation.");
      jobs.pause("Fixture pause");
      assert.deepEqual((await dispatchQueue(ids, "supervisor")).ids, []);
      assert.equal((await work(runner, true)).state, "idle");
      assert.equal(calls, i - 1);
      jobs.resume();
      const ready = performance.now();
      const next = await dispatchQueue(ids, "supervisor");
      assert.deepEqual(next.ids, [runner]);
      const result = await work(next.ids[0], true);
      completion.push(performance.now() - ready);
      assert.deepEqual(result, { jobId: id, state: "succeeded" });
      assert.equal(calls, i);
      queue.push(requestedAt - ready);
      const start = performance.now();
      const status = await read(overview);
      const received = performance.now();
      const events = await read(feed);
      const feedReceived = performance.now();
      const notices = await read("/api/notifications");
      notifications.push(performance.now() - feedReceived);
      live.push(feedReceived - received);
      chief.push(received - start);
      assert.equal(status.summary.complete, true);
      assert.equal(status.dispatcher.agents.length, ids.length);
      assert.equal(status.summary.queued, 0);
      assert(status.attention.some(item => item.href === "/inbox/worker-proposals/proposal"));
      assert(notices.items.some(item => item.reviewUrl === "/inbox/worker-proposals/proposal" && !item.resolved));
      assert(status.recent.some(job => job.id === id));
      assert(!events.unavailable.includes("Agents"));
      assert(events.events.some(event => event.href === `/jobs/${runner}/${id}`));
    }
    console.log({ size: ids.length, chiefHttpMs: range(chief), liveHttpMs: range(live), notificationsHttpMs: range(notifications),
      resumeToRequestMs: range(queue), resumeToCompletionMs: range(completion), calls });
  } finally {
    dashboard.close();
    provider.close();
    db.close();
  }
}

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
    if (!busy) {
      await initializeAgent("lab-1", "Offline");
      const chief = await initializeAgent("chief-of-staff", "Offline");
      const state = createDatabase(stateFile(chief));
      new JobStore(state.raw).enqueueOnce("proposal", "Review proposal", '```worker-proposal\n{"name":"Drafts","instructions":"Prepare drafts."}\n```');
      state.close();
      count = 2;
    }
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
      if (!busy) await routes(ids);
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
