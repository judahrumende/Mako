import path from "node:path";

// Each operation has a validated request and response at the HTTPS boundary.
export type CoordinatorArgs = {
  check: {}; lease: {}; release: { id: string }; invite: { token: string }; pair: { token: string };
  quiesce: {}; bundle: { target: string; hash: string }; restoreCheck: { hash: string };
  restored: { hash: string; destination: string; services: string[]; metadata: Record<string, string> };
  transfer: {}; requirements: {}; checkpoint: { sales?: string; health?: Record<string, string> };
  arm: {}; cancel: {};
};
export type Operation = keyof CoordinatorArgs;
type Status = { owner: string; epoch: number; phase: "active" | "quiescing"; target: string | null; canDispatch: boolean };
export type CoordinatorResults = {
  check: Status; lease: string; release: true; invite: true; pair: true; quiesce: true;
  bundle: true; restoreCheck: true; restored: true; transfer: { owner: string; epoch: number };
  requirements: { services?: string; metadata: string; sales?: string; health: Record<string, string> };
  checkpoint: true; arm: true; cancel: true;
};
export const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const id = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
export const hashes = (value: unknown) => record(value) && Object.entries(value).every(([key, val]) => /^[a-zA-Z0-9._/-]{1,200}$/.test(key) && hash(val));
const services = (value: unknown) => Array.isArray(value) && value.length <= 50 && value.every(v => typeof v === "string" && /^[a-z0-9-]{1,64}$/.test(v));
export function validArgs(operation: unknown, args: unknown): operation is Operation {
  if (!record(args)) return false;
  switch (operation) {
    case "check": case "lease": case "quiesce": case "transfer": case "requirements": case "arm": case "cancel": return Object.keys(args).length === 0;
    case "release": return hash(args.id);
    case "invite": case "pair": return hash(args.token);
    case "bundle": return id(args.target) && hash(args.hash);
    case "restoreCheck": return hash(args.hash);
    case "restored": return hash(args.hash) && typeof args.destination === "string" && path.isAbsolute(args.destination) &&
      args.destination.length <= 4096 && services(args.services) && hashes(args.metadata);
    case "checkpoint": return (args.sales === undefined || hash(args.sales)) && (args.health === undefined || hashes(args.health));
    default: return false;
  }
}
export function validResult(operation: Operation, value: unknown): boolean {
  if (operation === "check") return record(value) && id(value.owner) && Number.isSafeInteger(value.epoch) &&
    (value.phase === "active" || value.phase === "quiescing") && (value.target === null || id(value.target)) && typeof value.canDispatch === "boolean";
  if (operation === "lease") return hash(value);
  if (operation === "transfer") return record(value) && id(value.owner) && Number.isSafeInteger(value.epoch);
  if (operation === "requirements") return record(value) && typeof value.metadata === "string" &&
    (value.services === undefined || typeof value.services === "string") && (value.sales === undefined || hash(value.sales)) && hashes(value.health);
  return value === true;
}


export type Request = { [K in Operation]: {
  operation: K; host: { id: string; secret: string }; directory: string; args: CoordinatorArgs[K];
} }[Operation];
export function validateRequest(value: unknown): asserts value is Request {
  if (!record(value) || !record(value.host) || !id(value.host.id) || !hash(value.host.secret) ||
      typeof value.directory !== "string" || !path.isAbsolute(value.directory) || value.directory.length > 4096 ||
      !validArgs(value.operation, value.args)) throw new Error("Invalid coordinator request.");
}
