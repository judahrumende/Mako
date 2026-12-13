import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fleetDirectory } from "../fleet-paths.js";
import { executionFreshMs } from "./jobs.js";
import type { HostPressure } from "../dispatch-lock.js";

type DispatcherKind = "dashboard" | "supervisor";
type MissedDispatch = HostPressure & { overdue: number; oldestMs: number };
type PressureRun = MissedDispatch & { at: number; since: number; checks: number };
type DispatcherObservation = {
  at: number;
  session: string;
  automatic: boolean;
  chat: boolean;
  throttle: string | null;
  hostLimit: HostPressure["resource"] | null;
  pressure: PressureRun | null;
};
export const dispatchDelayMs = 60_000;
const sustainedMs = 5 * 60_000;
const publishMs = 5_000;
const dispatcherSession = randomUUID();
const lastPublished = new Map<string, DispatcherObservation>();

function observationFile(kind: DispatcherKind): string {
  return path.join(fleetDirectory(), `${kind}.observation.json`);
}

function sustained(run: unknown, now: number): PressureRun | null {
  if (!run || typeof run !== "object") return null;
  const { resource, value, threshold, overdue, oldestMs, at, since, checks }: Partial<PressureRun> = run;
  if ((resource !== "cpu" && resource !== "memory" && resource !== "storage") ||
      typeof value !== "number" || !Number.isFinite(value) || value < 0 ||
      typeof threshold !== "number" || !Number.isFinite(threshold) || threshold <= 0 ||
      (resource === "cpu" ? value < threshold : value >= threshold) ||
      typeof overdue !== "number" || !Number.isSafeInteger(overdue) || overdue < 2 ||
      typeof oldestMs !== "number" || !Number.isSafeInteger(oldestMs) || oldestMs < dispatchDelayMs ||
      typeof at !== "number" || !Number.isSafeInteger(at) || at > now || now - at >= executionFreshMs ||
      typeof since !== "number" || !Number.isSafeInteger(since) || since <= 0 || at - since < sustainedMs ||
      typeof checks !== "number" || !Number.isSafeInteger(checks) || checks < 2 ||
      at - since >= (checks - 1) * executionFreshMs || at - since < (checks - 1) * publishMs) return null;
  return { resource, value, threshold, overdue, oldestMs, at, since, checks };
}

type DispatchCheck = { throttle: string | null; hostLimit?: HostPressure["resource"]; missed?: MissedDispatch };

export function observeDispatcher(kind: DispatcherKind, automatic: boolean, chat = false, check?: DispatchCheck): void {
  const file = observationFile(kind);
  const now = Date.now();
  const previous = lastPublished.get(file);
  const prior = previous?.pressure ?? null;
  let pressure = prior;
  if (check) {
    const { missed } = check;
    pressure = null;
    if (automatic && missed) {
      const continuing = prior && prior.resource === missed.resource && prior.threshold === missed.threshold &&
        now >= prior.at && now - prior.at < executionFreshMs;
      if (continuing && now - prior.at < publishMs) return;
      pressure = { ...missed, at: now, since: continuing ? prior.since : now, checks: continuing ? prior.checks + 1 : 1 };
    }
  }
  const observation = { at: now, session: dispatcherSession, automatic, chat, pressure,
    hostLimit: check ? check.hostLimit ?? null : previous?.hostLimit ?? null,
    throttle: check ? check.throttle : previous?.throttle ?? null };
  if (previous && now - previous.at < publishMs && previous.throttle === observation.throttle &&
      previous.hostLimit === observation.hostLimit && pressure === prior) return;
  const temporary = `${file}.${dispatcherSession}.tmp`;
  try {
    fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temporary, JSON.stringify(observation), { mode: 0o600 });
    fs.renameSync(temporary, file);
    lastPublished.set(file, observation);
  } catch { /* Observing a dispatcher must never change dispatch behavior. */ }
}

export function dispatcherObservations(now = Date.now()) {
  return (["dashboard", "supervisor"] as const).map(kind => {
    let observation: DispatcherObservation | null = null;
    try {
      const data: unknown = JSON.parse(fs.readFileSync(observationFile(kind), "utf8"));
      if (data && typeof data === "object" && "at" in data && typeof data.at === "number" &&
          Number.isSafeInteger(data.at) && data.at <= now && "session" in data && typeof data.session === "string" &&
          "automatic" in data && typeof data.automatic === "boolean" && "chat" in data && typeof data.chat === "boolean") {
        observation = { at: data.at, session: data.session, automatic: data.automatic, chat: data.chat,
          hostLimit: "hostLimit" in data && (data.hostLimit === "cpu" || data.hostLimit === "memory" ||
            data.hostLimit === "storage") ? data.hostLimit : null,
          pressure: data.automatic && "pressure" in data ? sustained(data.pressure, now) : null,
          throttle: "throttle" in data && typeof data.throttle === "string" ? data.throttle : null };
      }
    } catch { /* No current observation. */ }
    return { kind, lastObservedAt: observation?.at ?? null,
      hardware: observation?.pressure ?? null,
      hostLimit: observation?.hostLimit ?? null,
      fresh: observation !== null && now - observation.at < executionFreshMs,
      throttle: observation?.throttle ?? null, automatic: observation?.automatic ?? false, chat: observation?.chat ?? false };
  });
}
