import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request as httpRequest, type Server } from "node:http";
import { EventEmitter } from "node:events";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { executionFreshMs, executionStatus, jobWorkerLeaseMs, JobStore } from "../state/jobs.js";
import { createDashboardServer } from "../dashboard/server.js";
import { recordRuntimeObservation, runtimeHeartbeatMs, runtimeStaleAfterMs, runtimeStatus, startRuntimeObservation } from "../dashboard/runtime-observation.js";
import { HOST_COORDINATOR_TIMING, HostLeaseSession } from "../continuity/host-coordinator.js";
import { SignedFixtureCoordinator } from "./fixtures/signed-host-coordinator.js";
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

it("recovers from a partial agent read and then publishes the newer confirmed Job", async () => {
  const home = disposableHome();
  const chiefDirectory = await createConfiguredAgent({ id: "chief-of-staff", name: "Fixture Chief",
    instructions: "Prepare local test results.", openRouterKey: "fixture" });
  const workerDirectory = await createConfiguredAgent({ id: "fixture-worker", name: "Fixture Worker",
    instructions: "Prepare local test results.", openRouterKey: "fixture" });
  const startedAt = 1_800_000_300_000;
  vi.useFakeTimers({ now: startedAt });
  const chiefDb = createDatabase(stateFile(chiefDirectory));
  try {
    const jobs = new JobStore(chiefDb.raw);
    const id = jobs.enqueue("Record the first disposable result", startedAt);
    const claim = jobs.claim(startedAt, startedAt + 300_000)!;
    jobs.complete(claim, "Private fixture result from Chief.");
    expect(id).toBe(claim.id);
  } finally {
    chiefDb.close();
  }

  const file = join(home, "runtime-observation.json");
  const server = new EventEmitter() as EventEmitter & { listening: boolean };
  server.listening = false;
  const stop = startRuntimeObservation(server as unknown as Pick<Server, "once" | "listening">, {
    file, hostIdentity: "fixture-host", runtimeId: "runtime-fixture-recovery", writerGeneration: null,
  });
  try {
    server.listening = true;
    server.emit("listening");
    const first = JSON.parse(readFileSync(file, "utf8"));
    expect(first.lastActionState).toBe("confirmed");
    const confirmedBeforePartial = first.lastConfirmedAction;

    writeFileSync(stateFile(workerDirectory), "unavailable fixture database");
    await vi.advanceTimersByTimeAsync(15_000);
    const partial = JSON.parse(readFileSync(file, "utf8"));
    expect(partial).toMatchObject({ lastActionState: "unavailable", lastConfirmedAction: confirmedBeforePartial });

    rmSync(stateFile(workerDirectory), { force: true });
    const workerDb = createDatabase(stateFile(workerDirectory));
    let recoveredId: string;
    try {
      vi.setSystemTime(startedAt + 20_000);
      const jobs = new JobStore(workerDb.raw);
      recoveredId = jobs.enqueue("Record the recovered disposable result", startedAt + 20_000);
      const claim = jobs.claim(startedAt + 20_000, startedAt + 320_000)!;
      jobs.complete(claim, "Private fixture result after recovery.");
    } finally {
      workerDb.close();
    }

    await vi.advanceTimersByTimeAsync(15_000);
    const recovered = JSON.parse(readFileSync(file, "utf8"));
    expect(recovered).toMatchObject({ lastActionState: "confirmed",
      lastConfirmedAction: { agentId: "fixture-worker", jobId: recoveredId, confirmedAt: startedAt + 20_000 } });
    expect(JSON.stringify(recovered)).not.toContain("Private fixture result after recovery.");
  } finally {
    stop();
  }
});

