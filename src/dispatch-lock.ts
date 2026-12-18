import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withHostAuthority, withHostReconnect } from "./host-authority.js";

const heldWorkerLock = Symbol("held worker lock");
export type WorkerLease = { readonly [heldWorkerLock]: () => boolean; readonly directory: string };
const heldSalesLock = Symbol("held sales lock");
export type SalesLease = { [heldSalesLock]: () => boolean };

export function assertSalesLease(lease: SalesLease): void {
  if (!lease[heldSalesLock]()) throw new Error("Sales lock is no longer held.");
}

export function withSalesLock<T>(directory: string, action: (lease: SalesLease) => Promise<T>): Promise<T | undefined> {
  return withFleetLock(directory, "sales", async () => {
    let held = true;
    try {
      return await action({ [heldSalesLock]: () => held });
    } finally {
      held = false;
    }
  });
}

// The isolated reconnect listener holds the same sales lock without granting
// execution authority. Its callers expose only credential verification.
export function withReconnectSalesLock<T>(directory: string, action: (lease: SalesLease) => Promise<T>): Promise<T | undefined> {
  return withDatabaseLock(directory, "sales", "IMMEDIATE", () => withHostReconnect(async () => {
    let held = true;
    try { return await action({ [heldSalesLock]: () => held }); }
    finally { held = false; }
  }));
}

export function assertWorkerLease(lease: WorkerLease, database: string): void {
  if (!lease[heldWorkerLock]()) throw new Error("Worker lock is no longer held.");
  if (database !== ":memory:" && path.dirname(path.resolve(database)) !== lease.directory) {
    throw new Error("Worker lock belongs to a different agent.");
  }
}

export function withWorkerLock<T>(directory: string, action: (lease: WorkerLease) => Promise<T>): Promise<T | undefined> {
  return withFleetLock(directory, "worker", async () => {
    let held = true;
    try {
      return await action({ [heldWorkerLock]: () => held, directory: path.resolve(directory) });
    } finally {
      held = false;
    }
  });
}

export const maxConcurrentWorkers = 4;

export type HostPressure = { resource: "memory" | "storage" | "cpu"; value: number; threshold: number };

export function executionCapacity(directory: string): { limit: number; reason: string | null; pressure?: HostPressure } {
  const MiB = 1024 ** 2;
  try {
    const disk = fs.statfsSync(directory);
    const space = disk.bavail * disk.bsize;
    const memory = os.freemem();
    if (space < 128 * MiB) return { limit: 0, reason: "Waiting for free storage." };
    if (memory < 64 * MiB) return { limit: 0, reason: "Waiting for free memory." };
    const storage = { resource: "storage", value: space / MiB, threshold: 1024 } as const;
    const ram = { resource: "memory", value: memory / MiB, threshold: 512 } as const;
    if (storage.value < storage.threshold) return { limit: 1, reason: "Low storage limits dispatch to one job.", pressure: storage };
    if (ram.value < ram.threshold) return { limit: 1, reason: "Low memory limits dispatch to one job.", pressure: ram };
    const cpu = { resource: "cpu", value: os.loadavg()[0], threshold: 2 * os.availableParallelism() } as const;
    if (cpu.value >= cpu.threshold) return { limit: 1, reason: "High CPU load limits dispatch to one job.", pressure: cpu };
    return { limit: maxConcurrentWorkers, reason: null };
  } catch {
    return { limit: 0, reason: "Waiting for a host capacity check." };
  }
}

export async function withExecutionSlot<T>(directory: string, action: () => Promise<T>): Promise<T | undefined> {
  const { limit } = executionCapacity(directory);
  if (!limit) return;
  if (limit === 1) {
    // A job admitted before pressure rose may still own any of the four slots.
    const exclusive = (slot: number): Promise<T | undefined> => slot === maxConcurrentWorkers
      ? action() : withFleetLock(directory, `execution-${slot}`, () => exclusive(slot + 1));
    return exclusive(0);
  }
  for (let slot = 0; slot < maxConcurrentWorkers; slot++) {
    const result = await withFleetLock(directory, `execution-${slot}`, async () => ({ value: await action() }));
    if (result) return result.value;
  }
}

// The parent already holds one fleet slot. Lend it while waiting for helpers;
// only work that actually overlaps needs a second fleet slot.
export function shareExecutionSlot(directory: string) {
  let borrowed: Promise<void> | undefined;
  return async function run<T>(action: () => Promise<T>): Promise<T> {
    if (borrowed) {
      const parallel = await withExecutionSlot(directory, async () => ({ value: await action() }));
      if (parallel) return parallel.value;
      while (borrowed) await borrowed;
    }
    let release!: () => void;
    borrowed = new Promise(resolve => { release = resolve; });
    try {
      return await action();
    } finally {
      borrowed = undefined;
      release();
    }
  };
}

export function withProviderAccount<T>(directory: string, mode: "read" | "write", action: () => Promise<T>): Promise<T | undefined> {
  return withDatabaseLock(directory, "provider-account", mode === "read" ? "DEFERRED" : "EXCLUSIVE", action);
}

type LockName = "worker" | "supervisor" | "reports" | "onlinepay" | "sales" | "worker-approval" | "connectivity" |
  "chatgpt-session" | `execution-${number}` | `provider-key-${string}`;

export function withFleetLock<T>(directory: string, name: LockName, action: () => Promise<T>): Promise<T | undefined> {
  return withDatabaseLock(directory, name, "IMMEDIATE", () => withHostAuthority(action));
}

async function withDatabaseLock<T>(directory: string, name: LockName | "provider-account", mode: "IMMEDIATE" | "DEFERRED" | "EXCLUSIVE", action: () => Promise<T>): Promise<T | undefined> {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, `${name}.lock.db`);
  const lock = new Database(file, { timeout: 0 });
  try {
    try {
      lock.exec(`BEGIN ${mode}`);
      if (mode === "DEFERRED") lock.prepare("SELECT name FROM sqlite_master").all();
    } catch (error) {
      if (error instanceof Database.SqliteError && error.code === "SQLITE_BUSY") return undefined;
      throw error;
    }
    return await action();
  } finally {
    lock.close();
  }
}
