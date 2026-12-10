import os from "node:os";
import path from "node:path";

export function fleetDirectory(): string {
  return path.resolve(process.env.ARCHIPELAGO_HOME || path.join(os.homedir(), ".archipelago"));
}

export function legacyDirectory(): string {
  return path.join(os.homedir(), ".automaton");
}

export function agentDirectory(id: string): string {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) throw new Error("Agent ID must use lowercase letters, digits, and hyphens.");
  return path.join(fleetDirectory(), "agents", id);
}
