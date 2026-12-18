// Run with Node 22 and --import tsx. All site traffic stays in the fixture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const home = mkdtempSync(join(tmpdir(), "archipelago-capacity-"));
process.env.ARCHIPELAGO_HOME = home;
process.env.ARCHIPELAGO_ALLOW_PAID = "0";
const scope = { agentId: "capacity", jobId: "fixture" };
const url = "https://capacity.example.com/";
const site = async () => ({
  status: 200, headers: { "content-type": "text/html" },
  body: Buffer.from("<h1>Fixture catalogue</h1>" + "<button>Next</button>".repeat(100)),
});

// Measure only this process's Chromium tree. Summing RSS can count shared pages more than once.
function childMemory() {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" })
    .trim().split("\n").map(line => line.trim().split(/\s+/, 4));
  const children = new Set();
  for (let previous = -1; previous !== children.size;) {
    previous = children.size;
    for (const [pid, parent, , command] of rows) {
      if (children.has(parent) || (Number(parent) === process.pid && !command.endsWith("ps") && !command.endsWith("esbuild"))) children.add(pid);
    }
  }
  const kib = rows.reduce((sum, [pid, , rss]) => sum + (children.has(pid) ? Number(rss) : 0), 0);
  return { childProcesses: children.size, summedRssMiB: Math.round(kib / 1024) };
}

const { browserForJob, performBrowserAction, readBrowserView, captureBrowserFrame, closeBrowserForJob } =
  await import("../src/browser/agent-browser.ts");
const dockerMode = (process.env.ARCHIPELAGO_BROWSER_ISOLATION ?? "docker") === "docker";
const profile = join(home, "agents", scope.agentId, "browser-profile");
const name = "archipelago-browser-" + createHash("sha256").update(profile).digest("hex");
function docker(...args) {
  return execFileSync("docker", ["--host", "unix://" + join(homedir(), ".colima", "archipelago-isolation", "docker.sock"), ...args],
    { encoding: "utf8", timeout: 10000 }).trim();
}
function memory() {
  if (!dockerMode) return childMemory();
  const usage = docker("exec", name, "cat", "/sys/fs/cgroup/memory.current");
  assert.ok(Number(usage) > 0);
  return { containerMiB: Math.round(Number(usage) / 2 ** 20) };
}
const samples = [];
const active = () => {};
try {
  const start = performance.now();
  await browserForJob(scope, url, active, site);
  const launchMs = Math.round(performance.now() - start);
  let lastAction;
  for (let count = 1; count <= 3; count++) {
    const result = await performBrowserAction(scope, url, active, { action: count === 1 ? "navigate" : "tab-new", url });
    lastAction = performance.now();
    assert.match(result, /Fixture catalogue/);
    const view = readBrowserView(scope.agentId);
    assert.equal(view.tabs.length, count);
    const frame = await captureBrowserFrame({ ...scope, generation: view.generation });
    assert.ok(frame?.length);
    samples.push({ tabs: count, frameMs: Math.round(performance.now() - lastAction), ...memory() });
  }
  while (readBrowserView(scope.agentId).status !== "idle" && performance.now() - lastAction < 25000) await delay(200);
  assert.equal(readBrowserView(scope.agentId).status, "idle");
  const idleMs = Math.round(performance.now() - lastAction);
  // Idle detaches the viewer first. Capacity is released after Chromium has flushed the profile.
  const lock = join(home, "browser", "active.lock");
  while (existsSync(lock) && performance.now() - lastAction < 30000) await delay(100);
  assert.equal(existsSync(lock), false);
  const released = { ...childMemory(), releaseMs: Math.round(performance.now() - lastAction) };
  if (dockerMode) {
    released.containerRemoved = !docker("ps", "-a", "--format", "{{.Names}}").split("\n").includes(name);
    assert.ok(released.containerRemoved);
  }
  console.log(JSON.stringify({ hostGiB: Math.round(totalmem() / 2 ** 30), launchMs, samples, idleMs, released }));
  assert.equal(released.childProcesses, 0);
} finally {
  await closeBrowserForJob(scope);
  rmSync(home, { recursive: true, force: true });
  if (dockerMode && docker("volume", "ls", "--filter", "label=org.archipelago.browser=1", "-q").split("\n").includes(name))
    docker("volume", "rm", name);
}
