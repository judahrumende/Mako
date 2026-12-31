import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

function openVerified(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  if (db.pragma("integrity_check", { simple: true }) !== "ok") {
    db.close();
    throw new Error(`Integrity check failed: ${file}`);
  }
  return db;
}

export async function snapshotDatabase(source, target) {
  const db = openVerified(source);
  try {
    await db.backup(target);
  } finally {
    db.close();
  }
  fs.chmodSync(target, 0o600);
  const snapshot = new Database(target, { fileMustExist: true });
  try {
    // Classify the completed copy, not the source before its asynchronous
    // backup. A newer schema can be committed while backup() is in progress.
    const agentState = isSupportedAgentStateDatabase(snapshot);
    // Agent state is reopened by the concurrent dashboard and Worker paths.
    // Keep portable snapshots in WAL mode so a restored fleet is ready for
    // concurrent readers and writers before its first application open.
    snapshot.pragma(agentState ? "journal_mode = WAL" : "journal_mode = DELETE");
  } finally {
    snapshot.close();
  }
  openVerified(target).close();
}

const manifestName = "backup-manifest.json";
// Keep aligned with SCHEMA_VERSION in src/state/schema.ts.
const supportedAgentSchemaVersion = 17;
const fleetFiles = [
  "automation.paused", "commercial-operation.db", "commercial-pilot.db", "key-assignments.db",
  "manual-finance.db", "onlinepay.db", "revenue-goals.db", "skill-roles.json", "sales.db", "research.db", "ordinary-mail.db", "doop-allocations.db",
];
const agentFiles = ["agent.json", "state.db", "bank-orders.db", "report-offer.json"];

function fleetEntries(root) {
  const entries = [];
  const stat = name => fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });
  function add(name, kind) {
    const info = stat(name);
    if (!info) return false;
    if (kind === "directory" ? !info.isDirectory() : !info.isFile()) {
      throw new Error(`Expected a regular ${kind === "directory" ? "directory" : "file"}: ${name}`);
    }
    entries.push({ path: name, kind });
    return true;
  }
  const children = name => fs.readdirSync(path.join(root, name)).sort().map(child => path.join(name, child));
  function tree(name) {
    if (!add(name, "directory")) return;
    for (const child of children(name)) {
      if (stat(child)?.isDirectory()) tree(child);
      else add(child, "file");
    }
  }
  for (const name of fleetFiles) add(name, name.endsWith(".db") ? "sqlite" : "file");
  tree("skills");
  if (add("agents", "directory")) {
    for (const agent of children("agents")) {
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(path.basename(agent))) continue;
      add(agent, "directory");
      for (const name of agentFiles) {
        const exists = add(path.join(agent, name), name.endsWith(".db") ? "sqlite" : "file");
        if (!exists && (name === "agent.json" || name === "state.db")) {
          throw new Error(`Missing required fleet file: ${path.join(agent, name)}`);
        }
      }
      tree(path.join(agent, "workspace"));
    }
  }
  return entries;
}

function schemaVersion(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version'").get()) return 0;
  return db.prepare("SELECT MAX(version) AS version FROM schema_version").get()?.version ?? 0;
}

function isSupportedAgentStateDatabase(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('identity','agent_jobs')").all();
  return tables.length === 2 && schemaVersion(db) <= supportedAgentSchemaVersion;
}

function normalizeRestoredAgentState(file) {
  // The temporary restore tree is private to this restore process and has no
  // app owner yet, so WAL normalization cannot race a runtime schema upgrade.
  const preflight = new Database(file, { readonly: true, fileMustExist: true });
  let version;
  try { version = schemaVersion(preflight); }
  finally { preflight.close(); }
  if (version > supportedAgentSchemaVersion) return;

  const db = new Database(file, { fileMustExist: true });
  try {
    if (schemaVersion(db) <= supportedAgentSchemaVersion) db.pragma("journal_mode = WAL");
  } finally {
    db.close();
  }
}

async function fleetManifest(root, entries) {
  const files = [];
  for (const entry of entries) {
    if (entry.kind === "directory") {
      files.push(entry);
      continue;
    }
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(path.join(root, entry.path))) hash.update(chunk);
    files.push({ ...entry, sha256: hash.digest("hex") });
  }
  return { version: 1, entries: files };
}

