import fs from "node:fs";
import { deviceFingerprint, endpoint, hostCall, remoteCoordinator } from "./host-network.js";
import { inspectPrivateState, snapshotPrivateFile, restorePrivateState, verifyInboxIdentity } from "./host-private-state.js";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import os from "node:os";
import Database from "better-sqlite3";
import { fleetDirectory, agentIds, agentDirectory, stateFile } from "./fleet-paths.js";
import { fleetCopyMarker, fleetPaused, pauseFleet } from "./state/fleet-state.js";
import { readAgentSnapshot } from "./state/agent-snapshot.js";
import { JobStore } from "./state/jobs.js";
import { usageToReview } from "./state/provider-usage.js";
import { pendingOrdinaryMail } from "./state/ordinary-mail.js";
import { readSales } from "./sales-store.js";
import { connectionHealth } from "./dashboard/connection-health.js";
import { pendingCheckouts } from "./dashboard/onlinepay.js";
import { backupBusinessCosts, exportBusinessHostState, restoreBusinessHostState, requireReconnectedBusinessReconciled } from "./integrations/business-sales.js";
import { exportBusinessMcpHostIdentity, restoreBusinessMcpHostIdentity } from "./integrations/business-mcp.js";
import { exportBraveHostSettings, restoreBraveHostSettings } from "./integrations/brave-search.js";
import { exportHostServiceIdentities, restoreHostServiceIdentities, verifyHostServiceIdentities } from "./host-service-identities.js";
import { privateRead } from "./private-storage.js";
import { connectivityStatus } from "./state/connectivity.js";
import { coordinator, digest, hostIdentity, withHostAuthority, newHost, saveHost, secret, type HostIdentity } from "./host-authority.js";

