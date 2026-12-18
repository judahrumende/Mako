import fs from "node:fs";
import path from "node:path";
import { agentDirectory, fleetDirectory } from "../fleet-paths.js";

type Source = "profile" | "snapshot" | "openrouter";

function revision(directory: string, source: Source) {
  const stamp = (name: string) => {
    const stat = fs.lstatSync(path.join(directory, name), { bigint: true, throwIfNoEntry: false });
    if (source === "openrouter" && !stat) return "";
    if (name === "state.db-wal" && (!stat || (stat.isFile() && !stat.size))) return "";
    if (!stat || !(name === "credentials" ? stat.isDirectory() : stat.isFile())) throw new Error("Agent files unavailable.");
    return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  };
  if (!fs.lstatSync(directory).isDirectory()) throw new Error("Agent directory unavailable.");
  if (source === "openrouter") return `${stamp("credentials")}/${stamp("credentials/openrouter.key")}`;
  if (source === "profile") return stamp("agent.json");
  return `${stamp("agent.json")}/${stamp("state.db")}/${stamp("state.db-wal")}`;
}

export function agentSummaryIndex<T>(read: (id: string, now: number) => { value: T; expiresAt: number },
  source: Source = "snapshot") {
  let home = "";
  const entries = new Map<string, { revision: string; at: number; expiresAt: number; value: T }>();
  return (ids: string[], now: number) => {
    const root = fleetDirectory();
    if (root !== home) {
      entries.clear();
      home = root;
    }
    const current = new Set(ids);
    for (const id of entries.keys()) if (!current.has(id)) entries.delete(id);
    return (id: string): T => {
      const directory = agentDirectory(id);
      const before = revision(directory, source);
      const saved = entries.get(id);
      if (saved && saved.revision === before && now >= saved.at && now < saved.expiresAt) return saved.value;
      entries.delete(id);
      const result = read(id, now);
      // Never attach an old SQLite snapshot to a concurrent writer's new revision.
      if (before === revision(directory, source)) entries.set(id, { ...result, revision: before, at: now });
      return result.value;
    };
  };
}