it("keeps signed probes, Worker attempts and runtime display on their independent clocks", async () => {
  const home = disposableHome();
  const file = join(home, "runtime-observation.json");
  const startedAt = 1_800_000_400_000;
  expect(HOST_COORDINATOR_TIMING.probeMs).toBe(60_000);
  expect(HOST_COORDINATOR_TIMING.missedProbeLimit).toBe(3);
  expect(runtimeHeartbeatMs).toBe(15_000);
  expect(runtimeStaleAfterMs).toBe(60_000);
  expect(executionFreshMs).toBe(20_000);
  expect(jobWorkerLeaseMs).toBeGreaterThan(executionFreshMs);

  const workerDirectory = await createConfiguredAgent({ id: "fixture-clock-worker", name: "Clock Worker",
    instructions: "Use this Worker only to verify its independent heartbeat clock.", openRouterKey: "fixture" });
  const workerDb = createDatabase(stateFile(workerDirectory));
  const jobs = new JobStore(workerDb.raw);
  const jobId = jobs.enqueue("Exercise the independent Worker clock.", startedAt);
  const claim = jobs.claimQueued(startedAt, startedAt + 300_000);
  expect(claim.kind).toBe("fresh");
  if (claim.kind !== "fresh") throw new Error("Could not claim the fixture Worker Job.");
  const job = claim.job;
  expect(job.id).toBe(jobId);

  for (let elapsed = 5_000; elapsed <= 60_000; elapsed += 5_000) {
    expect(jobs.observe(job, startedAt + elapsed)).toBe(true);
  }
  const hostKeys = generateKeyPairSync("ed25519");
  const coordinatorKeys = generateKeyPairSync("ed25519");
  let wall = startedAt;
  let monotonic = 0;
  const clock = { wallMs: () => wall, monotonicMs: () => monotonic };
  const coordinator = new SignedFixtureCoordinator(() => wall, coordinatorKeys.privateKey,
    "clock-primary", hostKeys.publicKey);
  const primary = new HostLeaseSession({ identity: { hostId: "clock-primary", bootId: "boot-a" }, coordinator,
    hostSigningKey: hostKeys.privateKey, coordinatorVerificationKey: coordinatorKeys.publicKey, clock });
  expect(await primary.acquire()).toBe(1);
  wall += 60_000;
  monotonic += 60_000;
  await primary.probe();

  const initialObservation: RuntimeObservation = { version: 1, source: "fixture", runtimeId: "fixture-clock-check",
    hostIdentity: "clock-primary", writerGeneration: null, observedAt: startedAt,
    lastActionState: "none", lastConfirmedAction: null };
  recordRuntimeObservation(initialObservation, file);
  expect(runtimeStatus(startedAt + 59_999, file).state).toBe("fresh");
  expect(runtimeStatus(startedAt + 60_000, file).state).toBe("stale");
  const workerAtSixty = jobs.get(jobId)!;
  expect(workerAtSixty.lastObservedAt).toBe(startedAt + 60_000);
  expect(executionStatus(workerAtSixty, startedAt + 60_000)).toBe("fresh");
  expect(executionStatus(workerAtSixty, startedAt + 79_999)).toBe("fresh");
  expect(executionStatus(workerAtSixty, startedAt + 80_000)).toBe("unconfirmed");

  let partitionWall = startedAt;
  let partitionMonotonic = 0;
  const partitionClock = { wallMs: () => partitionWall, monotonicMs: () => partitionMonotonic };
  const partitionCoordinator = new SignedFixtureCoordinator(() => partitionWall, coordinatorKeys.privateKey,
    "clock-partitioned", hostKeys.publicKey);
  const partitioned = new HostLeaseSession({ identity: { hostId: "clock-partitioned", bootId: "boot-a" },
    coordinator: partitionCoordinator, hostSigningKey: hostKeys.privateKey,
    coordinatorVerificationKey: coordinatorKeys.publicKey, clock: partitionClock });
  expect(await partitioned.acquire()).toBe(1);
  partitionCoordinator.available = false;
  for (let miss = 1; miss <= HOST_COORDINATOR_TIMING.missedProbeLimit; miss += 1) {
    partitionWall += HOST_COORDINATOR_TIMING.probeMs;
    partitionMonotonic += HOST_COORDINATOR_TIMING.probeMs;
    await expect(partitioned.probe()).rejects.toThrow(/probe|coordinator/i);
  }

  const observedAt = startedAt + 150_000;
  recordRuntimeObservation({ ...initialObservation, hostIdentity: "clock-partitioned", observedAt }, file);
  expect(runtimeStatus(startedAt + 180_000, file)).toMatchObject({ state: "fresh", currentActivity: "reported" });
  for (let elapsed = 65_000; elapsed <= 175_000; elapsed += 5_000) {
    expect(jobs.observe(job, startedAt + elapsed)).toBe(true);
  }
  const workerAtOneEighty = jobs.get(jobId)!;
  expect(workerAtOneEighty.lastObservedAt).toBe(startedAt + 175_000);
  expect(executionStatus(workerAtOneEighty, startedAt + 180_000)).toBe("fresh");

  partitionCoordinator.available = true;
  const standby = new HostLeaseSession({ identity: { hostId: "clock-partitioned", bootId: "boot-b" },
    coordinator: partitionCoordinator, hostSigningKey: hostKeys.privateKey,
    coordinatorVerificationKey: coordinatorKeys.publicKey, clock: partitionClock });
  expect(await standby.acquire()).toBe(2);
  recordRuntimeObservation({ ...initialObservation, hostIdentity: "clock-partitioned", observedAt: startedAt + 195_000 }, file);
  expect(runtimeStatus(startedAt + 195_000, file).state).toBe("fresh");
  expect(executionStatus(workerAtOneEighty, startedAt + 195_000)).toBe("unconfirmed");

  workerDb.close();
});

it("keeps the latest confirmed Job by completion time after later-inserted records", async () => {
  const home = disposableHome();
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Fixture Chief",
    instructions: "Prepare local test results.", openRouterKey: "fixture" });
  const db = createDatabase(stateFile(directory));
  const startedAt = 1_800_000_200_000;
  vi.useFakeTimers({ now: startedAt });
  let latestByCompletionId: string;
  try {
    const jobs = new JobStore(db.raw);
    const olderRow = jobs.enqueue("Older Job with later completion", startedAt + 100);
    const newerRow = jobs.enqueue("Newer Job with earlier completion", startedAt);
    const newerClaim = jobs.claim(startedAt + 50, startedAt + 300_050)!;
    expect(newerClaim.id).toBe(newerRow);
    vi.setSystemTime(startedAt + 100);
    jobs.complete(newerClaim, "Fixture output that must stay private.");
    const olderClaim = jobs.claim(startedAt + 150, startedAt + 300_150)!;
    expect(olderClaim.id).toBe(olderRow);
    vi.setSystemTime(startedAt + 200);
    jobs.complete(olderClaim, "Latest fixture output that must stay private.");
    latestByCompletionId = olderRow;

    for (let index = 0; index < 22; index += 1) {
      vi.setSystemTime(startedAt + 210 + index);
      const id = jobs.enqueue(`Fixture Job ${index}`, startedAt + 100_000 + index);
      if (index % 2 === 0) jobs.failBeforeStart(id, "Disposable fixture failure.");
    }
    expect(jobs.recent()).toHaveLength(20);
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
      lastConfirmedAction: { agentId: "chief-of-staff", jobId: latestByCompletionId, confirmedAt: startedAt + 200 } });
    expect(saved.lastConfirmedAction).toEqual({ agentId: "chief-of-staff", jobId: latestByCompletionId, confirmedAt: startedAt + 200 });
    expect(JSON.stringify(saved)).not.toContain("Latest fixture output that must stay private.");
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
