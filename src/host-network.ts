import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { authority, coordinator, digest, secret, type HostIdentity } from "./host-authority.js";
import { fleetDirectory } from "./fleet-paths.js";

export const remoteCoordinator = (value: string) => value.startsWith("https://");
export function endpoint(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/host-rpc") {
    throw new Error("Use an HTTPS /host-rpc coordinator URL.");
  }
  return url.href;
}

let device: string | undefined;
// This binding catches accidental copies to another machine. The host secret
// remains the authentication credential. Administrators can spoof OS IDs.
export function deviceFingerprint() {
  if (device) return device;
  let id = "";
  if (process.platform === "linux") id = fs.readFileSync("/etc/machine-id", "utf8").trim();
  if (process.platform === "darwin") {
    const result = spawnSync("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8", timeout: 5000 });
    id = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(result.stdout ?? "")?.[1] ?? "";
  }
  if (!/^[a-zA-Z0-9-]{16,128}$/.test(id)) throw new Error("A stable operating-system device identity is required.");
  return device = digest("archipelago-device-v1:" + id);
}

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
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const id = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
const hashes = (value: unknown) => record(value) && Object.entries(value).every(([key, val]) => /^[a-zA-Z0-9._/-]{1,200}$/.test(key) && hash(val));
const services = (value: unknown) => Array.isArray(value) && value.length <= 50 && value.every(v => typeof v === "string" && /^[a-z0-9-]{1,64}$/.test(v));
function validArgs(operation: unknown, args: unknown): operation is Operation {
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
function validResult(operation: Operation, value: unknown): boolean {
  if (operation === "check") return record(value) && id(value.owner) && Number.isSafeInteger(value.epoch) &&
    (value.phase === "active" || value.phase === "quiescing") && (value.target === null || id(value.target)) && typeof value.canDispatch === "boolean";
  if (operation === "lease") return hash(value);
  if (operation === "transfer") return record(value) && id(value.owner) && Number.isSafeInteger(value.epoch);
  if (operation === "requirements") return record(value) && typeof value.metadata === "string" &&
    (value.services === undefined || typeof value.services === "string") && (value.sales === undefined || hash(value.sales)) && hashes(value.health);
  return value === true;
}

type CallArgs<K extends Operation> = keyof CoordinatorArgs[K] extends never ? [args?: CoordinatorArgs[K]] : [args: CoordinatorArgs[K]];
export async function remoteCall<K extends Operation>(host: HostIdentity, operation: K, ...parameters: CallArgs<K>): Promise<CoordinatorResults[K]> {
  const args = parameters[0] ?? {};
  const directory = fs.realpathSync(fleetDirectory());
  if (host.directory !== directory || host.device !== deviceFingerprint()) throw new Error("Execution host directory or device does not match.");
  if (!validArgs(operation, args)) throw new Error("Invalid coordinator operation.");
  const body = JSON.stringify({ operation, host: { id: host.id, secret: host.secret }, directory, args });
  const reply = await new Promise<string>((resolve, reject) => {
    const req = https.request(endpoint(host.coordinator), { method: "POST", rejectUnauthorized: true,
      headers: { "content-type": "application/json" }, timeout: 5000 }, res => {
      let data = "", size = 0;
      res.setEncoding("utf8");
      res.on("data", chunk => { size += Buffer.byteLength(chunk); if (size > 1048576) req.destroy(new Error("Response too large.")); else data += chunk; });
      res.on("error", reject);
      res.on("end", () => res.statusCode === 200 ? resolve(data) : reject(new Error("Coordinator unavailable.")));
    });
    req.on("timeout", () => req.destroy(new Error("Coordinator timeout.")));
    req.on("error", reject);
    req.end(body);
  }).catch(() => { throw new Error("Execution coordinator unavailable."); });
  let parsed: unknown;
  try { parsed = JSON.parse(reply); } catch { throw new Error("Invalid coordinator response."); }
  if (!record(parsed) || typeof parsed.ok !== "boolean") throw new Error("Invalid coordinator response.");
  if (!parsed.ok) throw new Error(typeof parsed.error === "string" ? parsed.error : "Coordinator refused the request.");
  if (!validResult(operation, parsed.value)) throw new Error("Invalid coordinator response.");
  return parsed.value as CoordinatorResults[K];
}

// Local and HTTPS requests enter the same authenticated transition function.
export async function hostCall<K extends Operation>(host: HostIdentity, operation: K, ...parameters: CallArgs<K>): Promise<CoordinatorResults[K]> {
  const args = parameters[0] ?? {};
  if (remoteCoordinator(host.coordinator)) return remoteCall(host, operation, ...parameters);
  const value = operateCoordinator(host.coordinator, { operation, host: { id: host.id, secret: host.secret },
    directory: fs.realpathSync(fleetDirectory()), args }, false);
  if (!validResult(operation, value)) throw new Error("Invalid coordinator response.");
  return value as CoordinatorResults[K];
}

export async function publishCoordinator(url: string) {
  // Called after enrollment, while the local coordinator is still authoritative.
  const { hostIdentity, saveHost } = authorityModule;
  const host = hostIdentity();
  if (!host || remoteCoordinator(host.coordinator)) throw new Error("Enroll a local coordinator first.");
  const db = coordinator(host.coordinator, false, true);
  try {
    const current = authority(db);
    const row = db.prepare<[string], { secretHash: string; directory: string }>("SELECT secretHash,directory FROM hosts WHERE id=?").get(host.id);
    if (!row || row.secretHash !== digest(host.secret) || row.directory !== fs.realpathSync(fleetDirectory()) ||
        current.owner !== host.id || current.phase !== "active") throw new Error("Only the active source can publish.");
    const remote = { ...host, coordinator: endpoint(url), directory: fs.realpathSync(fleetDirectory()), device: deviceFingerprint() };
    await remoteCall(remote, "check");
    db.transaction(() => {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='network_only'").get()) {
        db.exec("CREATE TABLE network_only (enabled INTEGER NOT NULL)");
        db.prepare("INSERT INTO network_only VALUES (1)").run();
      }
    }).exclusive();
    saveHost(remote);
  } finally { db.close(); }
}
import * as authorityModule from "./host-authority.js";

