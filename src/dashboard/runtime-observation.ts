import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { agentIds } from "../fleet-paths.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { JobStore } from "../state/jobs.js";
import { localReadOrMutation, sendJson } from "./dashboard-http.js";
import type { RouteContext, RouteHandler } from "./dashboard-http.js";

export const runtimeHeartbeatMs = 15_000;
export const runtimeStaleAfterMs = 60_000;

export type RuntimeAction = { agentId: string; jobId: string; confirmedAt: number };
export type RuntimeActionRead =
  | { state: "confirmed"; action: RuntimeAction }
  | { state: "none"; action: null }
  | { state: "unavailable"; action: null };

export type RuntimeObservation = {
  version: 1;
  source: "process" | "fixture";
  runtimeId: string;
  hostIdentity: string;
  writerGeneration: number | null;
  observedAt: number;
  lastActionState: RuntimeActionRead["state"];
  lastConfirmedAction: RuntimeAction | null;
};

export type RuntimeStatus = {
  state: "fresh" | "stale" | "unavailable";
  currentActivity: "reported" | "unknown";
  checkedAt: number;
  ageMs?: number;
  staleAfterMs: number;
  observation: RuntimeObservation | null;
  reason?: string;
};

type RuntimeObservationServer = Pick<Server, "once" | "listening">;
type RuntimeObservationOptions = {
  file?: string;
  now?: () => number;
  hostIdentity?: string;
  runtimeId?: string;
  writerGeneration?: number | null;
  readLatestAction?: () => RuntimeActionRead;
};

function observationFile(): string {
  return path.join(path.resolve(process.env.ARCHIPELAGO_HOME || path.join(os.homedir(), ".archipelago")),
    "runtime-observation.json");
}

function validAction(value: unknown, observedAt: number): value is RuntimeAction {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const action = value as Partial<RuntimeAction>;
  return typeof action.agentId === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(action.agentId) &&
    typeof action.jobId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(action.jobId) &&
    Number.isSafeInteger(action.confirmedAt) && action.confirmedAt! >= 0 && action.confirmedAt! <= observedAt;
}

function validObservation(value: unknown): value is RuntimeObservation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const observation = value as Partial<RuntimeObservation>;
  if (observation.version !== 1 || !["process", "fixture"].includes(String(observation.source)) ||
      typeof observation.runtimeId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(observation.runtimeId) ||
      typeof observation.hostIdentity !== "string" || !observation.hostIdentity.trim() || observation.hostIdentity.length > 128 ||
      !(observation.writerGeneration === null || Number.isSafeInteger(observation.writerGeneration) && observation.writerGeneration! > 0) ||
      !Number.isSafeInteger(observation.observedAt) || observation.observedAt! < 0 ||
      !["confirmed", "none", "unavailable"].includes(String(observation.lastActionState))) return false;
  if (observation.lastConfirmedAction !== null && !validAction(observation.lastConfirmedAction, observation.observedAt!)) return false;
  if (observation.lastActionState === "confirmed") return observation.lastConfirmedAction !== null;
  if (observation.lastActionState === "none") return observation.lastConfirmedAction === null;
  return true;
}

function readSavedObservation(file = observationFile()): RuntimeObservation | null {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return validObservation(value) ? value : null;
  } catch {
    return null;
  }
}

export function recordRuntimeObservation(observation: RuntimeObservation, file = observationFile()): void {
  if (!validObservation(observation)) throw new Error("Invalid runtime observation.");
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = `${file}.${observation.runtimeId}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(observation) + "\n", { mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

export function runtimeStatus(now = Date.now(), file = observationFile()): RuntimeStatus {
  const observation = readSavedObservation(file);
  if (!observation) return {
    state: "unavailable", currentActivity: "unknown", checkedAt: now, staleAfterMs: runtimeStaleAfterMs,
    observation: null, reason: "No valid runtime observation is recorded.",
  };
  const ageMs = now - observation.observedAt;
  if (!Number.isSafeInteger(now) || ageMs < 0) return {
    state: "unavailable", currentActivity: "unknown", checkedAt: now, staleAfterMs: runtimeStaleAfterMs,
    observation, reason: "The runtime observation is ahead of this server clock.",
  };
  const stale = ageMs >= runtimeStaleAfterMs;
  return { state: stale ? "stale" : "fresh", currentActivity: stale ? "unknown" : "reported",
    checkedAt: now, ageMs, staleAfterMs: runtimeStaleAfterMs, observation };
}

function latestConfirmedAction(): RuntimeActionRead {
  let unavailable = false;
  let latest: RuntimeAction | null = null;
  for (const agentId of agentIds({ order: "filesystem" })) {
    try {
      const actions = readAgentSnapshot(agentId, db => new JobStore(db, false).recent()
        .filter(job => job.state === "succeeded" && Boolean(job.output?.trim()) && Number.isSafeInteger(job.finishedAt))
        .map(job => ({ agentId, jobId: job.id, confirmedAt: job.finishedAt! })));
      for (const action of actions) if (!latest || action.confirmedAt > latest.confirmedAt) latest = action;
    } catch {
      unavailable = true;
    }
  }
  if (unavailable) return { state: "unavailable", action: null };
  return latest ? { state: "confirmed", action: latest } : { state: "none", action: null };
}

function configuredWriterGeneration(): number | null {
  const raw = process.env.ARCHIPELAGO_WRITER_GENERATION;
  if (!raw || !/^[1-9][0-9]{0,14}$/.test(raw)) return null;
  const generation = Number(raw);
  return Number.isSafeInteger(generation) ? generation : null;
}

export function startRuntimeObservation(server: RuntimeObservationServer, options: RuntimeObservationOptions = {}): () => void {
  const now = options.now ?? Date.now;
  const file = options.file ?? observationFile();
  const runtimeId = options.runtimeId ?? randomUUID();
  const hostIdentity = options.hostIdentity?.trim() || process.env.ARCHIPELAGO_HOST_ID?.trim() || os.hostname();
  const writerGeneration = options.writerGeneration === undefined ? configuredWriterGeneration() : options.writerGeneration;
  const readLatestAction = options.readLatestAction ?? latestConfirmedAction;
  let stopped = false;
  const publish = () => {
    if (stopped || !server.listening) return;
    const observedAt = now();
    const previous = readSavedObservation(file);
    let latest: RuntimeActionRead;
    try { latest = readLatestAction(); }
    catch { latest = { state: "unavailable", action: null }; }
    const latestActionUnavailable = latest.state === "unavailable" ||
      latest.state === "confirmed" && !validAction(latest.action, observedAt);
    const lastConfirmedAction = latestActionUnavailable ? previous?.lastConfirmedAction ?? null : latest.action;
    const observation: RuntimeObservation = {
      version: 1, source: "process", runtimeId, hostIdentity, writerGeneration, observedAt,
      lastActionState: latestActionUnavailable ? "unavailable" : latest.state,
      lastConfirmedAction,
    };
    try { recordRuntimeObservation(observation, file); } catch { /* A status write cannot affect dispatch or provider work. */ }
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
  server.once("listening", publish);
  const timer = setInterval(publish, runtimeHeartbeatMs);
  timer.unref();
  server.once("close", stop);
  if (server.listening) queueMicrotask(publish);
  return stop;
}

export const runtimeObservationRoute: RouteHandler = async ({ request, response, pathname }: RouteContext) => {
  if (pathname !== "/api/runtime/status") return false;
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }
  if (!localReadOrMutation(request) || process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN) {
    sendJson(response, 403, { error: "Open runtime status from the owner workspace on this computer." });
    return;
  }
  sendJson(response, 200, runtimeStatus());
};
