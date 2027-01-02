import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({ session: null as unknown }));
const businessMcpCall = vi.hoisted(() => vi.fn());
vi.mock("../continuity/host-coordinator.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../continuity/host-coordinator.js")>();
  const session = () => runtime.session as InstanceType<typeof actual.HostLeaseSession> | null;
  return {
    ...actual,
    runtimeHostSession: async () => session() ?? undefined,
    admitRuntimeHostEffect: async (operationId: string, digest: string) => session()?.admitEffect(operationId, digest),
    assertRuntimeHostPermitCurrent: async permit => {
      const current = session();
      if (!current || current.identity.hostId !== permit.hostId || current.identity.bootId !== permit.bootId ||
          current.assertCurrent() !== permit.epoch) throw new Error("The signed host effect permit expired.");
    },
  };
});
vi.mock("../integrations/business-mcp.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../integrations/business-mcp.js")>();
  return { ...actual, businessMcpConnected: () => true,
    businessMcpCall: businessMcpCall as typeof actual.businessMcpCall };
});

import { afterAll } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { work } from "../agent/worker.js";
import { HostLeaseSession } from "../continuity/host-coordinator.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { jobAttempts, jobChainUsage } from "../state/provider-usage.js";
import { privateRead, privateWrite } from "../inference/chatgpt-session.js";
import { withSalesLock } from "../dispatch-lock.js";
import { SignedFixtureCoordinator } from "./fixtures/signed-host-coordinator.js";

const homes: string[] = [];
const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  runtime.session = null;
  businessMcpCall.mockReset();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

it("persists a mailbox read identity before dispatch, accounts a late charge and permits a later poll after review", async () => {
  const home = mkdtempSync(join(tmpdir(), "host-coordinator-mailbox-"));
  homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const hostKeys = generateKeyPairSync("ed25519");
  const coordinatorKeys = generateKeyPairSync("ed25519");
  let wall = 1_800_000_000_000;
  let monotonic = 0;
  const clock = { wallMs: () => wall, monotonicMs: () => monotonic };
  const coordinator = new SignedFixtureCoordinator(() => wall, coordinatorKeys.privateKey,
    "fixture-mailbox-host", hostKeys.publicKey);
  const identity = { hostId: "fixture-mailbox-host", bootId: "boot-a" };
  const firstSession = new HostLeaseSession({ identity, coordinator, hostSigningKey: hostKeys.privateKey,
    coordinatorVerificationKey: coordinatorKeys.publicKey, clock });
  await firstSession.acquire();
  runtime.session = firstSession;

  const mailboxName = "archipelago-1234567890abcdef";
  const email = `${mailboxName}@composio.agentmail.to`;
  const mailbox = { id: `${email}.fixture`, email,
    expiresAt: Date.now() + 86_400_000 };
  privateWrite("business-sales.json", JSON.stringify({ market: "Australia", enabled: true,
    allowanceMills: 5_000, reservedMills: 2_000, pending: null, mailbox, mailboxName,
    lastPoll: 0, cursor: null, receivedThrough: new Date(Date.now() - 1_000).toISOString() }));

  let signalRead!: () => void;
  let releaseRead!: () => void;
  const readStarted = new Promise<void>(resolve => { signalRead = resolve; });
  const readResponse = new Promise<void>(resolve => { releaseRead = resolve; });
  let operationAtDispatch: unknown;
  businessMcpCall.mockImplementationOnce(async () => {
    const saved = JSON.parse(privateRead("business-sales.json") ?? "{}") as Record<string, unknown>;
    operationAtDispatch = saved.mailboxRead;
    signalRead();
    await readResponse;
    return { data: { messages: [] }, chargeMills: 5 };
  });
  const sales = await import("../integrations/business-sales.js");
  const { withSalesLock: currentWithSalesLock } = await import("../dispatch-lock.js");
  const running = currentWithSalesLock(home, lease => sales.readBusinessThread(lease, "fixture-thread", () => {}));
  await readStarted;
  const savedAtDispatch = operationAtDispatch;
  wall += 181_000;
  monotonic += 181_000;
  releaseRead();
  await expect(running).rejects.toThrow(/charged for an inbox read/i);
  expect(savedAtDispatch).toMatchObject({ tool: "AGENT_MAIL_GET_THREAD", state: "dispatched" });
  const operationId = (savedAtDispatch as { operationId: string }).operationId;
  expect(operationId).toMatch(/^business-mail-read:/);
  expect(coordinator.effectIds).toEqual([operationId]);

  expect(sales.businessSalesStatus()).toMatchObject({ reportedMills: 5, reservedMills: 2_005,
    pending: { operation: "Unexpected charge for inbox read", mills: 5, operationId } });

  const nextSession = new HostLeaseSession({ identity: { ...identity, bootId: "boot-b" }, coordinator,
    hostSigningKey: hostKeys.privateKey, coordinatorVerificationKey: coordinatorKeys.publicKey, clock });
  expect(await nextSession.acquire()).toBe(2);
  runtime.session = nextSession;
  vi.resetModules();
  const recoveredSales = await import("../integrations/business-sales.js");
  const { withSalesLock: recoveredWithSalesLock } = await import("../dispatch-lock.js");
  await expect(recoveredWithSalesLock(home, lease => recoveredSales.readBusinessThread(lease, "fixture-thread", () => {})))
    .rejects.toThrow(/unexpected inbox charge|review the unresolved/i);
  expect(businessMcpCall).toHaveBeenCalledTimes(1);

  await recoveredWithSalesLock(home, lease => recoveredSales.acknowledgeBusinessCost(lease, true));
  businessMcpCall.mockResolvedValueOnce({ data: { messages: [] }, chargeMills: 0 });
  await recoveredWithSalesLock(home, lease => recoveredSales.checkBusinessMail(lease, true, () => {}));
  expect(businessMcpCall).toHaveBeenCalledTimes(2);
  expect(recoveredSales.businessSalesStatus()).toMatchObject({ pending: null, reportedMills: 5, reservedMills: 2_005,
    pollComplete: true });
  expect(coordinator.effectIds).toHaveLength(2);
  expect(coordinator.effectIds[0]).toBe(operationId);
  expect(coordinator.effectIds[1]).not.toBe(operationId);
});

