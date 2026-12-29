import { describe, expect, it } from "vitest";
import {
  evaluateOptionalStandbyEffect,
  hostLivenessStatus,
  HOST_LIVENESS_TIMING,
  type OptionalEffectRequest,
  type SignedContinuityLease,
} from "../continuity/host-liveness.js";

const observation = {
  source: "fixture" as const,
  observedAtMs: 1_000,
  runtimeId: "runtime-fixture-1",
  writerGeneration: 7,
  lastConfirmedAction: { jobId: "job-fixture-1", confirmedAtMs: 900 },
};

const lease: SignedContinuityLease = {
  hostId: "host-a",
  bootId: "boot-a",
  epoch: 12,
  issuedAtMonotonicMs: 0,
  renewByMonotonicMs: 30_000,
  expiresAtMonotonicMs: 90_000,
  linearizable: true,
  coordinatorHealthy: true,
  clockHealthy: true,
  signature: "fixture-signature",
};

const request: OptionalEffectRequest = {
  mode: "warm-standby",
  coordinatorConfigured: true,
  hostId: "host-a",
  bootId: "boot-a",
  nowMonotonicMs: 10_000,
  highestObservedEpoch: 12,
  lease,
  operationId: "effect-1",
  digest: "a".repeat(64),
};

describe("host liveness fixture contract", () => {
  it("keeps the hosted observation, continuity probe, and Worker clocks independent", () => {
    expect(HOST_LIVENESS_TIMING).toEqual({
      observationMs: 15_000,
      observationStaleMs: 60_000,
      continuityProbeMs: 60_000,
      unavailableAfterMisses: 3,
      leaseMs: 90_000,
      renewMs: 30_000,
      workerHeartbeatMs: 5_000,
      workerStaleMs: 20_000,
    });

    const status = hostLivenessStatus({
      nowMs: 61_000,
      runtimeObservation: observation,
      consecutiveSignedProbeMisses: 0,
      coordinatorHealthy: true,
      coordinatorClockHealthy: true,
      workerLastHeartbeatAtMs: 60_000,
    });
    expect(status).toMatchObject({
      evidence: "fixture",
      runtime: { state: "stale", ageMs: 60_000, observation },
      continuity: { state: "healthy", consecutiveMisses: 0 },
      worker: { state: "fresh", ageMs: 1_000 },
    });
  });

  it("marks continuity unavailable only after three misses with healthy coordinator and clock", () => {
    const atTwoMisses = hostLivenessStatus({
      nowMs: 10_000,
      runtimeObservation: observation,
      consecutiveSignedProbeMisses: 2,
      coordinatorHealthy: true,
      coordinatorClockHealthy: true,
      workerLastHeartbeatAtMs: 10_000,
    });
    const atThreeMisses = hostLivenessStatus({
      nowMs: 10_000,
      runtimeObservation: observation,
      consecutiveSignedProbeMisses: 3,
      coordinatorHealthy: true,
      coordinatorClockHealthy: true,
      workerLastHeartbeatAtMs: 10_000,
    });
    expect(atTwoMisses.continuity.state).toBe("healthy");
    expect(atThreeMisses.continuity.state).toBe("unavailable");
    expect(hostLivenessStatus({
      nowMs: 10_000,
      runtimeObservation: observation,
      consecutiveSignedProbeMisses: 3,
      coordinatorHealthy: false,
      coordinatorClockHealthy: true,
      workerLastHeartbeatAtMs: 10_000,
    }).continuity.state).toBe("unknown");
  });

  it("keeps the exact stale and unavailable boundaries and preserves recovery identity", () => {
    expect(hostLivenessStatus({ nowMs: 10_000, runtimeObservation: null,
      consecutiveSignedProbeMisses: null, coordinatorHealthy: null, coordinatorClockHealthy: null,
      workerLastHeartbeatAtMs: null })).toMatchObject({
      runtime: { state: "unavailable", observation: null },
      continuity: { state: "unknown" },
      worker: { state: "unknown" },
    });
    expect(hostLivenessStatus({ nowMs: 60_999, runtimeObservation: observation,
      consecutiveSignedProbeMisses: 0, coordinatorHealthy: true, coordinatorClockHealthy: true,
      workerLastHeartbeatAtMs: 41_000 }).runtime.state).toBe("fresh");
    expect(hostLivenessStatus({ nowMs: 500, runtimeObservation: observation,
      consecutiveSignedProbeMisses: 0, coordinatorHealthy: true, coordinatorClockHealthy: true,
      workerLastHeartbeatAtMs: 500 }).runtime.state).toBe("unavailable");
    expect(hostLivenessStatus({ nowMs: 61_000, runtimeObservation: observation,
      consecutiveSignedProbeMisses: 0, coordinatorHealthy: true, coordinatorClockHealthy: true,
      workerLastHeartbeatAtMs: 41_000 }).worker.state).toBe("stale");
    const recovered = hostLivenessStatus({ nowMs: 62_000, runtimeObservation: { ...observation, observedAtMs: 62_000 },
      consecutiveSignedProbeMisses: 0, coordinatorHealthy: true, coordinatorClockHealthy: true,
      workerLastHeartbeatAtMs: 62_000 });
    expect(recovered.runtime).toMatchObject({ state: "fresh", observation: { runtimeId: observation.runtimeId,
      writerGeneration: observation.writerGeneration, lastConfirmedAction: observation.lastConfirmedAction } });
  });
});

