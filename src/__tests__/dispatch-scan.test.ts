import Database from "better-sqlite3";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";
import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { agentDirectory, createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { fleetDirectory } from "../fleet-paths.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { DispatchScanPool, DispatchStateDatabaseCache, readDispatchState, scanAgentChunk, type DispatchScanWorkerRequest } from "../dispatch-scan.js";

function dispatchReadBarrier() {
  let readCount = 0;
  let finishReads!: () => void;
  let releaseResponses!: () => void;
  const readsComplete = new Promise<void>(resolve => { finishReads = resolve; });
  const responseGate = new Promise<void>(resolve => { releaseResponses = resolve; });
  let released = false;

  const createWorker = () => Object.assign(new EventEmitter(), {
    ref() { return this; },
    unref() { return this; },
    terminate() { return Promise.resolve(0); },
    postMessage(value: unknown) {
      const request = value as DispatchScanWorkerRequest;
      const result = scanAgentChunk(request.agents, request.options);
      if (++readCount === 4) finishReads();
      const send = () => this.emit("message", { requestId: request.requestId, result });
      if (released) queueMicrotask(send);
      else void responseGate.then(send);
    },
  }) as unknown as Worker;

  return {
    createWorker,
    readsComplete,
    releaseResponses() {
      released = true;
      releaseResponses();
    },
  };
}

const databases: Database.Database[] = [];
function database() {
  const db = new Database(":memory:");
  databases.push(db);
  db.exec(`
    CREATE TABLE agent_jobs (id TEXT, state TEXT, due_at INTEGER, schedule_id TEXT);
    CREATE TABLE kv (key TEXT, value TEXT);
  `);
  return db;
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

it("reads queued work from a legacy state database without recurring schedules", () => {
  const db = database();
  db.prepare("INSERT INTO agent_jobs (id,state,due_at) VALUES (?,?,?)").run("legacy-job", "queued", 100);

  expect(readDispatchState(db)).toEqual({
    running: 0,
    pauseReason: null,
    nextDueAt: 100,
    nextScheduleAt: null,
  });
});

it("uses the earliest eligible schedule and retains queue and pause state", () => {
  const db = database();
  db.exec(`CREATE TABLE recurring_jobs (id TEXT, next_due_at INTEGER, enabled INTEGER);`);
  db.prepare("INSERT INTO recurring_jobs VALUES (?, ?, 1)").run("eligible", 400);
  db.prepare("INSERT INTO recurring_jobs VALUES (?, ?, 1)").run("blocked", 100);
  db.prepare("INSERT INTO agent_jobs (id,state,due_at,schedule_id) VALUES (?,?,?,?)")
    .run("review", "needs_review", 50, "blocked");
  db.prepare("INSERT INTO agent_jobs (id,state,due_at,schedule_id) VALUES (?,?,?,?)")
    .run("queued", "queued", 200, null);
  db.prepare("INSERT INTO kv (key,value) VALUES ('archipelago_pause','waiting for owner')").run();

  expect(readDispatchState(db)).toEqual({
    running: 0,
    pauseReason: "waiting for owner",
    nextDueAt: 200,
    nextScheduleAt: 400,
  });
});

it("propagates schema errors for an existing but malformed recurring table", () => {
  const db = database();
  db.exec("CREATE TABLE recurring_jobs (id TEXT)");

  expect(() => readDispatchState(db)).toThrow(/no such column: next_due_at/);
});

it("reuses a read-only state connection while observing committed job and pause changes", async () => {
  const previousHome = process.env.ARCHIPELAGO_HOME;
  const home = mkdtempSync(path.join(tmpdir(), "mako-dispatch-cache-live-"));
  process.env.ARCHIPELAGO_HOME = home;
  const id = "cache-live";
  let opens = 0;
  const cache = new DispatchStateDatabaseCache(4, file => {
    opens++;
    return new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  });
  try {
    await createConfiguredAgent({ id, name: id, instructions: "Fixture dispatch cache.", openRouterKey: "local-fixture" });
    const file = stateFile(agentDirectory(id));
    const initial = createDatabase(file);
    try {
      new JobStore(initial.raw, false).enqueue("queued", 1);
    } finally {
      initial.close();
    }

    expect(cache.read(file)?.nextDueAt).toBe(1);
    const update = createDatabase(file);
    try {
      update.raw.prepare("UPDATE agent_jobs SET state='needs_review' WHERE state='queued'").run();
      update.raw.prepare("INSERT INTO kv (key,value) VALUES ('archipelago_pause','Owner pause')").run();
    } finally {
      update.close();
    }
    expect(cache.read(file)).toMatchObject({ nextDueAt: null, pauseReason: "Owner pause" });
    expect(opens).toBe(1);
  } finally {
    cache.close();
    if (previousHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});

it("reopens a cached state connection after the database file is replaced", async () => {
  const previousHome = process.env.ARCHIPELAGO_HOME;
  const home = mkdtempSync(path.join(tmpdir(), "mako-dispatch-cache-replace-"));
  process.env.ARCHIPELAGO_HOME = home;
  const id = "cache-replace";
  let opens = 0;
  const cache = new DispatchStateDatabaseCache(4, file => {
    opens++;
    return new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
  });
  try {
    await createConfiguredAgent({ id, name: id, instructions: "Fixture dispatch cache.", openRouterKey: "local-fixture" });
    const file = stateFile(agentDirectory(id));
    const original = createDatabase(file);
    try {
      new JobStore(original.raw, false).enqueue("queued", 1);
    } finally {
      original.close();
    }
    expect(cache.read(file)?.nextDueAt).toBe(1);

    renameSync(file, `${file}.old`);
    const replacement = createDatabase(file);
    try {
      new JobStore(replacement.raw, false).enqueue("queued replacement", 2);
    } finally {
      replacement.close();
    }
    expect(cache.read(file)?.nextDueAt).toBe(2);
    expect(opens).toBe(2);
  } finally {
    cache.close();
    if (previousHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});

it("terminates a failed worker and replaces it on the next scan", async () => {
  const instances: Array<EventEmitter & { terminateCount: number }> = [];
  const pool = new DispatchScanPool(0, () => {
    const workerIndex = instances.length;
    const worker = Object.assign(new EventEmitter(), {
      terminateCount: 0,
      ref() { return this; },
      unref() { return this; },
      terminate() {
        this.terminateCount++;
        return Promise.resolve(1);
      },
      postMessage(message: { requestId: number }) {
        queueMicrotask(() => {
          if (workerIndex === 0) {
            this.emit("message", { requestId: message.requestId, result: { malformed: true } });
          } else {
            this.emit("message", { requestId: message.requestId, result: { due: [], delayMs: 15_000, failures: [] } });
          }
        });
      },
    });
    instances.push(worker);
    return worker as unknown as Worker;
  });

  try {
    await expect(pool.scan(["fixture"], { now: 0, openAiOnly: false, openAiConnected: true }))
      .rejects.toThrow("invalid response");
    expect(instances).toHaveLength(4);
    expect(instances[0].terminateCount).toBe(1);

    await expect(pool.scan(["fixture"], { now: 0, openAiOnly: false, openAiConnected: true }))
      .resolves.toMatchObject({ ids: [], failures: [] });
    expect(instances).toHaveLength(5);
    await pool.close();
    expect(instances.every(worker => worker.terminateCount === 1)).toBe(true);
  } finally {
    await pool.close();
  }
});

it("releases settled failed-worker termination bookkeeping across repeated scans", async () => {
  let workerIndex = 0;
  const pool = new DispatchScanPool(0, () => {
    const index = workerIndex++;
    const worker = Object.assign(new EventEmitter(), {
      ref() { return this; },
      unref() { return this; },
      terminate() { return Promise.resolve(1); },
      postMessage(message: { requestId: number }) {
        queueMicrotask(() => this.emit("message", {
          requestId: message.requestId,
          result: { malformed: true },
        }));
      },
    });
    return worker as unknown as Worker;
  });

  try {
    for (let scan = 0; scan < 20; scan++) {
      await expect(pool.scan([`fixture-${scan}`], { now: 0, openAiOnly: false, openAiConnected: true }))
        .rejects.toThrow("invalid response");
      await new Promise<void>(resolve => setImmediate(resolve));
      const retained = (pool as unknown as { terminatingWorkers: Map<Worker, Promise<void>> }).terminatingWorkers;
      expect(retained.size).toBe(0);
    }
    expect(workerIndex).toBe(80);
    await pool.close();
  } finally {
    await pool.close();
  }
});

it("times out an unresponsive worker, ignores its late reply, and replaces it on the next scan", async () => {
  vi.useFakeTimers();
  const instances: Array<EventEmitter & { terminateCount: number; requestIds: number[] }> = [];
  const pool = new DispatchScanPool(0, () => {
    const workerIndex = instances.length;
    const worker = Object.assign(new EventEmitter(), {
      terminateCount: 0,
      requestIds: [] as number[],
      ref() { return this; },
      unref() { return this; },
      terminate() {
        this.terminateCount++;
        return Promise.resolve(1);
      },
      postMessage(message: DispatchScanWorkerRequest) {
        this.requestIds.push(message.requestId);
        if (workerIndex === 0) return;
        queueMicrotask(() => this.emit("message", {
          requestId: message.requestId,
          result: { due: [], delayMs: 15_000, failures: [] },
        }));
      },
    });
    instances.push(worker);
    return worker as unknown as Worker;
  });

  try {
    const firstScan = pool.scan(["fixture"], { now: 0, openAiOnly: false, openAiConnected: true });
    const scanOutcome = firstScan.then(() => "resolved", error => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await Promise.race([scanOutcome, Promise.resolve("pending")]))
      .toMatchObject({ message: expect.stringContaining("timed out") });
    expect(vi.getTimerCount()).toBe(0);
    expect(instances[0].terminateCount).toBe(1);

    instances[0].emit("message", {
      requestId: instances[0].requestIds[0],
      result: { due: [{ id: "stale", at: 0, order: 0 }], delayMs: 15_000, failures: [] },
    });
    await expect(pool.scan(["fixture"], { now: 0, openAiOnly: false, openAiConnected: true }))
      .resolves.toMatchObject({ ids: [], failures: [] });
    expect(instances).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    instances[0]?.emit("error", new Error("Test cleanup."));
    await pool.close();
    vi.useRealTimers();
  }
});

it("rejects a pending scan when a worker exits during close", async () => {
  const instances: EventEmitter[] = [];
  const pool = new DispatchScanPool(0, () => {
    const workerIndex = instances.length;
    const worker = Object.assign(new EventEmitter(), {
      ref() { return this; },
      unref() { return this; },
      terminate() { return Promise.resolve(1); },
      postMessage(message: DispatchScanWorkerRequest) {
        if (workerIndex === 0) return;
        queueMicrotask(() => this.emit("message", {
          requestId: message.requestId,
          result: { due: [], delayMs: 15_000, failures: [] },
        }));
      },
    });
    instances.push(worker);
    return worker as unknown as Worker;
  });
  const scan = pool.scan(["fixture"], { now: 0, openAiOnly: false, openAiConnected: true });
  let scanError: unknown;
  void scan.catch(error => { scanError = error; });
  const closing = pool.close();

  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    instances[0].emit("exit", 1);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(scanError).toMatchObject({ message: expect.stringContaining("exited with code 1") });
    await expect(scan).rejects.toThrow("exited with code 1");
    await expect(closing).resolves.toBeUndefined();
  } finally {
    instances[0]?.emit("error", new Error("Test cleanup."));
    await closing;
  }
});

it("keeps due order, rereads job and policy changes, and restarts after shutdown", async () => {
  const previousHome = process.env.ARCHIPELAGO_HOME;
  const home = mkdtempSync(path.join(tmpdir(), "mako-dispatch-scan-"));
  process.env.ARCHIPELAGO_HOME = home;
  const ids = ["scan-a", "scan-b", "scan-c", "scan-d"];
  const now = Date.now();
  const dueAt: Record<string, number> = {
    "scan-a": now - 100,
    "scan-b": now - 300,
    "scan-c": now - 250,
    "scan-d": now - 300,
  };
  let pool = new DispatchScanPool(0);
  try {
    for (const id of ids) {
      await createConfiguredAgent({ id, name: id, instructions: "Fixture dispatch scan.", openRouterKey: "local-fixture" });
      setUnattended(agentDirectory(id), { dailyLimitNanos: 1_000_000_000, lifetimeLimitNanos: 10_000_000_000, maxRequestNanos: 1_000_000 });
      const db = createDatabase(stateFile(agentDirectory(id)));
      try {
        new JobStore(db.raw, false).enqueue(`queued for ${id}`, dueAt[id]);
        if (id === "scan-a") {
          db.raw.prepare("INSERT INTO kv (key,value) VALUES ('archipelago_pause','Owner paused this agent')").run();
        }
        if (id === "scan-c") {
          db.raw.prepare("INSERT INTO recurring_jobs (id,prompt,interval_ms,next_due_at,enabled) VALUES (?,?,?,?,1)")
            .run("scan-c-schedule", "Scheduled fixture", 60_000, now - 400);
        }
        if (id === "scan-d") db.raw.exec("DROP TABLE recurring_jobs");
      } finally {
        db.close();
      }
    }

    const options = { now, openAiOnly: false, openAiConnected: true };
    expect((await pool.scan(ids, options)).ids).toEqual(["scan-c", "scan-b", "scan-d"]);

    await pool.close();
    const barrier = dispatchReadBarrier();
    pool = new DispatchScanPool(0, barrier.createWorker);
    const staleScan = pool.scan(ids, options);
    await barrier.readsComplete;
    setUnattended(agentDirectory("scan-b"));
    const changed = createDatabase(stateFile(agentDirectory("scan-d")));
    try {
      changed.raw.prepare("UPDATE agent_jobs SET state='needs_review' WHERE state='queued'").run();
    } finally {
      changed.close();
    }
    const unpaused = createDatabase(stateFile(agentDirectory("scan-a")));
    try {
      unpaused.raw.prepare("DELETE FROM kv WHERE key='archipelago_pause'").run();
    } finally {
      unpaused.close();
    }
    barrier.releaseResponses();
    expect((await staleScan).ids).toEqual(["scan-c", "scan-b", "scan-d"]);
    expect((await pool.scan(ids, options)).ids).toEqual(["scan-c", "scan-a"]);

    await pool.close();
    pool = new DispatchScanPool(0);
    expect((await pool.scan(ids, options)).ids).toEqual(["scan-c", "scan-a"]);
  } finally {
    await pool.close();
    if (previousHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});

it("rechecks emergency lockdown before dashboard worker admission", async () => {
  const previousHome = process.env.ARCHIPELAGO_HOME;
  const home = mkdtempSync(path.join(tmpdir(), "mako-dispatch-lockdown-"));
  process.env.ARCHIPELAGO_HOME = home;
  try {
    const { mayStartFleetWorker } = await import("../supervisor.js");
    expect(mayStartFleetWorker(0)).toBe(true);

    mkdirSync(fleetDirectory(), { recursive: true });
    writeFileSync(path.join(fleetDirectory(), "emergency-lock.json"), "{}");
    expect(mayStartFleetWorker(0)).toBe(false);
    expect(mayStartFleetWorker(0, true)).toBe(false);
  } finally {
    if (previousHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});
