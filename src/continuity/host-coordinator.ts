import {
  createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify,
  type KeyObject,
} from "node:crypto";

export const HOST_COORDINATOR_TIMING = {
  probeMs: 60_000,
  missedProbeLimit: 3,
  leaseMs: 90_000,
  renewMs: 30_000,
} as const;

export type HostIdentity = { hostId: string; bootId: string };
export type HostCoordinatorProof<T> = { payload: T; signature: string };
export type HostCoordinatorHealth = {
  linearizable: true;
  coordinatorHealthy: true;
  clockHealthy: true;
  serverNowMs: number;
};
export type HostProbe = HostIdentity & {
  sequence: number;
  epoch: number | null;
  observedAtMs: number;
  queueWatermark: number | null;
  databaseHealthy: boolean | null;
  processAlive: true;
  signature: string;
};
export type HostProbeAck = HostIdentity & HostCoordinatorHealth & {
  kind: "probe-ack";
  sequence: number;
  accepted: boolean;
};
export type HostLeaseProof = HostIdentity & HostCoordinatorHealth & {
  kind: "lease";
  requestId: string;
  epoch: number;
  expiresAtMs: number;
  previousHost: { leaseExpired: boolean; consecutiveMisses: number } | null;
};
export type HostEffectRequest = {
  identity: HostIdentity;
  epoch: number;
  operationId: string;
  digest: string;
};
export type HostEffectDecision = HostIdentity & HostCoordinatorHealth & {
  kind: "effect-decision";
  epoch: number;
  operationId: string;
  digest: string;
  status: "admitted" | "uncertain" | "denied";
};
export type HostEffectPermit = HostIdentity & {
  epoch: number;
  operationId: string;
  digest: string;
};

export type HostCoordinator = {
  submitProbe(probe: HostProbe): Promise<HostCoordinatorProof<HostProbeAck>>;
  acquireLease(request: { identity: HostIdentity; lastEpoch: number | null; requestId: string }): Promise<HostCoordinatorProof<HostLeaseProof>>;
  renewLease(request: { identity: HostIdentity; epoch: number; requestId: string }): Promise<HostCoordinatorProof<HostLeaseProof>>;
  admitEffect(request: HostEffectRequest): Promise<HostCoordinatorProof<HostEffectDecision>>;
};

export type HostClock = { wallMs(): number; monotonicMs(): number };
const systemClock: HostClock = { wallMs: () => Date.now(), monotonicMs: () => performance.now() };
type HostLeaseSessionOptions = {
  identity: HostIdentity;
  coordinator: HostCoordinator;
  hostSigningKey: KeyObject | string | Buffer;
  coordinatorVerificationKey: KeyObject | string | Buffer;
  clock?: HostClock;
};
type LeaseRequestStartedAt = { monotonicMs: number; wallMs: number };
type ActiveLease = { epoch: number; expiresAtMonotonicMs: number; expiresAtWallMs: number };

export class HostCoordinationError extends Error {
  constructor(readonly kind: "unavailable" | "lease-expired" | "stale-epoch" | "uncertain", message: string) {
    super(message);
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function privateKey(key: KeyObject | string | Buffer): KeyObject {
  return key instanceof Object && "type" in key ? key as KeyObject : createPrivateKey(key);
}
function publicKey(key: KeyObject | string | Buffer): KeyObject {
  return key instanceof Object && "type" in key ? key as KeyObject : createPublicKey(key);
}

export function signCoordinatorProof<T>(payload: T, key: KeyObject | string | Buffer): HostCoordinatorProof<T> {
  return { payload, signature: sign(null, Buffer.from(canonical(payload)), privateKey(key)).toString("base64") };
}

export function hostEffectDigest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export function signHostProbe(input: Omit<HostProbe, "signature">, key: KeyObject | string | Buffer): HostProbe {
  return { ...input, signature: sign(null, Buffer.from(canonical(input)), privateKey(key)).toString("base64") };
}

export function verifyHostProbe(probe: HostProbe, key: KeyObject | string | Buffer): boolean {
  const { signature, ...payload } = probe;
  try { return verify(null, Buffer.from(canonical(payload)), publicKey(key), Buffer.from(signature, "base64")); }
  catch { return false; }
}

function verifyCoordinatorProof<T>(proof: HostCoordinatorProof<T>, key: KeyObject): T {
  let valid = false;
  try { valid = verify(null, Buffer.from(canonical(proof.payload)), key, Buffer.from(proof.signature, "base64")); }
  catch { /* Invalid proof is handled as a closed coordinator boundary. */ }
  if (!valid) throw new HostCoordinationError("unavailable", "The host coordinator proof is invalid.");
  return proof.payload;
}

function healthyProof(value: HostCoordinatorHealth): void {
  if (value.linearizable !== true || value.coordinatorHealthy !== true || value.clockHealthy !== true ||
      !Number.isSafeInteger(value.serverNowMs) || value.serverNowMs < 0) {
    throw new HostCoordinationError("unavailable", "The coordinator cannot prove a healthy linearizable clock and lease state.");
  }
}

function validIdentity(identity: HostIdentity): void {
  for (const value of [identity.hostId, identity.bootId]) {
    if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value)) {
      throw new Error("Invalid host identity.");
    }
  }
}

