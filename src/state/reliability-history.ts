import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";

export type IncidentScope = "job-runtime" | "storage" | "dashboard" | "unknown";
export type ReliabilityIncident = {
  id: string;
  scope: IncidentScope;
  fingerprint: string;
  sourceDigest: string;
  buildIdentity: string;
  firstObservedAt: number;
  lastConfirmedAt: number;
  observationCount: number;
  evidenceKind: "observed-incident";
  reproductionKind?: "fixture";
  reproductionStatus?: "not-created" | "created" | "held";
  reproductionReason?: string | null;
  fixturePath?: string | null;
  fixtureAvailability?: "available" | "expired" | "missing" | "unsafe" | "unavailable";
};
export type ReliabilityHistory =
  | { availability: "available"; records: ReliabilityIncident[]; identityAvailability?: "unavailable" }
  | { availability: "unavailable" };

const storageDirectory = () => path.join(fleetDirectory(), "reliability");
const historyFile = () => path.join(storageDirectory(), "history.db");
const artifactDirectory = () => path.join(storageDirectory(), "artifacts");
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const scopes = new Set<IncidentScope>(["job-runtime", "storage", "dashboard", "unknown"]);
const buildPattern = /^mako@[A-Za-z0-9._+-]{1,80}$/;
const privateOpenFlags = fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY;
/** fixturePath of a 'created' row whose expired artifact was pruned. Empty rather than NULL to satisfy the table CHECK. */
const prunedFixturePath = "";

function isPrivateFile(file: string): boolean {
  try {
    const info = fs.lstatSync(file);
    return info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
  } catch { return false; }
}

function ensurePrivateFile(file: string) {
  fs.mkdirSync(storageDirectory(), { recursive: true, mode: 0o700 });
  const directory = fs.lstatSync(storageDirectory());
  if (!directory.isDirectory() || directory.uid !== process.getuid?.() || directory.isSymbolicLink())
    throw new Error("Reliability storage must be a private directory.");
  fs.chmodSync(storageDirectory(), 0o700);
  if ((fs.statSync(storageDirectory()).mode & 0o077) !== 0) throw new Error("Reliability storage must be private.");
  const fd = fs.openSync(file, privateOpenFlags, 0o600);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077))
      throw new Error("Reliability storage must be private.");
  } finally { fs.closeSync(fd); }
}

function openHistory(busyTimeoutMs = 50) {
  const file = historyFile();
  ensurePrivateFile(file);
  const db = new Database(file);
  try {
    db.pragma(`busy_timeout = ${busyTimeoutMs}`);
    db.pragma("journal_mode = DELETE");
    db.exec(`CREATE TABLE IF NOT EXISTS reliability_incidents (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK(scope IN ('job-runtime','storage','dashboard','unknown')),
      fingerprint TEXT NOT NULL,
      sourceDigest TEXT NOT NULL,
      buildIdentity TEXT NOT NULL,
      firstObservedAt INTEGER NOT NULL,
      lastConfirmedAt INTEGER NOT NULL,
      observationCount INTEGER NOT NULL CHECK(observationCount > 0),
      UNIQUE(scope, fingerprint, sourceDigest)
    );
    CREATE TABLE IF NOT EXISTS reliability_reproductions (
      id TEXT PRIMARY KEY,
      incidentId TEXT NOT NULL REFERENCES reliability_incidents(id),
      sourceDigest TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('created','held')),
      reason TEXT,
      fixturePath TEXT,
      createdAt INTEGER NOT NULL,
      expiresAt INTEGER,
      CHECK((status='created')=(fixturePath IS NOT NULL AND expiresAt IS NOT NULL))
    )`);
    return db;
  } catch (error) { db.close(); throw error; }
}

function validateObservation(input: {
  scope: IncidentScope; fingerprint: string; sourceDigest: string; buildIdentity: string; observedAt: number;
}) {
  if (!scopes.has(input.scope) || !digestPattern.test(input.fingerprint) || !digestPattern.test(input.sourceDigest) ||
      !buildPattern.test(input.buildIdentity) || !Number.isSafeInteger(input.observedAt) || input.observedAt <= 0)
    throw new Error("Incident observation is not safely classified.");
}