it("keeps a lost mailbox response fenced across restart and reconciles the original late charge", async () => {
  const home = mkdtempSync(join(tmpdir(), "host-coordinator-mailbox-lost-"));
  homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const hostKeys = generateKeyPairSync("ed25519");
  const coordinatorKeys = generateKeyPairSync("ed25519");
  let wall = 1_800_000_100_000;
  let monotonic = 0;
  const clock = { wallMs: () => wall, monotonicMs: () => monotonic };
  const coordinator = new SignedFixtureCoordinator(() => wall, coordinatorKeys.privateKey,
    "fixture-lost-mailbox-host", hostKeys.publicKey);
  const identity = { hostId: "fixture-lost-mailbox-host", bootId: "boot-a" };
  const firstSession = new HostLeaseSession({ identity, coordinator, hostSigningKey: hostKeys.privateKey,
    coordinatorVerificationKey: coordinatorKeys.publicKey, clock });
  await firstSession.acquire();
  runtime.session = firstSession;

  const mailboxName = "archipelago-abcdef1234567890";
  const email = `${mailboxName}@composio.agentmail.to`;
  const mailbox = { id: `${email}.fixture`, email, expiresAt: Date.now() + 86_400_000 };
  privateWrite("business-sales.json", JSON.stringify({ market: "Australia", enabled: true,
    allowanceMills: 5_000, reservedMills: 2_000, pending: null, mailbox, mailboxName,
    lastPoll: 0, cursor: null, receivedThrough: new Date(Date.now() - 1_000).toISOString() }));

  let signalRead!: () => void;
  let releaseRead!: () => void;
  const readStarted = new Promise<void>(resolve => { signalRead = resolve; });
  const lostResponse = new Promise<void>(resolve => { releaseRead = resolve; });
  let operationId = "";
  businessMcpCall.mockImplementationOnce(async () => {
    const saved = JSON.parse(privateRead("business-sales.json") ?? "{}") as { mailboxRead?: { operationId: string } };
    operationId = saved.mailboxRead?.operationId ?? "";
    signalRead();
    await lostResponse;
    throw new Error("The fixture response was lost after dispatch.");
  });
  const sales = await import("../integrations/business-sales.js");
  const { withSalesLock: currentWithSalesLock } = await import("../dispatch-lock.js");
  const running = currentWithSalesLock(home, lease => sales.readBusinessThread(lease, "fixture-thread", () => {}));
  await readStarted;
  expect(operationId).toMatch(/^business-mail-read:/);
  wall += 181_000;
  monotonic += 181_000;
  releaseRead();
  await expect(running).rejects.toThrow("The fixture response was lost after dispatch.");
  expect(sales.businessSalesStatus()).toMatchObject({ mailboxReadPending: { operationId, state: "uncertain", heldMills: 3_000 },
    reservedMills: 5_000, reportedMills: 0 });
  expect(coordinator.effectIds).toEqual([operationId]);

  const nextSession = new HostLeaseSession({ identity: { ...identity, bootId: "boot-b" }, coordinator,
    hostSigningKey: hostKeys.privateKey, coordinatorVerificationKey: coordinatorKeys.publicKey, clock });
  expect(await nextSession.acquire()).toBe(2);
  runtime.session = nextSession;
  vi.resetModules();
  const recoveredSales = await import("../integrations/business-sales.js");
  const { withSalesLock: recoveredWithSalesLock } = await import("../dispatch-lock.js");
  await expect(recoveredWithSalesLock(home, lease => recoveredSales.readBusinessThread(lease, "fixture-thread", () => {})))
    .rejects.toThrow(/reconciliation before another read/i);
  expect(businessMcpCall).toHaveBeenCalledTimes(1);

  await recoveredWithSalesLock(home, lease => recoveredSales.reconcileBusinessMailRead(lease, operationId, 5, true));
  expect(recoveredSales.businessSalesStatus()).toMatchObject({ mailboxReadPending: null, pending: null,
    reservedMills: 2_005, reportedMills: 5 });
  businessMcpCall.mockResolvedValueOnce({ data: { messages: [] }, chargeMills: 0 });
  await recoveredWithSalesLock(home, lease => recoveredSales.checkBusinessMail(lease, true, () => {}));
  expect(businessMcpCall).toHaveBeenCalledTimes(2);
  expect(recoveredSales.businessSalesStatus()).toMatchObject({ mailboxReadPending: null, pollComplete: true,
    reservedMills: 2_005, reportedMills: 5 });
  expect(coordinator.effectIds).toHaveLength(2);
  expect(coordinator.effectIds[0]).toBe(operationId);
  expect(coordinator.effectIds[1]).not.toBe(operationId);
});
afterAll(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});

