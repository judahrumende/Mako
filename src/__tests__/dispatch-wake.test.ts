import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { DispatchWake } from "../dispatch-wake.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { agentDirectory, createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";

const directories: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture listener did not bind.");
  return `http://127.0.0.1:${address.port}`;
}

async function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Child process did not stop.")), timeoutMs);
    child.once("close", () => { clearTimeout(timeout); resolve(); });
    child.once("error", error => { clearTimeout(timeout); reject(error); });
  });
}

async function waitUntil(check: () => boolean, timeoutMs: number, description: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

it("wakes a separate supervisor process for repeated durable admissions", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-process-"));
  directories.push(directory);
  const statePath = path.join(directory, "state.db");
  const db = createDatabase(statePath);
  const jobs = new JobStore(db.raw);
  const wake = new DispatchWake();
  const controller = new AbortController();
  wake.watchAgentDirectory(directory);
  const timings: number[] = [];
  const childSource = `
    import { createDatabase } from "./src/state/database.ts";
    import { JobStore } from "./src/state/jobs.ts";
    import { existsSync } from "node:fs";
    const state = createDatabase(${JSON.stringify(statePath)});
    const jobs = new JobStore(state.raw);
    for (let index = 0; index < 20; index++) {
      jobs.enqueue("Process wake sample " + index);
      const deadline = Date.now() + 2_000;
      while (existsSync(${JSON.stringify(path.join(directory, ".dispatch-wake"))}) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 2));
      }
      if (existsSync(${JSON.stringify(path.join(directory, ".dispatch-wake"))})) process.exitCode = 2;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    state.close();
  `;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childSource], {
    cwd: process.cwd(), stdio: ["ignore", "ignore", "pipe"],
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  try {
    for (let index = 0; index < 20; index++) {
      const started = performance.now();
      await wake.wait(2_000, controller.signal);
      timings.push(performance.now() - started);
    }
    const code = await closed;
    expect(code, stderr).toBe(0);
    expect(jobs.recent()).toHaveLength(20);
    const sorted = [...timings].sort((a, b) => a - b);
    console.info("Dispatch wake fixture timings ms:", {
      n: sorted.length,
      p50: Number(sorted[9].toFixed(1)),
      p95: Number(sorted[18].toFixed(1)),
      p99: Number(sorted[19].toFixed(1)),
      failed: 0,
      queued: jobs.recent().filter(job => job.state === "queued").length,
    });
    expect(sorted).toHaveLength(20);
    expect(sorted[18]).toBeLessThan(2_000);
  } finally {
    controller.abort();
    wake.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    db.close();
  }
});

it("signals the local supervisor after a durable job is admitted", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-"));
  directories.push(directory);
  const db = createDatabase(path.join(directory, "state.db"));
  try {
    const id = new JobStore(db.raw).enqueue("Fixture work");
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(existsSync(path.join(directory, ".dispatch-wake"))).toBe(true);
  } finally {
    db.close();
  }
});

it("consumes an admission signal created before the supervisor watch starts", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-startup-"));
  directories.push(directory);
  const db = createDatabase(path.join(directory, "state.db"));
  const wake = new DispatchWake();
  const controller = new AbortController();
  try {
    new JobStore(db.raw).enqueue("Work admitted during supervisor startup");
    wake.watchAgentDirectory(directory);
    const started = performance.now();
    await wake.wait(2_000, controller.signal);
    expect(performance.now() - started).toBeLessThan(100);
    expect(existsSync(path.join(directory, ".dispatch-wake"))).toBe(false);
  } finally {
    controller.abort();
    wake.close();
    db.close();
  }
});

