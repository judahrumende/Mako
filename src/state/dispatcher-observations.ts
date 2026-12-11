import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fleetDirectory } from "../fleet-paths.js";
import { executionFreshMs } from "./jobs.js";

type DispatcherKind = "dashboard" | "supervisor";
type DispatcherObservation = { at: number; session: string; automatic: boolean; chat: boolean };
const dispatcherSession = randomUUID();
const lastPublished = new Map<string, number>();

function observationFile(kind: DispatcherKind): string {
  return path.join(fleetDirectory(), `${kind}.observation.json`);
}

export function observeDispatcher(kind: DispatcherKind, automatic: boolean, chat = false): void {
  const file = observationFile(kind);
  const now = Date.now();
  if (now - (lastPublished.get(file) ?? -Infinity) < 5_000) return;
  const temporary = `${file}.${dispatcherSession}.tmp`;
  try {
    fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temporary, JSON.stringify({ at: now, session: dispatcherSession, automatic, chat }), { mode: 0o600 });
    fs.renameSync(temporary, file);
    lastPublished.set(file, now);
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
        observation = { at: data.at, session: data.session, automatic: data.automatic, chat: data.chat };
      }
    } catch { /* No current observation. */ }
    return { kind, lastObservedAt: observation?.at ?? null,
      fresh: observation !== null && now - observation.at < executionFreshMs,
      automatic: observation?.automatic ?? false, chat: observation?.chat ?? false };
  });
}
