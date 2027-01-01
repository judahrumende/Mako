import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker, type WorkerOptions } from "node:worker_threads";
import { agentDirectory, loadAgent, stateFile } from "./local-config.js";
import { approvedModelSpending } from "./inference/approved-model-spending.js";

export type DispatchState = {
  running: number;
  pauseReason: string | null;
  nextDueAt: number | null;
  nextScheduleAt: number | null;
};

export type DispatchScanOptions = {
  now: number;
  openAiOnly: boolean;
  openAiConnected: boolean;
};

export type DispatchScanResult = {
  ids: string[];
  delayMs: number;
  failures: Array<{ id: string; message: string }>;
};

type SqliteDatabase = Database.Database;
export type IndexedAgent = { id: string; order: number };
type DueAgent = { id: string; at: number; order: number };
type DispatchScanChunk = {
  due: DueAgent[];
  delayMs: number;
  failures: Array<{ id: string; message: string }>;
};
type StateStatement = Database.Statement<[], DispatchState>;
type CachedStateDatabase = {
  device: string;
  inode: string;
  db: SqliteDatabase;
  withSchedules?: StateStatement;
  withoutSchedules?: StateStatement;
};
export type DispatchScanWorkerRequest = {
  requestId: number;
  agents: IndexedAgent[];
  options: DispatchScanOptions;
};
export type DispatchScanWorkerResponse =
  | { requestId: number; result: DispatchScanChunk }
  | { requestId: number; error: { message: string } };
type PendingScan = {
  worker: Worker;
  resolve: (result: DispatchScanChunk) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
};

const parallelThreshold = 256;
const scannerThreads = 4;
const maxCachedDatabasesPerWorker = 768;
const workerRequestTimeoutMs = 30_000;

function stateQuery(nextScheduleAt: string): string {
  return `SELECT
    EXISTS(SELECT 1 FROM agent_jobs WHERE state = 'running') AS running,
    (SELECT value FROM kv WHERE key = 'archipelago_pause') AS pauseReason,
    (SELECT due_at FROM agent_jobs WHERE state = 'queued'
      AND id NOT LIKE 'chief-chat-%' AND id NOT LIKE 'worker-chat-%'
      ORDER BY due_at, id LIMIT 1) AS nextDueAt,
    ${nextScheduleAt} AS nextScheduleAt
  `;
}

const stateWithSchedules = stateQuery(`(SELECT MIN(next_due_at) FROM recurring_jobs AS schedule WHERE enabled = 1
  AND NOT EXISTS (SELECT 1 FROM agent_jobs WHERE schedule_id = schedule.id
    AND state IN ('queued', 'running', 'needs_review')))`);
const stateWithoutSchedules = stateQuery("NULL");

function readState(db: SqliteDatabase, sql: string): DispatchState {
  const state = db.prepare<[], DispatchState>(sql).get();
  if (!state) throw new Error("Dispatch state query did not return a row.");
  return state;
}

function isMissingRecurringJobs(error: unknown): boolean {
  return error instanceof Database.SqliteError && error.code === "SQLITE_ERROR" &&
    (error.message === "no such table: recurring_jobs" || error.message === "no such table: main.recurring_jobs");
}

/** Read the state needed for dispatch, including databases created before recurring jobs existed. */
export function readDispatchState(db: SqliteDatabase): DispatchState {
  try {
    return readState(db, stateWithSchedules);
  } catch (error) {
    if (!isMissingRecurringJobs(error)) throw error;
    return readState(db, stateWithoutSchedules);
  }
}

/** Keep bounded read-only handles, but issue a new SQLite query on every scan. */
export class DispatchStateDatabaseCache {
  private readonly entries = new Map<string, CachedStateDatabase>();

  constructor(
    private readonly maxEntries = maxCachedDatabasesPerWorker,
    private readonly openDatabase: (file: string) => SqliteDatabase = file =>
      new Database(file, { readonly: true, fileMustExist: true, timeout: 100 }),
  ) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new Error("Dispatch database cache limit must be positive.");
  }

  read(file: string): DispatchState | undefined {
    const key = path.resolve(file);
    let info: { isFile(): boolean; dev: bigint; ino: bigint };
    try {
      info = fs.statSync(key, { bigint: true });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        this.remove(key);
        return undefined;
      }
      throw error;
    }
    if (!info.isFile()) throw new Error("Agent state database is not a regular file.");

    const device = info.dev.toString();
    const inode = info.ino.toString();
    let entry = this.entries.get(key);
    if (entry && (entry.device !== device || entry.inode !== inode)) {
      this.remove(key);
      entry = undefined;
    }
    if (!entry) {
      const db = this.openDatabase(key);
      db.pragma("cache_size = 8");
      entry = { device, inode, db };
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.evictOverflow();
    return this.readEntry(entry);
  }

  close(): void {
    for (const key of this.entries.keys()) this.remove(key);
  }

  private readEntry(entry: CachedStateDatabase): DispatchState {
    try {
      entry.withSchedules ??= entry.db.prepare(stateWithSchedules);
      const state = entry.withSchedules.get() as DispatchState | undefined;
      if (!state) throw new Error("Dispatch state query did not return a row.");
      return state;
    } catch (error) {
      if (!isMissingRecurringJobs(error)) throw error;
      entry.withoutSchedules ??= entry.db.prepare(stateWithoutSchedules);
      const state = entry.withoutSchedules.get() as DispatchState | undefined;
      if (!state) throw new Error("Dispatch state query did not return a row.");
      return state;
    }
  }

  private evictOverflow(): void {
    while (this.entries.size > this.maxEntries) this.remove(this.entries.keys().next().value as string);
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    entry.db.close();
  }
}