export class HostLeaseSession {
  private readonly signingKey: KeyObject;
  private readonly verificationKey: KeyObject;
  private readonly clock: HostClock;
  private sequence = 0;
  private lease?: ActiveLease;
  private highestEpoch: number | null = null;
  private coordinatorReachable = false;
  private renewTimer?: ReturnType<typeof setInterval>;
  private probeTimer?: ReturnType<typeof setInterval>;

  constructor(private readonly options: HostLeaseSessionOptions) {
    validIdentity(options.identity);
    this.signingKey = privateKey(options.hostSigningKey);
    this.verificationKey = publicKey(options.coordinatorVerificationKey);
    this.clock = options.clock ?? systemClock;
  }

  get identity(): HostIdentity { return this.options.identity; }
  get epoch(): number | null { return this.lease?.epoch ?? null; }

  async acquire(): Promise<number> {
    this.coordinatorReachable = false;
    try {
      await this.probe();
      const requestStartedAt = { monotonicMs: this.clock.monotonicMs(), wallMs: this.clock.wallMs() };
      const requestId = randomUUID();
      const payload = verifyCoordinatorProof(
        await this.options.coordinator.acquireLease({ identity: this.identity, lastEpoch: this.highestEpoch, requestId }),
        this.verificationKey,
      );
      healthyProof(payload);
      this.acceptLease(payload, false, requestId, requestStartedAt);
      return payload.epoch;
    } catch (error) {
      this.coordinatorReachable = false;
      if (error instanceof HostCoordinationError) throw error;
      throw new HostCoordinationError("unavailable", "The host coordinator did not issue a valid lease.");
    }
  }

  async renew(): Promise<number> {
    const lease = this.requireLease(false);
    const requestStartedAt = { monotonicMs: this.clock.monotonicMs(), wallMs: this.clock.wallMs() };
    const requestId = randomUUID();
    try {
      const payload = verifyCoordinatorProof(
        await this.options.coordinator.renewLease({ identity: this.identity, epoch: lease.epoch, requestId }),
        this.verificationKey,
      );
      healthyProof(payload);
      if (payload.hostId !== this.identity.hostId || payload.bootId !== this.identity.bootId || payload.epoch !== lease.epoch) {
        throw new HostCoordinationError("stale-epoch", "The coordinator returned a different host epoch during renewal.");
      }
      this.acceptLease(payload, true, requestId, requestStartedAt);
      return payload.epoch;
    } catch (error) {
      this.coordinatorReachable = false;
      if (error instanceof HostCoordinationError) throw error;
      throw new HostCoordinationError("unavailable", "The host lease could not be renewed.");
    }
  }

