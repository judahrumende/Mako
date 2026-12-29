/**
 * Pure host liveness and optional-standby admission contract.
 *
 * This module deliberately has no coordinator client, lease issuer, scheduler, or
 * effect dispatcher. Until an independent linearizable coordinator is configured,
 * callers must leave the application in single-host mode.
 */

export const HOST_LIVENESS_TIMING = {
  observationMs: 15_000,
  observationStaleMs: 60_000,
  continuityProbeMs: 60_000,
  unavailableAfterMisses: 3,
  leaseMs: 90_000,
  renewMs: 30_000,
  workerHeartbeatMs: 5_000,
  workerStaleMs: 20_000,
} as const;

export type LivenessState = "fresh" | "stale" | "unavailable";
export type RuntimeObservation = {
  source: "fixture";
  observedAtMs: number;
  runtimeId: string;
  writerGeneration: number | null;
  lastConfirmedAction: { jobId: string; confirmedAtMs: number } | null;
};

export type HostLivenessInput = {
  nowMs: number;
  runtimeObservation: RuntimeObservation | null;
  consecutiveSignedProbeMisses: number | null;
  coordinatorHealthy: boolean | null;
  coordinatorClockHealthy: boolean | null;
  workerLastHeartbeatAtMs: number | null;
};

export type HostLivenessStatus = {
  evidence: "fixture";
  checkedAtMs: number;
  runtime: { state: LivenessState; ageMs: number | null; observation: RuntimeObservation | null };
  continuity: { state: "healthy" | "unavailable" | "unknown"; consecutiveMisses: number | null };
  worker: { state: "fresh" | "stale" | "unknown"; ageMs: number | null };
};

function safeTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validObservation(value: RuntimeObservation): boolean {
  return value.source === "fixture" && safeTime(value.observedAtMs) &&
    typeof value.runtimeId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value.runtimeId) &&
    (value.writerGeneration === null || Number.isSafeInteger(value.writerGeneration) && value.writerGeneration > 0) &&
    (value.lastConfirmedAction === null ||
      typeof value.lastConfirmedAction.jobId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value.lastConfirmedAction.jobId) &&
      safeTime(value.lastConfirmedAction.confirmedAtMs) && value.lastConfirmedAction.confirmedAtMs <= value.observedAtMs);
}

/** Computes the three clocks independently. This is fixture evidence, never live proof. */
export function hostLivenessStatus(input: HostLivenessInput): HostLivenessStatus {
  if (!safeTime(input.nowMs)) throw new Error("Invalid host liveness clock.");

  const observation = input.runtimeObservation && validObservation(input.runtimeObservation)
    ? input.runtimeObservation : null;
  const observationAge = observation ? input.nowMs - observation.observedAtMs : null;
  const runtimeState: LivenessState = !observation || observationAge! < 0
    ? "unavailable"
    : observationAge! >= HOST_LIVENESS_TIMING.observationStaleMs ? "stale" : "fresh";

  const misses = input.consecutiveSignedProbeMisses;
  const continuityState = misses === null || !Number.isSafeInteger(misses) || misses < 0 ||
    input.coordinatorHealthy !== true || input.coordinatorClockHealthy !== true
    ? "unknown"
    : misses >= HOST_LIVENESS_TIMING.unavailableAfterMisses ? "unavailable" : "healthy";

  const workerAge = input.workerLastHeartbeatAtMs === null || !safeTime(input.workerLastHeartbeatAtMs)
    ? null : input.nowMs - input.workerLastHeartbeatAtMs;
  const workerState = workerAge === null || workerAge < 0 ? "unknown"
    : workerAge >= HOST_LIVENESS_TIMING.workerStaleMs ? "stale" : "fresh";

  return {
    evidence: "fixture",
    checkedAtMs: input.nowMs,
    runtime: { state: runtimeState, ageMs: observationAge !== null && observationAge >= 0 ? observationAge : null, observation },
    continuity: { state: continuityState, consecutiveMisses: misses },
    worker: { state: workerState, ageMs: workerAge !== null && workerAge >= 0 ? workerAge : null },
  };
}

export type SignedContinuityLease = {
  hostId: string;
  bootId: string;
  epoch: number;
  issuedAtMonotonicMs: number;
  renewByMonotonicMs: number;
  expiresAtMonotonicMs: number;
  linearizable: true;
  coordinatorHealthy: true;
  clockHealthy: true;
  signature: string;
};

export type OptionalEffectRequest = {
  mode: "single-host" | "warm-standby";
  coordinatorConfigured: boolean;
  hostId: string;
  bootId: string;
  nowMonotonicMs: number;
  highestObservedEpoch: number;
  lease: SignedContinuityLease | null;
  operationId: string;
  digest: string;
};

export type OptionalEffectDecision =
  | { admitted: true; epoch: number; operationId: string; digest: string; evidence: "fixture-contract" }
  | { admitted: false; reason: "single-host-default" | "coordinator-unconfigured" | "invalid-identity" | "stale-epoch" | "invalid-proof" | "lease-expired" };

/**
 * Pure fixture contract only. A real caller would need an independent
 * cryptographic verifier that attests every lease field; this function never
 * creates or refreshes a lease, and this module is not wired to effect paths.
 */
export function evaluateOptionalStandbyEffect(
  input: OptionalEffectRequest,
  verifyCoordinatorLease: (lease: SignedContinuityLease) => boolean,
): OptionalEffectDecision {
  if (input.mode !== "warm-standby") return { admitted: false, reason: "single-host-default" };
  if (!input.coordinatorConfigured) return { admitted: false, reason: "coordinator-unconfigured" };
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(input.hostId) ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(input.bootId) ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(input.operationId) ||
      !/^[a-f0-9]{64}$/.test(input.digest) || !safeTime(input.nowMonotonicMs) ||
      !Number.isSafeInteger(input.highestObservedEpoch) || input.highestObservedEpoch < 0) {
    return { admitted: false, reason: "invalid-identity" };
  }
  const lease = input.lease;
  if (!lease || lease.linearizable !== true || lease.coordinatorHealthy !== true || lease.clockHealthy !== true ||
      typeof lease.signature !== "string" || !lease.signature || !verifyCoordinatorLease(lease)) {
    return { admitted: false, reason: "invalid-proof" };
  }
  if (lease.hostId !== input.hostId || lease.bootId !== input.bootId || !Number.isSafeInteger(lease.epoch) ||
      lease.epoch <= 0 || lease.epoch < input.highestObservedEpoch) {
    return { admitted: false, reason: "stale-epoch" };
  }
  if (!safeTime(lease.issuedAtMonotonicMs) || !safeTime(lease.renewByMonotonicMs) ||
      !safeTime(lease.expiresAtMonotonicMs) ||
      lease.renewByMonotonicMs !== lease.issuedAtMonotonicMs + HOST_LIVENESS_TIMING.renewMs ||
      lease.expiresAtMonotonicMs !== lease.issuedAtMonotonicMs + HOST_LIVENESS_TIMING.leaseMs ||
      lease.renewByMonotonicMs <= input.nowMonotonicMs || lease.expiresAtMonotonicMs <= input.nowMonotonicMs) {
    return { admitted: false, reason: "lease-expired" };
  }
  return { admitted: true, epoch: lease.epoch, operationId: input.operationId, digest: input.digest, evidence: "fixture-contract" };
}