describe("optional standby effect contract", () => {
  const verify = (proof: SignedContinuityLease) => proof.signature === "fixture-signature";

  it("keeps single-host as the default and fails closed without independent coordinator proof", () => {
    expect(evaluateOptionalStandbyEffect({ ...request, mode: "single-host" }, verify)).toEqual({
      admitted: false, reason: "single-host-default",
    });
    expect(evaluateOptionalStandbyEffect({ ...request, coordinatorConfigured: false }, verify)).toEqual({
      admitted: false, reason: "coordinator-unconfigured",
    });
    expect(evaluateOptionalStandbyEffect({ ...request, lease: null }, verify)).toEqual({
      admitted: false, reason: "invalid-proof",
    });
    expect(evaluateOptionalStandbyEffect({ ...request, lease: { ...lease, signature: "bad" } }, verify)).toEqual({
      admitted: false, reason: "invalid-proof",
    });
  });

  it("requires the current monotonic epoch, live lease, and the original operation identity", () => {
    expect(evaluateOptionalStandbyEffect(request, verify)).toEqual({ admitted: true, epoch: 12,
      operationId: "effect-1", digest: "a".repeat(64), evidence: "fixture-contract" });
    expect(evaluateOptionalStandbyEffect({ ...request, highestObservedEpoch: 13 }, verify)).toEqual({
      admitted: false, reason: "stale-epoch",
    });
    expect(evaluateOptionalStandbyEffect({ ...request, nowMonotonicMs: 30_000 }, verify)).toEqual({
      admitted: false, reason: "lease-expired",
    });
    expect(evaluateOptionalStandbyEffect({ ...request, operationId: "" }, verify)).toEqual({
      admitted: false, reason: "invalid-identity",
    });
    expect(evaluateOptionalStandbyEffect({ ...request, hostId: "host-b" }, verify)).toEqual({
      admitted: false, reason: "stale-epoch",
    });
    expect(evaluateOptionalStandbyEffect({ ...request, lease: { ...lease, clockHealthy: false } }, verify)).toEqual({
      admitted: false, reason: "invalid-proof",
    });
    expect(evaluateOptionalStandbyEffect({ ...request, lease: { ...lease, renewByMonotonicMs: 31_000 } }, verify)).toEqual({
      admitted: false, reason: "lease-expired",
    });
  });
});