type Request = { [K in Operation]: {
  operation: K; host: { id: string; secret: string }; directory: string; args: CoordinatorArgs[K];
} }[Operation];
function validateRequest(value: unknown): asserts value is Request {
  if (!record(value) || !record(value.host) || !id(value.host.id) || !hash(value.host.secret) ||
      typeof value.directory !== "string" || !path.isAbsolute(value.directory) || value.directory.length > 4096 ||
      !validArgs(value.operation, value.args)) throw new Error("Invalid coordinator request.");
}
export function operateCoordinator(file: string, request: unknown, networkServer = true) {
  validateRequest(request);
  const db = coordinator(file, false, networkServer);
  try {
    if (request.operation !== "check") db.exec(`CREATE TABLE IF NOT EXISTS network_leases(id TEXT PRIMARY KEY,host TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS restored_requirements(host TEXT PRIMARY KEY, services TEXT NOT NULL, metadata TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reconnect_checkpoints(host TEXT PRIMARY KEY,salesDigest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reconnect_health(host TEXT PRIMARY KEY,hashes TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS transfer_receipt(singleton INTEGER PRIMARY KEY,source TEXT NOT NULL,owner TEXT NOT NULL,epoch INTEGER NOT NULL);`);
    const transition = db.transaction(() => {
      const { operation: op, host, directory, args } = request;
      if (networkServer && op !== "check" && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='network_only'").get()) throw new Error("Coordinator has not been published.");
      if (!host || !/^[a-f0-9-]{36}$/.test(host.id) || !/^[a-f0-9]{64}$/.test(host.secret) ||
          typeof directory !== "string" || !path.isAbsolute(directory) || directory.length > 4096) throw new Error("Invalid host.");
      const current = authority(db);
      const row = db.prepare<[string], { secretHash: string; directory: string | null; armedEpoch: number | null; verifiedDigest: string | null }>(
        "SELECT * FROM hosts WHERE id=?").get(host.id);
      if (op === "pair") {
        const token = args.token;
        if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid invitation.");
        const invite = db.prepare<[string], { source: string; epoch: number; expires: number }>("SELECT * FROM invitations WHERE tokenHash=?").get(digest(token));
        if (!invite || invite.expires < Date.now() || invite.source !== current.owner || invite.epoch !== current.epoch || current.phase !== "active")
          throw new Error("Invitation expired or no longer current.");
        db.prepare("DELETE FROM invitations WHERE tokenHash=?").run(digest(token));
        db.prepare("INSERT INTO hosts(id,secretHash,directory) VALUES (?,?,?)").run(host.id, digest(host.secret), directory);
        db.prepare("UPDATE authority SET target=? WHERE singleton=1").run(host.id);
        return true;
      }
      if (!row || row.secretHash !== digest(host.secret) || row.directory !== directory) throw new Error("Unknown execution host.");
      const active = current.owner === host.id && current.phase === "active" && row.armedEpoch === current.epoch;
      const quiesced = current.owner === host.id && current.phase === "quiescing" && !!current.target;
      const unarmed = current.owner === host.id && current.phase === "active" && !!row.verifiedDigest && row.armedEpoch !== current.epoch;
      const need = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
      const hash = (value: unknown) => { if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("Invalid digest."); return value; };
      switch (op) {
        case "check": return { ...current, canDispatch: active };
        case "lease": {
          need(active, "Dispatch disabled.");
          const id = secret();
          db.prepare("INSERT INTO network_leases VALUES (?,?)").run(id, host.id);
          return id;
        }
        case "release":
          db.prepare("DELETE FROM network_leases WHERE id=? AND host=?").run(hash(args.id), host.id);
          return true;
        case "invite": {
          need(active, "Dispatch disabled.");
          const token = hash(args.token);
          db.prepare("DELETE FROM invitations").run();
          db.prepare("UPDATE authority SET target=NULL,bundleHash=NULL WHERE singleton=1").run();
          db.prepare("INSERT INTO invitations VALUES (?,?,?,?)").run(digest(token), host.id, current.epoch, Date.now() + 600000);
          return true;
        }
        case "quiesce":
          need(active && current.target, "Pair a target first.");
          need(!db.prepare("SELECT 1 FROM network_leases LIMIT 1").get(), "Wait for active execution to finish before handover.");
          db.prepare("UPDATE authority SET phase='quiescing',bundleHash=NULL WHERE singleton=1").run(); return true;
        case "bundle":
          need(quiesced && current.target === args.target, "The source must be quiesced with a paired target.");
          db.prepare("UPDATE authority SET bundleHash=? WHERE singleton=1").run(hash(args.hash));
          db.prepare("UPDATE hosts SET verifiedDigest=NULL WHERE id=?").run(current.target); return true;
        case "restoreCheck": {
          const expected = db.prepare<[], string>("SELECT bundleHash FROM authority").pluck().get();
          need(current.phase === "quiescing" && current.target === host.id && expected === hash(args.hash), "Transfer is not current for this paired target.");
          return true;
        }
        case "restored": {
          const expected = db.prepare<[], string>("SELECT bundleHash FROM authority").pluck().get();
          need(current.phase === "quiescing" && current.target === host.id && expected === hash(args.hash), "Transfer changed.");
          need(typeof args.destination === "string" && path.isAbsolute(args.destination), "Invalid destination.");
          db.prepare("INSERT OR REPLACE INTO restored_requirements VALUES (?,?,?)").run(host.id, JSON.stringify(args.services), JSON.stringify(args.metadata));
          db.prepare("UPDATE hosts SET verifiedDigest=?,directory=? WHERE id=?").run(expected, args.destination, host.id);
          return true;
        }
        case "transfer": {
          const receipt = db.prepare<[], { source: string; owner: string; epoch: number }>("SELECT source,owner,epoch FROM transfer_receipt WHERE singleton=1").get();
          if (receipt?.source === host.id && receipt.owner === current.owner && receipt.epoch === current.epoch && current.phase === "active")
            return { owner: receipt.owner, epoch: receipt.epoch };
          need(quiesced, "The source must be quiesced with a paired target.");
          const verified = db.prepare("SELECT 1 FROM hosts,authority WHERE hosts.id=authority.target AND verifiedDigest=authority.bundleHash AND bundleHash IS NOT NULL").get();
          need(verified, "Verify the target restore before transfer.");
          db.prepare("UPDATE authority SET owner=target,epoch=epoch+1,phase='active',target=NULL,bundleHash=NULL WHERE singleton=1").run();
          db.prepare("INSERT OR REPLACE INTO transfer_receipt VALUES (1,?,?,?)").run(host.id, current.target, current.epoch + 1);
          return { owner: current.target, epoch: current.epoch + 1 };
        }
        case "requirements": {
          need(unarmed, "This host does not own an unarmed verified restore.");
          const req = db.prepare<[string], { services: string; metadata: string }>("SELECT services,metadata FROM restored_requirements WHERE host=?").get(host.id);
          const sales = db.prepare<[string], string>("SELECT salesDigest FROM reconnect_checkpoints WHERE host=?").pluck().get(host.id);
          const health = db.prepare<[string], string>("SELECT hashes FROM reconnect_health WHERE host=?").pluck().get(host.id);
          return { ...req, sales, health: health ? JSON.parse(health) : {} };
        }
        case "checkpoint":
          need(unarmed, "This host does not own an unarmed verified restore.");
          if (args.sales) db.prepare("INSERT OR REPLACE INTO reconnect_checkpoints VALUES (?,?)").run(host.id, hash(args.sales));
          if (args.health) db.prepare("INSERT OR REPLACE INTO reconnect_health VALUES (?,?)").run(host.id, JSON.stringify(args.health));
          return true;
        case "arm":
          need(unarmed || active, "This host does not own execution.");
          if (unarmed) db.prepare("UPDATE hosts SET armedEpoch=? WHERE id=? AND verifiedDigest IS NOT NULL").run(current.epoch, host.id);
          return true;
        case "cancel":
          need(quiesced, "The source must be quiesced with a paired target.");
          db.prepare("UPDATE authority SET phase='active',target=NULL,bundleHash=NULL WHERE singleton=1").run();
          db.prepare("DELETE FROM invitations").run(); return true;
        default: throw new Error("Unknown coordinator operation.");
      }
    });
    return request.operation === "check" ? transition.deferred() : transition.immediate();
  } finally { db.close(); }
}
export function serveCoordinator(file: string, cert: string, key: string, bind: string, port: number) {
  // The coordinator file stays on this machine's private local disk.
  const db = coordinator(file, false, true); db.close();
  const server = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key), minVersion: "TLSv1.2" }, (req, res) => {
    if (req.method !== "POST" || req.url !== "/host-rpc") { res.writeHead(404).end(); return; }
    let body = "", size = 0;
    req.setEncoding("utf8");
    req.on("data", chunk => { size += Buffer.byteLength(chunk); if (size > 65536) req.destroy(); else body += chunk; });
    req.on("end", () => {
      let reply;
      try { reply = { ok: true, value: operateCoordinator(file, JSON.parse(body)) }; }
      catch (error) { reply = { ok: false, error: error instanceof Error ? error.message : "Coordinator refused." }; }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(reply));
    });
  });
  server.listen(port, bind, () => {
    const address = server.address();
    if (address && typeof address !== "string") console.log(`https://${bind}:${address.port}/host-rpc`);
  });
  return server;
}
export function clearNetworkLease(file: string, id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid lease.");
  const db = coordinator(file, false, true);
  try { return db.prepare("DELETE FROM network_leases WHERE id=?").run(id).changes; }
  finally { db.close(); }
}

