import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { withFleetLock } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { operationStore } from "./commercial-store.js";

export const competitorLimits = Object.freeze({
  businessUrls: 20,
  fleetUrls: 100,
  timeoutMs: 10_000,
  responseBytes: 1_048_576,
  snapshotRetentionMs: 90 * 86_400_000,
  staleAfterMs: 36 * 3_600_000,
  alertLifetimeMs: 72 * 3_600_000,
  retryLimitPerDay: 1,
  historyReadLimit: 4_000,
});

export type CompetitorSourceState = "watching" | "unavailable" | "stale" | "incomparable" | "revoked";

export type CompetitorSource = {
  id: string;
  url: string;
  purpose: CompetitorSourceGrant;
  revision: number;
  state: CompetitorSourceState;
  grantedAt: number;
  revokedAt: number | null;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastErrorCode: string | null;
};

export type CompetitorOfferFacts = {
  publisher: string;
  service: string;
  price: string;
  currency: string;
  market: string | null;
  segment: string | null;
  unit: string | null;
  term: string | null;
  eligibility: string | null;
  availability: string | null;
  tax: string | null;
  delivery: string | null;
  fees: string | null;
  publishedFrom: string | null;
  publishedUntil: string | null;
};

export type CompetitorSnapshot = {
  id: string;
  sourceId: string;
  grantRevision: number;
  capturedAt: number;
  digest: string;
  facts: CompetitorOfferFacts | null;
  comparisonState: "comparable" | "incomparable" | "unchanged" | "changed" | "candidate" | "confirming";
  reason: string | null;
};

export type CompetitorAlert = {
  id: string;
  sourceId: string;
  sourceRevision: number;
  state: "confirming" | "candidate" | "expired" | "withdrawn";
  firstSeenAt: number;
  lastSeenAt: number;
  expiresAt: number;
  movementPercent: number;
  sourceFacts: { before: CompetitorOfferFacts; after: CompetitorOfferFacts };
  evidence: { beforeCapturedAt: number; afterCapturedAt: number; beforeDigest: string; afterDigest: string };
  inference: { thresholdPercent: 10; directSnapshots: 2; minimumSeparationMs: number };
};

export type StoredCompetitorSource = Omit<CompetitorSource, "state"> & {
  enabled: number;
  attemptDay: string | null;
  attemptsToday: number;
  retryAt: number | null;
  nextScheduledAt: number;
};

export type CompetitorSourceGrant = "official-public-offer-page";

type SnapshotRow = Omit<CompetitorSnapshot, "facts"> & {
  grantRevision: number;
  publisher: string;
  offerName: string;
  price: string;
  currency: string;
  publishedFrom: string | null;
  publishedUntil: string | null;
  factsJson: string | null;
};

type AlertRow = Omit<CompetitorAlert, "sourceFacts" | "evidence" | "inference"> & {
  baselineSnapshotId: string;
  latestSnapshotId: string;
  reason: string;
};

const urlDigest = (url: string) => createHash("sha256").update(url).digest("hex");
const hasTable = (db: Database.Database, name: string) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);

const awstFormatter = new Intl.DateTimeFormat("en-AU", {
  timeZone: "Australia/Perth", year: "numeric", month: "2-digit", day: "2-digit",
});
function perthDate(now: number): { key: string; year: number; month: number; day: number } {
  const parts = Object.fromEntries(awstFormatter.formatToParts(now).map(part => [part.type, part.value]));
  return { key: `${parts.year}-${parts.month}-${parts.day}`, year: Number(parts.year), month: Number(parts.month), day: Number(parts.day) };
}
export function nextCompetitorCheckAt(now: number): number {
  const local = perthDate(now);
  const todayAtSix = Date.UTC(local.year, local.month - 1, local.day, -2);
  return todayAtSix > now ? todayAtSix : todayAtSix + 86_400_000;
}
function nextPerthMidnight(now: number): number {
  const local = perthDate(now);
  const midnight = Date.UTC(local.year, local.month - 1, local.day, -8);
  return midnight > now ? midnight : midnight + 86_400_000;
}

