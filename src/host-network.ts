import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { spawnSync } from "node:child_process";
import { operateCoordinator } from "./host-coordinator.js";
export { operateCoordinator } from "./host-coordinator.js";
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

import { validArgs, validResult, record, validateRequest, type Operation, type CoordinatorArgs, type CoordinatorResults } from "./host-protocol.js";
export type { Operation, CoordinatorArgs, CoordinatorResults } from "./host-protocol.js";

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

// A staged image is fenced until the source commits its relocation record.
// The same destination can be resumed after a crash at any later step.
export async function prepareNetworkCoordinator(file: string, output: string) {
  const host = authorityModule.hostIdentity();
  if (!host || host.coordinator !== path.resolve(file)) throw new Error("Enroll this source first.");
  const destination = path.resolve(output);
  if (destination === path.resolve(file)) throw new Error("Choose a new coordinator snapshot.");
  const db = coordinator(file, false, true);
  let staged: string | undefined;
  let token: string;
  try {
    token = db.transaction(() => {
      const current = authority(db);
      const row = db.prepare<[string], { secretHash: string; directory: string }>(
        "SELECT secretHash,directory FROM hosts WHERE id=?").get(host.id);
      if (!row || row.secretHash !== digest(host.secret) || row.directory !== fs.realpathSync(fleetDirectory()) ||
          current.owner !== host.id || current.phase !== "active") throw new Error("Only the active source can prepare.");
      const fenced = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='network_only'").get();
      if (fenced) {
        const relocation = db.prepare<[], { destination: string; token: string }>(
          "SELECT destination,token FROM network_relocation WHERE singleton=1").get();
        if (!relocation || relocation.destination !== destination) throw new Error("Source was fenced for another destination.");
        return relocation.token;
      }
      if (fs.existsSync(destination)) throw new Error("Choose a new coordinator snapshot.");
      const token = secret();
      staged = destination + ".stage-" + token;
      db.exec(`CREATE TABLE network_only (enabled INTEGER NOT NULL);
        INSERT INTO network_only VALUES (1);
        CREATE TABLE network_relocation (singleton INTEGER PRIMARY KEY, destination TEXT NOT NULL, token TEXT NOT NULL);
        CREATE TABLE relocation_pending (enabled INTEGER NOT NULL);
        INSERT INTO relocation_pending VALUES (1);`);
      db.prepare("INSERT INTO network_relocation VALUES (1,?,?)").run(destination, token);
      // The image contains the fence and pending marker. It cannot serve
      // requests until the source transaction has committed.
      const fd = fs.openSync(staged, "wx", 0o600);
      try { fs.writeFileSync(fd, db.serialize()); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      syncDirectory(path.dirname(destination));
      return token;
    }).exclusive();
  } catch (error) {
    if (staged) fs.rmSync(staged, { force: true });
    throw error;
  } finally { db.close(); }

  const stage = destination + ".stage-" + token;
  // Publish without replacing an unrelated file. A crash between link and
  // unlink leaves two names for the same private image, which is resumable.
  if (!fs.existsSync(destination)) {
    try { fs.linkSync(stage, destination); }
    catch (error) { if (!fs.existsSync(destination)) throw error; }
    syncDirectory(path.dirname(destination));
  }
  if (fs.existsSync(stage)) {
    const a = fs.statSync(stage), b = fs.statSync(destination);
    if (a.dev !== b.dev || a.ino !== b.ino) throw new Error("Destination already exists.");
    fs.unlinkSync(stage);
    syncDirectory(path.dirname(destination));
  }
  const target = coordinator(destination, false, true);
  try {
    target.transaction(() => {
      const relocation = target.prepare<[], { destination: string; token: string }>(
        "SELECT destination,token FROM network_relocation WHERE singleton=1").get();
      if (!relocation || relocation.destination !== destination || relocation.token !== token)
        throw new Error("Coordinator snapshot does not match the fenced source.");
      target.exec("DROP TABLE IF EXISTS relocation_pending");
    }).exclusive();
  } finally { target.close(); }
}

function syncDirectory(directory: string) {
  const fd = fs.openSync(directory, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
