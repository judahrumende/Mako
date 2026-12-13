import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fleetDirectory } from "../fleet-paths.js";
import { executionFreshMs } from "./jobs.js";

type DispatcherKind = "dashboard" | "supervisor";
type DispatcherObservation = { at: number; session: string; automatic: boolean; chat: boolean; throttle: string | null };
const dispatcherSession = randomUUID();
const lastPublished = new Map<string, DispatcherObservation>();

function observationFile(kind: DispatcherKind): string {
  return path.join(fleetDirectory(), `${kind}.observation.json`);
}

export function observeDispatcher(kind: DispatcherKind, automatic: boolean, chat = false, throttle?: string | null): void {
  const file = observationFile(kind);
  const now = Date.now();
  const previous = lastPublished.get(file);
  const observation = { at: now, session: dispatcherSession, automatic, chat,
    throttle: throttle === undefined ? previous?.throttle ?? null : throttle };
  if (previous && now - previous.at < 5_000 && previous.throttle === observation.throttle) return;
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
          throttle: "throttle" in data && typeof data.throttle === "string" ? data.throttle : null };
      }
    } catch { /* No current observation. */ }
    return { kind, lastObservedAt: observation?.at ?? null,
      fresh: observation !== null && now - observation.at < executionFreshMs,
      throttle: observation?.throttle ?? null, automatic: observation?.automatic ?? false, chat: observation?.chat ?? false };
  });
}