export function validateCompetitorSourceUrl(input: string): string {
  if (typeof input !== "string" || !input.trim() || input.length > 2048) throw new Error("Enter one exact public HTTPS page.");
  const raw = input.trim();
  const rawPath = /^https:\/\/[^/?#]+([^?#]*)/i.exec(raw)?.[1] ?? "/";
  if (/%25/i.test(rawPath)) throw new Error("Use the exact page path without nested encoding.");
  if (rawPath.split("/").some(part => {
    let decoded = part;
    for (let pass = 0; pass < 4; pass++) {
      try {
        const next = decodeURIComponent(decoded);
        if (next === decoded) break;
        decoded = next;
      } catch { return true; }
    }
    return [".", ".."].includes(decoded) || /[\\/\u0000-\u001f\u007f]/.test(decoded);
  })) throw new Error("Use the exact page path without traversal segments.");
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Enter one exact public HTTPS page."); }
  const originalHost = url.hostname.toLowerCase();
  const host = originalHost.endsWith(".") ? originalHost.slice(0, -1) : originalHost;
  if (host !== originalHost) url.hostname = host;
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.port ||
      !host.includes(".") || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") ||
      /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":")) {
    throw new Error("Use one exact public HTTPS page without credentials, a fragment, or a private address.");
  }
  url.pathname = url.pathname.replace(/%([0-9a-f]{2})/gi, (escape, hex: string) => {
    const decoded = String.fromCharCode(Number.parseInt(hex, 16));
    return /^[A-Za-z0-9\-._~]$/.test(decoded) ? decoded : escape.toUpperCase();
  });
  if (url.pathname.split("/").some(part => part === "." || part === "..")) throw new Error("Use the exact page path without traversal segments.");
  return url.href;
}

function ownerFleetDirectory(directory = fleetDirectory()): string {
  const businessId = basename(directory);
  const businesses = dirname(directory);
  return basename(businesses) === "businesses" && /^[a-f0-9]{64}$/.test(businessId)
    ? dirname(businesses) : resolve(directory);
}

function businessDirectories(owner: string): string[] {
  const directories = [owner];
  const children = join(owner, "businesses");
  if (!existsSync(children)) return directories;
  if (!lstatSync(children).isDirectory()) throw new Error("Could not verify the fleet source limit.");
  for (const name of readdirSync(children)) {
    if (!/^[a-f0-9]{64}$/.test(name)) continue;
    const directory = join(children, name);
    const stat = lstatSync(directory);
    if (stat.isSymbolicLink()) throw new Error("Could not verify the fleet source limit.");
    if (!stat.isDirectory()) continue;
    directories.push(directory);
  }
  return directories;
}

function tableCount(directory: string): number {
  const file = join(directory, "commercial-operation.db");
  if (!existsSync(file)) return 0;
  if (!lstatSync(file).isFile()) throw new Error("Could not verify the fleet source limit.");
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (!hasTable(db, "competitor_sources")) return 0;
    return (db.prepare("SELECT count(*) AS n FROM competitor_sources WHERE enabled=1").get() as { n: number }).n;
  } finally { db.close(); }
}

function activeCounts(owner: string, current: string): { business: number; fleet: number } {
  const directories = businessDirectories(owner);
  if (!directories.includes(current)) directories.push(current);
  let fleet = 0;
  let business = 0;
  for (const directory of directories) {
    const n = tableCount(directory);
    fleet += n;
    if (resolve(directory) === resolve(current)) business = n;
  }
  return { business, fleet };
}

