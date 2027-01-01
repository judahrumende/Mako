import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { createServer } from "node:http";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import { createDatabase } from "../dist/state/database.js";
import { JobStore } from "../dist/state/jobs.js";
import { agentDirectory, createConfiguredAgent, readProviderCredential, setUnattended } from "../dist/local-config.js";
import { closeLoopback, listenLoopback, sendChatCompletion } from "./verification-fixture.mjs";

const exec = promisify(execFile);
const maxDurationMs = 24 * 60 * 60 * 1000;
const sleep = ms => delay(ms, undefined, { ref: false });

function optionsFrom(argv) {
  const values = new Map();
  for (const item of argv) {
    if (!item.startsWith("--")) throw new Error(`Unknown argument: ${item}`);
    const [name, ...parts] = item.slice(2).split("=");
    if (!parts.length || values.has(name)) throw new Error(`Use --${name}=VALUE once.`);
    values.set(name, parts.join("="));
  }
  const number = (name, fallback, minimum, maximum) => {
    const raw = values.get(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
      throw new Error(`Invalid ${name}; expected an integer from ${minimum} to ${maximum}.`);
    }
    return value;
  };
  const durationMs = number("duration-ms", 60_000, 1_000, maxDurationMs);
  const cadenceMs = number("cadence-ms", 5_000, 250, 3_600_000);
  const restartEvery = number("restart-every", 12, 0, 100_000);
  const maxCycles = number("max-cycles", 0, 0, 100_000);
  const downtimeMs = number("downtime-ms", 1_000, 0, 60_000);
  const slowEvery = number("slow-every", 7, 0, 1_000_000);
  const slowLatencyMs = number("slow-latency-ms", 1_000, 0, 60_000);
  const seed = number("seed", 386, 0, 2_147_483_647);
  const maxRequests = number("max-requests", 5_000, 1, 100_000);
  const maxRssBytes = number("max-rss-mb", 2_048, 64, 32_768) * 1024 * 1024;
  const maxDiskBytes = number("max-disk-mb", 2_048, 32, 32_768) * 1024 * 1024;
  const evidencePath = values.get("evidence");
  if ([...values.keys()].some(key => !new Set(["duration-ms", "cadence-ms", "restart-every", "max-cycles", "downtime-ms", "slow-every", "slow-latency-ms", "seed", "max-requests", "max-rss-mb", "max-disk-mb", "evidence"]).has(key))) {
    throw new Error("Unknown soak option.");
  }
  return { durationMs, cadenceMs, restartEvery, maxCycles, downtimeMs, slowEvery, slowLatencyMs, seed, maxRequests, maxRssBytes, maxDiskBytes, evidencePath };
}

function append(file, value) {
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600 });
}

function treeBytes(root) {
  let total = 0;
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const filename = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(filename);
      else if (entry.isFile()) {
        try { total += fs.statSync(filename).size; } catch { /* file can disappear during shutdown */ }
      }
    }
  }
  return total;
}

async function sampleProcessTreeRss(rootPid) {
  const { stdout } = await exec("ps", ["-axo", "pid=,ppid=,rss="], { timeout: 5_000, maxBuffer: 8 * 1024 * 1024 });
  const parents = new Map();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (match) parents.set(Number(match[1]), { parent: Number(match[2]), bytes: Number(match[3]) * 1024 });
  }
  const selected = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [pid, record] of parents) {
      if (!selected.has(pid) && selected.has(record.parent)) { selected.add(pid); changed = true; }
    }
  }
  return [...selected].reduce((sum, pid) => sum + (parents.get(pid)?.bytes ?? 0), 0);
}

function readJobs(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return db.prepare(`SELECT id,trigger,schedule_id AS scheduleId,state,error,failure_kind AS failureKind,started_at AS startedAt,finished_at AS finishedAt
      FROM agent_jobs ORDER BY COALESCE(started_at, due_at), id`).all();
  } finally { db.close(); }
}

function providerUsage(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return db.prepare("SELECT status,COUNT(*) AS count,COALESCE(SUM(cost_nanos),0) AS costNanos FROM provider_usage GROUP BY status").all();
  } finally { db.close(); }
}

