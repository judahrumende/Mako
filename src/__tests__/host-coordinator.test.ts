import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  HOST_COORDINATOR_TIMING,
  HostLeaseSession,
  signCoordinatorProof,
  verifyHostProbe,
  type HostCoordinator,
  type HostCoordinatorProof,
  type HostEffectDecision,
  type HostEffectRequest,
  type HostIdentity,
  type HostLeaseProof,
  type HostProbe,
  type HostProbeAck,
} from "../continuity/host-coordinator.js";

class FixtureCoordinator implements HostCoordinator {
  available = true;
  private epoch = 0;
  private current: { identity: HostIdentity; epoch: number; expiresAtMs: number } | undefined;
  private readonly lastProbe = new Map<string, number>();
  private readonly hostKeys = new Map<string, KeyObject>();
  readonly effectEpochs: number[] = [];
  readonly effectIds: string[] = [];
  effectResponseGate?: Promise<void>;
  renewalResponseGate?: Promise<void>;
  acquireResponseGate?: Promise<void>;
  onAcquireRequest?: () => void;
  lastAcquireProof?: HostCoordinatorProof<HostLeaseProof>;
  replayAcquireProof?: HostCoordinatorProof<HostLeaseProof>;
  lastRenewProof?: HostCoordinatorProof<HostLeaseProof>;
  replayRenewProof?: HostCoordinatorProof<HostLeaseProof>;

  constructor(
    private readonly now: () => number,
    private readonly coordinatorPrivateKey: KeyObject,
    hostId: string,
    hostPublicKey: KeyObject,
  ) { this.hostKeys.set(hostId, hostPublicKey); }

  registerHost(hostId: string, key: KeyObject) { this.hostKeys.set(hostId, key); }

  supersedeCurrentEpoch() {
    if (!this.current) throw new Error("No host lease to supersede.");
    this.current.epoch = ++this.epoch;
  }

  async submitProbe(probe: HostProbe): Promise<HostCoordinatorProof<HostProbeAck>> {
    this.requireAvailable();
    const hostKey = this.hostKeys.get(probe.hostId);
    if (!hostKey || !verifyHostProbe(probe, hostKey)) throw new Error("Invalid host probe signature.");
    const probeKey = `${probe.hostId}:${probe.bootId}`;
    this.lastProbe.set(probeKey, this.now());
    return signCoordinatorProof({
      kind: "probe-ack", hostId: probe.hostId, bootId: probe.bootId,
      sequence: probe.sequence, accepted: true, serverNowMs: this.now(),
      linearizable: true, coordinatorHealthy: true, clockHealthy: true,
    }, this.coordinatorPrivateKey) as HostCoordinatorProof<HostProbeAck>;
  }

  async acquireLease(request: { identity: HostIdentity; lastEpoch: number | null; requestId: string }): Promise<HostCoordinatorProof<HostLeaseProof>> {
    if (this.replayAcquireProof) return this.replayAcquireProof;
    this.requireAvailable();
    const prior = this.current;
    let previousHost: HostLeaseProof["previousHost"] = null;
    if (prior) {
      const sameHost = prior.identity.hostId === request.identity.hostId && prior.identity.bootId === request.identity.bootId;
      const lastProbeAt = this.lastProbe.get(`${prior.identity.hostId}:${prior.identity.bootId}`) ?? 0;
      const consecutiveMisses = Math.max(0, Math.floor((this.now() - lastProbeAt) / HOST_COORDINATOR_TIMING.probeMs));
      const leaseExpired = this.now() >= prior.expiresAtMs;
      previousHost = sameHost ? null : { leaseExpired, consecutiveMisses };
      if (!leaseExpired || !sameHost && consecutiveMisses < HOST_COORDINATOR_TIMING.missedProbeLimit) {
        throw new Error("The prior host is not proven unavailable.");
      }
    }
    if (request.lastEpoch !== null && request.lastEpoch > this.epoch) throw new Error("Unknown host epoch.");
    this.epoch += 1;
    this.current = {
      identity: request.identity, epoch: this.epoch,
      expiresAtMs: this.now() + HOST_COORDINATOR_TIMING.leaseMs,
    };
    const proof = signCoordinatorProof({
      kind: "lease", ...request.identity, requestId: request.requestId, epoch: this.epoch,
      serverNowMs: this.now(), expiresAtMs: this.current.expiresAtMs,
      previousHost, linearizable: true, coordinatorHealthy: true, clockHealthy: true,
    }, this.coordinatorPrivateKey) as HostCoordinatorProof<HostLeaseProof>;
    this.lastAcquireProof = proof;
    this.onAcquireRequest?.();
    await this.acquireResponseGate;
    return proof;
  }

