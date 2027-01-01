import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Worker } from "node:worker_threads";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DispatchScanWorkerRequest } from "../dispatch-scan.js";
import { createConfiguredAgent } from "../local-config.js";
import { supervise } from "../supervisor.js";

type Failure = "timeout" | "exit" | "error-reply";
type Pass = "ok" | Failure | Partial<Record<number, Failure>>;

const harness = vi.hoisted(() => ({
  script: (_pass: number): Pass => "ok",
  posts: 0,
  passStartedAt: [] as number[],
  spawned: [] as string[],
  children: [] as Array<{ emit(event: string, code: number): boolean }>,
}));

vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number, value: unknown, options?: { signal?: AbortSignal }) => new Promise((resolve, reject) => {
    const signal = options?.signal;
    const abort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(value); }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  }),
}));

vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawn: (_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { kill: () => true });
    harness.spawned.push(args[2]);
    harness.children.push(child);
    return child;
  },
}));

vi.mock("../dispatch-scan.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../dispatch-scan.js")>();
  const createWorker = () => {
    const worker = Object.assign(new EventEmitter(), {
      ref() { return this; },
      unref() { return this; },
      terminate: () => Promise.resolve(1),
      postMessage({ requestId, agents }: DispatchScanWorkerRequest) {
        const post = harness.posts++;
        const pass = Math.floor(post / 4);
        const first = post % 4 === 0;
        if (first) harness.passStartedAt.push(Date.now());
        const scripted = harness.script(pass);
        const due = agents.filter(agent => agent.id === "recover-a").map(agent => ({ id: agent.id, at: 0, order: agent.order }));
        const result = { requestId, result: { due, delayMs: 15_000, failures: [] } };
        const mode = typeof scripted === "object" ? scripted[post % 4] : post % 4 === 1 && scripted !== "ok" ? scripted : undefined;
        queueMicrotask(() => {
          if (!mode) worker.emit("message", result);
          else if (mode === "exit") worker.emit("exit", 1);
          else if (mode === "error-reply") worker.emit("message", { requestId, error: { message: "Corrupt fleet index." } });
        });
      },
    });
    return worker as unknown as Worker;
  };
  return {
    ...actual,
    DispatchScanPool: class extends actual.DispatchScanPool {
      constructor() { super(0, createWorker); }
    },
  };
});

let home: string;
let previousHome: string | undefined;
let running: Promise<unknown> | undefined;

beforeEach(async () => {
  previousHome = process.env.ARCHIPELAGO_HOME;
  home = mkdtempSync(path.join(tmpdir(), "mako-supervisor-recovery-"));
  process.env.ARCHIPELAGO_HOME = home;
  for (const id of ["recover-a", "recover-idle"]) {
    await createConfiguredAgent({ id, name: id, instructions: "Fixture recovery.", openRouterKey: "local-fixture" });
  }
  Object.assign(harness, { script: () => "ok", posts: 0, passStartedAt: [], spawned: [], children: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers();
});

afterEach(async () => {
  process.emit("SIGTERM");
  for (const child of harness.children) child.emit("close", 0);
  await vi.advanceTimersByTimeAsync(60_000);
  await running;
  running = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (previousHome === undefined) delete process.env.ARCHIPELAGO_HOME;
  else process.env.ARCHIPELAGO_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

function start(once = false) {
  const outcome: { state: "running" | "stopped" | "failed"; error?: Error } = { state: "running" };
  running = supervise(once).then(
    () => { outcome.state = "stopped"; },
    error => { Object.assign(outcome, { state: "failed", error }); },
  );
  return outcome;
}

it("dispatches nothing from a timed-out scan, then claims the work once on the next scan", async () => {
  harness.script = pass => pass === 0 ? "timeout" : "ok";
  const outcome = start();

  await vi.advanceTimersByTimeAsync(30_000);
  expect(harness.spawned).toEqual([]);
  expect(outcome.state).toBe("running");

  await vi.advanceTimersByTimeAsync(999);
  expect(harness.passStartedAt).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(harness.spawned).toEqual(["recover-a"]);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(harness.passStartedAt.length).toBeGreaterThan(3);
  expect(harness.spawned).toEqual(["recover-a"]);
  expect(outcome.state).toBe("running");
});

it("backs off and gives up after four consecutive worker failures", async () => {
  harness.script = () => "exit";
  const outcome = start();

  await vi.advanceTimersByTimeAsync(60_000);

  expect(outcome.error?.message).toBe("Dispatch scan worker exited with code 1.");
  const started = harness.passStartedAt;
  expect(started.slice(1).map((at, index) => at - started[index])).toEqual([1_000, 2_000, 4_000]);
  expect(harness.spawned).toEqual([]);
});

it("resets the failure count after a successful scan", async () => {
  harness.script = pass => pass % 4 === 3 ? "ok" : "exit";
  const outcome = start();

  await vi.advanceTimersByTimeAsync(60_000);

  expect(harness.passStartedAt.length).toBeGreaterThan(12);
  expect(outcome.state).toBe("running");
});

it("still fails a --once run on a scan timeout", async () => {
  harness.script = () => "timeout";
  const outcome = start(true);

  await vi.advanceTimersByTimeAsync(30_000);

  expect(outcome.error?.message).toContain("timed out");
  expect(harness.passStartedAt).toHaveLength(1);
  expect(harness.spawned).toEqual([]);
});

it("stops promptly when aborted during recovery backoff", async () => {
  harness.script = () => "exit";
  const outcome = start();
  await vi.advanceTimersByTimeAsync(3_500);
  expect(harness.passStartedAt).toHaveLength(3);

  process.emit("SIGTERM");
  await vi.advanceTimersByTimeAsync(0);

  expect(outcome.state).toBe("stopped");
  expect(harness.passStartedAt).toHaveLength(3);
});

it("does not retry an error that a scan worker reports", async () => {
  harness.script = () => "error-reply";
  const outcome = start();

  await vi.advanceTimersByTimeAsync(0);

  expect(outcome.error?.message).toBe("Corrupt fleet index.");
  expect(harness.passStartedAt).toHaveLength(1);
});

it.each<[string, Pass]>([
  ["before", { 0: "exit", 1: "error-reply" }],
  ["after", { 0: "error-reply", 1: "exit" }],
])("does not retry when a worker exit sits %s a reported error in the same scan", async (_position, failures) => {
  harness.script = () => failures;
  const outcome = start();

  await vi.advanceTimersByTimeAsync(0);

  expect(outcome.error?.message).toBe("Corrupt fleet index.");
  expect(harness.passStartedAt).toHaveLength(1);
  expect(harness.spawned).toEqual([]);
});

it("recovers when every failure in a scan is transient", async () => {
  harness.script = pass => pass === 0 ? { 1: "exit", 2: "timeout" } : "ok";
  const outcome = start();

  await vi.advanceTimersByTimeAsync(31_000);

  expect(harness.spawned).toEqual(["recover-a"]);
  expect(outcome.state).toBe("running");
});