/** Inspect one independent shard without caching config or database state between passes. */
export function scanAgentChunk(agents: IndexedAgent[], options: DispatchScanOptions, cache?: DispatchStateDatabaseCache): DispatchScanChunk {
  let delayMs = 15_000;
  const due: DueAgent[] = [];
  const failures: Array<{ id: string; message: string }> = [];
  for (const agent of agents) {
    try {
      const directory = agentDirectory(agent.id);
      const file = stateFile(directory);
      const config = loadAgent(directory);
      const monetary = approvedModelSpending(config).monetary;
      if (!monetary?.automatic) continue;
      if (options.openAiOnly && monetary.provider !== "openai") continue;
      let state: DispatchState | undefined;
      if (cache) {
        state = cache.read(file);
      } else {
        if (!fs.existsSync(file)) continue;
        const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
        try {
          state = readDispatchState(db);
        } finally {
          db.close();
        }
      }
      if (!state) continue;
      {
        if (state.running) {
          due.push({ id: agent.id, at: -1, order: agent.order });
          continue;
        }
        if (monetary.provider === "openai" && !options.openAiConnected) continue;
        if (state.pauseReason) continue;
        const dueAt = Math.min(state.nextDueAt ?? Infinity, state.nextScheduleAt ?? Infinity);
        if (dueAt <= options.now) due.push({ id: agent.id, at: dueAt, order: agent.order });
        else delayMs = Math.min(delayMs, dueAt - options.now);
      }
    } catch (error) {
      failures.push({ id: agent.id, message: error instanceof Error ? error.message : "Unknown dispatch scan failure." });
    }
  }
  return { due, delayMs, failures };
}