it("starts an eligible agent published after the empty supervisor snapshot and leaves a paused peer queued", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-new-agent-"));
  directories.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const requests: string[] = [];
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      model: string;
      messages?: Array<{ role?: string; content?: string }>;
    };
    requests.push(payload.messages?.findLast(message => message.role === "user")?.content ?? "");
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      id: `new-agent-fixture-${requests.length}`,
      model: payload.model,
      usage: { prompt_tokens: 32, completion_tokens: 8, cost: 0.000012345 },
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Fixture review complete." } }],
    }));
  });
  const fixtureUrl = await listen(fixture);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", fixtureUrl);
  const supervisor = spawn(process.execPath, [path.join(process.cwd(), "dist/index.js"), "supervise"], {
    cwd: process.cwd(),
    env: { ...process.env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_FIXTURE_URL: fixtureUrl, ARCHIPELAGO_ALLOW_PAID: "0" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let supervisorError = "";
  supervisor.stderr?.setEncoding("utf8").on("data", chunk => { supervisorError += chunk; });
  let eligibleDb: ReturnType<typeof createDatabase> | undefined;
  let pausedDb: ReturnType<typeof createDatabase> | undefined;
  try {
    await waitUntil(() => existsSync(path.join(home, "supervisor.observation.json")), 5_000, "supervisor startup observation");
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(existsSync(path.join(home, "agents"))).toBe(false);

    const eligibleDir = await createConfiguredAgent({ id: "late-agent", name: "Late agent", instructions: "Review only local fixture work.", openRouterKey: "fixture" });
    const pausedDir = await createConfiguredAgent({ id: "paused-agent", name: "Paused agent", instructions: "Stay paused.", openRouterKey: "fixture" });
    const publishedAt = Date.now();
    setUnattended(eligibleDir, { dailyLimitNanos: 1_000_000, lifetimeLimitNanos: 10_000_000, maxRequestNanos: 100_000 });
    setUnattended(pausedDir, { dailyLimitNanos: 1_000_000, lifetimeLimitNanos: 10_000_000, maxRequestNanos: 100_000 });
    const eligibleId = "initial-review";
    const pausedId = "initial-review";
    eligibleDb = createDatabase(stateFile(eligibleDir));
    pausedDb = createDatabase(stateFile(pausedDir));
    new JobStore(eligibleDb.raw).enqueueOnce(eligibleId, "Review the approved fixture instructions and report a concise first draft.");
    const pausedJobs = new JobStore(pausedDb.raw);
    pausedJobs.pause("Owner paused this agent before initial review.");
    pausedJobs.enqueueOnce(pausedId, "This initial review must remain held while paused.");

    const admittedAt = Date.now();
    await waitUntil(() => {
      const row = eligibleDb?.raw.prepare("SELECT state FROM agent_jobs WHERE id=?").get(eligibleId) as { state: string } | undefined;
      return row?.state === "succeeded";
    }, 5_000, "eligible initial review to finish");
    const elapsedMs = Date.now() - admittedAt;
    const claim = eligibleDb.raw.prepare("SELECT at FROM job_transitions WHERE job_id=? AND kind='claim'").get(eligibleId) as { at: number } | undefined;
    const completion = eligibleDb.raw.prepare("SELECT finished_at AS finishedAt FROM agent_jobs WHERE id=?").get(eligibleId) as { finishedAt: number | null } | undefined;
    const paused = pausedDb.raw.prepare("SELECT state FROM agent_jobs WHERE id=?").get(pausedId) as { state: string } | undefined;
    expect(claim).toBeDefined();
    const publicationToClaimMs = claim!.at - publishedAt;
    const publicationToCompletionMs = (completion?.finishedAt ?? Date.now()) - publishedAt;
    expect(publicationToClaimMs).toBeLessThan(2_000);
    expect(publicationToCompletionMs).toBeLessThan(2_000);
    expect(elapsedMs).toBeLessThan(2_000);
    expect(paused?.state).toBe("queued");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("approved fixture instructions");
    console.info("Late-agent production dispatch ms:", { publicationToClaimMs, publicationToCompletionMs, paused: paused?.state, fixtureRequests: requests.length });
    expect(supervisorError).toBe("");
  } finally {
    eligibleDb?.close();
    pausedDb?.close();
    if (supervisor.exitCode === null && supervisor.signalCode === null) supervisor.kill("SIGTERM");
    await waitForExit(supervisor, 5_000).catch(() => {});
    fixture.closeAllConnections();
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});

it("defers an admission wake inside an outer transaction until it commits", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-outer-"));
  directories.push(directory);
  const db = createDatabase(path.join(directory, "state.db"));
  const jobs = new JobStore(db.raw);
  const marker = path.join(directory, ".dispatch-wake");
  try {
    db.raw.transaction(() => {
      jobs.enqueue("Admitted inside an outer transaction");
      expect(existsSync(marker)).toBe(false);
    }).immediate();
    await new Promise(resolve => setImmediate(resolve));
    expect(existsSync(marker)).toBe(true);
  } finally {
    db.close();
  }
});

it("drops an admission wake when the outer transaction rolls back", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-rollback-"));
  directories.push(directory);
  const db = createDatabase(path.join(directory, "state.db"));
  const jobs = new JobStore(db.raw);
  const marker = path.join(directory, ".dispatch-wake");
  try {
    expect(() => db.raw.transaction(() => {
      jobs.enqueue("Rolled back admission");
      throw new Error("rollback requested");
    }).immediate()).toThrow("rollback requested");
    await new Promise(resolve => setImmediate(resolve));
    expect(existsSync(marker)).toBe(false);
    expect(jobs.recent()).toHaveLength(0);
  } finally {
    db.close();
  }
});