function schema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS competitor_schema_migrations (
    version INTEGER PRIMARY KEY, appliedAt INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS competitor_sources (
    id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, purpose TEXT NOT NULL DEFAULT 'official-public-offer-page', revision INTEGER NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), grantedAt INTEGER NOT NULL,
    revokedAt INTEGER, lastAttemptAt INTEGER, lastSuccessAt INTEGER,
    lastErrorCode TEXT, attemptDay TEXT, attemptsToday INTEGER NOT NULL DEFAULT 0,
    retryAt INTEGER, nextScheduledAt INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS competitor_snapshots (
    id TEXT PRIMARY KEY, sourceId TEXT NOT NULL, grantRevision INTEGER NOT NULL,
    capturedAt INTEGER NOT NULL, digest TEXT NOT NULL, publisher TEXT NOT NULL,
    offerName TEXT NOT NULL, price TEXT NOT NULL, currency TEXT NOT NULL,
    publishedFrom TEXT, publishedUntil TEXT, factsJson TEXT,
    comparisonState TEXT NOT NULL, reason TEXT
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS competitor_snapshot_history ON competitor_snapshots(sourceId,capturedAt DESC);
  CREATE TABLE IF NOT EXISTS competitor_alerts (
    id TEXT PRIMARY KEY, sourceId TEXT NOT NULL, baselineSnapshotId TEXT NOT NULL,
    latestSnapshotId TEXT NOT NULL, firstSeenAt INTEGER NOT NULL,
    lastSeenAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL,
    movementPercent REAL NOT NULL, state TEXT NOT NULL, reason TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS competitor_alert_expiry ON competitor_alerts(expiresAt,state);`);
  const sourceColumns = new Set((db.prepare("PRAGMA table_info(competitor_sources)").all() as Array<{ name: string }>).map(column => column.name));
  if (!sourceColumns.has("purpose")) {
    db.exec("ALTER TABLE competitor_sources ADD COLUMN purpose TEXT NOT NULL DEFAULT 'official-public-offer-page'");
  }
  db.prepare("INSERT OR IGNORE INTO competitor_schema_migrations(version,appliedAt) VALUES(1,?)").run(Date.now());
}

function pruneCompetitorHistory(db: Database.Database, now: number): void {
  const cutoff = now - competitorLimits.snapshotRetentionMs;
  if (hasTable(db, "competitor_snapshots")) db.prepare("DELETE FROM competitor_snapshots WHERE capturedAt<?").run(cutoff);
  if (hasTable(db, "competitor_alerts")) db.prepare(`DELETE FROM competitor_alerts
    WHERE firstSeenAt<? OR NOT EXISTS(SELECT 1 FROM competitor_snapshots WHERE id=baselineSnapshotId)
      OR NOT EXISTS(SELECT 1 FROM competitor_snapshots WHERE id=latestSnapshotId)`).run(cutoff);
}

function sourceFromRow(row: StoredCompetitorSource, now: number, comparisonState?: CompetitorSnapshot["comparisonState"]): CompetitorSource {
  const state: CompetitorSourceState = row.enabled !== 1 ? "revoked"
    : (row.lastSuccessAt !== null && now - row.lastSuccessAt > competitorLimits.staleAfterMs) ||
      (row.lastSuccessAt === null && row.lastAttemptAt !== null && now - row.lastAttemptAt > competitorLimits.staleAfterMs) ? "stale"
    : row.lastErrorCode && (row.lastAttemptAt ?? 0) > (row.lastSuccessAt ?? 0) ? "unavailable"
    : comparisonState === "incomparable" ? "incomparable"
    : row.lastSuccessAt === null ? "watching"
    : "watching";
  return { id: row.id, url: row.url, purpose: "official-public-offer-page", revision: row.revision, state, grantedAt: row.grantedAt,
    revokedAt: row.revokedAt, lastAttemptAt: row.lastAttemptAt,
    lastSuccessAt: row.lastSuccessAt, lastErrorCode: row.lastErrorCode };
}

function listStored(): StoredCompetitorSource[] {
  const file = join(fleetDirectory(), "commercial-operation.db");
  if (!existsSync(file)) return [];
  return operationStore(false, db => hasTable(db, "competitor_sources")
    ? db.prepare<[], StoredCompetitorSource>("SELECT * FROM competitor_sources ORDER BY url").all() : []);
}

export async function grantCompetitorSource(input: string, purpose: CompetitorSourceGrant, now = Date.now(), expectedRevision?: number): Promise<CompetitorSource> {
  if (purpose !== "official-public-offer-page") throw new Error("Confirm an official public offer page for read-only monitoring.");
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) {
    throw new Error("Reload the source before granting it again.");
  }
  const url = validateCompetitorSourceUrl(input);
  const directory = resolve(fleetDirectory());
  const owner = ownerFleetDirectory(directory);
  const id = urlDigest(url);
  const result = await withFleetLock(owner, "competitor-source-cap", async () => withFleetLock(directory, "competitor-monitor", async () => {
    const existing = listStored().find(source => source.id === id);
    if (existing && existing.revision !== expectedRevision) throw new Error("The source changed. Reload it before granting again.");
    if (!existing && expectedRevision !== undefined) throw new Error("The source changed. Reload before granting it again.");
    if (existing?.enabled === 1) return sourceFromRow(existing, now);
    const counts = activeCounts(owner, directory);
    if (counts.business >= competitorLimits.businessUrls) throw new Error("This Business can watch up to 20 public sources.");
    if (counts.fleet >= competitorLimits.fleetUrls) throw new Error("The fleet already watches 100 public sources.");
    return operationStore(true, db => {
      schema(db);
      const prior = db.prepare<[string], StoredCompetitorSource>("SELECT * FROM competitor_sources WHERE id=?").get(id);
      const row: StoredCompetitorSource = {
        id, url, purpose, revision: (prior?.revision ?? 0) + 1, enabled: 1,
        grantedAt: now, revokedAt: null,
        lastAttemptAt: prior?.lastAttemptAt ?? null, lastSuccessAt: null,
        lastErrorCode: null, attemptDay: prior?.attemptDay ?? null,
        attemptsToday: prior?.attemptsToday ?? 0, retryAt: prior?.retryAt ?? null,
        nextScheduledAt: prior?.nextScheduledAt ?? nextCompetitorCheckAt(now),
      };
      db.prepare(`INSERT INTO competitor_sources
        (id,url,purpose,revision,enabled,grantedAt,revokedAt,lastAttemptAt,lastSuccessAt,lastErrorCode,attemptDay,attemptsToday,retryAt,nextScheduledAt)
        VALUES (@id,@url,@purpose,@revision,@enabled,@grantedAt,@revokedAt,@lastAttemptAt,@lastSuccessAt,@lastErrorCode,@attemptDay,@attemptsToday,@retryAt,@nextScheduledAt)
        ON CONFLICT(id) DO UPDATE SET purpose=excluded.purpose,revision=excluded.revision,enabled=1,grantedAt=excluded.grantedAt,revokedAt=NULL,
          lastSuccessAt=NULL,lastErrorCode=NULL,retryAt=NULL`).run(row);
      const saved = db.prepare<[string], StoredCompetitorSource>("SELECT * FROM competitor_sources WHERE id=?").get(id);
      if (!saved) throw new Error("The source grant could not be saved.");
      pruneCompetitorHistory(db, now);
      return sourceFromRow(saved, now);
    });
  }));
  if (!result) throw new Error("The source list is busy. Try again after it finishes checking.");
  return result;
}

export async function revokeCompetitorSource(id: string, expectedRevision: number, now = Date.now()): Promise<CompetitorSource> {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Choose a saved competitor source.");
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Error("Reload the source before revoking it.");
  const directory = resolve(fleetDirectory());
  const owner = ownerFleetDirectory(directory);
  const result = await withFleetLock(owner, "competitor-source-cap", async () => withFleetLock(directory, "competitor-monitor", async () =>
    operationStore(true, db => {
      schema(db);
      const source = db.prepare<[string], StoredCompetitorSource>("SELECT * FROM competitor_sources WHERE id=?").get(id);
      if (!source) throw new Error("Choose a saved competitor source.");
      if (source.revision !== expectedRevision) throw new Error("The source changed. Reload it before revoking.");
      if (source.enabled === 1) {
        db.prepare("UPDATE competitor_sources SET enabled=0,revision=revision+1,revokedAt=?,lastErrorCode=NULL,retryAt=NULL WHERE id=?").run(now, id);
        if (hasTable(db, "competitor_alerts")) db.prepare("UPDATE competitor_alerts SET state='withdrawn',lastSeenAt=?,expiresAt=? WHERE sourceId=? AND state IN ('confirming','candidate')").run(now, now, id);
      }
      pruneCompetitorHistory(db, now);
      const saved = db.prepare<[string], StoredCompetitorSource>("SELECT * FROM competitor_sources WHERE id=?").get(id);
      if (!saved) throw new Error("The source grant could not be revoked.");
      return sourceFromRow(saved, now);
    })));
  if (!result) throw new Error("The source list is busy. Try again after it finishes checking.");
  return result;
}

export function competitorSourceCapacity(): { business: number; fleet: number; businessLimit: number; fleetLimit: number } {
  const current = resolve(fleetDirectory());
  const counts = activeCounts(ownerFleetDirectory(current), current);
  return { ...counts, businessLimit: competitorLimits.businessUrls, fleetLimit: competitorLimits.fleetUrls };
}

export function runnableCompetitorSources(): StoredCompetitorSource[] {
  return listStored().filter(row => row.enabled === 1);
}

export function reserveCompetitorAttempt(id: string, revision: number, now: number, _trigger: "wake" | "schedule"): StoredCompetitorSource | null {
  const today = perthDate(now).key;
  return operationStore(true, db => {
    schema(db);
    return db.transaction(() => {
      const row = db.prepare<[string], StoredCompetitorSource>("SELECT * FROM competitor_sources WHERE id=?").get(id);
      if (!row || row.enabled !== 1 || row.revision !== revision) return null;
      const attemptsToday = row.attemptDay === today ? row.attemptsToday : 0;
      if (attemptsToday >= competitorLimits.retryLimitPerDay + 1) return null;
      const retryPendingToday = row.attemptDay === today && row.retryAt !== null;
      const scheduledDue = !retryPendingToday && row.nextScheduledAt <= now;
      const retryDue = row.attemptDay === today && row.retryAt !== null && row.retryAt <= now;
      if (!scheduledDue && !retryDue) return null;
      const saved = { ...row, attemptDay: today, attemptsToday: attemptsToday + 1,
        lastAttemptAt: now, retryAt: null, nextScheduledAt: nextCompetitorCheckAt(now) };
      db.prepare(`UPDATE competitor_sources SET attemptDay=?,attemptsToday=?,lastAttemptAt=?,retryAt=NULL,nextScheduledAt=?
        WHERE id=? AND enabled=1 AND revision=?`).run(saved.attemptDay, saved.attemptsToday, saved.lastAttemptAt, saved.nextScheduledAt, id, revision);
      return saved;
    }).immediate();
  });
}

export function competitorSourceIsCurrent(id: string, revision: number): boolean {
  const row = listStored().find(source => source.id === id);
  return !!row && row.enabled === 1 && row.revision === revision;
}

export function failCompetitorAttempt(id: string, revision: number, now: number, code: string): boolean {
  return operationStore(true, db => {
    schema(db);
    return db.transaction(() => {
      const row = db.prepare<[string], StoredCompetitorSource>("SELECT * FROM competitor_sources WHERE id=?").get(id);
      if (!row || row.enabled !== 1 || row.revision !== revision) return false;
      const sameDay = row.attemptDay === perthDate(now).key;
      const retryAt = sameDay && row.attemptsToday < competitorLimits.retryLimitPerDay + 1 && now + 3_600_000 < nextPerthMidnight(now)
        ? now + 3_600_000 : null;
      db.prepare("UPDATE competitor_sources SET lastErrorCode=?,retryAt=? WHERE id=? AND enabled=1 AND revision=?")
        .run(code, retryAt, id, revision);
      pruneCompetitorHistory(db, now);
      return true;
    }).immediate();
  });
}

function requiredTerms(facts: CompetitorOfferFacts): string[] {
  return ["market", "segment", "unit", "term", "eligibility", "availability", "tax", "delivery", "fees"]
    .filter(key => !facts[key as keyof CompetitorOfferFacts]);
}

function comparableFacts(a: CompetitorOfferFacts, b: CompetitorOfferFacts): string | null {
  for (const field of ["publisher", "service", "currency", "market", "segment", "unit", "term", "eligibility", "availability", "tax", "delivery", "fees", "publishedFrom", "publishedUntil"] as const) {
    if (a[field] !== b[field]) return `${field} changed`;
  }
  return null;
}

function decimal(value: string): number | null {
  if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function recordCompetitorObservation(input: {
  sourceId: string;
  grantRevision: number;
  capturedAt: number;
  digest: string;
  facts: CompetitorOfferFacts | null;
  unavailableReason?: string | null;
}): boolean {
  const { sourceId, grantRevision, capturedAt, digest, facts } = input;
  return operationStore(true, db => {
    schema(db);
    return db.transaction(() => {
      const source = db.prepare<[string], StoredCompetitorSource>("SELECT * FROM competitor_sources WHERE id=?").get(sourceId);
      if (!source || source.enabled !== 1 || source.revision !== grantRevision) return false;

      const previous = db.prepare<[string, number], SnapshotRow>(`SELECT * FROM competitor_snapshots
        WHERE sourceId=? AND grantRevision=? ORDER BY capturedAt DESC LIMIT 1`).get(sourceId, grantRevision);
      const price = facts ? decimal(facts.price) : null;
      const missing = facts ? requiredTerms(facts) : [];
      let comparisonState: CompetitorSnapshot["comparisonState"] = !facts || price === null || missing.length ? "incomparable" : "comparable";
      let reason = !facts ? input.unavailableReason ?? "No supported offer data was found on the page." :
        price === null ? "The page price is not a supported decimal amount." :
        missing.length ? `Comparison terms are unknown: ${missing.join(", ")}.` : null;
      const id = urlDigest(`${sourceId}:${grantRevision}:${capturedAt}:${digest}`);

      const active = db.prepare<[string, number], AlertRow>(`SELECT * FROM competitor_alerts
        WHERE sourceId=? AND state IN ('confirming','candidate') AND expiresAt>?
        ORDER BY firstSeenAt DESC LIMIT 1`).get(sourceId, capturedAt);
      const base = active ? db.prepare<[string], SnapshotRow>("SELECT * FROM competitor_snapshots WHERE id=?").get(active.baselineSnapshotId) : undefined;
      const candidate = active ? db.prepare<[string], SnapshotRow>("SELECT * FROM competitor_snapshots WHERE id=?").get(active.latestSnapshotId) : undefined;
      const candidateFacts = candidate?.factsJson ? JSON.parse(candidate.factsJson) as CompetitorOfferFacts : null;
      let alertUpdate: { id: string; state: "confirming" | "candidate" | "withdrawn"; movement: number; baseline: SnapshotRow } | null = null;
      if (active && base && candidateFacts && facts && price !== null &&
          !comparableFacts(candidateFacts, facts) && candidateFacts.price === facts.price) {
        const nextState = capturedAt - base.capturedAt >= 86_400_000 ? "candidate" : "confirming";
        comparisonState = nextState;
        reason = nextState === "candidate" ? "Two direct comparable snapshots are at least 24 hours apart." :
          "A matching changed offer is awaiting a second direct snapshot at least 24 hours later.";
        const before = JSON.parse(base.factsJson ?? "null") as CompetitorOfferFacts | null;
        const beforeAmount = before ? decimal(before.price) : null;
        const movement = beforeAmount && before ? Math.round(((price - beforeAmount) / beforeAmount) * 10_000) / 100 : 0;
        alertUpdate = { id: active.id, state: nextState, movement, baseline: base };
      } else if (active && base) {
        db.prepare("UPDATE competitor_alerts SET state='withdrawn',lastSeenAt=?,expiresAt=? WHERE id=?")
          .run(capturedAt, capturedAt, active.id);
      }

      const snapshot: SnapshotRow = {
        id, sourceId, grantRevision, capturedAt, digest,
        publisher: facts?.publisher ?? new URL(source.url).hostname,
        offerName: facts?.service ?? "Offer data unavailable", price: facts?.price ?? "",
        currency: facts?.currency ?? "", publishedFrom: facts?.publishedFrom ?? null,
        publishedUntil: facts?.publishedUntil ?? null, factsJson: facts ? JSON.stringify(facts) : null,
        comparisonState, reason,
      };
      db.prepare(`INSERT OR IGNORE INTO competitor_snapshots
        (id,sourceId,grantRevision,capturedAt,digest,publisher,offerName,price,currency,publishedFrom,publishedUntil,factsJson,comparisonState,reason)
        VALUES (@id,@sourceId,@grantRevision,@capturedAt,@digest,@publisher,@offerName,@price,@currency,@publishedFrom,@publishedUntil,@factsJson,@comparisonState,@reason)`).run(snapshot);

      let movement = 0;
      let baselineForNewAlert: SnapshotRow | null = null;
      if (!alertUpdate && previous && facts && previous.factsJson && comparisonState !== "incomparable") {
        const oldFacts = JSON.parse(previous.factsJson) as CompetitorOfferFacts;
        const mismatch = previous.comparisonState === "incomparable" || requiredTerms(oldFacts).length
          ? "prior snapshot lacks complete terms" : comparableFacts(oldFacts, facts);
        if (mismatch) {
          comparisonState = "incomparable";
          reason = `Offers are incomparable because ${mismatch}.`;
        } else {
          const beforeAmount = decimal(oldFacts.price);
          const afterAmount = decimal(facts.price);
          if (beforeAmount !== null && afterAmount !== null && beforeAmount > 0 && beforeAmount !== afterAmount) {
            movement = Math.round(((afterAmount - beforeAmount) / beforeAmount) * 10_000) / 100;
            if (Math.abs(movement) >= 10) {
              comparisonState = capturedAt - previous.capturedAt >= 86_400_000 ? "candidate" : "confirming";
              reason = comparisonState === "candidate"
                ? "Two direct comparable snapshots are at least 24 hours apart."
                : "A changed offer is awaiting a second direct snapshot at least 24 hours later.";
              baselineForNewAlert = previous;
            } else {
              comparisonState = "changed";
              reason = "The observed movement is below the 10% candidate threshold.";
            }
          } else {
            comparisonState = "unchanged";
            reason = null;
          }
        }
      }

      if (comparisonState !== snapshot.comparisonState || reason !== snapshot.reason) {
        db.prepare("UPDATE competitor_snapshots SET comparisonState=?,reason=? WHERE id=?").run(comparisonState, reason, id);
      }
      if (alertUpdate) {
        db.prepare(`UPDATE competitor_alerts SET latestSnapshotId=?,lastSeenAt=?,expiresAt=?,movementPercent=?,state=? WHERE id=?`)
          .run(id, capturedAt, capturedAt + competitorLimits.alertLifetimeMs, alertUpdate.movement, alertUpdate.state, alertUpdate.id);
      } else if (baselineForNewAlert && facts) {
        const alertId = urlDigest(`${sourceId}:${grantRevision}:${baselineForNewAlert.id}:${facts.price}:${facts.currency}`);
        db.prepare(`INSERT OR IGNORE INTO competitor_alerts
          (id,sourceId,baselineSnapshotId,latestSnapshotId,firstSeenAt,lastSeenAt,expiresAt,movementPercent,state,reason)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(alertId, sourceId, baselineForNewAlert.id, id,
            capturedAt, capturedAt, capturedAt + competitorLimits.alertLifetimeMs, movement, comparisonState,
            "Direct price observations are comparable; no Mako action is authorized.");
      }
      db.prepare(`UPDATE competitor_sources SET lastSuccessAt=?,lastErrorCode=NULL,retryAt=NULL
        WHERE id=? AND enabled=1 AND revision=?`).run(capturedAt, sourceId, grantRevision);
      pruneCompetitorHistory(db, capturedAt);
      return true;
    }).immediate();
  });
}

