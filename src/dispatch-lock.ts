import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const heldWorkerLock = Symbol("held worker lock");
export type WorkerLease = { [heldWorkerLock]: () => boolean };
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

export function assertWorkerLease(lease: WorkerLease): void {
  if (!lease[heldWorkerLock]()) throw new Error("Worker lock is no longer held.");
}

export function withWorkerLock<T>(directory: string, action: (lease: WorkerLease) => Promise<T>): Promise<T | undefined> {
  return withFleetLock(directory, "worker", async () => {
    let held = true;
    try {
      return await action({ [heldWorkerLock]: () => held });
    } finally {
      held = false;
    }
  });
}

export async function withFleetLock<T>(directory: string, name: "worker" | "supervisor" | "reports" | "onlinepay" | "sales" | "worker-approval", action: () => Promise<T>): Promise<T | undefined> {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, `${name}.lock.db`);
  const lock = new Database(file, { timeout: 0 });
  try {
    try {
      lock.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if (error instanceof Database.SqliteError && error.code === "SQLITE_BUSY") return undefined;
      throw error;
    }
    return await action();
  } finally {
    lock.close();
  }
}