function identity() {
  const host = hostIdentity();
  if (!host) throw new Error("Enroll or pair this host first.");
  return host;
}
export function enrollHost(file: string) {
  if (hostIdentity() || fleetCopyMarker()) throw new Error("This host is already enrolled or is a restored copy.");
  const host = newHost(file);
  fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
  const relative = path.relative(fleetDirectory(), host.coordinator);
  if (!relative.startsWith("..") && !path.isAbsolute(relative)) throw new Error("Place the coordinator outside the fleet.");
  if (fs.existsSync(host.coordinator)) throw new Error("Choose a new coordinator file.");
  const wasPaused = fleetPaused();
  pauseFleet(true);
  // Legacy executors may have acquired locks before enrollment. Keep the fleet
  // paused if any are still held, and let the owner retry after they finish.
  for (const dir of [fleetDirectory(), ...agentIds().map(agentDirectory)]) {
    for (const name of fs.readdirSync(dir).filter(name => name.endsWith(".lock.db"))) {
      const lock = new Database(path.join(dir, name), { fileMustExist: true, timeout: 0 });
      try { lock.exec("BEGIN EXCLUSIVE"); } finally { lock.close(); }
    }
  }
  fs.closeSync(fs.openSync(host.coordinator, "wx", 0o600));
  const db = coordinator(host.coordinator);
  try {
    db.transaction(() => {
      db.exec(`CREATE TABLE hosts(id TEXT PRIMARY KEY,secretHash TEXT NOT NULL,verifiedDigest TEXT,armedEpoch INTEGER,directory TEXT);
        CREATE TABLE authority(singleton INTEGER PRIMARY KEY CHECK(singleton=1),owner TEXT NOT NULL,
          epoch INTEGER NOT NULL,phase TEXT NOT NULL,target TEXT,bundleHash TEXT);
        CREATE TABLE invitations(tokenHash TEXT PRIMARY KEY,source TEXT NOT NULL,epoch INTEGER NOT NULL,expires INTEGER NOT NULL)`);
      fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
      db.prepare("INSERT INTO hosts(id,secretHash,armedEpoch,directory) VALUES (?,?,1,?)").run(host.id, digest(host.secret), fs.realpathSync(fleetDirectory()));
      db.prepare("INSERT INTO authority VALUES (1,?,1,'active',NULL,NULL)").run(host.id);
    }).exclusive();
    saveHost(host);
  } finally { db.close(); }
  if (!wasPaused) pauseFleet(false);
  return host.id;
}
export async function inviteHost() {
  const host = identity(), token = secret();
  await hostCall(host, "invite", { token });
  saveHost({ ...host, transferKey: token });
  return Buffer.from(JSON.stringify({ coordinator: host.coordinator, token })).toString("base64url");
}
export async function acceptHost(invitation: string) {
  if (hostIdentity() || fleetCopyMarker() || (fs.existsSync(fleetDirectory()) && fs.readdirSync(fleetDirectory()).length)) {
    throw new Error("Pair an empty staging home.");
  }
  const { coordinator: file, token } = JSON.parse(Buffer.from(invitation, "base64url").toString()) as { coordinator: string; token: string };
  if (!(path.isAbsolute(file) || remoteCoordinator(file) && !!endpoint(file)) || !/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid invitation.");
  fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
  const host: HostIdentity = remoteCoordinator(file)
    ? { ...newHost(file), coordinator: endpoint(file), directory: fs.realpathSync(fleetDirectory()), device: deviceFingerprint(), transferKey: token }
    : { ...newHost(file), transferKey: token };
  await hostCall(host, "pair", { token });
  saveHost(host);
  return host.id;
}
export async function hostStatus() {
  const host = identity();
  return { host: host.id, ...await hostCall(host, "check") };
}
export async function quiesceHost() {
  const host = identity();
  let current;
  try { current = await hostCall(host, "check"); }
  catch (error) {
    if (error instanceof Database.SqliteError && error.code === "SQLITE_BUSY") throw new Error("Wait for active execution to finish before handover.");
    throw error;
  }
  if (current.owner === host.id && current.phase === "quiescing" && current.target) { pauseFleet(true); return; }
  if (remoteCoordinator(host.coordinator)) {
    if (await withHostAuthority(async () => connectivityStatus().state) !== "online") throw new Error("Reconcile connectivity before handover.");
  } else if (connectivityStatus().state !== "online") throw new Error("Reconcile connectivity before handover.");
  try { await hostCall(host, "quiesce"); }
  catch (error) {
    if (error instanceof Database.SqliteError && error.code === "SQLITE_BUSY") throw new Error("Wait for active execution to finish before handover.");
    throw error;
  }
  pauseFleet(true);
}
function requireReconciled() {
  if (agentIds().some(id => fs.existsSync(path.join(agentDirectory(id), "browser-profile")))) {
    throw new Error("Persistent browser profiles require separate secure recovery before handover.");
  }
  inspectPrivateState(fleetDirectory());
  const hasRows = (name: string, table: string) => {
    const file = path.join(fleetDirectory(), name);
    if (!fs.existsSync(file)) return false;
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) &&
        !!db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get();
    } finally { db.close(); }
  };
  if (hasRows("key-assignments.db", "assigned_keys") ||
      hasRows("onlinepay-credentials.db", "merchant_connections") ||
      hasRows("onlinepay.db", "merchant_invoices")) {
    throw new Error("Legacy provider keys or OnlinePay require verified reconnection before handover.");
  }
  const costs = backupBusinessCosts(fleetDirectory());
  if (costs.pending || costs.unreportedReadCalls || costs.unreportedCalls || costs.unmatchedReservations.length ||
      pendingOrdinaryMail() || pendingCheckouts() ||
      readSales(db => db.prepare("SELECT 1 FROM sales_messages WHERE state IN ('sending','unconfirmed') LIMIT 1").get())) {
    throw new Error("Reconcile pending external effects before handover.");
  }
  for (const id of agentIds()) {
    readAgentSnapshot(id, db => {
      const jobs = new JobStore(db, false);
      if (jobs.running() || jobs.reviews().length || usageToReview(db).length) {
        throw new Error("Reconcile running Jobs, uncertain effects and charges before handover.");
      }
    });
  }
}

// The existing backup verifier checks database integrity, assignment references,
// finance and order ownership. These independent summaries also bind Job IDs and
// confirmed ledger totals to the encrypted transfer.
function evidence(root: string) {
  const jobs: Array<[string, string, string]> = [];
  const agents = path.join(root, "agents");
  if (fs.existsSync(agents)) for (const id of fs.readdirSync(agents).sort()) {
    const file = path.join(agents, id, "state.db");
    if (!fs.existsSync(file)) continue;
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      for (const row of db.prepare<[], { id: string; state: string }>(
        "SELECT id,state FROM agent_jobs ORDER BY id").all()) jobs.push([id, row.id, row.state]);
    } finally { db.close(); }
  }
  let receipts = 0, reversals = 0;
  const file = path.join(root, "manual-finance.db");
  if (fs.existsSync(file)) {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      receipts = db.prepare<[], number>("SELECT COALESCE(SUM(amountCents),0) FROM bank_receipts").pluck().get()!;
      reversals = db.prepare<[], number>("SELECT COALESCE(SUM(amountCents),0) FROM bank_receipts JOIN bank_reversals USING(reference)").pluck().get()!;
    } finally { db.close(); }
  }
  return { jobs, receipts, reversals };
}

