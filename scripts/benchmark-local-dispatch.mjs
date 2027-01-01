import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import { createDatabase } from "../dist/state/database.js";
import { JobStore } from "../dist/state/jobs.js";
import { createConfiguredAgent, agentDirectory, setUnattended } from "../dist/local-config.js";
import { cpuSamplerSource, idleSupervisorCpu, requestCpuSample } from "./benchmark-idle-cpu.mjs";
import { parseProcessSnapshot } from "./benchmark-process-snapshot.mjs";
import { listenLoopback, closeLoopback, sendChatCompletion } from "./verification-fixture.mjs";

const arg = (name, fallback) => {
  const value = process.argv.find(item => item.startsWith(`--${name}=`))?.slice(name.length + 3);
  return value === undefined ? fallback : Number(value);
};
const workers = arg("workers", 1);
const profiles = arg("profiles", 16);
const history = arg("history", 0);
const samples = arg("samples", 100);
const warmup = arg("warmup", 5);
const latencyMs = arg("latency-ms", 150);
const sequential = process.argv.includes("--sequential");
const outputPath = process.argv.find(item => item.startsWith("--output="))?.slice("--output=".length);
assert([1, 4].includes(workers), "--workers must be 1 or 4");
assert([16, 100, 1_000, 3_000].includes(profiles), "--profiles must be 16, 100, 1000, or 3000");
assert([0, 20_000].includes(history), "--history must be 0 or 20000");
assert(samples > 0 && warmup >= 0 && latencyMs >= 0, "Invalid repetition or latency count");

const home = await mkdtemp(join(tmpdir(), "mako-dispatch-bench-"));
process.env.ARCHIPELAGO_HOME = home;
process.env.ARCHIPELAGO_FIXTURE_URL = "";
const providerEvents = [];
let inFlight = 0;
let peakInFlight = 0;
const server = createServer(async (request, response) => {
  const started = performance.now();
  const requestWallAt = Date.now();
  try {
    assert.equal(request.url, "/api/v1/chat/completions");
    const payload = JSON.parse(await new Response(request).text());
    assert.equal(payload.model, "z-ai/glm-5.3-flash");
    const prompt = payload.messages.findLast(message => message.role === "user")?.content ?? "";
    const id = /bench-job:([a-z0-9-]+)/.exec(prompt)?.[1];
    assert.ok(id, "provider request did not include benchmark job identity");
    inFlight++;
    peakInFlight = Math.max(peakInFlight, inFlight);
    await delay(latencyMs);
    inFlight--;
    const responded = performance.now();
    const responseWallAt = Date.now();
    providerEvents.push({ id, requestWallAt, responseWallAt, durationMs: responded - started });
    sendChatCompletion(response, {
      id: `bench-${providerEvents.length}`, model: payload.model,
      usage: { prompt_tokens: 32, completion_tokens: 8, cost: 0.000012345 },
      message: { content: "Benchmark fixture completed." },
    });
  } catch (error) {
    inFlight = Math.max(0, inFlight - 1);
    console.error(error);
    response.writeHead(400).end();
  }
});

