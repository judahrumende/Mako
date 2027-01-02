import { generateKeyPairSync } from "node:crypto";
import { request as httpRequest } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { HOST_COORDINATOR_TIMING, HostLeaseSession, signCoordinatorProof,
  type HostCoordinator, type HostCoordinatorProof, type HostEffectDecision, type HostEffectRequest,
  type HostIdentity, type HostLeaseProof, type HostProbe, type HostProbeAck } from "../continuity/host-coordinator.js";
import { fleetPaused, pauseFleet } from "../state/fleet-state.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-host-dashboard-"));
const servers: ReturnType<typeof createDashboardServer>[] = [];
const priorHome = process.env.ARCHIPELAGO_HOME;
process.env.ARCHIPELAGO_HOME = home;

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  })));
  pauseFleet(false);
});

afterAll(() => {
  if (priorHome === undefined) delete process.env.ARCHIPELAGO_HOME;
  else process.env.ARCHIPELAGO_HOME = priorHome;
  fs.rmSync(home, { recursive: true, force: true });
});

const hostKeys = generateKeyPairSync("ed25519");
const coordinatorKeys = generateKeyPairSync("ed25519");
const identity: HostIdentity = { hostId: "dashboard-primary", bootId: "boot-test" };
let wall = 1_000_000;
let monotonic = 0;
let epoch = 0;
let expiresAt = 0;
const coordinator: HostCoordinator = {
  async submitProbe(probe: HostProbe): Promise<HostCoordinatorProof<HostProbeAck>> {
    return signCoordinatorProof({ kind: "probe-ack", hostId: probe.hostId, bootId: probe.bootId,
      sequence: probe.sequence, accepted: true, serverNowMs: wall,
      linearizable: true, coordinatorHealthy: true, clockHealthy: true }, coordinatorKeys.privateKey);
  },
  async acquireLease(request: { identity: HostIdentity; lastEpoch: number | null; requestId: string }): Promise<HostCoordinatorProof<HostLeaseProof>> {
    expiresAt = wall + HOST_COORDINATOR_TIMING.leaseMs;
    epoch += 1;
    return signCoordinatorProof({ kind: "lease", ...request.identity, requestId: request.requestId, epoch, serverNowMs: wall, expiresAtMs: expiresAt,
      previousHost: null, linearizable: true, coordinatorHealthy: true, clockHealthy: true }, coordinatorKeys.privateKey);
  },
  async renewLease(request: { identity: HostIdentity; epoch: number; requestId: string }): Promise<HostCoordinatorProof<HostLeaseProof>> {
    expiresAt = wall + HOST_COORDINATOR_TIMING.leaseMs;
    return signCoordinatorProof({ kind: "lease", ...request.identity, requestId: request.requestId, epoch: request.epoch, serverNowMs: wall,
      expiresAtMs: expiresAt, previousHost: null, linearizable: true, coordinatorHealthy: true, clockHealthy: true }, coordinatorKeys.privateKey);
  },
  async admitEffect(request: HostEffectRequest): Promise<HostCoordinatorProof<HostEffectDecision>> {
    return signCoordinatorProof({ kind: "effect-decision", ...request.identity, epoch: request.epoch,
      operationId: request.operationId, digest: request.digest, status: "admitted", serverNowMs: wall,
      linearizable: true, coordinatorHealthy: true, clockHealthy: true }, coordinatorKeys.privateKey);
  },
};

it("rejects a dashboard mutation if the host lease expires while its body is arriving", async () => {
  const session = new HostLeaseSession({ identity, coordinator, hostSigningKey: hostKeys.privateKey,
    coordinatorVerificationKey: coordinatorKeys.publicKey,
    clock: { wallMs: () => wall, monotonicMs: () => monotonic } });
  await session.acquire();

  const server = createDashboardServer({ hostSession: async () => session });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local dashboard address.");
  const origin = `http://127.0.0.1:${address.port}`;
  pauseFleet(false);

  let markPartialSent!: () => void;
  const partialSent = new Promise<void>(resolve => { markPartialSent = resolve; });
  let endBody!: () => void;
  const reply = new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = httpRequest(`${origin}/api/fleet/pause`, { method: "POST", headers: {
      Origin: origin, "Content-Type": "application/json", "Content-Length": Buffer.byteLength('{"paused":true}'),
    } }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.once("error", reject);
    endBody = () => request.end("true}");
    request.write('{"paused":', markPartialSent);
  });

  await partialSent;
  wall += HOST_COORDINATOR_TIMING.leaseMs + 1;
  monotonic += HOST_COORDINATOR_TIMING.leaseMs + 1;
  endBody();

  const response = await reply;
  expect(response.status).not.toBe(200);
  expect(fleetPaused()).toBe(false);
});