it("recovers a stale wake marker left by a lost filesystem event", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-stale-"));
  directories.push(directory);
  const db = createDatabase(path.join(directory, "state.db"));
  const jobs = new JobStore(db.raw);
  const marker = path.join(directory, ".dispatch-wake");
  const wake = new DispatchWake();
  const controller = new AbortController();
  try {
    writeFileSync(marker, "", { mode: 0o600 });
    wake.recheckMarkers([directory]);
    const started = performance.now();
    await wake.wait(2_000, controller.signal);
    expect(performance.now() - started).toBeLessThan(100);
    expect(existsSync(marker)).toBe(false);
    jobs.enqueue("Admitted after stale marker recovery");
    expect(existsSync(marker)).toBe(true);
  } finally {
    controller.abort();
    wake.close();
    db.close();
  }
});

it("coalesces duplicate admission signals into one wake", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-duplicate-"));
  directories.push(directory);
  const db = createDatabase(path.join(directory, "state.db"));
  const jobs = new JobStore(db.raw);
  const wake = new DispatchWake();
  const controller = new AbortController();
  try {
    jobs.enqueue("First duplicate admission");
    jobs.enqueue("Second duplicate admission");
    wake.recheckMarkers([directory]);
    await wake.wait(2_000, controller.signal);
    const started = performance.now();
    await wake.wait(100, controller.signal);
    expect(performance.now() - started).toBeGreaterThanOrEqual(90);
  } finally {
    controller.abort();
    wake.close();
    db.close();
  }
});

it("releases a waiting supervisor promptly when shutdown closes the wake", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-shutdown-"));
  directories.push(directory);
  const wake = new DispatchWake();
  const controller = new AbortController();
  const waiting = wake.wait(60_000, controller.signal);
  const started = performance.now();
  wake.close();
  await waiting;
  expect(performance.now() - started).toBeLessThan(100);
});

