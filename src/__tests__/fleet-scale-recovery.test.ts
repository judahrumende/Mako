import { afterEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createConfiguredAgent, agentDirectory, stateFile, setUnattended } from "../local-config.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { promoteChief, transferWorker, workerResponsibility, manages } from "../team-ownership.js";
import { dispatchQueue } from "../supervisor.js";
import { work } from "../agent/worker.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { pauseFleet, fleetPaused, requireExecutionHost } from "../state/fleet-state.js";
import { observePath, connectivityStatus, continueOnline } from "../state/connectivity.js";
import { getAgentRoster } from "../dashboard/agent-service.js";
import { executionCapacity } from "../dispatch-lock.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import Database from "better-sqlite3";
import { readAgentSnapshot, upgradeExistingAgents } from "../state/agent-snapshot.js";
import { agentSchemaVersion } from "../state/database.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { workforceGrowth, type WorkforceAgent } from "../workforce-growth.js";
import { workspaceJobPreviews } from "../jobs/workspace-reads.js";

let root: string;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (root) rmSync(root, { recursive: true, force: true });
});

function diskBytes(dir: string): number {
  return readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
    const file = path.join(dir, entry.name);
    return total + (entry.isDirectory() ? diskBytes(file) : statSync(file).size);
  }, 0);
}