function rowToIncident(row: Record<string, unknown>): ReliabilityIncident {
  return {
    id: String(row.id), scope: row.scope as IncidentScope, fingerprint: String(row.fingerprint),
    sourceDigest: String(row.sourceDigest), buildIdentity: String(row.buildIdentity),
    firstObservedAt: Number(row.firstObservedAt), lastConfirmedAt: Number(row.lastConfirmedAt),
    observationCount: Number(row.observationCount),
    evidenceKind: "observed-incident",
    ...(row.reproductionStatus ? { reproductionKind: "fixture" as const,
      reproductionStatus: row.reproductionStatus as ReliabilityIncident["reproductionStatus"],
      reproductionReason: row.reproductionReason as string | null, fixturePath: (row.fixturePath || null) as string | null,
      ...(row.fixtureAvailability ? { fixtureAvailability: row.fixtureAvailability as ReliabilityIncident["fixtureAvailability"] } : {}) } : {}),
  };
}

function readFixtureAvailability(row: Record<string, unknown>, now = Date.now()): ReliabilityIncident["fixtureAvailability"] {
  if (row.reproductionStatus !== "created") return undefined;
  if (typeof row.expiresAt !== "number" || !Number.isSafeInteger(row.expiresAt)) return "unavailable";
  if (row.expiresAt <= now || row.fixturePath === prunedFixturePath) return "expired";
  if (typeof row.fixturePath !== "string") return "unsafe";
  const name = path.basename(row.fixturePath);
  if (!/^[0-9a-f-]{36}\.json$/.test(name) || row.fixturePath !== path.join("reliability", "artifacts", name)) return "unsafe";

  let directory: fs.Stats;
  try { directory = fs.lstatSync(artifactDirectory()); }
  catch (error) {
    return error && typeof error === "object" && "code" in error && error.code === "ENOENT" ? "missing" : "unavailable";
  }
  if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid?.() || (directory.mode & 0o077)) return "unsafe";

  try {
    const artifact = fs.lstatSync(path.join(artifactDirectory(), name));
    if (!artifact.isFile() || artifact.isSymbolicLink() || artifact.nlink !== 1 ||
        artifact.uid !== process.getuid?.() || (artifact.mode & 0o077)) return "unsafe";
    return "available";
  } catch (error) {
    return error && typeof error === "object" && "code" in error && error.code === "ENOENT" ? "missing" : "unavailable";
  }
}

export function readReliabilityHistory(): ReliabilityHistory {
  const file = historyFile();
  if (!fs.existsSync(storageDirectory())) return { availability: "available", records: [], ...(identityUnavailable ? { identityAvailability: "unavailable" as const } : {}) };
  try {
    const directory = fs.lstatSync(storageDirectory());
    if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid?.() || (directory.mode & 0o077))
      return { availability: "unavailable" };
    if (!fs.existsSync(file)) return { availability: "available", records: [] };
    if (!isPrivateFile(file)) return { availability: "unavailable" };
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const rows = db.prepare(`SELECT i.*,
        (SELECT status FROM reliability_reproductions r WHERE r.incidentId=i.id ORDER BY createdAt DESC, r.rowid DESC LIMIT 1) AS reproductionStatus,
        (SELECT reason FROM reliability_reproductions r WHERE r.incidentId=i.id ORDER BY createdAt DESC, r.rowid DESC LIMIT 1) AS reproductionReason,
        (SELECT fixturePath FROM reliability_reproductions r WHERE r.incidentId=i.id ORDER BY createdAt DESC, r.rowid DESC LIMIT 1) AS fixturePath,
        (SELECT expiresAt FROM reliability_reproductions r WHERE r.incidentId=i.id ORDER BY createdAt DESC, r.rowid DESC LIMIT 1) AS expiresAt
        FROM reliability_incidents i ORDER BY lastConfirmedAt DESC, id`).all() as Record<string, unknown>[];
      return { availability: "available", records: rows.map(row => rowToIncident({ ...row, fixtureAvailability: readFixtureAvailability(row) })),
        ...(identityUnavailable ? { identityAvailability: "unavailable" as const } : {}) };
    } finally { db.close(); }
  } catch { return { availability: "unavailable" }; }
}

export function observeIncident(input: {
  scope: IncidentScope; fingerprint: string; sourceDigest: string; buildIdentity: string; observedAt?: number;
}): ReliabilityIncident {
  const observation = { ...input, observedAt: input.observedAt ?? Date.now() };
  validateObservation(observation);
  const db = openHistory();
  try {
    const id = randomUUID();
    db.prepare(`INSERT INTO reliability_incidents
      (id,scope,fingerprint,sourceDigest,buildIdentity,firstObservedAt,lastConfirmedAt,observationCount)
      VALUES (@id,@scope,@fingerprint,@sourceDigest,@buildIdentity,@observedAt,@observedAt,1)
      ON CONFLICT(scope,fingerprint,sourceDigest) DO UPDATE SET
        buildIdentity=excluded.buildIdentity,
        lastConfirmedAt=MAX(reliability_incidents.lastConfirmedAt,excluded.lastConfirmedAt),
        observationCount=reliability_incidents.observationCount+1`).run({ ...observation, id });
    const row = db.prepare(`SELECT * FROM reliability_incidents WHERE scope=? AND fingerprint=? AND sourceDigest=?`)
      .get(observation.scope, observation.fingerprint, observation.sourceDigest) as Record<string, unknown>;
    return rowToIncident(row);
  } finally { db.close(); }
}