const execute = promisify(execFile);
const backupScript = fileURLToPath(new URL("../scripts/backup-restore.mjs", import.meta.url));
const limit = 256 * 1024 * 1024;
function encrypt(payload: Buffer, key: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([Buffer.from("APH1"), iv, cipher.getAuthTag(), ciphertext]);
}
function decrypt(bundle: Buffer, key: string) {
  if (bundle.subarray(0, 4).toString() !== "APH1" || bundle.length < 32) throw new Error("Invalid transfer bundle.");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), bundle.subarray(4, 16));
  decipher.setAuthTag(bundle.subarray(16, 32));
  return Buffer.concat([decipher.update(bundle.subarray(32)), decipher.final()]);
}
export async function exportHostBundle(output: string) {
  const host = identity();
  const current = await hostCall(host, "check");
  if (current.owner !== host.id || current.phase !== "quiescing" || !current.target) throw new Error("The source must be quiesced with a paired target.");
  const target = current.target;
  if (!host.transferKey) throw new Error("Pair a target first.");
  requireReconciled();
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-transfer-"));
  try {
    const backup = path.join(temporary, "backup");
    await execute(process.execPath, [backupScript, "backup-fleet", fleetDirectory(), backup]);
    const manifest = JSON.parse(fs.readFileSync(path.join(backup, "backup-manifest.json"), "utf8")) as {
      entries: Array<{ path: string; kind: string }>;
    };
    const files = ["backup-manifest.json", ...manifest.entries.filter(e => e.kind !== "directory").map(e => e.path)]
      .map(name => [name, fs.readFileSync(path.join(backup, name)).toString("base64")]);
    const privateState = inspectPrivateState(fleetDirectory());
    const privateFiles: Array<[string, string]> = [];
    for (const name of privateState.files) {
      const snapshot = path.join(temporary, "private", name);
      await snapshotPrivateFile(fleetDirectory(), name, snapshot);
      privateFiles.push([name, fs.readFileSync(snapshot).toString("base64")]);
    }
    const services = [...new Set([...Object.values(connectionHealth()).filter(c => c.state !== "unconfigured").map(c => c.id),
      ...(privateState.inboxIdentity ? ["agent-inboxes"] : [])])];
    const directories = manifest.entries.filter(e => e.kind === "directory").map(e => e.path);
    const payload = Buffer.from(JSON.stringify({ files, directories, privateFiles, inboxIdentity: privateState.inboxIdentity, evidence: evidence(backup), services,
      serviceIdentities: exportHostServiceIdentities(), businessIdentity: exportBusinessMcpHostIdentity(),
      braveSettings: exportBraveHostSettings(), businessState: exportBusinessHostState(), performanceKey: privateRead("worker-performance.key") ?? null }));
    if (payload.length > limit) throw new Error("Transfer exceeds the local bundle size limit.");
    const bundle = encrypt(payload, host.transferKey);
    await hostCall(host, "bundle", { target, hash: digest(bundle) });
    fs.writeFileSync(output, bundle, { flag: "wx", mode: 0o600, flush: true });
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

const restoredMetadata = ["restore-rehearsal.json", "host-service-identities.json", "business-host-identity.json", "host-brave-settings.json", "worker-performance.key", "agent-inbox-host-identity.json", "agent-mail.db", "browser/records.db"];
function metadataHashes(root: string) {
  return Object.fromEntries(restoredMetadata.flatMap(name => {
    const file = path.join(root, name);
    const published = path.join(root, "host-restore-manifest.json");
    const actual = name === "restore-rehearsal.json" && !fs.existsSync(file) ? published : file;
    return fs.existsSync(actual) ? [[name, digest(fs.readFileSync(actual))]] : [];
  }));
}
function verifyRestoredFiles(root: string, salesDigest?: string, healthHashes: Record<string, string> = {}) {
  const marker = fs.existsSync(path.join(root, "restore-rehearsal.json")) ? "restore-rehearsal.json" : "host-restore-manifest.json";
  const manifest = JSON.parse(fs.readFileSync(path.join(root, marker), "utf8")) as {
    entries: Array<{ path: string; kind: string; sha256?: string }>;
  };
  if (fs.existsSync(path.join(root, "restore-rehearsal.json")) && fs.existsSync(path.join(root, "host-restore-manifest.json"))) {
    throw new Error("Unexpected restored manifest.");
  }
  const expectedPaths = new Set(manifest.entries.map(entry => entry.path));
  function verifyTree(relative: string) {
    const absolute = safeEntry(root, relative);
    const stat = fs.lstatSync(absolute);
    if (!expectedPaths.has(relative) || stat.isSymbolicLink()) throw new Error("Unexpected restored fleet entry.");
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(absolute)) verifyTree(path.join(relative, child));
    }
  }
  if (fs.existsSync(path.join(root, "agents"))) verifyTree("agents");
  if (fs.existsSync(path.join(root, "skills"))) verifyTree("skills");
  if (fs.existsSync(path.join(root, "browser"))) {
    const dir = path.join(root, "browser"), stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || fs.readdirSync(dir).some(name => name !== "records.db") ||
        !restoredMetadata.includes("browser/records.db")) throw new Error("Unexpected browser state.");
  }
  const required = (hostIdentity() as (HostIdentity & { requiredServices?: string[] }) | undefined)?.requiredServices ?? [];
  const reconnectFiles = new Set([...restoredMetadata, "host-restore-manifest.json", "execution-host-required", "execution-host.json"]);
  const serviceFiles: Record<string, string[]> = {
    openai: ["openai-connection.json"],
    chatgpt: ["chatgpt-session.json", "chatgpt-host-id", "chatgpt-first-sign-in-attempt"],
    gmail: ["sales-mail-session.json"], brave: ["sales-search.json"],
    tavily: ["business-mcp.json", "business-sales.json"], agentmail: ["business-mcp.json", "business-sales.json"],
  };
  for (const service of required) for (const name of serviceFiles[service] ?? []) reconnectFiles.add(name);
  for (const name of fs.readdirSync(root)) {
    if (expectedPaths.has(name) || name === "browser" && restoredMetadata.includes("browser/records.db")) continue;
    // BEGIN IMMEDIATE creates an uncommitted, empty SQLite journal while
    // the reconnect sales lease is held. Accept only its inert header.
    if (name === "sales.lock.db-journal") {
      const file = safeEntry(root, name), stat = fs.lstatSync(file);
      if (!fs.existsSync(path.join(root, "sales.lock.db")) || !stat.isFile() || stat.nlink !== 1 || stat.size !== 512) {
        throw new Error("Unexpected restored lock journal.");
      }
      const bytes = fs.readFileSync(file);
      if (bytes.subarray(0, 12).some(Boolean) || bytes.readUInt32BE(16) !== 0 ||
          bytes.readUInt32BE(20) !== 512 || bytes.readUInt32BE(24) !== 4096 ||
          bytes.subarray(28).some(Boolean)) throw new Error("Unexpected restored lock journal.");
      continue;
    }
    if (healthHashes[name]) {
      const file = safeEntry(root, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || digest(fs.readFileSync(file)) !== healthHashes[name]) {
        throw new Error("Restored connection evidence changed.");
      }
      continue;
    }
    if (name.endsWith(".lock.db") && ["sales.lock.db", "provider-account.lock.db", "chatgpt-session.lock.db"].includes(name)) {
      const file = safeEntry(root, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unexpected restored lock.");
      const lock = new Database(file, { readonly: true, fileMustExist: true });
      try {
        if (lock.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) throw new Error("Unexpected restored lock contents.");
      } finally { lock.close(); }
      continue;
    }
    if (reconnectFiles.has(name) || name === "sales.db" && salesDigest) {
      const stat = fs.lstatSync(path.join(root, name));
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unexpected restored file.");
      continue;
    }
    throw new Error("Unexpected restored database or file.");
  }
  for (const name of Object.keys(healthHashes)) {
    if (!fs.existsSync(safeEntry(root, name))) throw new Error("Restored connection evidence changed.");
  }
  for (const entry of manifest.entries) {
    const file = safeEntry(root, entry.path);
    const stat = fs.lstatSync(file);
    const expected = entry.path === "sales.db" && salesDigest ? salesDigest : entry.sha256;
    if (entry.kind === "directory" ? !stat.isDirectory() : !stat.isFile() || digest(fs.readFileSync(file)) !== expected) {
      throw new Error("Restored fleet changed after verification.");
    }
  }
  if (salesDigest && digest(fs.readFileSync(path.join(root, "sales.db"))) !== salesDigest) {
    throw new Error("Restored sales evidence changed after verification.");
  }
  if (!salesDigest && !manifest.entries.some(entry => entry.path === "sales.db") &&
      fs.existsSync(path.join(root, "sales.db"))) throw new Error("Unexpected restored sales database.");
}

