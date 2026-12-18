import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { privateRead, privateWrite } from "./private-storage.js";
import { fleetDirectory } from "./fleet-paths.js";
import { endpoint, hostCall, remoteCall, remoteCoordinator } from "./host-network.js";

const identityFile = "execution-host.json";
export type HostIdentity = { coordinator: string; id: string; secret: string; transferKey?: string; directory?: string; device?: string; requiredServices?: string[] };
export const secret = () => randomBytes(32).toString("hex");
export const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export function hostIdentity(): HostIdentity | undefined {
  const value = privateRead(identityFile);
  if (!value) {
    if (fs.existsSync(path.join(fleetDirectory(), "execution-host-required"))) throw new Error("Execution host identity is missing.");
    return;
  }
  const identity = JSON.parse(value) as HostIdentity;
  if (!(path.isAbsolute(identity.coordinator) || remoteCoordinator(identity.coordinator) && !!endpoint(identity.coordinator)) || !/^[a-f0-9-]{36}$/.test(identity.id) ||
      !/^[a-f0-9]{64}$/.test(identity.secret)) throw new Error("Invalid execution host identity.");
  return identity;
}
export function saveHost(identity: HostIdentity) {
  privateWrite("execution-host-required", "1");
  privateWrite(identityFile, JSON.stringify(identity));
}
export function coordinator(file: string, create = false, networkServer = false): Database.Database {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (create && !stat) fs.closeSync(fs.openSync(file, "wx", 0o600));
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
    throw new Error("Execution coordinator must be a private local file.");
  }
  const db = new Database(file, { fileMustExist: true, timeout: 0 });
  if (!networkServer && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='network_only'").get()) {
    db.close(); throw new Error("This coordinator requires authenticated network access.");
  }
  return db;
}
export function authenticated(db: Database.Database, identity: HostIdentity) {
  const hash = db.prepare<[string], string>("SELECT secretHash FROM hosts WHERE id=?").pluck().get(identity.id);
  return !!hash && hash.length === 64 && timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(digest(identity.secret), "hex"));
}
export function authority(db: Database.Database) {
  return db.prepare<[], { owner: string; epoch: number; phase: "active" | "quiescing"; target: string | null }>(
    "SELECT owner,epoch,phase,target FROM authority WHERE singleton=1").get()!;
}
export function boundDirectory(db: Database.Database, id: string) {
  const directory = db.prepare<[string], string | null>("SELECT directory FROM hosts WHERE id=?").pluck().get(id);
  return !!directory && fs.realpathSync(fleetDirectory()) === directory;
}
export function assertAuthority(db: Database.Database, identity: HostIdentity) {
  const current = authority(db);
  const armed = db.prepare<[string], number>("SELECT armedEpoch FROM hosts WHERE id=?").pluck().get(identity.id);
  if (!authenticated(db, identity) || current.owner !== identity.id || current.phase !== "active" || armed !== current.epoch || !boundDirectory(db, identity.id)) {
    throw new Error("Dispatch disabled. This host has no current execution authority.");
  }
  return current;
}
// Synchronous consumers may only rely on a currently held execution lease.
// A remote lease prevents coordinator cutover until it is released or an
// operator fences the process and clears it. No check result is cached.
import { AsyncLocalStorage } from "node:async_hooks";
const scopedLease = new AsyncLocalStorage<{ key: string; active: boolean }>();
const dashboardLeases = new Map<string, number>();
function leaseKey(host: HostIdentity) {
  return JSON.stringify([host.coordinator, host.id, host.secret, host.directory, host.device, fs.realpathSync(fleetDirectory())]);
}
function hasRemoteLease(host: HostIdentity) {
  const key = leaseKey(host);
  return (scopedLease.getStore()?.active === true && scopedLease.getStore()?.key === key) || (dashboardLeases.get(key) ?? 0) > 0;
}
export function hostMayDispatch() {
  try {
    const identity = hostIdentity();
    if (!identity) return false;
    if (remoteCoordinator(identity.coordinator)) return hasRemoteLease(identity);
    const db = coordinator(identity.coordinator);
    try { assertAuthority(db, identity); return true; } finally { db.close(); }
  } catch { return false; }
}
function closeAuthority(db: Database.Database) {
  try { db.close(); }
  catch { console.warn("Execution authority release is unconfirmed. Check the coordinator before handover."); }
}
async function releaseRemoteAuthority(identity: HostIdentity, id: string) {
  try { await remoteCall(identity, "release", { id }); }
  catch { console.warn("Execution lease release is unconfirmed. Check coordinator leases before handover."); }
}
// The dashboard holds a lease for its entire lifetime. Startup must await it.
export async function acquireDashboardAuthority(): Promise<() => Promise<void>> {
  const identity = hostIdentity();
  if (!identity || !remoteCoordinator(identity.coordinator)) return async () => {};
  const id = await remoteCall(identity, "lease");
  const key = leaseKey(identity);
  dashboardLeases.set(key, (dashboardLeases.get(key) ?? 0) + 1);
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    const count = dashboardLeases.get(key) ?? 0;
    if (count <= 1) dashboardLeases.delete(key); else dashboardLeases.set(key, count - 1);
    await releaseRemoteAuthority(identity, id);
  };
}
export function acquireHostAuthority(): () => void {
  const identity = hostIdentity();
  if (!identity) return () => {};
  if (remoteCoordinator(identity.coordinator)) {
    if (!hasRemoteLease(identity)) throw new Error("A live execution lease is required.");
    return () => {};
  }
  const db = coordinator(identity.coordinator);
  try {
    db.exec("BEGIN DEFERRED");
    assertAuthority(db, identity);
    return () => closeAuthority(db);
  } catch (error) { closeAuthority(db); throw error; }
}
export async function withHostAuthority<T>(action: () => Promise<T>): Promise<T> {
  const identity = hostIdentity();
  if (!identity) return action();
  if (remoteCoordinator(identity.coordinator)) {
    const id = await remoteCall(identity, "lease");
    const lease = { key: leaseKey(identity), active: true };
    try { return await scopedLease.run(lease, action); }
    finally { lease.active = false; await releaseRemoteAuthority(identity, id); }
  }
  const db = coordinator(identity.coordinator);
  try {
    db.exec("BEGIN DEFERRED");
    assertAuthority(db, identity);
    return await action();
  } finally { closeAuthority(db); }
}
export function newHost(coordinatorPath: string): HostIdentity {
  return { coordinator: path.resolve(coordinatorPath), id: randomUUID(), secret: secret() };
}

// The isolated reconnect listener can verify credentials before dispatch is
// armed. This context never grants execution authority.
const reconnect = new AsyncLocalStorage<{ active: boolean }>();
export function reconnectAllowed() { return reconnect.getStore()?.active === true; }
export async function withHostReconnect<T>(action: () => Promise<T>): Promise<T> {
  const host = hostIdentity();
  if (!host) throw new Error("Pair and restore this host first.");
  await hostCall(host, "requirements");
  const scope = { active: true };
  try { return await reconnect.run(scope, action); }
  finally { scope.active = false; }
}
