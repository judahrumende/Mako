import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request as httpRequest, type Server } from "node:http";
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { createDashboardServer } from "../dashboard/server.js";
import { recordRuntimeObservation, runtimeStatus, startRuntimeObservation } from "../dashboard/runtime-observation.js";
import type { RuntimeObservation } from "../dashboard/runtime-observation.js";

vi.mock("../dashboard/dashboard-runtime.js", () => ({ startDashboardRuntime: () => {} }));

const homes: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function disposableHome() {
  const home = mkdtempSync(join(tmpdir(), "runtime-observation-"));
  homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN", "");
  return home;
}

async function listening(server: ReturnType<typeof createDashboardServer>) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing dashboard address.");
  return `http://127.0.0.1:${address.port}`;
}

async function requestWithHost(origin: string, host: string): Promise<number> {
  const url = new URL("/api/runtime/status", origin);
  return new Promise((resolve, reject) => {
    const request = httpRequest({ hostname: "127.0.0.1", port: Number(url.port), path: url.pathname,
      headers: { Host: host } }, response => {
      response.resume();
      response.once("end", () => resolve(response.statusCode ?? 0));
    });
    request.once("error", reject);
    request.end();
  });
}

it("returns an authenticated no-store observation and marks it stale at 60 seconds without changing its snapshot", async () => {
  const home = disposableHome();
  const startedAt = 1_800_000_000_000;
  vi.setSystemTime(startedAt);
  const action = { agentId: "chief-of-staff", jobId: "job-17", confirmedAt: startedAt - 250 };
  const observation: RuntimeObservation = {
    version: 1,
    source: "fixture",
    runtimeId: "runtime-fixture-1",
    hostIdentity: "fixture-host",
    writerGeneration: 7,
    observedAt: startedAt,
    lastActionState: "confirmed",
    lastConfirmedAction: action,
  };
  recordRuntimeObservation(observation);
  const observationFile = join(home, "runtime-observation.json");
  const savedBeforeRead = readFileSync(observationFile, "utf8");
  const server = createDashboardServer();
  const origin = await listening(server);
  try {
    const read = () => fetch(`${origin}/api/runtime/status`);
    const fresh = await read();
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get("cache-control")).toBe("no-store");
    expect(await fresh.json()).toMatchObject({
      state: "fresh",
      currentActivity: "reported",
      observation: {
        source: "fixture",
        runtimeId: "runtime-fixture-1",
        hostIdentity: "fixture-host",
        writerGeneration: 7,
        observedAt: startedAt,
        lastActionState: "confirmed",
        lastConfirmedAction: action,
      },
    });

    vi.setSystemTime(startedAt + 59_999);
    expect((await (await read()).json()).state).toBe("fresh");
    vi.setSystemTime(startedAt + 60_000);
    const stale = await (await read()).json();
    expect(stale).toMatchObject({
      state: "stale",
      currentActivity: "unknown",
      observation: { observedAt: startedAt, lastConfirmedAction: action },
    });
    expect(readFileSync(observationFile, "utf8")).toBe(savedBeforeRead);

    expect(await requestWithHost(origin, "remote.example")).toBe(403);
    const mutation = await fetch(`${origin}/api/runtime/status`, { method: "POST" });
    expect(mutation.status).toBe(405);

    recordRuntimeObservation({ ...observation, observedAt: startedAt + 60_000 }, observationFile);
    expect((await (await read()).json()).state).toBe("fresh");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("reports missing observations as unavailable and preserves a confirmed Job across a partial read", () => {
  const home = disposableHome();
  const file = join(home, "runtime-observation.json");
  expect(runtimeStatus(Date.now(), file)).toMatchObject({ state: "unavailable", currentActivity: "unknown", observation: null });

  const startedAt = Date.now();
  const action = { agentId: "chief-of-staff", jobId: "job-18", confirmedAt: startedAt - 50 };
  recordRuntimeObservation({ version: 1, source: "fixture", runtimeId: "runtime-fixture-3", hostIdentity: "fixture-host",
    writerGeneration: null, observedAt: startedAt, lastActionState: "confirmed", lastConfirmedAction: action }, file);

  const server = new EventEmitter() as EventEmitter & { listening: boolean };
  server.listening = false;
  const stop = startRuntimeObservation(server as unknown as Pick<Server, "once" | "listening">, {
    file, hostIdentity: "fixture-host", runtimeId: "runtime-fixture-4", writerGeneration: null,
    readLatestAction: () => { throw new Error("Partial local Job read."); },
  });
  server.listening = true;
  server.emit("listening");
  const partial = JSON.parse(readFileSync(file, "utf8"));
  expect(partial).toMatchObject({ lastActionState: "unavailable", lastConfirmedAction: action });
  expect(runtimeStatus(Date.now(), file)).toMatchObject({ state: "fresh", currentActivity: "reported",
    observation: { lastActionState: "unavailable", lastConfirmedAction: action } });
  stop();
});

it("records the newest successful Job result from the local read-only agent snapshot", async () => {
  const home = disposableHome();
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Fixture Chief",
    instructions: "Prepare local test results.", openRouterKey: "fixture" });
  const db = createDatabase(stateFile(directory));
  let jobId: string;
  try {
    const at = Date.now();
    const jobs = new JobStore(db.raw);
    jobId = jobs.enqueue("Record the disposable result", at - 10);
    const claim = jobs.claim(at - 10, at + 300_000)!;
    jobs.complete(claim, "Fixture result");
  } finally {
    db.close();
  }

  const file = join(home, "runtime-observation.json");
  const server = new EventEmitter() as EventEmitter & { listening: boolean };
  server.listening = false;
  const stop = startRuntimeObservation(server as unknown as Pick<Server, "once" | "listening">, {
    file, hostIdentity: "fixture-host", runtimeId: "runtime-fixture-5", writerGeneration: null,
  });
  try {
    server.listening = true;
    server.emit("listening");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved).toMatchObject({ lastActionState: "confirmed",
      lastConfirmedAction: { agentId: "chief-of-staff", jobId, confirmedAt: expect.any(Number) } });
    expect(saved.lastConfirmedAction.confirmedAt).toBeLessThanOrEqual(saved.observedAt);
  } finally {
    stop();
  }
});

it("records a distinct runtime heartbeat every 15 seconds and stops on server close", async () => {
  const home = disposableHome();
  const file = join(home, "runtime-observation.json");
  const server = new EventEmitter() as EventEmitter & { listening: boolean };
  server.listening = false;
  const startedAt = 1_800_000_100_000;
  vi.useFakeTimers({ now: startedAt });
  startRuntimeObservation(server as unknown as Pick<Server, "once" | "listening">, {
    file,
    hostIdentity: "fixture-host",
    runtimeId: "runtime-fixture-2",
    writerGeneration: null,
    readLatestAction: () => ({ state: "none", action: null }),
  });
  server.listening = true;
  server.emit("listening");
  expect(readFileSync(file, "utf8")).toContain(`"observedAt":${startedAt}`);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(readFileSync(file, "utf8")).toContain(`"observedAt":${startedAt}`);
  await vi.advanceTimersByTimeAsync(1);
  expect(readFileSync(file, "utf8")).toContain(`"observedAt":${startedAt + 15_000}`);
  server.emit("close");
  await vi.advanceTimersByTimeAsync(15_000);
  expect(readFileSync(file, "utf8")).toContain(`"observedAt":${startedAt + 15_000}`);
});