function captureHealth(services: string[], hashes: Record<string, string>) {
  const next = { ...hashes };
  for (const service of services) {
    const name = `health-${service}.json`, file = path.join(fleetDirectory(), name);
    if (!fs.existsSync(file)) continue;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unexpected connection evidence.");
    next[name] = digest(fs.readFileSync(file));
  }
  return next;
}
async function checkpointReconnect<T>(host: HostIdentity, services: string[], salesChanged: boolean, action: () => Promise<T>): Promise<T> {
  const req = await hostCall(host, "requirements");
  if (JSON.stringify(metadataHashes(fleetDirectory())) !== req.metadata) throw new Error("Transfer identity evidence changed.");
  verifyRestoredFiles(fleetDirectory(), req.sales, req.health);
  try { return await action(); }
  finally {
    const file = path.join(fleetDirectory(), "sales.db");
    const sales = salesChanged ? (fs.existsSync(file) ? digest(fs.readFileSync(file)) : undefined) : req.sales;
    const health = captureHealth(services, req.health);
    verifyRestoredFiles(fleetDirectory(), sales, health);
    await hostCall(host, "checkpoint", { ...(salesChanged ? { sales } : {}), health });
  }
}
// Bind only the permitted service changes to the coordinator, including when
// the provider fails after dispatch.
export async function checkpointHostBusinessReconnect<T>(action: () => Promise<T>): Promise<T> {
  return checkpointReconnect(identity(), ["tavily", "agentmail"], true, action);
}
export async function checkpointHostServiceReconnect<T>(
  service: "openai" | "chatgpt" | "brave" | "gmail" | "agent-inboxes", action: () => Promise<T>,
): Promise<T> {
  return checkpointReconnect(identity(), [service], false, action);
}
function safeEntry(root: string, name: string) {
  if (!name || path.isAbsolute(name) || name.split(/[\\/]/).some(part => !part || part === "." || part === "..")) {
    throw new Error("Invalid transfer entry.");
  }
  return path.join(root, name);
}
export async function restoreHostBundle(bundleFile: string, destination: string) {
  const host = identity();
  if (!host.transferKey) throw new Error("Pair this host first.");
  const bundle = fs.readFileSync(bundleFile);
  if (bundle.length > limit + 32) throw new Error("Transfer exceeds the local bundle size limit.");
  const remote = remoteCoordinator(host.coordinator);
  await hostCall(host, "restoreCheck", { hash: digest(bundle) });
  {
    const payload = JSON.parse(decrypt(bundle, host.transferKey).toString()) as {
      files: Array<[string, string]>; directories: string[]; privateFiles?: Array<[string, string]>; inboxIdentity?: unknown;
      evidence: unknown; services: string[]; businessState: string | null; performanceKey: string | null;
      serviceIdentities: unknown; businessIdentity: unknown; braveSettings: unknown;
    };
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-restore-"));
    try {
      const backup = path.join(temporary, "backup");
      fs.mkdirSync(backup, { mode: 0o700 });
      for (const name of payload.directories) fs.mkdirSync(safeEntry(backup, name), { recursive: true, mode: 0o700 });
      for (const [name, contents] of payload.files) {
        const file = safeEntry(backup, name);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, Buffer.from(contents, "base64"), { mode: 0o600, flag: "wx" });
      }
      // The authenticated, quiesced bundle is the current Sales evidence.
      // The restore verifier requires an independent evidence file when the
      // staging host has no current fleet.
      const sales = path.join(backup, "sales.db");
      const salesEvidence = path.join(temporary, "sales-evidence.db");
      const evidenceArgs: string[] = [];
      if (fs.existsSync(sales)) {
        fs.copyFileSync(sales, salesEvidence, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(salesEvidence, 0o600);
        evidenceArgs.push("--sales-evidence", salesEvidence, digest(fs.readFileSync(salesEvidence)));
      }
      await execute(process.execPath, [backupScript, "restore-fleet", backup, path.resolve(destination), ...evidenceArgs],
        { env: { ...process.env, ARCHIPELAGO_HOME: path.join(temporary, "empty-staging") } });
      for (const [name, contents] of payload.privateFiles ?? []) {
        if (!["browser/records.db", "agent-mail.db"].includes(name)) throw new Error("Invalid private transfer entry.");
        const file = safeEntry(destination, name);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, Buffer.from(contents, "base64"), { flag: "wx", mode: 0o600, flush: true });
      }
      restorePrivateState(payload.inboxIdentity ?? null, destination);
      restoreBusinessHostState(payload.businessState, destination);
      restoreHostServiceIdentities(payload.serviceIdentities, destination);
      restoreBusinessMcpHostIdentity(payload.businessIdentity, destination);
      restoreBraveHostSettings(payload.braveSettings, destination);
      if (payload.performanceKey !== null) {
        const key = Buffer.from(payload.performanceKey, "base64url");
        if (key.length !== 32 || key.toString("base64url") !== payload.performanceKey) throw new Error("Invalid performance evidence key.");
        fs.writeFileSync(path.join(destination, "worker-performance.key"), payload.performanceKey, { flag: "wx", mode: 0o600, flush: true });
      }
      if (JSON.stringify(evidence(destination)) !== JSON.stringify(payload.evidence)) throw new Error("Job or ledger evidence differs.");
      fs.writeFileSync(path.join(destination, "execution-host-required"), "1", { flag: "wx", mode: 0o600, flush: true });
      fs.writeFileSync(path.join(destination, "execution-host.json"),
        JSON.stringify({ ...host, ...(remote ? { directory: fs.realpathSync(destination) } : {}), requiredServices: payload.services }), { flag: "wx", mode: 0o600, flush: true });
      await hostCall(host, "restored", { hash: digest(bundle), destination: fs.realpathSync(destination),
        services: payload.services, metadata: metadataHashes(destination) });
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  }
}