const percentiles = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = p => sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null;
  return { n: sorted.length, p50: at(.50), p95: at(.95), p99: at(.99), max: at(1) };
};
const databaseBytes = ids => ids.reduce((total, id) => total + ["state.db", "state.db-wal", "state.db-shm"].reduce((sum, name) => {
  try { return sum + statSync(join(agentDirectory(id), name)).size; } catch { return sum; }
}, 0), 0);
const providerUsage = ids => {
  const result = { reservationRows: 0, actualRows: 0, pendingRows: 0, rejectedRows: 0, unresolvedRows: 0, costNanosReportedByFixture: 0 };
  for (const id of ids) {
    const db = new Database(join(agentDirectory(id), "state.db"), { readonly: true });
    try {
      const rows = db.prepare("SELECT status,COUNT(*) AS count,COALESCE(SUM(cost_nanos),0) AS cost FROM provider_usage GROUP BY status").all();
      for (const row of rows) {
        result.reservationRows += row.count;
        result.costNanosReportedByFixture += row.cost;
        if (row.status === "actual") result.actualRows += row.count;
        else if (row.status === "pending") result.pendingRows += row.count;
        else if (row.status === "rejected") result.rejectedRows += row.count;
        else if (row.status === "unresolved") result.unresolvedRows += row.count;
      }
    } finally { db.close(); }
  }
  return result;
};
const profileIds = Array.from({ length: profiles }, (_, i) => `bench-profile-${String(i + 1).padStart(2, "0")}`);
const activeProfileIds = profileIds.slice(0, workers);
const idleProfileIds = profileIds.slice(workers);
const jobRows = [];
const enqueueDurations = [];
let supervisor;
try {
  process.env.ARCHIPELAGO_FIXTURE_URL = await listenLoopback(server);
  for (const id of profileIds) {
    await createConfiguredAgent({ id, name: id, instructions: "Complete each bounded local benchmark job without external actions.", openRouterKey: "local-fixture" });
    setUnattended(agentDirectory(id), { dailyLimitNanos: 1_000_000_000, lifetimeLimitNanos: 10_000_000_000, maxRequestNanos: 1_000_000 });
  }
  if (history) {
    for (const id of activeProfileIds) {
      const db = createDatabase(join(agentDirectory(id), "state.db"));
      try {
        const insert = db.raw.prepare("INSERT INTO agent_jobs(id,trigger,prompt,due_at,state,output,finished_at,transition_at) VALUES(?, 'operator', 'benchmark history', 0, 'succeeded', 'seeded terminal history', 0, 0)");
        const transition = db.raw.prepare("INSERT INTO job_transitions(job_id,claim,kind,state,at) VALUES(?,NULL,'complete','succeeded',0)");
        db.raw.transaction(() => {
          for (let i = 0; i < history; i++) {
            const idForHistory = `history-${id}-${String(i).padStart(5, "0")}`;
            insert.run(idForHistory);
            transition.run(idForHistory);
          }
        })();
      } finally { db.close(); }
    }
  }
  const total = samples + warmup;
  const enqueueIndex = i => {
    const id = activeProfileIds[i % activeProfileIds.length];
    const db = createDatabase(join(agentDirectory(id), "state.db"));
    try {
      const jobs = new JobStore(db.raw, false);
      const prompt = `bench-job:${i} Reply with the words benchmark complete.`;
      const enqueuedAt = Date.now();
      const before = performance.now();
      const jobId = jobs.enqueue(prompt);
      enqueueDurations.push(performance.now() - before);
      jobRows.push({ jobId, profile: id, sample: i >= warmup, enqueuedAt });
    } finally { db.close(); }
  };
  for (let i = 0; i < (sequential ? Math.min(workers, total) : total); i++) enqueueIndex(i);

  const dbBytesBefore = databaseBytes(profileIds);
  const dbBytesByGroupBefore = {
    active: databaseBytes(activeProfileIds),
    idle: databaseBytes(idleProfileIds),
  };
  const metricsFile = join(home, "supervisor-metrics.json");
  const preloadFile = join(home, "supervisor-metrics.mjs");
  writeFileSync(preloadFile, `${cpuSamplerSource}
    import { monitorEventLoopDelay } from 'node:perf_hooks';
    import { writeFileSync } from 'node:fs';
    const h = monitorEventLoopDelay({ resolution: 20 });
    h.enable();
    const started = process.cpuUsage();
    process.on('exit', () => {
      h.disable();
      const cpu = process.cpuUsage(started);
      writeFileSync(process.env.MAKO_BENCH_METRICS, JSON.stringify({
        eventLoopDelayNs: { n: h.count, p50: h.percentile(50), p95: h.percentile(95), p99: h.percentile(99), max: h.max },
        cpuMs: (cpu.user + cpu.system) / 1000,
        rssBytes: process.memoryUsage.rss(),
      }));
    });
  `);
  const supervisorStarted = performance.now();
  supervisor = spawn(process.execPath, [join(process.cwd(), "dist/index.js"), "supervise"], {
    env: { ...process.env, NODE_OPTIONS: `--import ${preloadFile}`, MAKO_BENCH_METRICS: metricsFile },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stderr = "";
  supervisor.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const exit = new Promise((resolve, reject) => supervisor.once("close", code => code === 0 || code === null ? resolve() : reject(new Error(`supervisor exit ${code}: ${stderr}`))));
  const deadline = Date.now() + 300_000;
  let workerPeak = 0;
  let workerLifetimeAvgCpuPercentMaxObserved = null;
  let workerRssBytesPeak = null;
  let workerStatsSamples = 0;
  let invalidProcessSnapshots = 0;
  const processSnapshot = () => {
    const snapshot = parseProcessSnapshot(execFileSync("/bin/ps", ["-axo", "pid=,ppid=,pcpu=,rss=,command="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }), supervisor.pid);
    if (!snapshot) invalidProcessSnapshots++;
    return snapshot;
  };
  let jobsDrainedAt;
  const idleWorkerCpu = [];
  const idleWorkerRss = [];
  const idleSupervisorRss = [];
  const monitor = activeProfileIds.map(id => {
    const db = new Database(join(agentDirectory(id), "state.db"), { readonly: true });
    return {
      db,
      active: db.prepare("SELECT EXISTS(SELECT 1 FROM agent_jobs WHERE state='running') AS active"),
      remaining: db.prepare("SELECT COUNT(*) AS count FROM agent_jobs WHERE state IN ('queued','running')"),
    };
  });
  while (Date.now() < deadline) {
    const active = monitor.reduce((count, item) => count + Number(item.active.get().active), 0);
    workerPeak = Math.max(workerPeak, active);
    const snapshot = processSnapshot();
    if (snapshot?.workerCount) {
      workerStatsSamples++;
      workerLifetimeAvgCpuPercentMaxObserved = Math.max(workerLifetimeAvgCpuPercentMaxObserved ?? 0, snapshot.workerCpuPercent);
      workerRssBytesPeak = Math.max(workerRssBytesPeak ?? 0, snapshot.workerRssBytes);
    }
    const remaining = monitor.reduce((count, item) => count + item.remaining.get().count, 0);
    const submittedBeforeRefill = jobRows.length;
    if (sequential) {
      const completed = jobRows.length - remaining;
      while (jobRows.length < total && jobRows.length - completed < workers) enqueueIndex(jobRows.length);
    }
    if (!remaining && jobRows.length >= total && submittedBeforeRefill === jobRows.length) {
      jobsDrainedAt = performance.now();
      break;
    }
    await delay(250);
  }
  const unfinishedJobs = () => monitor.reduce((count, item) => count + item.remaining.get().count, 0);
  const idleCpuWindow = { start: null, end: null, jobsDrained: false, activeWorkObserved: false, invalidProcessSnapshot: false };
  const observeIdle = snapshot => {
    if (!snapshot) idleCpuWindow.invalidProcessSnapshot = true;
    else if (snapshot.workerCount) idleCpuWindow.activeWorkObserved = true;
    return snapshot;
  };
  if (!unfinishedJobs()) {
    idleCpuWindow.jobsDrained = true;
    for (let i = 0; i < 20 && processSnapshot()?.workerCount !== 0; i++) await delay(250);
    await delay(500);
    observeIdle(processSnapshot());
    idleCpuWindow.start = await requestCpuSample(supervisor);
    for (let i = 0; i < 20; i++) {
      const snapshot = observeIdle(processSnapshot());
      if (snapshot) {
        idleWorkerCpu.push(snapshot.workerCpuPercent);
        idleWorkerRss.push(snapshot.workerRssBytes);
        idleSupervisorRss.push(snapshot.supervisorRssBytes);
      }
      await delay(250);
    }
    idleCpuWindow.end = await requestCpuSample(supervisor);
    observeIdle(processSnapshot());
    if (unfinishedJobs()) idleCpuWindow.activeWorkObserved = true;
  }
  monitor.forEach(item => item.db.close());
  supervisor.kill("SIGTERM");
  await exit;
  const activeDispatchMs = jobsDrainedAt - supervisorStarted;
  const supervisorLifecycleMs = performance.now() - supervisorStarted;
  const dbBytesAfter = databaseBytes(profileIds);
  const dbBytesByGroupAfter = {
    active: databaseBytes(activeProfileIds),
    idle: databaseBytes(idleProfileIds),
  };
  const supervisorMetrics = JSON.parse(readFileSync(metricsFile, "utf8"));
  const activeProviderUsage = providerUsage(activeProfileIds);
  const idleProviderUsage = providerUsage(idleProfileIds);
  assert.equal(idleProviderUsage.reservationRows, 0, "Idle profiles must make zero provider attempts");
  const stages = { admissionToClaimMs: [], claimToFixtureRequestMs: [], providerFixtureMs: [], fixtureResponseToTerminalMs: [], claimToTerminalMs: [], activeWorkOutsideFixtureMs: [], admissionToTerminalMs: [] };
  const workerDistribution = new Map(activeProfileIds.map(profile => [profile, {
    profile,
    measuredJobs: 0,
    completedJobs: 0,
    queueDelayMs: [],
    admissionToTerminalMs: [],
  }]));
  let successfulSamples = 0;
  for (const row of jobRows.filter(entry => entry.sample)) {
    const worker = workerDistribution.get(row.profile);
    worker.measuredJobs++;
    const db = new Database(join(agentDirectory(row.profile), "state.db"), { readonly: true });
    try {
      const job = db.prepare("SELECT transition_at, started_at, finished_at FROM agent_jobs WHERE id=?").get(row.jobId);
      const claim = db.prepare("SELECT at FROM job_transitions WHERE job_id=? AND kind='claim' ORDER BY sequence LIMIT 1").get(row.jobId);
      if (!job || job.finished_at == null || !claim) continue;
      successfulSamples++;
      worker.completedJobs++;
      // Queue admission has no dedicated persisted timestamp. The harness
      // records enqueue wall time and uses the claim transition for this run.
      const event = providerEvents.find(item => item.id === String(jobRows.indexOf(row)));
      if (event) {
        stages.providerFixtureMs.push(event.durationMs);
        stages.claimToFixtureRequestMs.push(Math.max(0, event.requestWallAt - claim.at));
        stages.fixtureResponseToTerminalMs.push(Math.max(0, job.finished_at - event.responseWallAt));
      }
      const queueDelayMs = Math.max(0, claim.at - row.enqueuedAt);
      stages.admissionToClaimMs.push(queueDelayMs);
      worker.queueDelayMs.push(queueDelayMs);
      stages.claimToTerminalMs.push(Math.max(0, job.finished_at - claim.at));
      stages.activeWorkOutsideFixtureMs.push(Math.max(0, job.finished_at - claim.at - (event?.durationMs ?? 0)));
      const admissionToTerminalMs = Math.max(0, job.finished_at - row.enqueuedAt);
      stages.admissionToTerminalMs.push(admissionToTerminalMs);
      worker.admissionToTerminalMs.push(admissionToTerminalMs);
    } finally { db.close(); }
  }
  assert.equal(successfulSamples, samples, `Expected ${samples} successful measured jobs, observed ${successfulSamples}`);
  assert.equal(providerEvents.length, total, `Expected exactly ${total} fixture requests`);
  for (const [stage, values] of Object.entries(stages)) assert.equal(values.length, samples, `Incomplete ${stage} observations`);
  const idleProfiles = profileIds.length - activeProfileIds.length;
  const admissionToClaim = percentiles(stages.admissionToClaimMs);
  const workerDistributionReport = {
    unit: "active_profile",
    note: "Each active profile owns one permanent Worker in this benchmark; profile rows show assignment and completion distribution for measured jobs.",
    profiles: [...workerDistribution.values()].map(worker => ({
      profile: worker.profile,
      measuredJobs: worker.measuredJobs,
      completedJobs: worker.completedJobs,
      queueDelayMs: percentiles(worker.queueDelayMs),
      admissionToTerminalMs: percentiles(worker.admissionToTerminalMs),
    })),
    totals: {
      measuredJobs: jobRows.filter(entry => entry.sample).length,
      completedJobs: successfulSamples,
      queueDelayMs: percentiles(stages.admissionToClaimMs),
      admissionToTerminalMs: percentiles(stages.admissionToTerminalMs),
    },
  };
  const acceptance = sequential
    ? { uncontendedAdmissionToClaimP95TargetMs: 2000, observedP95Ms: admissionToClaim.p95, passed: admissionToClaim.p95 < 2000 }
    : { uncontendedAdmissionToClaimP95TargetMs: 2000, status: "not_measured_in_burst_backlog_mode" };
  const candidateRevision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const candidateWorkingTreeDirty = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim().length > 0;
  const result = {
    benchmark: "mako-local-dispatch-fixture", fixtureOnly: true, candidateRevision, candidateWorkingTreeDirty,
    seed: { applies: false, reason: "The harness has no seeded PRNG; profile IDs and job inputs are deterministic, while OS scheduling and timing are not controlled by a seed." },
    acceptance,
    environment: { node: process.version, platform: process.platform, arch: process.arch, cpus: (await import("node:os")).cpus().length, runMode: sequential ? "sequential-sliding-window" : "burst-backlog", workers, profiles, activeProfiles: activeProfileIds.length, idleProfiles, historyTerminalJobsPerProfile: history, repetitions: samples, warmup: warmup, fixtureLatencyMs: latencyMs },
    evidence: { completedJobs: successfulSamples, workerDistribution: workerDistributionReport, providerRequestsTotalIncludingWarmup: providerEvents.length, providerUsageCounts: { active: activeProviderUsage, idle: idleProviderUsage }, fixtureReportedCostUsd: providerEvents.length * 0.000012345, peakConcurrentFixtureRequests: peakInFlight, observedPeakRunningJobs: workerPeak, maxObservedWorkerProcessLifetimeAvgCpuPercent: workerLifetimeAvgCpuPercentMaxObserved, sampledWorkerRssBytesPeak: workerRssBytesPeak, workerStatsSamples, invalidProcessSnapshots, workerIdleBaseline: { cpuPercent: percentiles(idleWorkerCpu), rssBytes: percentiles(idleWorkerRss) }, idleSupervisorBaseline: { cpu: idleSupervisorCpu(idleCpuWindow), postDrainRssBytes: percentiles(idleSupervisorRss) }, supervisorEventLoopDelayMs: Object.fromEntries(Object.entries(supervisorMetrics.eventLoopDelayNs).map(([key, value]) => [key, key === "n" ? value : value / 1_000_000])), supervisorTotalProcessCpuMs: supervisorMetrics.cpuMs, supervisorRssBytesAtExit: supervisorMetrics.rssBytes, stateDatabaseBytes: { active: { profiles: activeProfileIds.length, beforeSupervisor: dbBytesByGroupBefore.active, afterRun: dbBytesByGroupAfter.active }, idle: { profiles: idleProfileIds.length, beforeSupervisor: dbBytesByGroupBefore.idle, afterRun: dbBytesByGroupAfter.idle }, total: { profiles: profileIds.length, beforeSupervisor: dbBytesBefore, afterRun: dbBytesAfter } }, blockedClaimWaitMs: { known: false, denominator: samples, reason: "dispatcher lock wait is not exposed by current durable records" }, databaseQueryTimingMs: { known: false, denominator: samples, reason: "query-level timers are not exposed by current durable records" }, activeDispatchWallMs: activeDispatchMs, supervisorLifecycleWallMs: supervisorLifecycleMs, idleObservationMs: supervisorLifecycleMs - activeDispatchMs, enqueueCallMs: percentiles(enqueueDurations.slice(warmup)), stages: Object.fromEntries(Object.entries(stages).map(([key, values]) => [key, percentiles(values)])), notes: ["Burst-backlog runs enqueue all jobs before starting the supervisor; sequential runs hold at most one outstanding job per eligible Worker and refill on completion.", `The run uses ${activeProfileIds.length} active profile(s) and ${idleProfileIds.length} idle profile(s); configured profile count is independent of the supported one- or four-worker capacity.`, "Admission time uses benchmark wall clock before enqueue; claim/terminal times use persisted job transition timestamps.", "Claim to fixture request and fixture response to terminal use wall clock timestamps at the loopback boundary plus persisted claim/terminal records.", "activeWorkOutsideFixtureMs is claim-to-terminal time minus the measured loopback response duration; it includes local prompt/provider setup and result persistence.", "Worker idle baseline has no Worker processes after jobs drain; zero CPU/RSS values have the sample count shown. Post-drain supervisor RSS is sampled 20 times at 250ms spacing.", "Provider usage rows are local OpenRouter-client reservations and fixture responses; their returned usage/cost values are synthetic fixture data, not live provider charges. Active and idle status counts are reported separately; idle profiles are asserted to have zero reservations.", "Worker and supervisor process metrics come from one ps snapshot per tick, limited to this run's supervisor and its direct Worker children. A snapshot with an unreadable row for either is discarded and counted in invalidProcessSnapshots.", "Idle supervisor CPU is the process.cpuUsage() delta between two samples taken inside the supervisor, bracketing the post-drain RSS sampling. It covers all supervisor threads, including idle scanning, timers and answering the closing sample. It excludes Worker processes, and is reported unknown with a reason if jobs did not drain, a Worker child of this supervisor was observed at a 250ms sample, a process snapshot was invalid, or a supervisor sample is missing, malformed or went backwards. percentOfOneCore is relative to one CPU. One short local window is not a long-run idle estimate.", "Database query timing and blocked claim/lock wait are not directly observable and are reported unknown with denominators.", "Worker CPU is ps process-lifetime average percent; the maximum is the highest lifetime-average observation, not instantaneous peak CPU. RSS is the highest sampled aggregate; 250ms sampling may miss short memory spikes.", "The benchmark uses actual local supervisor and Worker processes with synthetic loopback provider responses; it does not estimate live-provider capacity."] },
  };
  const output = JSON.stringify(result, null, 2) + "\n";
  if (outputPath) writeFileSync(resolve(outputPath), output);
  console.log(output.trimEnd());
} finally {
  supervisor?.kill("SIGTERM");
  await closeLoopback(server).catch(() => {});
  await rm(home, { recursive: true, force: true });
}
