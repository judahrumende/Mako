import { watch, existsSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FSWatcher } from "node:fs";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";

export const dispatchWakeFilename = ".dispatch-wake";
const pendingWakeKey = "dispatch-wake-pending";

// Inside an open transaction the wake is recorded as a row holding a fresh token, so a
// rollback removes it. The marker is written only if that token was committed, so a row
// left behind by an earlier process can never announce a later rolled-back admission.
// Synchronous better-sqlite3 transactions finish before the microtask runs.
export function signalDispatchWake(db: Database.Database): void {
  if (!db.name || db.name === ":memory:") return;
  if (!db.inTransaction) {
    writeDispatchWakeMarker(db.name);
    return;
  }
  const token = randomUUID();
  try {
    db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)").run(pendingWakeKey, token);
  } catch {
    return; // The hint must never fail the admission.
  }
  queueMicrotask(() => flushDispatchWake(db.name, token));
}

function flushDispatchWake(databasePath: string, token: string): void {
  // A fresh connection reads only committed state, and works after the caller closes its handle.
  let connection: Database.Database | undefined;
  try {
    connection = new Database(databasePath, { fileMustExist: true, timeout: 100 });
    if (!connection.prepare("SELECT 1 FROM kv WHERE key = ? AND value = ?").get(pendingWakeKey, token)) return;
    writeDispatchWakeMarker(databasePath);
    // Cleanup needs the write lock, so it follows the marker: contention cannot lose the wake.
    connection.prepare("DELETE FROM kv WHERE key = ? AND value = ?").run(pendingWakeKey, token);
  } catch {
    // Admission is durable independently of this best-effort hint. The supervisor's
    // periodic scan recovers lost signals.
  } finally {
    connection?.close();
  }
}

function writeDispatchWakeMarker(databasePath: string): void {
  const marker = path.join(path.dirname(databasePath), dispatchWakeFilename);
  try {
    writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    // Admission is durable independently of this best-effort hint. The supervisor's
    // periodic scan recovers filesystem errors and coalesced signals.
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
  }
}

export class DispatchWake {
  private readonly watchers = new Map<string, FSWatcher>();
  private fleetRootWatcher: FSWatcher | undefined;
  private agentsRootWatcher: FSWatcher | undefined;
  private agentsRootPath: string | undefined;
  private pending = false;
  private waiting: (() => void) | undefined;

  watchFleetAgentsRoot(fleetDirectory: string, agentDirectories: () => string[]): void {
    if (!this.fleetRootWatcher) {
      try {
        this.fleetRootWatcher = watch(fleetDirectory, { persistent: false }, (_event, filename) => {
          if (filename && filename.toString() !== "agents") return;
          this.watchAgentsRoot(fleetDirectory, agentDirectories);
          this.wake();
        });
        this.fleetRootWatcher.on("error", () => {
          this.fleetRootWatcher?.close();
          this.fleetRootWatcher = undefined;
        });
      } catch {
        // The supervisor's periodic scan remains the recovery path.
      }
    }
    this.watchAgentsRoot(fleetDirectory, agentDirectories);
  }

  private watchAgentsRoot(fleetDirectory: string, agentDirectories: () => string[]): void {
    const root = path.join(fleetDirectory, "agents");
    if (this.agentsRootPath === root && this.agentsRootWatcher) {
      this.watchAgentDirectories(agentDirectories());
      return;
    }
    this.agentsRootWatcher?.close();
    this.agentsRootWatcher = undefined;
    this.agentsRootPath = root;
    try {
      this.agentsRootWatcher = watch(root, { persistent: false }, () => {
        this.watchAgentDirectories(agentDirectories());
        this.wake();
      });
      this.agentsRootWatcher.on("error", () => {
        this.agentsRootWatcher?.close();
        this.agentsRootWatcher = undefined;
      });
    } catch {
      this.agentsRootPath = undefined;
    }
    this.watchAgentDirectories(agentDirectories());
  }

  watchAgentDirectories(directories: string[]): void {
    const current = new Set(directories);
    for (const [directory, watcher] of this.watchers) {
      if (current.has(directory)) continue;
      watcher.close();
      this.watchers.delete(directory);
    }
    for (const directory of current) this.watchAgentDirectory(directory);
  }

  // Each periodic scan consumes markers whose filesystem event was lost, so a stranded
  // marker cannot block later signals.
  recheckMarkers(directories: string[]): void {
    for (const directory of directories) {
      const marker = path.join(directory, dispatchWakeFilename);
      // Wake only for a marker actually consumed; an unremovable one must not spin the scan.
      try { unlinkSync(marker); } catch { continue; }
      this.wake();
    }
  }

  watchAgentDirectory(directory: string): void {
    if (this.watchers.has(directory)) return;
    try {
      const watcher = watch(directory, { persistent: false }, (_event, filename) => {
        if (filename?.toString() !== dispatchWakeFilename) return;
        const marker = path.join(directory, dispatchWakeFilename);
        if (!existsSync(marker)) return;
        try { unlinkSync(marker); } catch {}
        this.wake();
      });
      watcher.on("error", () => {
        watcher.close();
        this.watchers.delete(directory);
      });
      this.watchers.set(directory, watcher);
      const marker = path.join(directory, dispatchWakeFilename);
      if (existsSync(marker)) {
        try { unlinkSync(marker); } catch {}
        this.wake();
      }
    } catch {
      // The periodic supervisor scan remains the recovery path for platforms or directories
      // where a filesystem watch is unavailable.
    }
  }

  wait(timeoutMs: number, signal: AbortSignal): Promise<void> {
    if (this.pending) {
      this.pending = false;
      return Promise.resolve();
    }
    return new Promise(resolve => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        if (this.waiting === finish) this.waiting = undefined;
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      this.waiting = finish;
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) finish();
    });
  }

  close(): void {
    this.fleetRootWatcher?.close();
    this.agentsRootWatcher?.close();
    this.fleetRootWatcher = undefined;
    this.agentsRootWatcher = undefined;
    this.agentsRootPath = undefined;
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    this.waiting?.();
  }

  private wake(): void {
    if (this.waiting) {
      this.pending = false;
      this.waiting();
    } else {
      this.pending = true;
    }
  }
}