it("leaves a delayed provider request uncertain after its signed host lease expires and will not charge it twice after recovery", async () => {
  const home = mkdtempSync(join(tmpdir(), "host-coordinator-worker-"));
  homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");

  const hostKeys = generateKeyPairSync("ed25519");
  const coordinatorKeys = generateKeyPairSync("ed25519");
  let wall = 1_800_000_000_000;
  let monotonic = 0;
  const clock = { wallMs: () => wall, monotonicMs: () => monotonic };
  const coordinator = new SignedFixtureCoordinator(() => wall, coordinatorKeys.privateKey,
    "fixture-host", hostKeys.publicKey);
  const identity = { hostId: "fixture-host", bootId: "boot-a" };
  const firstSession = new HostLeaseSession({ identity, coordinator, hostSigningKey: hostKeys.privateKey,
    coordinatorVerificationKey: coordinatorKeys.publicKey, clock });
  await firstSession.acquire();
  runtime.session = firstSession;

  let providerRequests = 0;
  let signalProviderRequest!: () => void;
  let releaseProviderResponse!: () => void;
  const providerRequest = new Promise<void>(resolve => { signalProviderRequest = resolve; });
  const providerResponse = new Promise<void>(resolve => { releaseProviderResponse = resolve; });
  const provider = createServer(async (request, response) => {
    for await (const _chunk of request) { /* Consume the fixture request before delaying it. */ }
    providerRequests += 1;
    signalProviderRequest();
    await providerResponse;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ id: "fixture-provider-response", model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24, cost: 0.0001 },
      choices: [{ message: { role: "assistant", content: "Delayed disposable response." }, finish_reason: "stop" }] }));
  }).listen(0, "127.0.0.1");
  servers.push(provider);
  await once(provider, "listening");
  const address = provider.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture provider address.");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", `http://127.0.0.1:${address.port}`);

  const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Answer the owner briefly.", openRouterKey: "fixture-key" });
  const db = createDatabase(stateFile(directory));
  const startedAt = Date.now();
  const jobs = new JobStore(db.raw);
  const jobId = jobs.enqueue("Reply with the fixture result.", startedAt);
  const wallClock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
  try {
    const running = work("alpha");
    await providerRequest;
    wall += 181_000;
    monotonic += 181_000;
    wallClock.mockReturnValue(startedAt + 31_000);
    releaseProviderResponse();
    expect(await running).toMatchObject({ state: "idle", jobId });
    expect(jobs.get(jobId)).toMatchObject({ state: "running", output: null });
    const uncertain = jobAttempts(db.raw, jobId);
    expect(uncertain).toHaveLength(1);
    expect(uncertain[0]).toMatchObject({ status: "unresolved", requestId: null });
    expect(jobChainUsage(db.raw, jobId)).toMatchObject({ calls: 1 });
    expect(jobChainUsage(db.raw, jobId).tokens).toBeGreaterThan(0);
    expect(providerRequests).toBe(1);
    expect(coordinator.effectIds).toHaveLength(1);

    const nextSession = new HostLeaseSession({ identity: { ...identity, bootId: "boot-b" }, coordinator,
      hostSigningKey: hostKeys.privateKey, coordinatorVerificationKey: coordinatorKeys.publicKey, clock });
    expect(await nextSession.acquire()).toBe(2);
    runtime.session = nextSession;
    await work("alpha");

    expect(providerRequests).toBe(1);
    expect(coordinator.effectIds).toHaveLength(1);
    expect(jobAttempts(db.raw, jobId)).toEqual(uncertain);
  } finally {
    db.close();
    wallClock.mockRestore();
  }
});