export async function transferHost() {
  return hostCall(identity(), "transfer");
}
function cleanActivation() {
  if (!fs.existsSync(path.join(fleetDirectory(), "host-restore-manifest.json"))) return;
  for (const name of ["host-service-identities.json", "business-host-identity.json", "host-brave-settings.json", "agent-inbox-host-identity.json"]) {
    fs.rmSync(path.join(fleetDirectory(), name), { force: true });
  }
}
export async function activateHost() {
  const host = identity();
  if ((await hostCall(host, "check")).canDispatch) { cleanActivation(); return; }
  const req = await hostCall(host, "requirements");
  if (!fs.existsSync(path.join(fleetDirectory(), "restore-rehearsal.json")) &&
      !fs.existsSync(path.join(fleetDirectory(), "host-restore-manifest.json"))) throw new Error("A verified restored fleet is required.");
  verifyRestoredFiles(fleetDirectory(), req.sales, req.health);
  verifyHostServiceIdentities();
  if (host.requiredServices?.includes("agent-inboxes")) verifyInboxIdentity(fleetDirectory());
  requireReconnectedBusinessReconciled();
  if (!req.services || JSON.stringify(host.requiredServices) !== req.services ||
      JSON.stringify(metadataHashes(fleetDirectory())) !== req.metadata) throw new Error("Transfer service requirements or identity evidence changed.");
  const health = Object.values(connectionHealth());
  if (host.requiredServices?.some(id => id !== "agent-inboxes" && !health.some(c => c.id === id && c.state === "verified"))) throw new Error("Reconnect and verify required services before activation.");
  const marker = path.join(fleetDirectory(), "restore-rehearsal.json");
  if (fs.existsSync(marker)) fs.renameSync(marker, path.join(fleetDirectory(), "host-restore-manifest.json"));
  await hostCall(host, "arm");
  cleanActivation();
}

export async function cancelHandover() {
  await hostCall(identity(), "cancel");
  // The fleet remains paused until the owner explicitly resumes it.
}