it("rehearses staged fleet growth, exclusive management, throttling and fenced restoration", async () => {
  root = mkdtempSync(path.join(os.tmpdir(), "fleet-scale-"));
  const home = path.join(root, "fleet");
  const backup = path.join(root, "backup");
  const restored = path.join(root, "restored");
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  const measurements: object[] = [];
  const measure = async (stage: string, action: () => Promise<unknown>) => {
    const start = performance.now();
    const result = await action();
    measurements.push({ stage, ms: Math.round(performance.now() - start), rssMiB: Math.round(process.memoryUsage().rss / 1024 ** 2), bytes: diskBytes(home) });
    return result;
  };
  const ids = ["chief-of-staff", "north", "south", ...Array.from({ length: 22 }, (_, i) => `worker-${i}`)];
  await measure("launch", async () => {
    await createConfiguredAgent({ id: ids[0]!, name: ids[0]!, instructions: "Fixture", openRouterKey: "fixture" });
  });
  await measure("25 identities", async () => {
    for (const id of ids.slice(1)) await createConfiguredAgent({ id, name: id, instructions: "Fixture", openRouterKey: `fixture-${id}`, teamChief: id === "north" || id === "south" });
  });
  const legacy = ids[24]!;
  const old = new Database(stateFile(agentDirectory(legacy)));
  try {
    old.exec("DROP TABLE delegation_quality_checks; DELETE FROM schema_version WHERE version=18");
  } finally { old.close(); }
  expect(readAgentSnapshot(legacy, db => agentSchemaVersion(db))).toBe(SCHEMA_VERSION - 1);
  await measure("startup migration", async () => {
    expect(upgradeExistingAgents([legacy])).toEqual([]);
  });
  expect(readAgentSnapshot(legacy, db => agentSchemaVersion(db))).toBe(SCHEMA_VERSION);
  for (const id of ids) setUnattended(agentDirectory(id), { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 20_000_000, maxRequestNanos: 1_000_000 });
  const mandate = operatingMandate();
  confirmOperatingMandate({ confirm: true, policyVersion: mandate.policyVersion, expectedRevision: 0, terms: {
    research: true, supplierAudits: true, manageTeams: true, customerReplies: true, openAi: true,
    tavily: true, agentMail: true, inboundOnly: true, monthlyAudCents: 0, monthlyUsdCents: 500,
    reserveAudCents: 0, growthPercent: 0,
  } });
  const workers = ids.slice(3);
  const split = { expectedRevision: 0, first: { managerId: "north", workers: workers.slice(0, 11) },
    second: { managerId: "south", workers: workers.slice(11) } };
  await measure("promotion", async () => { promoteChief(split); });
  expect(promoteChief(split).principalId).toBe("chief-of-staff");
  const before = workerResponsibility(workers[0]!);
  transferWorker({ expected: before, managerId: "south" });
  expect(manages("north", workers[0]!)).toBe(false);
  expect(manages("south", workers[0]!)).toBe(true);
  await measure("owner roster", async () => {
    const roster = await getAgentRoster("");
    expect(roster.workforce.counts.stored).toBe(25);
    expect(roster.workforce.capacity.status).toBe("unverified");
  });
  const queued = workers.slice(0, 4);
  const jobs = new Map<string, string>();
  const enqueueStart = performance.now();
  for (const id of queued) {
    const db = createDatabase(stateFile(agentDirectory(id)));
    try { jobs.set(id, new JobStore(db.raw).enqueue("Review fixture.", Date.now())); }
    finally { db.close(); }
  }
  let active = 0;
  let peak = 0;
  let firstRequestAt = 0;
  const request = vi.fn(async () => {
    firstRequestAt ||= performance.now();
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 30));
    active--;
    return Response.json({ id: crypto.randomUUID(), model: OPENROUTER_MODEL,
      usage: { prompt_tokens: 30, completion_tokens: 8, cost: 0.001 },
      choices: [{ finish_reason: "stop", message: { content: "Fixture complete." } }] });
  });
  vi.stubGlobal("fetch", request);
  // A low-memory host permits one execution at a time.
  vi.spyOn(os, "freemem").mockReturnValue(256 * 1024 ** 2);
  expect(executionCapacity(home).limit).toBe(1);
  const scanStart = performance.now();
  const offered = await dispatchQueue(ids, "supervisor");
  const queueScanMs = Math.round(performance.now() - scanStart);
  expect(new Set(offered.ids)).toEqual(new Set(queued));
  const inspectStart = performance.now();
  expect(workspaceJobPreviews([{ agentId: queued[0]!, id: jobs.get(queued[0]!)! }]).jobs[0]?.id)
    .toBe(jobs.get(queued[0]!));
  const inspectionMs = Math.round(performance.now() - inspectStart);
  const results = await Promise.all(queued.map(id => work(id, true)));
  expect(results.filter(result => result.state === "succeeded")).toHaveLength(1);
  expect(peak).toBe(1);
  for (const id of queued) await work(id, true);
  expect(request).toHaveBeenCalledTimes(4);
  // Exercise the real slot boundary with distinct fixture provider accounts.
  vi.mocked(os.freemem).mockReturnValue(2048 * 1024 ** 2);
  vi.spyOn(os, "loadavg").mockReturnValue([0, 0, 0]);
  const parallel = workers.slice(4, 9);
  for (const id of parallel) {
    const db = createDatabase(stateFile(agentDirectory(id)));
    try { new JobStore(db.raw).enqueue("Review another fixture.", Date.now()); }
    finally { db.close(); }
  }
  peak = 0;
  const repeated = await Promise.all([...parallel, parallel[0]!].map(id => work(id, true)));
  expect(repeated.filter(result => result.state === "succeeded")).toHaveLength(4);
  expect(peak).toBe(4);
  await work(parallel[4]!, true);
  expect(request).toHaveBeenCalledTimes(9);
  vi.mocked(os.freemem).mockReturnValue(32 * 1024 ** 2);
  expect((await dispatchQueue(ids, "supervisor")).limit).toBe(0);
  vi.mocked(os.freemem).mockReturnValue(2048 * 1024 ** 2);
  const waiting = workers[9]!;
  const db = createDatabase(stateFile(agentDirectory(waiting)));
  try { new JobStore(db.raw).enqueue("Review after reconnection.", Date.now()); }
  finally { db.close(); }
  observePath(false);
  expect(connectivityStatus().state).toBe("offline");
  expect((await dispatchQueue(ids, "supervisor")).ids).not.toContain(waiting);
  expect((await work(waiting, true)).state).toBe("idle");
  pauseFleet(true);
  observePath(true);
  const status = connectivityStatus();
  expect(status.state).toBe("awaiting");
  if (status.state !== "awaiting") throw Error("Missing outage.");
  expect(continueOnline(status.outage, () => ({ checked: true }), () => true)).toEqual({ checked: true });
  expect(fleetPaused()).toBe(true);
  expect((await dispatchQueue(ids, "supervisor")).ids).toEqual([]);
  expect((await work(waiting, true)).state).toBe("idle");
  pauseFleet(false);
  expect((await dispatchQueue(ids, "supervisor")).ids).toContain(waiting);
  expect((await work(waiting, true)).state).toBe("succeeded");
  expect((await work(waiting, true)).state).toBe("idle");
  pauseFleet(true);
  const run = (...args: string[]) => execFileSync(process.execPath, ["scripts/backup-restore.mjs", ...args], { stdio: "pipe" });
  await measure("backup", async () => { run("backup-fleet", home, backup); });
  await measure("restore", async () => { run("restore-fleet", backup, restored); });
  vi.stubEnv("ARCHIPELAGO_HOME", restored);
  expect(fleetPaused()).toBe(true);
  pauseFleet(false);
  expect(() => requireExecutionHost()).toThrow(/dispatch disabled/i);
  await expect(work(queued[0]!, true)).rejects.toThrow(/dispatch disabled/i);
  const restoredRoster = await getAgentRoster("");
  expect(restoredRoster.workforce.counts.stored).toBe(25);
  const restartStart = performance.now();
  const restart = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    "import {getAgentRoster} from './src/dashboard/agent-service.ts'; console.log(JSON.stringify((await getAgentRoster('')).workforce.counts))"],
    { encoding: "utf8" });
  expect(JSON.parse(restart)).toMatchObject({ stored: 25, active: 0 });
  expect(request).toHaveBeenCalledTimes(10);
  console.info("Fleet fixture measurements", JSON.stringify({ measurements, queueScanMs, inspectionMs,
    enqueueToFirstRequestMs: Math.round(firstRequestAt - enqueueStart),
    restartMs: Math.round(performance.now() - restartStart), lowMemoryPeak: 1, fixturePeak: peak,
    configuredLimit: 4, actualCapacity: "unverified" }));
}, 120_000);

it("measures idle and observed-active census calculations at every planned milestone", () => {
  const startedAt = Date.now();
  const milestones = [[0, 1], [1, 25], [3, 100], [5, 250], [7, 500], [10, 1000],
    [14, 2000], [18, 3000], [22, 4000], [26, 5000]] as const;
  const results = [];
  for (const [day, target] of milestones) {
    for (const state of ["idle", "running"] as const) {
      const agents: WorkforceAgent[] = Array.from({ length: target }, (_, i) => ({
        id: `fixture-${i}`, state, fresh: state === "running", blockers: [],
      }));
      const start = performance.now();
      const census = workforceGrowth({ startedAt, checkedAt: startedAt + day * 86_400_000, agents });
      results.push({ target, state, ms: Number((performance.now() - start).toFixed(2)),
        rssMiB: Math.round(process.memoryUsage().rss / 1024 ** 2) });
      expect(census.counts).toMatchObject({ current: target, active: state === "running" ? target : 0,
        idle: state === "idle" ? target : 0 });
      expect(census.capacity.status).toBe("unverified");
    }
  }
  console.info("Synthetic census measurements", JSON.stringify(results));
});