  async probe(): Promise<void> {
    const probe = signHostProbe({
      hostId: this.identity.hostId,
      bootId: this.identity.bootId,
      sequence: ++this.sequence,
      epoch: this.lease?.epoch ?? null,
      observedAtMs: this.clock.wallMs(),
      queueWatermark: null,
      databaseHealthy: null,
      processAlive: true,
    }, this.signingKey);
    try {
      const ack = verifyCoordinatorProof(await this.options.coordinator.submitProbe(probe), this.verificationKey);
      healthyProof(ack);
      if (ack.kind !== "probe-ack" || ack.hostId !== this.identity.hostId || ack.bootId !== this.identity.bootId ||
          ack.sequence !== probe.sequence || !ack.accepted) {
        throw new HostCoordinationError("unavailable", "The coordinator did not acknowledge this signed host probe.");
      }
    } catch (error) {
      this.coordinatorReachable = false;
      if (error instanceof HostCoordinationError) throw error;
      throw new HostCoordinationError("unavailable", "The signed host probe could not be confirmed.");
    }
  }

  assertCurrent(): number {
    return this.requireLease(true).epoch;
  }

  async admitEffect(operationId: string, digest: string): Promise<HostEffectPermit> {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(operationId) || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error("Invalid host effect identity.");
    }
    const lease = this.requireLease(true);
    try {
      const decision = verifyCoordinatorProof(await this.options.coordinator.admitEffect({
        identity: this.identity, epoch: lease.epoch, operationId, digest,
      }), this.verificationKey);
      healthyProof(decision);
      if (decision.hostId !== this.identity.hostId || decision.bootId !== this.identity.bootId ||
          decision.epoch !== lease.epoch || decision.operationId !== operationId || decision.digest !== digest) {
        throw new HostCoordinationError("stale-epoch", "The coordinator rejected a delayed or mismatched effect write.");
      }
      if (decision.status !== "admitted") {
        const kind = decision.status === "uncertain" ? "uncertain" : "stale-epoch";
        throw new HostCoordinationError(kind, decision.status === "uncertain"
          ? "This effect identity already has an admitted or uncertain outcome. Reconcile that original identity."
          : "The coordinator rejected this host epoch before effect dispatch.");
      }
      this.coordinatorReachable = true;
      if (this.requireLease(true).epoch !== lease.epoch) {
        throw new HostCoordinationError("stale-epoch", "The host epoch expired while the effect was being admitted.");
      }
      return { ...this.identity, epoch: lease.epoch, operationId, digest };
    } catch (error) {
      this.coordinatorReachable = false;
      if (error instanceof HostCoordinationError) throw error;
      throw new HostCoordinationError("unavailable", "The coordinator did not confirm effect admission; keep the original operation ID for reconciliation.");
    }
  }

  start(): void {
    if (!this.lease) throw new HostCoordinationError("lease-expired", "Acquire a host lease before starting renewals.");
    if (this.renewTimer || this.probeTimer) return;
    this.renewTimer = setInterval(() => { void this.maintainLease(); }, HOST_COORDINATOR_TIMING.renewMs);
    this.probeTimer = setInterval(() => { void this.probe().catch(() => {}); }, HOST_COORDINATOR_TIMING.probeMs);
    this.renewTimer.unref?.();
    this.probeTimer.unref?.();
  }

  stop(): void {
    if (this.renewTimer) clearInterval(this.renewTimer);
    if (this.probeTimer) clearInterval(this.probeTimer);
    this.renewTimer = undefined;
    this.probeTimer = undefined;
  }

  private requireLease(requireCoordinator: boolean): ActiveLease {
    if (!this.lease) throw new HostCoordinationError("lease-expired", "No coordinator lease is active.");
    if (this.clock.monotonicMs() >= this.lease.expiresAtMonotonicMs || this.clock.wallMs() >= this.lease.expiresAtWallMs) {
      throw new HostCoordinationError("lease-expired", "The coordinator lease expired; this host cannot admit effects.");
    }
    if (requireCoordinator && !this.coordinatorReachable) {
      throw new HostCoordinationError("unavailable", "The coordinator cannot currently prove this host epoch.");
    }
    return this.lease;
  }

  private async maintainLease(): Promise<void> {
    try {
      await this.renew();
    } catch (error) {
      if (!(error instanceof HostCoordinationError) || error.kind !== "lease-expired") return;
      try { await this.acquire(); }
      catch { /* Keep the expired host fenced until the coordinator can issue a lease. */ }
    }
  }

  private acceptLease(payload: HostLeaseProof, renewal: boolean, requestId: string, requestStartedAt: LeaseRequestStartedAt): void {
    if (payload.kind !== "lease" || payload.hostId !== this.identity.hostId || payload.bootId !== this.identity.bootId ||
        payload.requestId !== requestId ||
        !Number.isSafeInteger(payload.epoch) || payload.epoch < 1 ||
        !Number.isSafeInteger(payload.expiresAtMs) || payload.expiresAtMs <= payload.serverNowMs ||
        payload.expiresAtMs - payload.serverNowMs > HOST_COORDINATOR_TIMING.leaseMs) {
      throw new HostCoordinationError("unavailable", "The coordinator lease proof is malformed or expired.");
    }
    if (renewal && payload.epoch !== this.lease?.epoch) {
      throw new HostCoordinationError("stale-epoch", "Renewal cannot change the active host epoch.");
    }
    if (!renewal && this.highestEpoch !== null && payload.epoch < this.highestEpoch) {
      throw new HostCoordinationError("stale-epoch", "A returning host cannot install a stale coordinator epoch.");
    }
    if (!renewal && payload.previousHost &&
        (!payload.previousHost.leaseExpired || payload.previousHost.consecutiveMisses < HOST_COORDINATOR_TIMING.missedProbeLimit)) {
      throw new HostCoordinationError("unavailable", "The previous host has not missed three probes after its lease expired.");
    }
    this.highestEpoch = Math.max(this.highestEpoch ?? 0, payload.epoch);
    const durationFromServerNowMs = payload.expiresAtMs - payload.serverNowMs;
    this.lease = {
      epoch: payload.epoch,
      expiresAtMonotonicMs: requestStartedAt.monotonicMs + durationFromServerNowMs,
      expiresAtWallMs: requestStartedAt.wallMs + durationFromServerNowMs,
    };
    this.coordinatorReachable = true;
  }
}