it("shuts down on SIGTERM with a durable wake pending and recovers the job exactly once after restart", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-signal-restart-"));
  directories.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const requests: string[] = [];
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      model: string;
      messages?: Array<{ role?: string; content?: string }>;
    };
    requests.push(payload.messages?.findLast(message => message.role === "user")?.content ?? "");
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      id: `shutdown-fixture-${requests.length}`,
      model: payload.model,
      usage: { prompt_tokens: 32, completion_tokens: 8, cost: 0.000012345 },
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Recovered after supervisor restart." } }],
    }));
  });
  const fixtureUrl = await listen(fixture);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", fixtureUrl);

  const agentDir = await createConfiguredAgent({
    id: "shutdown-agent",
    name: "Shutdown agent",
    instructions: "Complete the local fixture job once.",
    openRouterKey: "fixture",
  });
  setUnattended(agentDir, { dailyLimitNanos: 1_000_000, lifetimeLimitNanos: 10_000_000, maxRequestNanos: 100_000 });
  const db = createDatabase(stateFile(agentDir));
  const jobs = new JobStore(db.raw);
  jobs.pause("Hold until the supervisor is restarted.");

  const spawnSupervisor = () => spawn(process.execPath, [path.join(process.cwd(), "dist/index.js"), "supervise"], {
    cwd: process.cwd(),
    env: { ...process.env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_FIXTURE_URL: fixtureUrl, ARCHIPELAGO_ALLOW_PAID: "0" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let firstSupervisor: ChildProcess | undefined;
  let resumedSupervisor: ChildProcess | undefined;
  let supervisorError = "";
  try {
    firstSupervisor = spawnSupervisor();
    firstSupervisor.stderr?.setEncoding("utf8").on("data", chunk => { supervisorError += chunk; });
    await waitUntil(() => existsSync(path.join(home, "supervisor.observation.json")), 5_000, "first supervisor startup observation");
    await new Promise(resolve => setTimeout(resolve, 100));

    const jobId = "shutdown-recovery";
    jobs.enqueueOnce(jobId, "Process this queued fixture job after restart.");
    const marker = path.join(agentDir, ".dispatch-wake");
    expect(existsSync(marker)).toBe(true);
    const shutdownStarted = performance.now();
    firstSupervisor.kill("SIGTERM");
    await waitForExit(firstSupervisor, 5_000);
    const shutdownMs = performance.now() - shutdownStarted;

    expect(firstSupervisor.exitCode).toBe(0);
    expect(shutdownMs).toBeLessThan(2_000);
    expect(jobs.get(jobId)?.state).toBe("queued");
    expect(jobs.get(jobId)?.attempts).toBe(0);
    expect(requests).toHaveLength(0);

    jobs.resume();
    resumedSupervisor = spawnSupervisor();
    resumedSupervisor.stderr?.setEncoding("utf8").on("data", chunk => { supervisorError += chunk; });
    await waitUntil(() => jobs.get(jobId)?.state === "succeeded", 5_000, "queued job to complete after restart");
    resumedSupervisor.kill("SIGINT");
    await waitForExit(resumedSupervisor, 5_000);

    const claimCount = db.raw.prepare("SELECT COUNT(*) AS count FROM job_transitions WHERE job_id=? AND kind='claim'").get(jobId) as { count: number };
    const completionCount = db.raw.prepare("SELECT COUNT(*) AS count FROM job_transitions WHERE job_id=? AND kind='complete'").get(jobId) as { count: number };
    expect(resumedSupervisor.exitCode).toBe(0);
    expect(jobs.get(jobId)?.state).toBe("succeeded");
    expect(jobs.get(jobId)?.attempts).toBe(1);
    expect(claimCount.count).toBe(1);
    expect(completionCount.count).toBe(1);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("queued fixture job after restart");
    expect(supervisorError).toBe("");
    console.info("Supervisor signal recovery:", { shutdownMs: Number(shutdownMs.toFixed(1)), claims: claimCount.count, completions: completionCount.count, fixtureRequests: requests.length });
  } finally {
    db.close();
    if (firstSupervisor && firstSupervisor.exitCode === null && firstSupervisor.signalCode === null) firstSupervisor.kill("SIGTERM");
    if (resumedSupervisor && resumedSupervisor.exitCode === null && resumedSupervisor.signalCode === null) resumedSupervisor.kill("SIGTERM");
    if (firstSupervisor) await waitForExit(firstSupervisor, 5_000).catch(() => {});
    if (resumedSupervisor) await waitForExit(resumedSupervisor, 5_000).catch(() => {});
    fixture.closeAllConnections();
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});

it("recovers a durable job through the periodic marker scan after the supervisor misses its watcher event", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-missed-event-"));
  directories.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const requests: string[] = [];
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      model: string;
      messages?: Array<{ role?: string; content?: string }>;
    };
    requests.push(payload.messages?.findLast(message => message.role === "user")?.content ?? "");
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      id: `missed-wake-fixture-${requests.length}`,
      model: payload.model,
      usage: { prompt_tokens: 32, completion_tokens: 8, cost: 0.000012345 },
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Recovered after a missed wake." } }],
    }));
  });
  const fixtureUrl = await listen(fixture);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", fixtureUrl);
  const agentDir = await createConfiguredAgent({
    id: "missed-wake-agent",
    name: "Missed wake agent",
    instructions: "Complete the local fixture job once.",
    openRouterKey: "fixture",
  });
  setUnattended(agentDir, { dailyLimitNanos: 1_000_000, lifetimeLimitNanos: 10_000_000, maxRequestNanos: 100_000 });
  const db = createDatabase(stateFile(agentDir));
  const jobs = new JobStore(db.raw);
  const dropLog = path.join(home, "watch-event-dropped.log");
  const faultFixture = path.join(process.cwd(), "src/__tests__/fixtures/drop-dispatch-wake-event.cjs");
  const supervisor = spawn(process.execPath, [path.join(process.cwd(), "dist/index.js"), "supervise"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ARCHIPELAGO_HOME: home,
      ARCHIPELAGO_FIXTURE_URL: fixtureUrl,
      ARCHIPELAGO_ALLOW_PAID: "0",
      NODE_OPTIONS: `--require=${faultFixture}`,
      MAKO_TEST_DROP_WAKE_DIR: agentDir,
      MAKO_TEST_DROP_WAKE_LOG: dropLog,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let supervisorError = "";
  supervisor.stderr?.setEncoding("utf8").on("data", chunk => { supervisorError += chunk; });
  try {
    await waitUntil(() => existsSync(path.join(home, "supervisor.observation.json")), 5_000, "supervisor startup observation");
    await new Promise(resolve => setTimeout(resolve, 100));

    const jobId = "missed-wake-recovery";
    jobs.enqueueOnce(jobId, "Process this job after the periodic marker scan.");
    const marker = path.join(agentDir, ".dispatch-wake");
    await waitUntil(() => existsSync(dropLog) && readFileSync(dropLog, "utf8").endsWith(".dispatch-wake"), 2_000, "the watcher event to be dropped");
    expect(readFileSync(dropLog, "utf8")).toMatch(/\.dispatch-wake$/u);
    expect(existsSync(marker)).toBe(true);
    expect(jobs.get(jobId)?.state).toBe("queued");
    expect(jobs.get(jobId)?.attempts).toBe(0);
    expect(requests).toHaveLength(0);

    await waitUntil(() => !existsSync(marker), 17_000, "the periodic supervisor marker scan to consume the durable wake");
    await waitUntil(() => jobs.get(jobId)?.state === "succeeded", 5_000, "missed-signal job to complete exactly once");
    supervisor.kill("SIGTERM");
    await waitForExit(supervisor, 5_000);

    const claimCount = db.raw.prepare("SELECT COUNT(*) AS count FROM job_transitions WHERE job_id=? AND kind='claim'").get(jobId) as { count: number };
    const completionCount = db.raw.prepare("SELECT COUNT(*) AS count FROM job_transitions WHERE job_id=? AND kind='complete'").get(jobId) as { count: number };
    const usageRows = db.raw.prepare("SELECT status, COUNT(*) AS count FROM provider_usage WHERE job_id=? GROUP BY status").all(jobId) as Array<{ status: string; count: number }>;
    expect(supervisor.exitCode).toBe(0);
    expect(jobs.get(jobId)?.state).toBe("succeeded");
    expect(jobs.get(jobId)?.attempts).toBe(1);
    expect(claimCount.count).toBe(1);
    expect(completionCount.count).toBe(1);
    expect(usageRows).toEqual([{ status: "actual", count: 1 }]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("after the periodic marker scan");
    expect(existsSync(marker)).toBe(false);
    expect(supervisorError).toBe("");
  } finally {
    db.close();
    if (supervisor.exitCode === null && supervisor.signalCode === null) supervisor.kill("SIGTERM");
    await waitForExit(supervisor, 5_000).catch(() => {});
    fixture.closeAllConnections();
    await new Promise<void>(resolve => fixture.close(() => resolve()));
  }
});

it("wakes for a burst of admissions without waiting between them", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-burst-"));
  directories.push(directory);
  const db = createDatabase(path.join(directory, "state.db"));
  const jobs = new JobStore(db.raw);
  const wake = new DispatchWake();
  const controller = new AbortController();
  try {
    for (let index = 0; index < 20; index++) jobs.enqueue(`Burst admission ${index}`);
    wake.recheckMarkers([directory]);
    await wake.wait(2_000, controller.signal);
    expect(jobs.recent()).toHaveLength(20);
    expect(jobs.recent().every(job => job.state === "queued")).toBe(true);
  } finally {
    controller.abort();
    wake.close();
    db.close();
  }
});

