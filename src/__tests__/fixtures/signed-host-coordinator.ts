import type { KeyObject } from "node:crypto";
import {
  HOST_COORDINATOR_TIMING, signCoordinatorProof, verifyHostProbe,
  type HostCoordinator, type HostCoordinatorProof, type HostEffectDecision, type HostEffectRequest,
  type HostIdentity, type HostLeaseProof, type HostProbe, type HostProbeAck,
} from "../../continuity/host-coordinator.js";

export class SignedFixtureCoordinator implements HostCoordinator {
  available = true;
  private epoch = 0;
  private current: { identity: HostIdentity; epoch: number; expiresAtMs: number } | undefined;
  private readonly lastProbe = new Map<string, number>();
  private readonly hostKeys = new Map<string, KeyObject>();
  readonly effectIds: string[] = [];

  constructor(private readonly now: () => number, private readonly key: KeyObject,
    hostId: string, hostKey: KeyObject) { this.hostKeys.set(hostId, hostKey); }

  async submitProbe(probe: HostProbe): Promise<HostCoordinatorProof<HostProbeAck>> {
    this.requireAvailable();
    const key = this.hostKeys.get(probe.hostId);
    if (!key || !verifyHostProbe(probe, key)) throw new Error("Invalid signed host probe.");
    this.lastProbe.set(`${probe.hostId}:${probe.bootId}`, this.now());
    return signCoordinatorProof({ kind: "probe-ack", hostId: probe.hostId, bootId: probe.bootId,
      sequence: probe.sequence, accepted: true, linearizable: true, coordinatorHealthy: true,
      clockHealthy: true, serverNowMs: this.now() }, this.key) as HostCoordinatorProof<HostProbeAck>;
  }

  async acquireLease(request: { identity: HostIdentity; lastEpoch: number | null; requestId: string }): Promise<HostCoordinatorProof<HostLeaseProof>> {
    this.requireAvailable();
    let previousHost: HostLeaseProof["previousHost"] = null;
    if (this.current) {
      const sameHost = this.current.identity.hostId === request.identity.hostId && this.current.identity.bootId === request.identity.bootId;
      const lastProbeAt = this.lastProbe.get(`${this.current.identity.hostId}:${this.current.identity.bootId}`) ?? 0;
      const consecutiveMisses = Math.max(0, Math.floor((this.now() - lastProbeAt) / HOST_COORDINATOR_TIMING.probeMs));
      const leaseExpired = this.now() >= this.current.expiresAtMs;
      previousHost = sameHost ? null : { leaseExpired, consecutiveMisses };
      if (!leaseExpired || !sameHost && consecutiveMisses < HOST_COORDINATOR_TIMING.missedProbeLimit) {
        throw new Error("Prior signed lease is not expired with three missed probes.");
      }
    }
    if (request.lastEpoch !== null && request.lastEpoch > this.epoch) throw new Error("Unknown host epoch.");
    this.epoch += 1;
    this.current = { identity: request.identity, epoch: this.epoch,
      expiresAtMs: this.now() + HOST_COORDINATOR_TIMING.leaseMs };
    return signCoordinatorProof({ kind: "lease", ...request.identity, requestId: request.requestId, epoch: this.epoch,
      serverNowMs: this.now(), expiresAtMs: this.current.expiresAtMs, previousHost,
      linearizable: true, coordinatorHealthy: true, clockHealthy: true }, this.key) as HostCoordinatorProof<HostLeaseProof>;
  }

  async renewLease(request: { identity: HostIdentity; epoch: number; requestId: string }): Promise<HostCoordinatorProof<HostLeaseProof>> {
    this.requireAvailable();
    if (!this.current || this.current.epoch !== request.epoch || this.now() >= this.current.expiresAtMs) throw new Error("Expired lease.");
    this.current.expiresAtMs = this.now() + HOST_COORDINATOR_TIMING.leaseMs;
    return signCoordinatorProof({ kind: "lease", ...request.identity, requestId: request.requestId, epoch: this.current.epoch,
      serverNowMs: this.now(), expiresAtMs: this.current.expiresAtMs, previousHost: null,
      linearizable: true, coordinatorHealthy: true, clockHealthy: true }, this.key) as HostCoordinatorProof<HostLeaseProof>;
  }

  async admitEffect(request: HostEffectRequest): Promise<HostCoordinatorProof<HostEffectDecision>> {
    this.requireAvailable();
    const valid = !!this.current && this.current.epoch === request.epoch &&
      this.current.identity.hostId === request.identity.hostId && this.current.identity.bootId === request.identity.bootId &&
      this.now() < this.current.expiresAtMs;
    const duplicate = this.effectIds.includes(request.operationId);
    const status = !valid ? "denied" : duplicate ? "uncertain" : "admitted";
    if (status === "admitted") this.effectIds.push(request.operationId);
    return signCoordinatorProof({ kind: "effect-decision", ...request.identity, epoch: request.epoch,
      operationId: request.operationId, digest: request.digest, status,
      linearizable: true, coordinatorHealthy: true, clockHealthy: true, serverNowMs: this.now() }, this.key) as HostCoordinatorProof<HostEffectDecision>;
  }

  private requireAvailable() {
    if (!this.available) throw new Error("Fixture coordinator partition.");
  }
}