  async renewLease(request: { identity: HostIdentity; epoch: number; requestId: string }): Promise<HostCoordinatorProof<HostLeaseProof>> {
    if (this.replayRenewProof) return this.replayRenewProof;
    this.requireAvailable();
    if (!this.current || this.current.epoch !== request.epoch ||
        this.current.identity.hostId !== request.identity.hostId || this.current.identity.bootId !== request.identity.bootId ||
        this.now() >= this.current.expiresAtMs) throw new Error("Lease is no longer current.");
    this.current.expiresAtMs = this.now() + HOST_COORDINATOR_TIMING.leaseMs;
    const proof = signCoordinatorProof({
      kind: "lease", ...request.identity, requestId: request.requestId, epoch: this.current.epoch,
      serverNowMs: this.now(), expiresAtMs: this.current.expiresAtMs,
      previousHost: null, linearizable: true, coordinatorHealthy: true, clockHealthy: true,
    }, this.coordinatorPrivateKey) as HostCoordinatorProof<HostLeaseProof>;
    this.lastRenewProof = proof;
    await this.renewalResponseGate;
    return proof;
  }

  async admitEffect(request: HostEffectRequest): Promise<HostCoordinatorProof<HostEffectDecision>> {
    this.requireAvailable();
    const valid = !!this.current && this.current.epoch === request.epoch &&
      this.current.identity.hostId === request.identity.hostId && this.current.identity.bootId === request.identity.bootId &&
      this.now() < this.current.expiresAtMs;
    const duplicate = this.effectIds.includes(request.operationId);
    const decision: HostEffectDecision = {
      kind: "effect-decision", hostId: request.identity.hostId, bootId: request.identity.bootId,
      operationId: request.operationId, digest: request.digest, epoch: request.epoch,
      status: !valid ? "denied" : duplicate ? "uncertain" : "admitted",
      serverNowMs: this.now(), linearizable: true, coordinatorHealthy: true, clockHealthy: true,
    };
    if (decision.status === "admitted") {
      this.effectIds.push(request.operationId);
      this.effectEpochs.push(request.epoch);
    }
    await this.effectResponseGate;
    return signCoordinatorProof(decision, this.coordinatorPrivateKey) as HostCoordinatorProof<HostEffectDecision>;
  }

  private requireAvailable() {
    if (!this.available) throw new Error("Coordinator partition.");
  }
}

function setup() {
  const hostKeys = generateKeyPairSync("ed25519");
  const coordinatorKeys = generateKeyPairSync("ed25519");
  let wall = 1_000_000;
  let monotonic = 0;
  const clock = { wallMs: () => wall, monotonicMs: () => monotonic };
  const identity = { hostId: "mako-primary", bootId: "boot-a" };
  const coordinator = new FixtureCoordinator(() => wall, coordinatorKeys.privateKey, identity.hostId, hostKeys.publicKey);
  const session = new HostLeaseSession({
    identity, coordinator, hostSigningKey: hostKeys.privateKey,
    coordinatorVerificationKey: coordinatorKeys.publicKey, clock,
  });
  return {
    identity, coordinator, session,
    advance(ms: number) { wall += ms; monotonic += ms; },
    skewWall(ms: number) { wall += ms; },
    createSession(hostId: string, bootId: string) {
      const keys = generateKeyPairSync("ed25519");
      coordinator.registerHost(hostId, keys.publicKey);
      return new HostLeaseSession({
        identity: { hostId, bootId }, coordinator, hostSigningKey: keys.privateKey,
        coordinatorVerificationKey: coordinatorKeys.publicKey, clock,
      });
    },
  };
}