async function preflightFleetBackup(source) {
  const root = fs.realpathSync(source);
  if (!fs.lstatSync(root).isDirectory()) throw new Error("Fleet backup must be a directory.");
  const manifestFile = path.join(root, manifestName);
  if (!fs.lstatSync(manifestFile, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Fleet backup has no regular manifest file.");
  }
  const expectedManifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  const entries = fleetEntries(root);
  if (!entries.some(entry => entry.path === "agents" || entry.kind === "sqlite")) {
    throw new Error("Fleet backup has no Archipelago fleet state.");
  }
  const actualManifest = await fleetManifest(root, entries);
  if (!isDeepStrictEqual(expectedManifest, actualManifest)) throw new Error("Fleet backup does not match its manifest.");
  for (const entry of entries) {
    if (entry.kind === "sqlite") openVerified(path.join(root, entry.path)).close();
  }
  return {
    restoreCandidate: "VALID",
    handover: "HOLD",
    blockers: [
      "Owner authorization is not recorded in the fleet backup.",
      "No remote executor fence can be verified from local backup data.",
      "External effects require source-side reconciliation before handover.",
      "The unsigned manifest establishes consistency, not backup provenance.",
    ],
  };
}

async function copyFleet(command, source, target) {
  if (!fs.lstatSync(path.resolve(source)).isDirectory()) throw new Error("Fleet source must be a directory.");
  const root = fs.realpathSync(source);
  const destination = path.join(fs.realpathSync(path.dirname(path.resolve(target))), path.basename(path.resolve(target)));
  const relative = path.relative(root, destination);
  if (!relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))) {
    throw new Error("Fleet destination must be outside the source.");
  }
  if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw new Error(`Destination already exists: ${destination}`);
  const entries = fleetEntries(root);
  if (!entries.some(entry => entry.path === "agents" || entry.kind === "sqlite")) {
    throw new Error("Source has no Archipelago fleet state.");
  }
  const restoring = command === "restore-fleet";
  let expectedManifest;
  if (restoring) {
    const file = path.join(root, manifestName);
    if (!fs.lstatSync(file).isFile()) throw new Error("Fleet backup has no regular manifest file.");
    expectedManifest = JSON.parse(fs.readFileSync(file, "utf8"));
  }

  const temporary = fs.mkdtempSync(path.join(path.dirname(destination), ".archipelago-fleet-"));
  try {
    for (const entry of entries) {
      const input = path.join(root, entry.path);
      const output = path.join(temporary, entry.path);
      if (entry.kind === "directory") {
        fs.mkdirSync(output, { mode: 0o700 });
      } else if (entry.kind === "sqlite" && !restoring) {
        await snapshotDatabase(input, output);
        if (entry.path === "commercial-operation.db") {
          // Carry the original timeline across restores, never active permission.
          const operation = new Database(output, { fileMustExist: true });
          try {
            operation.exec("UPDATE operation SET enabled=0,binding='',report=NULL; UPDATE decisions SET binding=''");
          } finally { operation.close(); }
        }
      } else {
        fs.copyFileSync(input, output, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(output, 0o600);
      }
    }
    const manifest = await fleetManifest(temporary, entries);
    if (restoring) {
      if (!isDeepStrictEqual(expectedManifest, manifest)) throw new Error("Fleet backup does not match its manifest.");
      for (const entry of entries) {
        if (entry.kind === "sqlite") openVerified(path.join(temporary, entry.path)).close();
      }
      for (const entry of entries) {
        if (entry.kind === "sqlite" && /^agents\/[^/]+\/state\.db$/.test(entry.path)) {
          normalizeRestoredAgentState(path.join(temporary, entry.path));
        }
      }
    } else {
      fs.writeFileSync(path.join(temporary, manifestName), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
    }
    fs.mkdirSync(destination, { mode: 0o700 });
    try {
      fs.renameSync(temporary, destination);
    } catch (error) {
      fs.rmdirSync(destination);
      throw error;
    }
    console.log(destination);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

async function main([command, source, target]) {
  if (command === "preflight-fleet" && source && !target) {
    console.log(JSON.stringify(await preflightFleetBackup(source), null, 2));
    return;
  }
  if (command === "verify" && source && !target) {
    openVerified(source).close();
    console.log("SQLite integrity check passed.");
    return;
  }
  if ((command === "backup-fleet" || command === "restore-fleet") && source && target) {
    await copyFleet(command, source, target);
    return;
  }
  if ((command !== "backup" && command !== "restore") || !source || !target) {
    throw new Error("Use backup|restore|backup-fleet|restore-fleet SOURCE NEW_DESTINATION, preflight-fleet BACKUP, or verify DATABASE.");
  }
  const destination = path.resolve(target);
  const temporary = fs.mkdtempSync(path.join(path.dirname(destination), ".archipelago-snapshot-"));
  const copy = path.join(temporary, "state.db");
  try {
    await snapshotDatabase(source, copy);
    fs.linkSync(copy, destination);
    console.log(destination);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