it("does not let a leftover pending row announce a rolled-back admission", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-leftover-"));
  directories.push(directory);
  const db = createDatabase(path.join(directory, "state.db"));
  const jobs = new JobStore(db.raw);
  try {
    db.raw.prepare("INSERT INTO kv (key, value) VALUES ('dispatch-wake-pending', 'from-an-exited-process')").run();
    expect(() => db.raw.transaction(() => {
      jobs.enqueue("Rolled back admission");
      throw new Error("rollback requested");
    }).immediate()).toThrow("rollback requested");
    await new Promise(resolve => setImmediate(resolve));
    expect(existsSync(path.join(directory, ".dispatch-wake"))).toBe(false);
  } finally {
    db.close();
  }
});

it("does not spin on a marker it cannot consume", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-unremovable-"));
  directories.push(directory);
  mkdirSync(path.join(directory, ".dispatch-wake"));
  const wake = new DispatchWake();
  try {
    wake.recheckMarkers([directory]);
    const started = performance.now();
    await wake.wait(100, new AbortController().signal);
    expect(performance.now() - started).toBeGreaterThanOrEqual(90);
  } finally {
    wake.close();
  }
});

it("treats a wake during a stale claim as a hint that cannot duplicate the claim", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mako-dispatch-wake-claim-"));
  directories.push(directory);
  const db = createDatabase(path.join(directory, "state.db"));
  const jobs = new JobStore(db.raw);
  const wake = new DispatchWake();
  try {
    const now = Date.now();
    const id = jobs.enqueue("Claimed by a worker that stops", now);
    const stale = jobs.claim(now, now + 1_000)!;
    jobs.enqueue("Admitted while the stale claim is held", now + 1);
    wake.recheckMarkers([directory]);
    await wake.wait(2_000, new AbortController().signal);
    // Even past lease expiry, only locked recovery may release the claim.
    expect(jobs.claim(now + 5_000, now + 10_000)).toBeUndefined();
    await withWorkerLock(directory, async lease => jobs.recover(lease));
    const current = jobs.claim(Date.now() + 10_000, Date.now() + 20_000)!;
    expect(() => jobs.complete(stale, "stale output")).toThrow("Job claim lost.");
    jobs.complete(current, "done");
    expect(jobs.recent().filter(job => job.state === "succeeded")).toHaveLength(1);
    expect(jobs.get(id)!.attempts + jobs.recent().find(job => job.id !== id)!.attempts).toBe(2);
  } finally {
    wake.close();
    db.close();
  }
});
