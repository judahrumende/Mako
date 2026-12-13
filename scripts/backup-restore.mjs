import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { redactTeamRequests } from "./team-request-privacy.mjs";

function openVerified(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  if (db.pragma("integrity_check", { simple: true }) !== "ok") {
    db.close();
    throw new Error(`Integrity check failed: ${file}`);
  }
  return db;
}

async function snapshotDatabase(source, target, fleetPath) {
  const db = openVerified(source);
  try {
    await db.backup(target);
  } finally {
    db.close();
  }
  fs.chmodSync(target, 0o600);
  const snapshot = new Database(target, { fileMustExist: true });
  try {
    snapshot.pragma("journal_mode = DELETE");
    if (!fleetPath) redactTeamRequests(snapshot);
    else if (fleetPath === "teams.db") redactTeamRequests(snapshot, "ledger");
    else if (path.basename(fleetPath) === "state.db") redactTeamRequests(snapshot, "agent");
  } finally {
    snapshot.close();
  }
  openVerified(target).close();
}

const manifestName = "backup-manifest.json";
const fleetFiles = [
  "automation.paused", "connectivity.db", "commercial-pilot.db", "key-assignments.db", "operating-mandate.db", "teams.db",
  "manual-finance.db", "onlinepay.db", "revenue-goals.db", "skill-roles.json", "sales.db", "research.db", "ordinary-mail.db",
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

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function fleetManifest(root, entries) {
  const files = [];
  for (const entry of entries) {
    if (entry.kind === "directory") {
      files.push(entry);
      continue;
    }
    files.push({ ...entry, sha256: await sha256(path.join(root, entry.path)) });
  }
  return { version: 1, entries: files };
}

function isSalesDatabase(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_schema WHERE type='table'
      AND name IN ('sales_leads','sales_suppressed','sales_removals')`).get());
  } finally {
    db.close();
  }
}

async function verifySalesRetention(restored, source, evidence) {
  const home = process.env.ARCHIPELAGO_HOME;
  const current = home && path.join(home, "sales.db");
  const currentInfo = current ? fs.lstatSync(current, { throwIfNoEntry: false }) : undefined;
  if (!fs.existsSync(restored)) {
    if (!currentInfo && !evidence) return;
    throw new Error("Backup lacks current Sales records. Check removals and opt-outs.");
  }
  if (!isSalesDatabase(restored)) throw new Error("Expected a Sales database.");
  if (evidence) {
    if (currentInfo) throw new Error("Use the current fleet instead of recovery evidence.");
    const info = fs.lstatSync(evidence.file);
    const candidate = fs.statSync(source);
    if (!info.isFile() || (info.dev === candidate.dev && info.ino === candidate.ino)) {
      throw new Error("Supply an independent Sales snapshot.");
    }
    const proof = path.join(path.dirname(restored), ".sales-evidence");
    fs.copyFileSync(evidence.file, proof, fs.constants.COPYFILE_EXCL);
    try {
      if (await sha256(proof) !== evidence.digest) {
        throw new Error("Sales evidence failed the digest or database check.");
      }
      compareSalesRetention(proof, restored);
    } finally {
      fs.unlinkSync(proof);
    }
    return;
  }
  if (!currentInfo?.isFile() || fs.realpathSync(current) === fs.realpathSync(source)) {
    throw new Error("Set ARCHIPELAGO_HOME to the current fleet to check Sales removals and opt-outs.");
  }
  compareSalesRetention(current, restored);
}

function compareSalesRetention(current, restored) {
  const db = openVerified(current);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sales_suppressed'").get()) {
      throw new Error("Current Sales evidence lacks the opt-out register.");
    }
    db.prepare("ATTACH DATABASE ? AS snapshot").run(restored);
    const tables = ["sales_removals", "sales_suppressed", "sales_removed_messages", "sales_removed_threads", "sales_removed_evidence"];
    for (const table of tables) {
      if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table)) continue;
      if (!db.prepare(`SELECT 1 FROM main.${table} LIMIT 1`).get()) continue;
      if (!db.prepare("SELECT 1 FROM snapshot.sqlite_schema WHERE type='table' AND name=?").get(table) ||
          db.prepare(`SELECT * FROM main.${table} EXCEPT SELECT * FROM snapshot.${table} LIMIT 1`).get()) {
        throw new Error("Backup lacks current Sales removals or opt-outs. Use a newer backup.");
      }
    }
  } finally {
    db.close();
  }
}

async function copyFleet(command, source, target, evidence) {
  if (!fs.lstatSync(path.resolve(source)).isDirectory()) throw new Error("Fleet source must be a directory.");
  const root = fs.realpathSync(source);
  const destination = path.join(fs.realpathSync(path.dirname(path.resolve(target))), path.basename(path.resolve(target)));
  const relative = path.relative(root, destination);
  if (!relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))) {
    throw new Error("Fleet destination must be outside the source.");
  }
  if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw new Error(`Destination already exists: ${destination}`);
  const entries = fleetEntries(root);
  const restoring = command === "restore-fleet";
  let expectedManifest;
  if (restoring) {
    const file = path.join(root, manifestName);
    if (!fs.lstatSync(file).isFile()) throw new Error("Fleet backup has no regular manifest file.");
    expectedManifest = JSON.parse(fs.readFileSync(file, "utf8"));
  } else if (!entries.some(entry => entry.path === "agents" || entry.kind === "sqlite")) {
    throw new Error("Source has no Archipelago fleet state.");
  }

  const temporary = fs.mkdtempSync(path.join(path.dirname(destination), ".archipelago-fleet-"));
  try {
    for (const entry of entries) {
      const input = path.join(root, entry.path);
      const output = path.join(temporary, entry.path);
      if (entry.kind === "directory") {
        fs.mkdirSync(output, { mode: 0o700 });
      } else if (entry.kind === "sqlite" && !restoring) {
        await snapshotDatabase(input, output, entry.path);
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
      await verifySalesRetention(path.join(temporary, "sales.db"), path.join(root, "sales.db"), evidence);
      fs.writeFileSync(path.join(temporary, "restored-host.pending"), "", { mode: 0o600, flag: "wx" });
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

async function main([command, source, target, ...options]) {
  let evidence;
  if (options.length) {
    const [flag, file, digest] = options;
    if (!["restore", "restore-fleet"].includes(command) || flag !== "--sales-evidence" || options.length !== 3) {
      throw new Error("Only restore and restore-fleet accept --sales-evidence FILE SHA256.");
    }
    evidence = { file, digest };
  }
  if (command === "verify" && source && !target) {
    openVerified(source).close();
    console.log("SQLite integrity check passed.");
    return;
  }
  if ((command === "backup-fleet" || command === "restore-fleet") && source && target) {
    await copyFleet(command, source, target, evidence);
    return;
  }
  if ((command !== "backup" && command !== "restore") || !source || !target) {
    throw new Error("Use backup|restore|backup-fleet|restore-fleet SOURCE NEW_DESTINATION or verify SOURCE.");
  }
  const destination = path.resolve(target);
  const temporary = fs.mkdtempSync(path.join(path.dirname(destination), ".archipelago-snapshot-"));
  const copy = path.join(temporary, "state.db");
  try {
    await snapshotDatabase(source, copy);
    if (command === "restore" && (evidence || isSalesDatabase(copy) || path.basename(destination) === "sales.db")) {
      await verifySalesRetention(copy, source, evidence);
    }
    fs.linkSync(copy, destination);
    console.log(destination);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