function mergeChunks(chunks: DispatchScanChunk[]): DispatchScanResult {
  const due = chunks.flatMap(chunk => chunk.due).sort((a, b) => a.at - b.at || a.order - b.order);
  return {
    ids: due.map(entry => entry.id),
    delayMs: due.length ? 1000 : Math.min(15_000, ...chunks.map(chunk => chunk.delayMs)),
    failures: chunks.flatMap(chunk => chunk.failures),
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseScanChunk(value: unknown): DispatchScanChunk | undefined {
  const object = record(value);
  if (!object || typeof object.delayMs !== "number" || !Number.isFinite(object.delayMs) ||
      !Array.isArray(object.due) || !Array.isArray(object.failures)) return undefined;
  const due: DueAgent[] = [];
  for (const value of object.due) {
    const entry = record(value);
    if (!entry || typeof entry.id !== "string" || typeof entry.at !== "number" ||
        !Number.isFinite(entry.at) || typeof entry.order !== "number" || !Number.isSafeInteger(entry.order)) return undefined;
    due.push({ id: entry.id, at: entry.at, order: entry.order });
  }
  const failures: Array<{ id: string; message: string }> = [];
  for (const value of object.failures) {
    const entry = record(value);
    if (!entry || typeof entry.id !== "string" || typeof entry.message !== "string") return undefined;
    failures.push({ id: entry.id, message: entry.message });
  }
  return { due, delayMs: object.delayMs, failures };
}

function parseWorkerResponse(value: unknown): DispatchScanWorkerResponse | undefined {
  const object = record(value);
  if (!object || typeof object.requestId !== "number" || !Number.isSafeInteger(object.requestId)) return undefined;
  if ("result" in object) {
    const result = parseScanChunk(object.result);
    return result ? { requestId: object.requestId, result } : undefined;
  }
  const error = record(object.error);
  return error && typeof error.message === "string"
    ? { requestId: object.requestId, error: { message: error.message } }
    : undefined;
}

/** A scan thread timed out, exited, crashed or broke protocol. The pool replaces it. */
export class DispatchScanWorkerError extends Error {}

/** Run fleet scans on four reusable threads for large fleets; keep small fleets on the inline path. */
export class DispatchScanPool {
  private workers: Worker[] = [];
  private readonly terminatingWorkers = new Map<Worker, Promise<void>>();
  private readonly pending = new Map<number, PendingScan>();
  private nextRequestId = 0;
  private scanTail: Promise<void> = Promise.resolve();
  private closed = false;
  private closing: Promise<void> | undefined;

  constructor(
    private readonly threshold = parallelThreshold,
    private readonly createWorker: (url: URL, options: WorkerOptions) => Worker = (url, options) => new Worker(url, options),
  ) {}

  scan(ids: string[], options: DispatchScanOptions): Promise<DispatchScanResult> {
    if (this.closed) return Promise.reject(new Error("Dispatch scan pool is closed."));
    const scan = this.scanTail.then(() => this.scanNow(ids, options));
    this.scanTail = scan.then(() => undefined, () => undefined);
    return scan;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = this.scanTail.then(async () => {
      const workers = this.workers.splice(0);
      for (const worker of workers) this.terminateWorker(worker);
      await Promise.all(this.terminatingWorkers.values());
    });
    return this.closing;
  }

  private async scanNow(ids: string[], options: DispatchScanOptions): Promise<DispatchScanResult> {
    const agents = ids.map((id, order) => ({ id, order }));
    if (agents.length <= this.threshold) return mergeChunks([scanAgentChunk(agents, options)]);
    this.ensureWorkers();
    const chunkSize = Math.ceil(agents.length / scannerThreads);
    const tasks = this.workers.map((worker, index) => this.request(worker, agents.slice(index * chunkSize, (index + 1) * chunkSize), options));
    const results = await Promise.allSettled(tasks);
    const reasons = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (reasons.length) {
      const reason = reasons.find(reason => !(reason instanceof DispatchScanWorkerError)) ?? reasons[0];
      throw reason instanceof Error ? reason : new Error("Dispatch scan worker failed.");
    }
    return mergeChunks(results.map(result => (result as PromiseFulfilledResult<DispatchScanChunk>).value));
  }

  private ensureWorkers(): void {
    if (this.workers.length === scannerThreads) return;
    const sourceWorker = import.meta.url.endsWith(".ts");
    const workerUrl = new URL(sourceWorker ? "./dispatch-scan-worker.ts" : "./dispatch-scan-worker.js", import.meta.url);
    const environment: NodeJS.ProcessEnv = { HOME: os.homedir() };
    if (process.env.ARCHIPELAGO_HOME) environment.ARCHIPELAGO_HOME = process.env.ARCHIPELAGO_HOME;
    for (let index = this.workers.length; index < scannerThreads; index++) {
      const worker = this.createWorker(workerUrl, { env: environment, execArgv: sourceWorker ? ["--import", "tsx"] : [] });
      worker.unref();
      worker.on("message", (message: unknown) => {
        const response = parseWorkerResponse(message);
        if (!response) {
          this.failWorker(worker, new DispatchScanWorkerError("Dispatch scan worker returned an invalid response."));
          return;
        }
        const pending = this.pending.get(response.requestId);
        if (!pending || pending.worker !== worker) return;
        this.pending.delete(response.requestId);
        clearTimeout(pending.timeout);
        worker.unref();
        if ("error" in response) pending.reject(new Error(response.error.message));
        else pending.resolve(response.result);
      });
      worker.on("error", error => this.failWorker(worker, new DispatchScanWorkerError(error.message, { cause: error })));
      worker.on("exit", code => this.failWorker(worker, new DispatchScanWorkerError(`Dispatch scan worker exited with code ${code}.`)));
      this.workers.push(worker);
    }
  }

  private request(worker: Worker, agents: IndexedAgent[], options: DispatchScanOptions): Promise<DispatchScanChunk> {
    const requestId = ++this.nextRequestId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.failWorker(worker, new DispatchScanWorkerError(`Dispatch scan worker timed out after ${workerRequestTimeoutMs} ms.`));
      }, workerRequestTimeoutMs);
      this.pending.set(requestId, { worker, resolve, reject, timeout });
      worker.ref();
      try {
        worker.postMessage({ requestId, agents, options } satisfies DispatchScanWorkerRequest);
      } catch (error) {
        this.pending.delete(requestId);
        clearTimeout(timeout);
        worker.unref();
        reject(error instanceof Error ? error : new Error("Dispatch scan request failed."));
      }
    });
  }

  private failWorker(worker: Worker, error: Error): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.worker === worker) {
        this.pending.delete(requestId);
        clearTimeout(pending.timeout);
        pending.reject(error);
      }
    }
    this.workers = this.workers.filter(candidate => candidate !== worker);
    this.terminateWorker(worker);
  }

  private terminateWorker(worker: Worker): void {
    if (this.terminatingWorkers.has(worker)) return;
    let termination!: Promise<void>;
    termination = worker.terminate().then(() => undefined, () => undefined).finally(() => {
      if (this.terminatingWorkers.get(worker) === termination) this.terminatingWorkers.delete(worker);
    });
    this.terminatingWorkers.set(worker, termination);
  }
}
