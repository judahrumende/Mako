import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function fleetDirectory(): string {
  return path.resolve(process.env.ARCHIPELAGO_HOME || path.join(os.homedir(), ".archipelago"));
}

export function legacyDirectory(): string {
  return path.join(os.homedir(), ".automaton");
}

export function isAgentId(id: string): boolean {
  return /^[a-z][a-z0-9-]{0,31}$/.test(id);
}

export function agentDirectory(id: string): string {
  if (!isAgentId(id)) throw new Error("Agent ID must use lowercase letters, digits, and hyphens.");
  return path.join(fleetDirectory(), "agents", id);
}

export function stateFile(directory: string): string {
  const file = path.join(directory, "state.db");
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error("Agent database must be a dedicated regular file.");
  return file;
}

export function agentIds({ order = "lexical", missing = "empty" }: {
  order?: "lexical" | "locale" | "filesystem";
  missing?: "empty" | "error";
} = {}): string[] {
  const root = path.join(fleetDirectory(), "agents");
  let ids: string[];
  try {
    ids = fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && isAgentId(entry.name))
      .map(entry => entry.name);
  } catch (error) {
    if (missing === "empty" && error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  if (order === "filesystem") return ids;
  return order === "locale" ? ids.sort((a, b) => a.localeCompare(b)) : ids.sort();
}