it("rejects a delayed write after the lease expires without admitting another effect", async () => {
  const { session, coordinator, advance } = setup();
  await session.acquire();
  advance(HOST_COORDINATOR_TIMING.leaseMs + 1);

  await expect(session.admitEffect("job-17:tool-2", "a".repeat(64))).rejects.toThrow(/lease/i);
  expect(coordinator.effectIds).toEqual([]);
});

it("rejects a captured acquire proof after its original lease expires", async () => {
  const { session, coordinator, advance } = setup();
  await session.acquire();
  const oldProof = coordinator.lastAcquireProof!;
  advance(HOST_COORDINATOR_TIMING.leaseMs + 1);
  coordinator.replayAcquireProof = oldProof;

  await expect(session.acquire()).rejects.toThrow(/lease proof|expired/i);
  await expect(session.admitEffect("job-replay:acquire", "d".repeat(64))).rejects.toThrow(/lease/i);
  expect(coordinator.effectIds).toEqual([]);
});

it("rejects a prior renewal proof instead of extending the current epoch from a stale response", async () => {
  const { session, coordinator, advance } = setup();
  await session.acquire();
  advance(HOST_COORDINATOR_TIMING.renewMs);
  await expect(session.renew()).resolves.toBe(1);
  const oldProof = coordinator.lastRenewProof!;
  advance(10_000);
  coordinator.replayRenewProof = oldProof;

  await expect(session.renew()).rejects.toThrow(/lease proof|expired/i);
  advance(HOST_COORDINATOR_TIMING.leaseMs - 10_000 + 1);
  expect(() => session.assertCurrent()).toThrow(/lease/i);
  expect(coordinator.effectIds).toEqual([]);
});

it("rejects an old epoch response that arrives after standby promotion", async () => {
  const { session: primary, coordinator, advance, createSession } = setup();
  await primary.acquire();
  let releaseResponse!: () => void;
  coordinator.effectResponseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
  const delayed = primary.admitEffect("mail:delayed-41", "a".repeat(64));
  expect(coordinator.effectEpochs).toEqual([1]);

  advance(HOST_COORDINATOR_TIMING.leaseMs + HOST_COORDINATOR_TIMING.probeMs * HOST_COORDINATOR_TIMING.missedProbeLimit);
  const standby = createSession("mako-standby", "boot-b");
  expect(await standby.acquire()).toBe(2);
  releaseResponse();

  await expect(delayed).rejects.toThrow(/lease/i);
  await expect(standby.admitEffect("mail:delayed-41", "a".repeat(64))).rejects.toThrow(/reconcile/i);
  expect(coordinator.effectEpochs).toEqual([1]);
});

it("fails closed when local wall time jumps past the signed lease expiry", async () => {
  const { session, coordinator, skewWall } = setup();
  await session.acquire();
  skewWall(HOST_COORDINATOR_TIMING.leaseMs + 1);

  await expect(session.admitEffect("job-18:clock-skew", "b".repeat(64))).rejects.toThrow(/lease/i);
  expect(coordinator.effectIds).toEqual([]);
});

it("fails closed after monotonic lease expiry even when local wall time moved backwards", async () => {
  const { session, coordinator, advance, skewWall } = setup();
  await session.acquire();
  skewWall(-HOST_COORDINATOR_TIMING.leaseMs * 2);
  advance(HOST_COORDINATOR_TIMING.leaseMs + 1);

  await expect(session.admitEffect("job-18:backward-clock", "c".repeat(64))).rejects.toThrow(/lease/i);
  expect(coordinator.effectIds).toEqual([]);
});

it("does not extend a renewed lease by the time its signed response was delayed", async () => {
  const { session, coordinator, advance } = setup();
  await session.acquire();
  advance(HOST_COORDINATOR_TIMING.renewMs);
  let releaseResponse!: () => void;
  coordinator.renewalResponseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
  const renewal = session.renew();
  advance(5_000);
  releaseResponse();
  await expect(renewal).resolves.toBe(1);

  advance(86_000);
  expect(() => session.assertCurrent()).toThrow(/lease/i);
  expect(coordinator.effectIds).toEqual([]);
});