type CoordinatorOperation = "probe" | "acquire-lease" | "renew-lease" | "admit-effect";
type CoordinatorRequest = {
  version: 1;
  operation: CoordinatorOperation;
  requestId: string;
  identity: HostIdentity;
  body: unknown;
};

export class HttpHostCoordinator implements HostCoordinator {
  private readonly endpoint: URL;
  private readonly signingKey: KeyObject;

  constructor(
    endpoint: string | URL,
    private readonly identity: HostIdentity,
    hostSigningKey: KeyObject | string | Buffer,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.endpoint = new URL(endpoint);
    if (this.endpoint.protocol !== "https:" || this.endpoint.username || this.endpoint.password ||
        this.endpoint.search || this.endpoint.hash) {
      throw new Error("The host coordinator endpoint must be a credential-free HTTPS URL.");
    }
    this.signingKey = privateKey(hostSigningKey);
    validIdentity(identity);
  }

  submitProbe(probe: HostProbe) {
    return this.request<HostProbeAck>("probe", { probe });
  }

  acquireLease(request: { identity: HostIdentity; lastEpoch: number | null; requestId: string }) {
    return this.request<HostLeaseProof>("acquire-lease", request, request.requestId);
  }

  renewLease(request: { identity: HostIdentity; epoch: number; requestId: string }) {
    return this.request<HostLeaseProof>("renew-lease", request, request.requestId);
  }

  admitEffect(request: HostEffectRequest) {
    return this.request<HostEffectDecision>("admit-effect", request);
  }