const sourceExtensions = new Set([".ts", ".js", ".mjs", ".cjs", ".json", ".css", ".html", ".svg", ".yaml", ".yml", ".sql", ".sh", ".py"]);

function sourceFiles(directory: string): string[] {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) return [];
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return entry.isFile() && sourceExtensions.has(path.extname(entry.name)) ? [file] : [];
  });
}

export function installedSourceIdentity(root?: string, runtime?: string): { sourceDigest: string; buildIdentity: string } | undefined {
  try {
    const runtimeFile = runtime ?? fileURLToPath(import.meta.url);
    const packageRoot = root ?? path.resolve(path.dirname(runtimeFile), "../..");
    const packageFile = path.join(packageRoot, "package.json");
    if (!fs.existsSync(packageFile)) return undefined;
    const manifest = JSON.parse(fs.readFileSync(packageFile, "utf8")) as { version?: unknown };
    if (typeof manifest.version !== "string" || !/^[A-Za-z0-9.+-]{1,80}$/.test(manifest.version)) return undefined;
    const candidates = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ...["src", "dist", "packages/cli/src", "packages/cli/dist"]
      .flatMap(directory => sourceFiles(path.join(packageRoot, directory)).map(file => path.relative(packageRoot, file)))];
    const files = [...new Set(candidates.filter(relative => fs.existsSync(path.join(packageRoot, relative))))].sort();
    if (!files.some(relative => path.resolve(packageRoot, relative) === path.resolve(runtimeFile)) || files.length < 2) return undefined;
    const hash = createHash("sha256");
    for (const relative of files) {
      const file = path.join(packageRoot, relative);
      hash.update(relative).update("\0").update(fs.readFileSync(file)).update("\0");
    }
    return { sourceDigest: "sha256:" + hash.digest("hex"), buildIdentity: `mako@${manifest.version}` };
  } catch { return undefined; }
}

let identityUnavailable = false;
let cachedIdentity: { sourceDigest: string; buildIdentity: string } | undefined;
let identityResolved = false;

/** Category-level fingerprint; it deliberately omits the Job ID and raw error text. */
/** Record only a safe failure class from existing local Job evidence. Never include the Job error or ID. */
export function observeJobFailure(
  kind: "auth" | "budget" | "usage" | "transport" | "limit" | "definitive-throttle" | "internal" | "recovery" | "permission" | "provider" | "timeout" | null,
  origin: "before-start" | "execution-fail" | "execution-retry" | "execution-pause" | "execution-recovery",
  resolveIdentity: () => { sourceDigest: string; buildIdentity: string } | undefined = installedSourceIdentity,
): void {
  try {
    // Fingerprints use only stable failure classes and transition types, never raw Job error text.
    if (resolveIdentity !== installedSourceIdentity) {
      cachedIdentity = resolveIdentity();
      identityResolved = true;
    } else if (!identityResolved) {
      cachedIdentity = installedSourceIdentity();
      identityResolved = true;
    }
    const identity = cachedIdentity;
    if (!identity) {
      identityUnavailable = true;
      identityResolved = false;
      return;
    }
    identityUnavailable = false;
    const fingerprint = "sha256:" + createHash("sha256").update(`job-runtime:${origin}:${kind ?? "internal"}`).digest("hex");
    const incident = observeIncident({ scope: "job-runtime", fingerprint, ...identity });
    classifyObservedIncident(incident, kind ?? "internal");
  } catch { /* Reliability observation cannot change the Job transition result. */ }
}

/**
 * Passive caller for synthetic reproduction. It runs only on the Job failure write path, never on reads.
 * An incident identity is classified once while its decision is current: later identical observations reuse it,
 * so repeated failures add no artifacts. A failure after the fixture was pruned is classified afresh. Only typed failure classes reach the fixture; others are held.
 * The decision check and its write share one IMMEDIATE transaction on one connection, so concurrent
 * processes observing the same incident cannot both decide "undecided" and create duplicate fixtures.
 */
