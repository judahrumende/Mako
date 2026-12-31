import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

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

export async function withExecutionSlot<T>(directory: string, action: () => Promise<T>): Promise<T | undefined> {
  for (let slot = 0; slot < maxConcurrentWorkers; slot++) {
    const result = await withFleetLock(directory, `execution-${slot}`, async () => ({ value: await action() }));
    if (result) return result.value;
  }
}

export function withProviderAccount<T>(directory: string, mode: "read" | "write", action: () => Promise<T>): Promise<T | undefined> {
  return withDatabaseLock(directory, "provider-account", mode === "read" ? "DEFERRED" : "EXCLUSIVE", action);
}

type LockName = "organisation-monitor" | "authorized-analytics" | "channel-websites" | "channel-discovery" | "global-discovery" | "commercial-discovery" | "commercial-cycle" | "etsy" | "worker" | "supervisor" | "reports" | "onlinepay" | "sales" | "worker-approval" |
  "competitor-monitor" | "competitor-source-cap" | "business-asset-research" | "business-asset-refresh" | "chatgpt-session" | `execution-${number}` | `provider-key-${string}`;

export function withFleetLock<T>(directory: string, name: LockName, action: () => Promise<T>): Promise<T | undefined> {
  return withDatabaseLock(directory, name, "IMMEDIATE", action);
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