  private async request<T>(operation: CoordinatorOperation, body: unknown, requestId: string = randomUUID()): Promise<HostCoordinatorProof<T>> {
    const unsigned: CoordinatorRequest = {
      version: 1, operation, requestId, identity: this.identity, body,
    };
    const request = { ...unsigned, signature: sign(null, Buffer.from(canonical(unsigned)), this.signingKey).toString("base64") };
    let response: Response;
    try {
      response = await this.fetcher(this.endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5_000),
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(request),
      });
    } catch {
      throw new HostCoordinationError("unavailable", "The host coordinator could not be reached.");
    }
    if (!response.ok) {
      throw new HostCoordinationError("unavailable", "The host coordinator did not confirm the request.");
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > 64 * 1024) {
      throw new HostCoordinationError("unavailable", "The host coordinator response exceeded the protocol limit.");
    }
    let bodyText: string;
    try { bodyText = await response.text(); }
    catch { throw new HostCoordinationError("unavailable", "The host coordinator response was unreadable."); }
    if (Buffer.byteLength(bodyText) > 64 * 1024) {
      throw new HostCoordinationError("unavailable", "The host coordinator response exceeded the protocol limit.");
    }
    let parsed: unknown;
    try { parsed = JSON.parse(bodyText); }
    catch { throw new HostCoordinationError("unavailable", "The host coordinator returned an invalid response."); }
    if (!parsed || typeof parsed !== "object" || !("payload" in parsed) || !("signature" in parsed) ||
        typeof parsed.signature !== "string") {
      throw new HostCoordinationError("unavailable", "The host coordinator returned an invalid proof.");
    }
    return parsed as HostCoordinatorProof<T>;
  }
}

let runtimeSession: Promise<HostLeaseSession | undefined> | undefined;

export function runtimeHostSession(): Promise<HostLeaseSession | undefined> {
  if (!runtimeSession) {
    const pending = createRuntimeHostSession(process.env).catch(error => {
      if (runtimeSession === pending) runtimeSession = undefined;
      throw error;
    });
    runtimeSession = pending;
  }
  return runtimeSession;
}

async function createRuntimeHostSession(env: NodeJS.ProcessEnv): Promise<HostLeaseSession | undefined> {
  const names = [
    "ARCHIPELAGO_HOST_COORDINATOR_URL",
    "ARCHIPELAGO_HOST_ID",
    "ARCHIPELAGO_HOST_SIGNING_KEY",
    "ARCHIPELAGO_HOST_COORDINATOR_VERIFY_KEY",
  ] as const;
  const values = names.map(name => env[name]);
  if (values.every(value => !value)) return undefined;
  if (values.some(value => !value)) {
    throw new HostCoordinationError("unavailable", "Host coordination is only enabled with a complete signed coordinator configuration.");
  }
  const [endpoint, hostId, signingKey, verificationKey] = values as [string, string, string, string];
  const identity = { hostId, bootId: env.ARCHIPELAGO_HOST_BOOT_ID || randomUUID() };
  const coordinator = new HttpHostCoordinator(endpoint, identity, signingKey);
  const session = new HostLeaseSession({
    identity, coordinator, hostSigningKey: signingKey, coordinatorVerificationKey: verificationKey,
  });
  await session.acquire();
  session.start();
  return session;
}

export async function admitRuntimeHostEffect(operationId: string, digest: string): Promise<HostEffectPermit | undefined> {
  const session = await runtimeHostSession();
  return session?.admitEffect(operationId, digest);
}

export async function runRuntimeHostEffect<T>(operationId: string, digest: string, run: () => Promise<T>): Promise<T> {
  const permit = await admitRuntimeHostEffect(operationId, digest);
  if (permit) await assertRuntimeHostPermitCurrent(permit);
  const result = await run();
  if (permit) await assertRuntimeHostPermitCurrent(permit);
  return result;
}

export async function assertRuntimeHostPermitCurrent(permit: HostEffectPermit): Promise<void> {
  if (!permit || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(permit.hostId) ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(permit.bootId) ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(permit.operationId) ||
      !/^[a-f0-9]{64}$/.test(permit.digest) || !Number.isSafeInteger(permit.epoch) || permit.epoch < 1) {
    throw new HostCoordinationError("stale-epoch", "The host effect permit is malformed.");
  }
  const session = await runtimeHostSession();
  if (!session || session.identity.hostId !== permit.hostId || session.identity.bootId !== permit.bootId ||
      session.assertCurrent() !== permit.epoch) {
    throw new HostCoordinationError("stale-epoch", "The host effect permit no longer matches the active coordinator epoch.");
  }
}