function classifyObservedIncident(incident: ReliabilityIncident, failureKind: string): void {
  const db = openHistory(decisionBusyTimeoutMs);
  const written: WrittenArtifact = {};
  try {
    db.transaction(() => {
      const decided = db.prepare("SELECT 1 FROM reliability_reproductions WHERE incidentId=? AND fixturePath IS NOT ? LIMIT 1")
        .get(incident.id, prunedFixturePath);
      if (decided) return;
      if (!safeFailureKinds.has(failureKind)) {
        insertHeld(db, incident.id, incident.sourceDigest, "failure-class-not-reproducible", Date.now());
        return;
      }
      reproduceInTransaction(db, {
        incidentId: incident.id, sourceDigest: incident.sourceDigest, synthetic: true,
        evidence: { scope: incident.scope, failureKind },
      }, written);
    }).immediate();
  } catch (error) {
    if (written.file) fs.rmSync(written.file, { force: true });
    throw error;
  } finally { db.close(); }
}

const sensitiveKey = /customer|prompt|credential|secret|account|payment|path|content|email|token|password|authorization/i;
const safeFailureKinds = new Set(["internal", "permission", "provider", "timeout"]);
const safeScopes = new Set<IncidentScope>(["job-runtime", "storage", "dashboard", "unknown"]);

function classifyFixture(evidence: unknown): { status: "safe"; fields: Record<string, string> } | { status: "held"; reason: string } {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return { status: "held", reason: "unclassified-evidence" };
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(evidence)) {
    if (sensitiveKey.test(key)) continue;
    if (key === "scope" && typeof value === "string" && safeScopes.has(value as IncidentScope)) fields.scope = value;
    else if (key === "failureKind" && typeof value === "string" && safeFailureKinds.has(value)) fields.failureKind = value;
    else return { status: "held", reason: "unclassified-field" };
  }
  if (!fields.scope || !fields.failureKind) return { status: "held", reason: "incomplete-safe-fixture" };
  return { status: "safe", fields };
}

export type ReproductionResult =
  | { status: "held"; reason: string }
  | { status: "created"; artifact: { path: string; incidentId: string; sourceDigest: string; createdAt: number; expiresAt: number; label: "fixture" } };

/**
 * Remove only expired, owner-private fixture artifacts recorded by this store. Each record stays as pathless
 * expired metadata, so history still reports the fixture as expired and later runs skip it.
 */
export function pruneExpiredSyntheticArtifacts(now = Date.now()): number {
  const file = historyFile();
  if (!fs.existsSync(file) || !isPrivateFile(file) || !Number.isSafeInteger(now)) return 0;
  let db: Database.Database;
  try {
    db = new Database(file, { fileMustExist: true });
    db.pragma(`busy_timeout = ${decisionBusyTimeoutMs}`);
  } catch { return 0; }
  let removed = 0;
  try {
    const rows = db.prepare(`SELECT id,fixturePath FROM reliability_reproductions
      WHERE status='created' AND fixturePath<>? AND expiresAt<=?`).all(prunedFixturePath, now) as { id: string; fixturePath: string }[];
    const directory = artifactDirectory();
    let info: fs.Stats;
    try { info = fs.lstatSync(directory); } catch { return 0; }
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || (info.mode & 0o077)) return 0;
    for (const row of rows) {
      const name = path.basename(row.fixturePath);
      if (!/^[0-9a-f-]{36}\.json$/.test(name) || row.fixturePath !== path.join("reliability", "artifacts", name)) continue;
      const target = path.join(directory, name);
      let gone = false;
      try {
        const artifact = fs.lstatSync(target);
        if (!artifact.isFile() || artifact.isSymbolicLink() || artifact.nlink !== 1 ||
            artifact.uid !== process.getuid?.() || (artifact.mode & 0o077)) continue;
        fs.unlinkSync(target);
        removed++;
        gone = true;
      } catch (error) {
        gone = Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
      }
      if (gone) db.prepare("UPDATE reliability_reproductions SET fixturePath=? WHERE id=?").run(prunedFixturePath, row.id);
    }
    return removed;
  } catch { return removed; }
  finally { db.close(); }
}

type ReproductionInput = { incidentId: string; sourceDigest: string; evidence: unknown; synthetic: true; now?: number };
/** Artifact written by the current transaction; cleared once its row is the only record that matters. */
type WrittenArtifact = { file?: string };
const decisionBusyTimeoutMs = 2_000;