it("does not extend an acquired lease by the time its signed response was delayed", async () => {
  const { session, coordinator, advance } = setup();
  let releaseResponse!: () => void;
  let markRequestStarted!: () => void;
  const requestStarted = new Promise<void>(resolve => { markRequestStarted = resolve; });
  coordinator.acquireResponseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
  coordinator.onAcquireRequest = markRequestStarted;
  const acquisition = session.acquire();
  await requestStarted;
  advance(5_000);
  releaseResponse();
  await expect(acquisition).resolves.toBe(1);

  advance(86_000);
  expect(() => session.assertCurrent()).toThrow(/lease/i);
});

it("does not revive a superseded epoch after a signed probe acknowledgment", async () => {
  const { session, coordinator } = setup();
  await session.acquire();
  coordinator.supersedeCurrentEpoch();

  await expect(session.renew()).rejects.toThrow();
  await expect(session.probe()).resolves.toBeUndefined();
  expect(() => session.assertCurrent()).toThrow(/coordinator/i);
});

it("recovers an expired session only after its coordinator authorizes a new epoch", async () => {
  const { session, coordinator, advance } = setup();
  await session.acquire();
  vi.useFakeTimers();
  try {
    session.start();
    coordinator.available = false;
    for (let tick = 0; tick < 3; tick += 1) {
      advance(HOST_COORDINATOR_TIMING.renewMs);
      await vi.advanceTimersByTimeAsync(HOST_COORDINATOR_TIMING.renewMs);
    }
    expect(session.epoch).toBe(1);
    expect(() => session.assertCurrent()).toThrow(/lease/i);

    coordinator.available = true;
    advance(HOST_COORDINATOR_TIMING.renewMs);
    await vi.advanceTimersByTimeAsync(HOST_COORDINATOR_TIMING.renewMs);
    expect(session.epoch).toBe(2);
    expect(session.assertCurrent()).toBe(2);
  } finally {
    session.stop();
    vi.useRealTimers();
  }
});

it("keeps a partitioned host fenced until its lease expires and three probes are missed", async () => {
  const { session: primary, coordinator, advance, createSession } = setup();
  await primary.acquire();
  const standby = createSession("mako-standby", "boot-b");

  coordinator.available = false;
  await expect(primary.admitEffect("job-18:send-1", "b".repeat(64))).rejects.toThrow(/coordinator/i);
  await expect(standby.acquire()).rejects.toThrow(/probe|coordinator/i);
  advance(HOST_COORDINATOR_TIMING.leaseMs + 1);
  coordinator.available = true;
  await expect(standby.acquire()).rejects.toThrow();
  expect(standby.epoch).toBeNull();
  advance(HOST_COORDINATOR_TIMING.probeMs * HOST_COORDINATOR_TIMING.missedProbeLimit - HOST_COORDINATOR_TIMING.leaseMs - 2);
  await expect(standby.acquire()).rejects.toThrow();
  expect(standby.epoch).toBeNull();
  advance(1);

  expect(await standby.acquire()).toBe(2);
  await expect(primary.admitEffect("job-19:late-write", "c".repeat(64))).rejects.toThrow(/lease/i);
  const permit = await standby.admitEffect("job-20:write", "d".repeat(64));
  expect(permit.epoch).toBe(2);
  expect(coordinator.effectEpochs).toEqual([2]);
});

it("keeps an ambiguous effect under its original identity after promotion", async () => {
  const { session: primary, coordinator, advance, createSession } = setup();
  await primary.acquire();
  const original = await primary.admitEffect("mail:effect-41", "e".repeat(64));
  await expect(primary.admitEffect("mail:effect-41", "e".repeat(64))).rejects.toThrow(/reconcile/i);

  advance(HOST_COORDINATOR_TIMING.leaseMs + HOST_COORDINATOR_TIMING.probeMs * HOST_COORDINATOR_TIMING.missedProbeLimit);
  const standby = createSession("mako-standby", "boot-b");
  expect(await standby.acquire()).toBe(2);
  await expect(standby.admitEffect(original.operationId, original.digest)).rejects.toThrow(/reconcile/i);
  expect(coordinator.effectIds).toEqual(["mail:effect-41"]);
  expect(coordinator.effectEpochs).toEqual([1]);
});
