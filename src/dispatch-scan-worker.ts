import { parentPort } from "node:worker_threads";
import { DispatchStateDatabaseCache, scanAgentChunk, type DispatchScanOptions, type DispatchScanWorkerRequest } from "./dispatch-scan.js";

const port = parentPort;
if (!port) throw new Error("Dispatch scan worker requires a parent port.");
const stateCache = new DispatchStateDatabaseCache();

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseRequest(value: unknown): DispatchScanWorkerRequest | undefined {
  const object = record(value);
  const options = record(object?.options);
  if (!object || !Array.isArray(object.agents) || typeof object.requestId !== "number" ||
      !Number.isSafeInteger(object.requestId) || !options || typeof options.now !== "number" ||
      !Number.isSafeInteger(options.now) || typeof options.openAiOnly !== "boolean" ||
      typeof options.openAiConnected !== "boolean") return undefined;
  const agents: DispatchScanWorkerRequest["agents"] = [];
  for (const value of object.agents) {
    const agent = record(value);
    if (!agent || typeof agent.id !== "string" || typeof agent.order !== "number" ||
        !Number.isSafeInteger(agent.order)) return undefined;
    agents.push({ id: agent.id, order: agent.order });
  }
  const parsedOptions: DispatchScanOptions = {
    now: options.now,
    openAiOnly: options.openAiOnly,
    openAiConnected: options.openAiConnected,
  };
  return { requestId: object.requestId, agents, options: parsedOptions };
}

port.on("message", (value: unknown) => {
  const request = parseRequest(value);
  if (!request) throw new Error("Dispatch scan worker received an invalid request.");
  try {
    port.postMessage({ requestId: request.requestId, result: scanAgentChunk(request.agents, request.options, stateCache) });
  } catch (error) {
    port.postMessage({
      requestId: request.requestId,
      error: { message: error instanceof Error ? error.message : "Unknown dispatch scan failure." },
    });
  }
});

port.on("close", () => stateCache.close());