function createAppender(pathname) {
  const descriptor = fs.openSync(pathname, "wx", 0o600);
  fs.closeSync(descriptor);
  return value => append(pathname, { at: new Date().toISOString(), ...value });
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const exited = new Promise(resolve => child.once("close", resolve));
  const stopped = await Promise.race([exited.then(() => true), sleep(5_000).then(() => false)]);
  if (!stopped && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

async function runCommand(command, args, deadlineAt, sampleResources) {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) throw new Error("Run deadline expired before backup or restore finished.");
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let stopReason;
    let checking = false;
    const appendTail = (current, part) => (current + part).slice(-64 * 1024);
    child.stdout.setEncoding("utf8").on("data", part => { stdout = appendTail(stdout, part); });
    child.stderr.setEncoding("utf8").on("data", part => { stderr = appendTail(stderr, part); });
    let forceKill;
    const stop = reason => {
      if (stopReason) return;
      stopReason = reason;
      child.kill("SIGTERM");
      forceKill = setTimeout(() => child.kill("SIGKILL"), Math.min(5_000, Math.max(1, deadlineAt - Date.now())));
    };
    const deadline = setTimeout(() => {
      stop("deadline");
    }, remaining);
    const monitor = setInterval(async () => {
      if (checking || child.exitCode !== null || child.signalCode !== null) return;
      checking = true;
      try {
        const reason = await sampleResources();
        if (reason) stop(reason);
      } catch (error) {
        stop(error instanceof Error ? error.message : String(error));
      } finally { checking = false; }
    }, 100);
    child.once("error", error => {
      clearInterval(monitor); clearTimeout(deadline); clearTimeout(forceKill);
      reject(error);
    });
    child.once("close", code => {
      clearInterval(monitor); clearTimeout(deadline); clearTimeout(forceKill);
      if (stopReason) reject(new Error(`Backup/restore stopped by ${stopReason}.`));
      else if (code !== 0) reject(new Error(stderr.trim() || `Backup/restore command exited ${code}.`));
      else resolve(stdout.trim());
    });
  });
}