/** A new decision replaces pruned metadata, so an incident does not gather one record per expiry cycle. */
function dropPrunedRecords(db: Database.Database, incidentId: string) {
  db.prepare("DELETE FROM reliability_reproductions WHERE incidentId=? AND fixturePath=?").run(incidentId, prunedFixturePath);
}

function insertHeld(db: Database.Database, incidentId: string, sourceDigest: string, reason: string, createdAt: number) {
  dropPrunedRecords(db, incidentId);
  db.prepare(`INSERT INTO reliability_reproductions(id,incidentId,sourceDigest,status,reason,createdAt)
    VALUES(?,?,?,'held',?,?)`).run(randomUUID(), incidentId, sourceDigest, reason, createdAt);
}

/**
 * Decides and, when safe, writes one fixture. The caller must own the IMMEDIATE transaction on `db`, so the
 * decision row and any fixture commit together. `written` reports a created file so the caller can remove it
 * if the transaction fails to commit.
 */
function reproduceInTransaction(db: Database.Database, input: ReproductionInput, written: WrittenArtifact): ReproductionResult {
  if (!/^[a-z0-9-]{1,64}$/.test(input.incidentId) || !digestPattern.test(input.sourceDigest))
    return { status: "held", reason: "incident-identity-unavailable" };
  const classified = classifyFixture(input.evidence);
  const createdAt = input.now ?? Date.now();
  if (!Number.isSafeInteger(createdAt) || createdAt <= 0 || createdAt > Date.now() + 60_000)
    return { status: "held", reason: "fixture-time-unavailable" };
  const incident = db.prepare("SELECT id,sourceDigest,scope FROM reliability_incidents WHERE id=?").get(input.incidentId) as
    { id: string; sourceDigest: string; scope: IncidentScope } | undefined;
  if (!incident || incident.sourceDigest !== input.sourceDigest)
    return { status: "held", reason: "incident-identity-unavailable" };
  const hold = (reason: string): ReproductionResult => {
    insertHeld(db, input.incidentId, input.sourceDigest, reason, createdAt);
    return { status: "held", reason };
  };
  if (classified.status === "held") return hold(classified.reason);
  if (classified.fields.scope !== incident.scope) return hold("incident-scope-mismatch");
  const expiresAt = createdAt + 7 * 24 * 60 * 60 * 1000;
  const directory = artifactDirectory();
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) {
      return hold("artifact-storage-unavailable");
    }
  }
  try {
    const directoryInfo = fs.lstatSync(directory);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() || directoryInfo.uid !== process.getuid?.())
      throw new Error("unsafe artifact directory");
    fs.chmodSync(directory, 0o700);
    if ((fs.statSync(directory).mode & 0o077) !== 0) throw new Error("artifact directory is not private");
  } catch {
    return hold("artifact-storage-unavailable");
  }
  const name = `${randomUUID()}.json`;
  const relativePath = path.join("reliability", "artifacts", name);
  const file = path.join(directory, name);
  const data = JSON.stringify({ incidentId: input.incidentId, sourceDigest: input.sourceDigest,
    createdAt, expiresAt, label: "fixture", evidence: classified.fields });
  try {
    const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
    written.file = file;
    try { fs.writeFileSync(fd, data, "utf8"); } finally { fs.closeSync(fd); }
    dropPrunedRecords(db, input.incidentId);
    db.prepare(`INSERT INTO reliability_reproductions(id,incidentId,sourceDigest,status,fixturePath,createdAt,expiresAt)
      VALUES(?,?,?,'created',?,?,?)`).run(randomUUID(), input.incidentId, input.sourceDigest, relativePath, createdAt, expiresAt);
  } catch {
    // Remove only a file this call created; an O_EXCL collision belongs to someone else.
    if (written.file === file) fs.rmSync(file, { force: true });
    written.file = undefined;
    return hold("artifact-storage-unavailable");
  }
  return { status: "created", artifact: { path: relativePath, incidentId: input.incidentId,
    sourceDigest: input.sourceDigest, createdAt, expiresAt, label: "fixture" } };
}

export function prepareSyntheticReproduction(input: ReproductionInput): ReproductionResult {
  if (input.synthetic !== true) return { status: "held", reason: "synthetic-fixture-required" };
  const db = openHistory(decisionBusyTimeoutMs);
  const written: WrittenArtifact = {};
  try {
    return db.transaction(() => reproduceInTransaction(db, input, written)).immediate();
  } catch (error) {
    if (written.file) fs.rmSync(written.file, { force: true });
    throw error;
  } finally { db.close(); }
}