export function listNetworkLeases(file: string) {
  const db = coordinator(file, false, true);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='network_leases'").get()) return [];
    return db.prepare("SELECT id,host FROM network_leases ORDER BY host,id").all();
  } finally { db.close(); }
}

// Prepare a single authoritative coordinator for physical relocation. The
// original is fenced from local protocol use before the private snapshot exists.
export async function prepareNetworkCoordinator(file: string, output: string) {
  const { hostIdentity } = authorityModule;
  const host = hostIdentity();
  if (!host || host.coordinator !== path.resolve(file)) throw new Error("Enroll this source first.");
  if (fs.existsSync(output)) throw new Error("Choose a new coordinator snapshot.");
  const db = coordinator(file);
  try {
    db.transaction(() => {
      const current = authority(db);
      const row = db.prepare<[string], { secretHash: string; directory: string }>(
        "SELECT secretHash,directory FROM hosts WHERE id=?").get(host.id);
      if (!row || row.secretHash !== digest(host.secret) || row.directory !== fs.realpathSync(fleetDirectory()) ||
          current.owner !== host.id || current.phase !== "active") throw new Error("Only the active source can prepare.");
      db.exec("CREATE TABLE network_only (enabled INTEGER NOT NULL)");
      db.prepare("INSERT INTO network_only VALUES (1)").run();
    }).exclusive();
    fs.closeSync(fs.openSync(output, "wx", 0o600));
    await db.backup(output);
    fs.chmodSync(output, 0o600);
  } finally { db.close(); }
}