function snapshotFromRow(row: SnapshotRow): CompetitorSnapshot {
  return { id: row.id, sourceId: row.sourceId, grantRevision: row.grantRevision, capturedAt: row.capturedAt, digest: row.digest,
    facts: row.factsJson ? JSON.parse(row.factsJson) as CompetitorOfferFacts : null,
    comparisonState: row.comparisonState, reason: row.reason };
}

export function readCompetitorOverview(now = Date.now()): { sources: CompetitorSource[]; snapshots: CompetitorSnapshot[]; alerts: CompetitorAlert[] } {
  const file = join(fleetDirectory(), "commercial-operation.db");
  if (!existsSync(file)) return { sources: [], snapshots: [], alerts: [] };
  return operationStore(false, db => {
    if (!hasTable(db, "competitor_sources")) return { sources: [], snapshots: [], alerts: [] };
    const snapshots = hasTable(db, "competitor_snapshots")
      ? db.prepare<[number, number], SnapshotRow>("SELECT * FROM competitor_snapshots WHERE capturedAt>=? ORDER BY capturedAt DESC LIMIT ?")
        .all(now - competitorLimits.snapshotRetentionMs, competitorLimits.historyReadLimit).map(snapshotFromRow)
      : [];
    const latest = new Map<string, CompetitorSnapshot["comparisonState"]>();
    for (const snapshot of snapshots) if (!latest.has(snapshot.sourceId)) latest.set(snapshot.sourceId, snapshot.comparisonState);
    const storedSources = db.prepare<[], StoredCompetitorSource>("SELECT * FROM competitor_sources ORDER BY url").all();
    const sources = storedSources.map(row => sourceFromRow(row, now, latest.get(row.id)));
    const alerts: CompetitorAlert[] = hasTable(db, "competitor_alerts")
      ? db.prepare<[number, number], AlertRow>("SELECT * FROM competitor_alerts WHERE firstSeenAt>=? ORDER BY firstSeenAt DESC LIMIT ?")
        .all(now - competitorLimits.snapshotRetentionMs, competitorLimits.historyReadLimit).flatMap(row => {
          const before = db.prepare<[string], SnapshotRow>("SELECT * FROM competitor_snapshots WHERE id=?").get(row.baselineSnapshotId);
          const after = db.prepare<[string], SnapshotRow>("SELECT * FROM competitor_snapshots WHERE id=?").get(row.latestSnapshotId);
          const beforeFacts = before?.factsJson ? JSON.parse(before.factsJson) as CompetitorOfferFacts : null;
          const afterFacts = after?.factsJson ? JSON.parse(after.factsJson) as CompetitorOfferFacts : null;
          if (!beforeFacts || !afterFacts || !before || !after) return [];
          const source = storedSources.find(item => item.id === row.sourceId);
          const sameGrant = !!source && before.grantRevision === source.revision && after.grantRevision === source.revision;
          return [{ id: row.id, sourceId: row.sourceId, sourceRevision: source?.revision ?? 0,
            state: !sameGrant ? "withdrawn" as const
              : row.state === "confirming" && now >= row.expiresAt ? "expired" as const
              : row.state === "candidate" && now >= row.expiresAt ? "expired" as const : row.state as CompetitorAlert["state"],
            firstSeenAt: row.firstSeenAt, lastSeenAt: row.lastSeenAt, expiresAt: row.expiresAt,
            movementPercent: row.movementPercent, sourceFacts: { before: beforeFacts, after: afterFacts },
            evidence: { beforeCapturedAt: before.capturedAt, afterCapturedAt: after.capturedAt,
              beforeDigest: before.digest, afterDigest: after.digest },
            inference: { thresholdPercent: 10, directSnapshots: 2, minimumSeparationMs: 86_400_000 } }];
        }) : [];
    return { sources, snapshots, alerts };
  });
}

export function listCompetitorSources(now = Date.now()): CompetitorSource[] {
  return readCompetitorOverview(now).sources;
}