export async function runSoak(options) {
  const startedAt = Date.now();
  const deadlineAt = startedAt + options.durationMs;
  const backupReserveMs = Math.min(Math.floor(options.durationMs / 2), Math.max(5_000, Math.min(60_000, Math.floor(options.durationMs / 10))));
  const workloadDeadlineAt = deadlineAt - backupReserveMs;
  const runId = randomUUID();
  const home = fs.mkdtempSync(path.join(tmpdir(), "mako-local-soak-home-"));
  const scratch = fs.mkdtempSync(path.join(tmpdir(), "mako-local-soak-run-"));
  const evidencePath = options.evidencePath ? path.resolve(options.evidencePath) : path.join(tmpdir(), `mako-local-soak-${runId}.jsonl`);
  const evidenceDir = path.dirname(evidencePath);
  fs.mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
  const ledgerPath = path.join(evidenceDir, `${path.basename(evidencePath, path.extname(evidencePath))}.fixture-ledger.jsonl`);
  if (evidencePath === ledgerPath || [home, scratch].some(root => evidencePath === root || evidencePath.startsWith(root + path.sep))) {
    throw new Error("Evidence and fixture ledger must be outside disposable runtime state.");
  }
  const record = createAppender(evidencePath);
  const ledger = createAppender(ledgerPath);
  const id = `soak-${runId.slice(0, 8)}`;
  let stateFile;
  const backup = path.join(scratch, "backup");
  const restored = path.join(scratch, "restored");
  const supervisorHome = path.join(scratch, "supervisor-home");
  fs.mkdirSync(supervisorHome, { mode: 0o700 });
  const supervisorHomeEmptyAtStart = fs.readdirSync(supervisorHome).length === 0;
  const supervisorHomeProof = path.join(scratch, "observed-supervisor-home.txt");
  const guard = path.join(scratch, "loopback-only.mjs");
  fs.writeFileSync(guard, `import fs from "node:fs";fs.writeFileSync(process.env.MAKO_SOAK_HOME_PROOF,process.env.HOME??"",{mode:0o600});const original=globalThis.fetch;globalThis.fetch=(input,init)=>{if(new URL(String(input)).hostname!=="127.0.0.1")throw Error("Soak blocked non-loopback traffic");return original(input,init)};\n`, { mode: 0o600 });
  const events = [];
  const cycleLatencyMs = [];
  const seenAttemptByJob = new Map();
  const jobStartAt = new Map();
  let requests = 0;
  let resourceStopRequested = false;
  let duplicateProviderAttempts = 0;
  let faultApplications = 0;
  let peakRssBytes = 0;
  let peakDiskBytes = 0;
  let supervisorRestarts = 0;
  let supervisor;
  let server;
  let stopReason = "duration-elapsed";
  let backupRestore = { status: "unresolved", reason: "Not reached before the run deadline." };
  let scheduledWork = { status: "unresolved", count: 0, reason: "No scheduled job was observed." };
  let isolation;
  let initialDatabaseBytes = 0;
  const faults = [];
  const previousHome = process.env.ARCHIPELAGO_HOME;

  try {
    process.env.ARCHIPELAGO_HOME = home;
    stateFile = path.join(agentDirectory(id), "state.db");
    await createConfiguredAgent({ id, name: "Local fixture soak", instructions: "Complete only the synthetic soak tasks. Do not contact customers, make purchases, send messages, or use external tools.", openRouterKey: "mako-local-soak-fixture-key" });
    setUnattended(agentDirectory(id), { dailyLimitNanos: 1_000_000_000, lifetimeLimitNanos: 20_000_000_000, maxRequestNanos: 1_000_000 });
    initialDatabaseBytes = treeBytes(agentDirectory(id));
    const agentDb = createDatabase(stateFile);
    try {
      new JobStore(agentDb.raw, false).schedule("soak-recurring", `soak-schedule:${runId}`, 300_000, Date.now());
    } finally { agentDb.close(); }

    server = createServer(async (request, response) => {
      let prompt = "";
      let fault = null;
      requests++;
      try {
        assert.equal(request.url, "/api/v1/chat/completions");
        assert.equal(request.headers.authorization, "Bearer local-fixture");
        const body = JSON.parse(await new Response(request).text());
        prompt = body.messages.findLast(message => message.role === "user")?.content ?? "";
        const current = readJobs(stateFile).find(job => job.state === "running");
        const jobId = current?.id ?? prompt.match(/soak-(?:cycle|schedule):[a-z0-9-]+/)?.[0] ?? "unknown-job";
        const duplicate = seenAttemptByJob.has(jobId);
        if (duplicate) duplicateProviderAttempts++;
        else seenAttemptByJob.set(jobId, 1);
        const slow = options.slowEvery > 0 && (requests + options.seed) % options.slowEvery === 0;
        if (slow) {
          fault = { kind: "slow-fixture-response", attempt: requests, injectedDelayMs: options.slowLatencyMs };
          faults.push(fault);
          faultApplications++;
          await sleep(options.slowLatencyMs);
        }
        const attempt = { type: "provider-attempt", runId, attempt: requests, jobId, model: body.model, fixture: true, effect: "none", duplicate, injectedFault: fault };
        ledger(attempt);
        sendChatCompletion(response, {
          id: `soak-${requests}`, model: body.model,
          usage: { prompt_tokens: 32, completion_tokens: 8, cost: 0.000012345 },
          message: { content: "Bounded local soak fixture completed." },
        });
      } catch (error) {
        ledger({ type: "provider-fixture-error", runId, attempt: requests, message: error instanceof Error ? error.message : String(error), prompt });
        if (!response.headersSent) response.writeHead(500).end();
      } finally {
        if (requests >= options.maxRequests && !resourceStopRequested) {
          resourceStopRequested = true;
          events.push({ type: "resource-stop", reason: "request-limit", requests });
          supervisor?.kill("SIGTERM");
        }
      }
    });
    const fixtureUrl = await listenLoopback(server);
    const key = readProviderCredential(agentDirectory(id), "openrouter");
    const runtimeEnv = {
      PATH: process.env.PATH ?? "", HOME: supervisorHome, TMPDIR: process.env.TMPDIR ?? tmpdir(),
      ARCHIPELAGO_HOME: home, ARCHIPELAGO_FIXTURE_URL: fixtureUrl,
      MAKO_SOAK_HOME_PROOF: supervisorHomeProof,
      NODE_OPTIONS: `--import ${guard}`, [keyEnvForAgent(id)]: key,
    };
    const entry = path.resolve("dist/index.js");
    const launchSupervisor = () => {
      const child = spawn(process.execPath, [entry, "supervise"], { env: runtimeEnv, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", part => { stderr = (stderr + part).slice(-4_000); });
      child.once("close", (code, signal) => {
        const event = { type: "supervisor-exit", code, signal, stderr };
        events.push(event);
        record({ runId, ...event });
      });
      child.once("error", error => {
        const event = { type: "supervisor-spawn-error", message: error.message };
        events.push(event);
        record({ runId, ...event });
      });
      return child;
    };
    const appendEvent = event => { events.push(event); record({ runId, ...event }); };
    const machine = await import("node:os");
    const git = await exec("git", ["rev-parse", "HEAD"], { timeout: 30_000 });
    const dirty = (await exec("git", ["status", "--porcelain", "--untracked-files=all"], { timeout: 30_000 })).stdout.trim().length > 0;
    const runtime = { candidateRevision: git.stdout.trim(), candidateWorkingTreeDirty: dirty, node: process.version, platform: process.platform, arch: process.arch, cpus: machine.cpus().length, durationLimitMs: options.durationMs, cadenceMs: options.cadenceMs, seed: options.seed, activeWorkers: 1, idleProfiles: 0 };
    appendEvent({ type: "run-start", runtime, options: { ...options, evidencePath, homePath: "disposable" }, scheduledIntervalMs: 300_000 });
    supervisor = launchSupervisor();
    const homeProofDeadline = Math.min(workloadDeadlineAt, Date.now() + 30_000);
    while (!fs.existsSync(supervisorHomeProof) && supervisor.exitCode === null && Date.now() < homeProofDeadline) await sleep(20);
    const observedSupervisorHome = fs.existsSync(supervisorHomeProof) ? fs.readFileSync(supervisorHomeProof, "utf8") : "";
    const relativeSupervisorHome = observedSupervisorHome ? path.relative(scratch, path.resolve(observedSupervisorHome)) : "";
    const supervisorHomeUnderScratch = Boolean(observedSupervisorHome) &&
      !path.isAbsolute(relativeSupervisorHome) && relativeSupervisorHome !== ".." && !relativeSupervisorHome.startsWith(`..${path.sep}`);
    isolation = {
      supervisorObservedHome: Boolean(observedSupervisorHome),
      supervisorHomePath: supervisorHomeUnderScratch ? relativeSupervisorHome : null,
      supervisorHomeUnderDisposableScratch: supervisorHomeUnderScratch,
      supervisorHomeDistinctFromParent: Boolean(observedSupervisorHome) && path.resolve(observedSupervisorHome) !== path.resolve(process.env.HOME ?? ""),
      supervisorHomeEmptyAtStart,
      // The supervisor spawns workers with its own narrow environment, so the HOME override and fetch guard stop here.
      worker: { homeOverride: false, loopbackGuard: false, state: "disposable-ARCHIPELAGO_HOME", providerTransport: "loopback-fixture-url" },
    };
    appendEvent({ type: "home-isolation", isolation });
    if (!isolation.supervisorObservedHome || !isolation.supervisorHomeUnderDisposableScratch ||
        !isolation.supervisorHomeDistinctFromParent || !isolation.supervisorHomeEmptyAtStart) {
      throw new Error("Supervisor HOME did not match the empty disposable run directory.");
    }
    let nextCycleAt = Date.now();
    let cycle = 0;
    let waitingJobId;
    let runOperatorJobs = 0;
    let observedScheduled = false;
    let workloadEndAt;
    while (Date.now() < workloadDeadlineAt) {
      const elapsed = Date.now() - startedAt;
      try { peakRssBytes = Math.max(peakRssBytes, await sampleProcessTreeRss(process.pid)); } catch { /* sampling can be unavailable */ }
      peakDiskBytes = Math.max(peakDiskBytes, treeBytes(home) + treeBytes(scratch));
      if (peakRssBytes > options.maxRssBytes) {
        stopReason = "rss-limit";
        resourceStopRequested = true;
        supervisor?.kill("SIGTERM");
        break;
      }
      if (peakDiskBytes > options.maxDiskBytes) {
        stopReason = "disk-limit";
        resourceStopRequested = true;
        supervisor?.kill("SIGTERM");
        break;
      }
      if (resourceStopRequested || requests >= options.maxRequests) { stopReason = "request-limit"; break; }

      const jobs = readJobs(stateFile);
      const scheduled = jobs.filter(job => job.scheduleId === "soak-recurring");
      if (scheduled.length && !observedScheduled) {
        observedScheduled = true;
        scheduledWork = { status: "observed", count: scheduled.length, firstJobId: scheduled[0].id, trigger: scheduled[0].trigger };
        appendEvent({ type: "scheduled-work-observed", atElapsedMs: elapsed, ...scheduledWork });
      }
      const finished = waitingJobId && jobs.find(job => job.id === waitingJobId && job.state !== "queued" && job.state !== "running");
      if (finished) {
        const started = jobStartAt.get(waitingJobId) ?? Date.now();
        const latencyMs = Date.now() - started;
        cycleLatencyMs.push(latencyMs);
        cycle++;
        appendEvent({ type: "cycle-complete", cycle, jobId: waitingJobId, trigger: finished.trigger, scheduleId: finished.scheduleId,
          state: finished.state, failureKind: finished.failureKind, error: finished.error, latencyMs });
        if (finished.scheduleId) scheduledWork = { ...scheduledWork, count: scheduled.length };
        waitingJobId = undefined;
        if (!finished.scheduleId) runOperatorJobs++;
        if (options.restartEvery > 0 && cycle % options.restartEvery === 0) {
          const oldPid = supervisor.pid;
          await stopProcess(supervisor);
          supervisorRestarts++;
          appendEvent({ type: "supervisor-restart", cycle, oldPid, downtimeMs: options.downtimeMs });
          if (options.downtimeMs) await sleep(Math.min(options.downtimeMs, Math.max(0, workloadDeadlineAt - Date.now())));
          if (Date.now() < workloadDeadlineAt) supervisor = launchSupervisor();
        }
        nextCycleAt = Date.now() + options.cadenceMs;
        if (options.maxCycles > 0 && cycle >= options.maxCycles) { stopReason = "cycle-limit"; break; }
      }
      if (!waitingJobId && Date.now() >= nextCycleAt && cycle > 0 && Date.now() < workloadDeadlineAt) {
        const db = createDatabase(stateFile);
        try {
          const jobId = new JobStore(db.raw, false).enqueue(`soak-cycle:${cycle + 1} Reply with the words fixture complete.`);
          waitingJobId = jobId;
          jobStartAt.set(jobId, Date.now());
          appendEvent({ type: "job-admitted", cycle: cycle + 1, jobId, trigger: "operator", atElapsedMs: Date.now() - startedAt });
        } finally { db.close(); }
      }
      if (cycle === 0 && !observedScheduled && elapsed > 2_000 && !faults.some(fault => fault.kind === "scheduled-work-not-observed"))
        faults.push({ kind: "scheduled-work-not-observed", elapsedMs: elapsed });
      if (cycle === 0 && observedScheduled) {
        const first = jobs.find(job => job.scheduleId === "soak-recurring");
        if (first && !waitingJobId) {
          waitingJobId = first.id;
          jobStartAt.set(first.id, first.startedAt ?? Date.now());
          appendEvent({ type: "job-admitted", cycle: 1, jobId: first.id, trigger: first.trigger, scheduleId: first.scheduleId, atElapsedMs: elapsed });
        }
      }
      await sleep(Math.min(250, Math.max(1, workloadDeadlineAt - Date.now())));
    }
    workloadEndAt = Date.now();

    await stopProcess(supervisor);
    supervisor = undefined;
    const stableJobs = readJobs(stateFile);
    const scheduledJobs = stableJobs.filter(job => job.scheduleId === "soak-recurring");
    const completedScheduledJobs = scheduledJobs.filter(job => job.state === "succeeded").length;
    const failedScheduledJobs = scheduledJobs.filter(job => job.state === "failed").length;
    scheduledWork = scheduledJobs.length
      ? {
          status: "observed",
          count: scheduledJobs.length,
          completedCount: completedScheduledJobs,
          failedCount: failedScheduledJobs,
          unfinishedCount: scheduledJobs.length - completedScheduledJobs - failedScheduledJobs,
        }
      : { status: "unresolved", count: 0, completedCount: 0, failedCount: 0, unfinishedCount: 0,
          reason: "The native five-minute recurring-work seam did not produce a job during this run." };
    const sourceDigest = createHash("sha256").update(JSON.stringify(stableJobs)).digest("hex");
    const projectedBackupBytes = treeBytes(home) + treeBytes(scratch) + 2 * treeBytes(home);
    const sampleBackupResources = async () => {
      peakRssBytes = Math.max(peakRssBytes, await sampleProcessTreeRss(process.pid));
      peakDiskBytes = Math.max(peakDiskBytes, treeBytes(home) + treeBytes(scratch));
      if (peakRssBytes > options.maxRssBytes) return "rss-limit";
      if (peakDiskBytes > options.maxDiskBytes) return "disk-limit";
      return undefined;
    };
    if (Date.now() < deadlineAt && projectedBackupBytes <= options.maxDiskBytes) {
      try {
        const script = path.resolve("scripts/backup-restore.mjs");
        await runCommand(process.execPath, [script, "backup-fleet", home, backup], deadlineAt, sampleBackupResources);
        const manifestPath = path.join(backup, "backup-manifest.json");
        const manifestSha256 = createHash("sha256").update(fs.readFileSync(manifestPath)).digest("hex");
        await runCommand(process.execPath, [script, "restore-fleet", backup, restored], deadlineAt, sampleBackupResources);
        const restoredJobs = readJobs(path.join(restored, "agents", id, "state.db"));
        const restoredDigest = createHash("sha256").update(JSON.stringify(restoredJobs)).digest("hex");
        if (sourceDigest !== restoredDigest) throw new Error("Restored job records differ from the source snapshot.");
        peakDiskBytes = Math.max(peakDiskBytes, treeBytes(home) + treeBytes(scratch));
        if (peakDiskBytes > options.maxDiskBytes) throw new Error("Backup and restore exceeded the configured disk limit.");
        backupRestore = { status: "verified", manifestSha256, sourceJobCount: stableJobs.length, restoredJobCount: restoredJobs.length, sourceDigest };
        appendEvent({ type: "backup-restore", ...backupRestore });
      } catch (error) {
        backupRestore = { status: "unresolved", reason: error instanceof Error ? error.message : String(error) };
        appendEvent({ type: "backup-restore", ...backupRestore });
        if (Date.now() >= deadlineAt || backupRestore.reason.includes("deadline")) stopReason = "deadline-during-backup-restore";
        else if (backupRestore.reason.includes("rss-limit")) stopReason = "rss-limit-during-backup-restore";
        else if (backupRestore.reason.includes("disk-limit")) stopReason = "disk-limit-during-backup-restore";
      }
    } else {
      backupRestore = { status: "unresolved", reason: Date.now() >= deadlineAt
        ? "Deadline elapsed before supported backup and restore commands could finish."
        : "Conservative source plus backup plus restore estimate exceeded the disk limit." };
      stopReason = Date.now() >= deadlineAt ? "deadline-before-backup-restore" : "disk-limit-before-backup-restore";
    }
    const usages = providerUsage(stateFile);
    const actualDurationMs = Date.now() - startedAt;
    const report = {
      benchmark: "mako-local-dispatch-soak", fixtureOnly: true, runId, ...runtime,
      actualDurationMs, workloadDurationMs: workloadEndAt - startedAt, cleanupAndBackupMs: actualDurationMs - (workloadEndAt - startedAt),
      stopReason, completedCycles: cycle, operatorJobs: runOperatorJobs,
      failedCycles: cycleLatencyMs.length - cycleLatencyMs.filter((_, index) => {
        const cycleEvent = events.find(event => event.type === "cycle-complete" && event.cycle === index + 1);
        return cycleEvent?.state === "succeeded";
      }).length,
      scheduledWork, cycleLatencyMs: percentiles(cycleLatencyMs), cycleLatenciesMs: cycleLatencyMs,
      providerAttempts: requests, providerUsage: usages, processRestarts: supervisorRestarts,
      resources: {
        rss: {
          kind: "sampled-process-tree",
          observedPeakBytes: peakRssBytes,
          stopThresholdBytes: options.maxRssBytes,
          targetIntervalMs: 250,
          hardOsLimit: false,
          workloadSampleErrors: "ignored",
        },
        disk: {
          kind: "sampled-disposable-filesystem",
          observedPeakBytes: peakDiskBytes,
          stopThresholdBytes: options.maxDiskBytes,
          targetIntervalMs: 250,
          backupRestoreTargetIntervalMs: 100,
          hardOsLimit: false,
        },
      },
      initialDatabaseBytes, finalDatabaseBytes: treeBytes(agentDirectory(id)), databaseGrowthBytes: treeBytes(agentDirectory(id)) - initialDatabaseBytes,
      faultApplications, faults, backupRestore, duplicateProviderAttempts,
      effectEvidence: {
        fixtureProviderAttempts: requests,
        liveProviderRequests: {
          status: "structurally-excluded-by-loopback-fixture",
          evidence: "The configured provider transport is pinned to the 127.0.0.1 fixture origin.",
        },
        customerEffects: { status: "not-instrumented" },
        paymentEffects: { status: "not-instrumented" },
        unauthorizedEffects: { status: "not-instrumented" },
      },
      workSchedule: { seed: options.seed, nativeScheduleIntervalMs: 300_000, subsequentOperatorCadenceMs: options.cadenceMs,
        slowFaultEvery: options.slowEvery, slowFaultLatencyMs: options.slowLatencyMs },
      backupReserveMs,
      isolation,
      fixtureLedgerPath: ledgerPath, evidencePath,
      notes: ["The disposable HOME and the non-loopback fetch guard apply to the supervisor process only. Worker processes receive the disposable ARCHIPELAGO_HOME and the 127.0.0.1 fixture URL, without HOME or NODE_OPTIONS; their provider transport pins requests to the fixture, and no other worker traffic is blocked by this harness.", "Customer, payment, and unauthorized effects are not instrumented by this harness and are not reported as observed zero counts.", "Scheduled work uses JobStore.schedule with the runtime's native five-minute minimum interval; operator cycles are reported separately.", "Injected faults are deterministic slow fixture responses; restart intervals and downtime are deterministic run options.", "RSS and disk values are periodic observed samples with stop thresholds; they are not hard operating-system limits, and workload RSS sample errors are ignored.", "Backup and restore use scripts/backup-restore.mjs supported fleet commands. Backup artifacts are removed after evidence is written.", "The run stops at its configured deadline or when a request cap or sampled resource threshold is reached."],
    };
    appendEvent({ type: "run-stop", report });
    console.log(JSON.stringify(report));
    return report;
  } finally {
    await stopProcess(supervisor);
    if (server) await closeLoopback(server).catch(() => {});
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
    if (previousHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = previousHome;
  }
}

function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = p => sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null;
  return { n: sorted.length, p50: at(.50), p95: at(.95), p99: at(.99), max: at(1) };
}

function keyEnvForAgent(id) {
  return `ARCHIPELAGO_KEY_${id.replaceAll("-", "_").toUpperCase()}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await runSoak(optionsFrom(process.argv.slice(2))); }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
