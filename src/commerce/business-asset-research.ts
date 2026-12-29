import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { withFleetLock } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { operationStore } from "./commercial-store.js";
import { validateCompetitorSourceUrl } from "./competitor-intelligence.js";

export const businessAssetResearchLimits = Object.freeze({
  domainsPerBusiness: 3,
  listingsPerDomainPerUtcDay: 25,
  refreshPerListingMs: 86_400_000,
  retainedRecords: 100,
  retainedEvidence: 100,
  recordFreshnessMs: 7 * 86_400_000,
  financialPeriodMaxAgeMs: 90 * 86_400_000,
});
const readLeaseMs = 15_000;

export type BusinessAssetSourceRole = "listing" | "independent-evidence";
export type BusinessAssetSourceState = "watching" | "scanning" | "unavailable" | "uncertain-read" | "revoked" | "expired" | "paused";

export type BusinessAssetSource = {
  id: string;
  url: string;
  domain: string;
  role: BusinessAssetSourceRole;
  revision: number;
  state: BusinessAssetSourceState;
  grantedAt: number;
  expiresAt: number;
  spendCapAudCents: number;
  comparisonCapAudCents: number | null;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastErrorCode: string | null;
};

export type BusinessAssetRecordState = "assessed" | "excluded" | "source-revoked" | "unavailable" | "uncertain-read" | "paused" | "expired";
export type BusinessAssetRecord = {
  id: string;
  canonicalUrl: string;
  sellerIdentity: string | null;
  sourceId: string;
  sourceRevision: number;
  capturedAt: number;
  sourceExpiresAt: number | null;
  expiresAt: number;
  state: BusinessAssetRecordState;
  reason: string;
  data: Record<string, unknown>;
  evidence: Array<{ sourceId: string; sourceRevision: number; capturedAt: number; expiresAt: number; data: Record<string, unknown> }>;
};

export type BusinessAssetResearchOverview = {
  fixture: boolean;
  enabled: boolean;
  paused: boolean;
  revision: number;
  sources: BusinessAssetSource[];
  records: BusinessAssetRecord[];
  capacity: { domains: number; domainLimit: number; retainedRecords: number; retainedLimit: number; retainedEvidence: number; evidenceLimit: number };
};

export type GrantBusinessAssetSource = {
  url: string;
  role: BusinessAssetSourceRole;
  expiresAt: number;
  comparisonCapAudCents?: number | null;
  spendCapAudCents?: number;
  confirmReadOnly: true;
  confirmNoSellerContact: true;
  confirmNoPurchaseAuthority: true;
  confirmIndependent?: true;
};

type StoredSource = Omit<BusinessAssetSource, "state"> & { enabled: number; revokedAt: number | null };

const file = () => join(fleetDirectory(), "commercial-operation.db");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const hasTable = (db: Database.Database, name: string) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);

function schema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS business_asset_schema_migrations (
    version INTEGER PRIMARY KEY, appliedAt INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS business_asset_research_control (
    id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER NOT NULL CHECK(paused IN (0,1)),
    revision INTEGER NOT NULL, updatedAt INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS business_asset_sources (
    id TEXT PRIMARY KEY, url TEXT NOT NULL, domain TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK(role IN ('listing','independent-evidence')), revision INTEGER NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), grantedAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL,
    spendCapAudCents INTEGER NOT NULL DEFAULT 0 CHECK(spendCapAudCents=0), comparisonCapAudCents INTEGER,
    revokedAt INTEGER, lastAttemptAt INTEGER, lastSuccessAt INTEGER, lastErrorCode TEXT
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS business_asset_scans (
    id TEXT PRIMARY KEY, sourceId TEXT NOT NULL, sourceRevision INTEGER NOT NULL, utcDay TEXT NOT NULL,
    startedAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT, listingCount INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS business_asset_records (
    id TEXT PRIMARY KEY, canonicalUrl TEXT NOT NULL, sellerKey TEXT NOT NULL, sellerIdentity TEXT,
    listingSourceId TEXT NOT NULL, listingSourceRevision INTEGER NOT NULL,
    capturedAt INTEGER NOT NULL, sourceExpiresAt INTEGER, expiresAt INTEGER NOT NULL,
    dataJson TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'excluded', reason TEXT NOT NULL, UNIQUE(canonicalUrl,sellerKey)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS business_asset_record_expiry ON business_asset_records(expiresAt,capturedAt DESC);
  CREATE TABLE IF NOT EXISTS business_asset_evidence (
    id TEXT PRIMARY KEY, canonicalUrl TEXT NOT NULL, recordId TEXT, sourceId TEXT NOT NULL, sourceRevision INTEGER NOT NULL,
    capturedAt INTEGER NOT NULL, sourceExpiresAt INTEGER, dataJson TEXT NOT NULL,
    UNIQUE(canonicalUrl,sourceId)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS business_asset_research_events (
    id TEXT PRIMARY KEY, at INTEGER NOT NULL, sourceId TEXT, sourceRevision INTEGER,
    kind TEXT NOT NULL, reason TEXT NOT NULL
  ) WITHOUT ROWID;`);
  db.prepare("INSERT OR IGNORE INTO business_asset_research_control(id,paused,revision,updatedAt) VALUES(1,0,1,?)").run(Date.now());
  db.prepare("INSERT OR IGNORE INTO business_asset_schema_migrations(version,appliedAt) VALUES(1,?)").run(Date.now());
  const columns = new Set(db.prepare("PRAGMA table_info(business_asset_records)").all().map((row: any) => row.name));
  if (!columns.has("state")) db.exec("ALTER TABLE business_asset_records ADD COLUMN state TEXT NOT NULL DEFAULT 'excluded'");
  const scanColumns = new Set(db.prepare("PRAGMA table_info(business_asset_scans)").all().map((row: any) => row.name));
  if (!scanColumns.has("listingCount")) db.exec("ALTER TABLE business_asset_scans ADD COLUMN listingCount INTEGER NOT NULL DEFAULT 0");
  db.prepare("INSERT OR IGNORE INTO business_asset_schema_migrations(version,appliedAt) VALUES(2,?)").run(Date.now());
}

function existingSchema(): boolean {
  const path = file();
  if (!existsSync(path)) return false;
  if (!lstatSync(path).isFile()) throw new Error("The private asset research store is unavailable.");
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try { return hasTable(db, "business_asset_sources"); }
  finally { db.close(); }
}

function readPaused(db: Database.Database): { paused: boolean; revision: number } {
  if (!hasTable(db, "business_asset_research_control")) return { paused: false, revision: 1 };
  const row = db.prepare<[], { paused: number; revision: number }>("SELECT paused,revision FROM business_asset_research_control WHERE id=1").get();
  return row ? { paused: row.paused === 1, revision: row.revision } : { paused: false, revision: 1 };
}

function sourceState(row: StoredSource, now: number, paused: boolean, scanState?: "running" | "uncertain"): BusinessAssetSourceState {
  if (row.enabled !== 1) return "revoked";
  if (now >= row.expiresAt) return "expired";
  if (paused) return "paused";
  if (scanState === "uncertain") return "uncertain-read";
  if (scanState === "running") return "scanning";
  if (row.lastErrorCode === "uncertain_read") return "uncertain-read";
  if (row.lastErrorCode) return "unavailable";
  return "watching";
}

function sourceView(row: StoredSource, now: number, paused: boolean, scanState?: "running" | "uncertain"): BusinessAssetSource {
  const { enabled: _enabled, revokedAt: _revokedAt, ...source } = row;
  return { ...source, state: sourceState(row, now, paused, scanState) };
}

export function validateBusinessAssetSourceUrl(input: string): { url: string; domain: string } {
  let url: string;
  try { url = validateCompetitorSourceUrl(input); }
  catch { throw new Error("Enter one exact public HTTPS catalogue or evidence page without credentials, query data, or a fragment."); }
  const parsed = new URL(url);
  if (parsed.pathname === "/" || parsed.pathname.length > 768) throw new Error("Choose an exact public catalogue or evidence page.");
  return { url, domain: parsed.hostname.toLowerCase() };
}

function emptyOverview(revision = 1): BusinessAssetResearchOverview {
  return { fixture: Boolean(process.env.ARCHIPELAGO_FIXTURE_URL), enabled: false, paused: false, revision, sources: [], records: [],
    capacity: { domains: 0, domainLimit: businessAssetResearchLimits.domainsPerBusiness, retainedRecords: 0,
      retainedLimit: businessAssetResearchLimits.retainedRecords, retainedEvidence: 0,
      evidenceLimit: businessAssetResearchLimits.retainedEvidence } };
}

export function businessAssetResearchOverview(now = Date.now()): BusinessAssetResearchOverview {
  if (!existingSchema()) return emptyOverview();
  return operationStore(false, db => {
    const control = readPaused(db);
    const rows = db.prepare<[], StoredSource>("SELECT * FROM business_asset_sources ORDER BY domain").all();
    const scans = db.prepare<[], { sourceId: string; state: string; updatedAt: number }>("SELECT sourceId,state,updatedAt FROM business_asset_scans WHERE state='running'").all();
    const scanBySource = new Map<string, "running" | "uncertain">(scans.map(scan => [scan.sourceId,
      now - scan.updatedAt < readLeaseMs ? "running" : "uncertain"]));
    const sources = rows.map(row => sourceView(row, now, control.paused, scanBySource.get(row.id)));
    const sourceById = new Map(rows.map(row => [row.id, row]));
    const recordRows = db.prepare<[], {
      id: string; canonicalUrl: string; sellerIdentity: string | null; listingSourceId: string; listingSourceRevision: number;
      capturedAt: number; sourceExpiresAt: number | null; expiresAt: number; state: BusinessAssetRecordState; reason: string; dataJson: string;
    }>("SELECT * FROM business_asset_records ORDER BY capturedAt DESC,id").all();
    const records = recordRows.slice(0, businessAssetResearchLimits.retainedRecords).map(row => {
      const source = sourceById.get(row.listingSourceId);
      const state: BusinessAssetRecordState = !source || source.enabled !== 1 || source.role !== "listing" || source.revision !== row.listingSourceRevision
        ? "source-revoked" : now >= row.expiresAt ? "expired" : row.state;
      const evidence = db.prepare<[string], { sourceId: string; sourceRevision: number; capturedAt: number; sourceExpiresAt: number | null; dataJson: string }>(
        "SELECT e.sourceId,e.sourceRevision,e.capturedAt,e.sourceExpiresAt,e.dataJson FROM business_asset_evidence e WHERE e.canonicalUrl=? ORDER BY e.capturedAt DESC")
        .all(row.canonicalUrl).flatMap(item => {
          const evidenceSource = sourceById.get(item.sourceId);
          const evidenceExpiresAt = Math.min(item.sourceExpiresAt ?? Number.MAX_SAFE_INTEGER,
            evidenceSource?.expiresAt ?? 0, item.capturedAt + businessAssetResearchLimits.recordFreshnessMs);
          if (!evidenceSource || evidenceSource.enabled !== 1 || evidenceSource.expiresAt <= now || evidenceExpiresAt <= now ||
              evidenceSource.revision !== item.sourceRevision || evidenceSource.role !== "independent-evidence") return [];
          return [{ sourceId: item.sourceId, sourceRevision: item.sourceRevision, capturedAt: item.capturedAt,
            expiresAt: evidenceExpiresAt,
            data: parseJsonRecord(item.dataJson) }];
        });
      return { id: row.id, canonicalUrl: row.canonicalUrl, sellerIdentity: row.sellerIdentity,
        sourceId: row.listingSourceId, sourceRevision: row.listingSourceRevision, capturedAt: row.capturedAt,
        sourceExpiresAt: row.sourceExpiresAt, expiresAt: row.expiresAt, state, reason: row.reason,
        data: parseJsonRecord(row.dataJson), evidence } satisfies BusinessAssetRecord;
    });
    const activeListings = rows.some(row => row.enabled === 1 && row.expiresAt > now && row.role === "listing");
    const retainedEvidence = db.prepare<[], { n: number }>("SELECT count(*) AS n FROM business_asset_evidence").get()?.n ?? 0;
    return { fixture: Boolean(process.env.ARCHIPELAGO_FIXTURE_URL), enabled: !control.paused && activeListings, paused: control.paused, revision: control.revision,
      sources, records, capacity: { domains: rows.length, domainLimit: businessAssetResearchLimits.domainsPerBusiness,
        retainedRecords: records.length, retainedLimit: businessAssetResearchLimits.retainedRecords,
        retainedEvidence, evidenceLimit: businessAssetResearchLimits.retainedEvidence } };
  });
}

function parseJsonRecord(value: string): Record<string, unknown> {
  try { const parsed: unknown = JSON.parse(value); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}; }
  catch { return {}; }
}

export async function grantBusinessAssetSource(input: GrantBusinessAssetSource, now = Date.now(), expectedRevision?: number): Promise<BusinessAssetSource> {
  if (!input || input.confirmReadOnly !== true || input.confirmNoSellerContact !== true || input.confirmNoPurchaseAuthority !== true) {
    throw new Error("Confirm read-only public research with no seller contact or purchase authority.");
  }
  if (input.role !== "listing" && input.role !== "independent-evidence") throw new Error("Choose a listing or independent-evidence source.");
  if (input.role === "independent-evidence" && input.confirmIndependent !== true) {
    throw new Error("Confirm that this public source is independent of the seller.");
  }
  if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now) throw new Error("Choose a future fixed source expiry.");
  const comparisonCap = input.comparisonCapAudCents ?? null;
  if (comparisonCap !== null && (!Number.isSafeInteger(comparisonCap) || comparisonCap < 0)) throw new Error("Enter a non-negative AUD comparison cap.");
  const spendCap = input.spendCapAudCents ?? 0;
  if (spendCap !== 0) throw new Error("Paid public sources are not connected; asset source spend stays at A$0.");
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) throw new Error("Reload the source before granting it again.");
  const { url, domain } = validateBusinessAssetSourceUrl(input.url);
  const id = hash(domain);
  const currentDirectory = fleetDirectory();
  const result = await withFleetLock(currentDirectory, "business-asset-research", async () => operationStore(true, db => {
    schema(db);
    return db.transaction(() => {
      const prior = db.prepare<[string], StoredSource>("SELECT * FROM business_asset_sources WHERE id=?").get(id);
      if (prior && prior.revision !== expectedRevision) throw new Error("The source changed. Reload it before granting again.");
      if (!prior && expectedRevision !== undefined) throw new Error("The source changed. Reload it before granting again.");
      if (input.role === "independent-evidence") {
        const listing = db.prepare<[number], { id: string }>("SELECT id FROM business_asset_sources WHERE role='listing' AND enabled=1 AND expiresAt>? LIMIT 1").get(now);
        if (!listing) throw new Error("Grant an exact public listing source before adding independent evidence.");
      }
      const configuredDomains = db.prepare<[], { n: number }>("SELECT count(*) AS n FROM business_asset_sources").get()?.n ?? 0;
      if (!prior && configuredDomains >= businessAssetResearchLimits.domainsPerBusiness) throw new Error("This Business can grant up to three public source domains.");
      const row: StoredSource = { id, url, domain, role: input.role, revision: (prior?.revision ?? 0) + 1,
        enabled: 1, grantedAt: now, expiresAt: input.expiresAt, spendCapAudCents: spendCap,
        comparisonCapAudCents: comparisonCap, revokedAt: null,
        lastAttemptAt: prior?.lastAttemptAt ?? null, lastSuccessAt: null, lastErrorCode: null };
      db.prepare(`INSERT INTO business_asset_sources
        (id,url,domain,role,revision,enabled,grantedAt,expiresAt,spendCapAudCents,comparisonCapAudCents,revokedAt,lastAttemptAt,lastSuccessAt,lastErrorCode)
        VALUES (@id,@url,@domain,@role,@revision,@enabled,@grantedAt,@expiresAt,@spendCapAudCents,@comparisonCapAudCents,@revokedAt,@lastAttemptAt,@lastSuccessAt,@lastErrorCode)
        ON CONFLICT(id) DO UPDATE SET url=excluded.url,role=excluded.role,revision=excluded.revision,enabled=1,
          grantedAt=excluded.grantedAt,expiresAt=excluded.expiresAt,spendCapAudCents=excluded.spendCapAudCents,
          comparisonCapAudCents=excluded.comparisonCapAudCents,revokedAt=NULL,lastSuccessAt=NULL,lastErrorCode=NULL`).run(row);
      const saved = db.prepare<[string], StoredSource>("SELECT * FROM business_asset_sources WHERE id=?").get(id);
      if (!saved) throw new Error("The source grant could not be saved.");
      const control = readPaused(db);
      const affected = db.prepare<[string, string], { id: string }>(`SELECT id FROM business_asset_records WHERE listingSourceId=? OR canonicalUrl IN (
        SELECT canonicalUrl FROM business_asset_evidence WHERE sourceId=?
      )`).all(id, id);
      for (const record of affected) reassessRecord(db, record.id, now);
      db.prepare("INSERT OR IGNORE INTO business_asset_research_events(id,at,sourceId,sourceRevision,kind,reason) VALUES(?,?,?,?,?,?)")
        .run(hash(`${id}:${saved.revision}:grant`), now, id, saved.revision, "grant", "Owner granted exact public read scope.");
      return sourceView(saved, now, control.paused);
    }).immediate();
  }));
  if (!result) throw new Error("The source list is busy. Try again after it finishes.");
  return result;
}

export type BusinessAssetListingObservation = {
  canonicalUrl: string;
  sellerIdentity: string | null;
  capturedAt: number;
  sourceExpiresAt: number;
  data: Record<string, unknown>;
};

export type BusinessAssetEvidenceObservation = {
  canonicalUrl: string;
  capturedAt: number;
  sourceExpiresAt: number;
  data: Record<string, unknown>;
};

export type BusinessAssetReadReservation = { source: BusinessAssetSource; scanId: string };
export type BusinessAssetReadReservationResult = { reservation: BusinessAssetReadReservation } | { skipped: string };
function utcDay(at: number): string { return new Date(at).toISOString().slice(0, 10); }

function sourceCurrentInDb(db: Database.Database, sourceId: string, sourceRevision: number, now: number): boolean {
  const control = readPaused(db);
  if (control.paused) return false;
  const row = db.prepare<[string], StoredSource>("SELECT * FROM business_asset_sources WHERE id=?").get(sourceId);
  return Boolean(row && row.enabled === 1 && row.revision === sourceRevision && row.expiresAt > now);
}

export function runnableBusinessAssetSources(now = Date.now()): BusinessAssetSource[] {
  if (!existingSchema()) return [];
  return operationStore(false, db => {
    const control = readPaused(db);
    if (control.paused) return [];
    const rows = db.prepare<[number], StoredSource>("SELECT * FROM business_asset_sources WHERE enabled=1 AND expiresAt>? ORDER BY CASE role WHEN 'listing' THEN 0 ELSE 1 END,domain")
      .all(now);
    if (!rows.some(row => row.role === "listing")) return [];
    return rows.map(row => sourceView(row, now, false));
  });
}

export async function reserveBusinessAssetSourceRead(sourceId: string, now = Date.now()): Promise<BusinessAssetReadReservationResult> {
  const result = await withFleetLock(fleetDirectory(), "business-asset-research", async () => operationStore(true, db => {
    schema(db);
    return db.transaction(() => {
      const control = readPaused(db);
      const source = db.prepare<[string], StoredSource>("SELECT * FROM business_asset_sources WHERE id=?").get(sourceId);
      if (!source || source.enabled !== 1) return { skipped: "source_revoked" } as const;
      if (source.expiresAt <= now) return { skipped: "source_expired" } as const;
      if (control.paused) return { skipped: "paused" } as const;
      const current = db.prepare<[string], { id: string; state: string; updatedAt: number }>(
        "SELECT id,state,updatedAt FROM business_asset_scans WHERE sourceId=? ORDER BY startedAt DESC LIMIT 1").get(sourceId);
      if (current?.state === "uncertain_read") return { skipped: "uncertain_read" } as const;
      if (current?.state === "running") {
        if (now - current.updatedAt < readLeaseMs) return { skipped: "source_read_in_progress" } as const;
        db.prepare("UPDATE business_asset_scans SET state='uncertain_read',updatedAt=?,reason=? WHERE id=? AND state='running'")
          .run(now, "The prior read stopped without a recorded result; it was not replayed.", current.id);
        db.prepare("UPDATE business_asset_sources SET lastErrorCode='uncertain_read' WHERE id=? AND revision=?")
          .run(source.id, source.revision);
        return { skipped: "uncertain_read" } as const;
      }
      if (source.lastAttemptAt !== null && now - source.lastAttemptAt < businessAssetResearchLimits.refreshPerListingMs) {
        return { skipped: "refresh_limit" } as const;
      }
      const scanId = hash(`${source.id}:${source.revision}:${utcDay(now)}`);
      const prior = db.prepare<[string], { state: string }>("SELECT state FROM business_asset_scans WHERE id=?").get(scanId);
      if (prior) return { skipped: "operation_already_recorded" } as const;
      db.prepare("INSERT INTO business_asset_scans(id,sourceId,sourceRevision,utcDay,startedAt,updatedAt,state,reason,listingCount) VALUES(?,?,?,?,?,?,'running',NULL,0)")
        .run(scanId, source.id, source.revision, utcDay(now), now, now);
      db.prepare("UPDATE business_asset_sources SET lastAttemptAt=?,lastErrorCode=NULL WHERE id=? AND revision=?")
        .run(now, source.id, source.revision);
      const saved = db.prepare<[string], StoredSource>("SELECT * FROM business_asset_sources WHERE id=?").get(source.id);
      if (!saved) throw new Error("The source read could not be reserved.");
      return { reservation: { source: sourceView(saved, now, control.paused), scanId } } as const;
    }).immediate();
  }));
  return result ?? { skipped: "source_list_busy" };
}

export function isBusinessAssetReadCurrent(sourceId: string, sourceRevision: number, now = Date.now()): boolean {
  if (!existingSchema()) return false;
  return operationStore(false, db => sourceCurrentInDb(db, sourceId, sourceRevision, now));
}

function decimalCents(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const raw = String(value).trim().replace(/,/g, "");
  if (!/^(?:0|[1-9]\d{0,10})(?:\.\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ""] = raw.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

function normalizedEvidence(data: Record<string, unknown>): Record<string, unknown> {
  return data.evidence && typeof data.evidence === "object" && !Array.isArray(data.evidence)
    ? data.evidence as Record<string, unknown> : {};
}

type Assessment = { state: BusinessAssetRecordState; reason: string; data: Record<string, unknown> };

function assessListing(listing: Record<string, unknown>, evidenceRows: Array<{ data: Record<string, unknown>; expiresAt: number }>, cap: number | null, now: number): Assessment {
  const evidence = evidenceRows.filter(row => row.expiresAt > now).sort((a, b) => b.expiresAt - a.expiresAt)[0];
  const independent = evidence ? normalizedEvidence(evidence.data) : {};
  const facts = listing.facts && typeof listing.facts === "object" && !Array.isArray(listing.facts)
    ? listing.facts as Record<string, unknown> : {};
  const immediateMoney = facts.immediateMoneyRequired === true;
  const authority = independent.sellerAuthorityStatus === "verified";
  const history = Array.isArray(independent.verifiedNetOwnerEarningsHistory) ? independent.verifiedNetOwnerEarningsHistory : [];
  const netHistory = history.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object" && !Array.isArray(entry)));
  const validNet = netHistory.find(entry => {
    const cents = decimalCents(entry.amount);
    const start = typeof entry.periodStart === "string" ? Date.parse(`${entry.periodStart.slice(0, 10)}T00:00:00Z`) : NaN;
    const end = typeof entry.periodEnd === "string" ? Date.parse(`${entry.periodEnd.slice(0, 10)}T00:00:00Z`) : NaN;
    const netOf = Array.isArray(entry.netOf) ? entry.netOf.map(value => String(value).toLowerCase()) : [];
    const required = ["refunds", "fees", "taxes", "operating-costs"];
    return cents !== null && String(entry.currency).toUpperCase() === "AUD" && Number.isFinite(start) && Number.isFinite(end) &&
      end <= now && now - end <= businessAssetResearchLimits.financialPeriodMaxAgeMs &&
      end - start >= 350 * 86_400_000 && end - start <= 366 * 86_400_000 && required.every(item => netOf.includes(item));
  });
  const liabilities = independent.liabilities && typeof independent.liabilities === "object" && !Array.isArray(independent.liabilities)
    ? independent.liabilities as Record<string, unknown> : {};
  const liabilityCents = liabilities.status === "known" && String(liabilities.currency).toUpperCase() === "AUD" ? decimalCents(liabilities.amount) : null;
  const transfer = independent.transferCosts && typeof independent.transferCosts === "object" && !Array.isArray(independent.transferCosts)
    ? independent.transferCosts as Record<string, unknown> : {};
  const transferCents = transfer.status === "known" && String(transfer.currency).toUpperCase() === "AUD" ? decimalCents(transfer.amount) : null;
  const riskKeys = ["requiresStaff", "debt", "physicalInventory", "regulated", "materialContracts", "materialObligations", "customerDataTransfer", "permissionTransfer"];
  const riskFacts = independent.materialRisks && typeof independent.materialRisks === "object" && !Array.isArray(independent.materialRisks)
    ? independent.materialRisks as Record<string, unknown> : {};
  const unknownRisks = riskKeys.filter(key => typeof riskFacts[key] !== "boolean");
  const disallowedRisks = riskKeys.filter(key => riskFacts[key] === true);
  const licenceTransferable = independent.licenceTransferable;
  const contractsTransferable = independent.contractsTransferable;
  const maintenanceHours = independent.maintenanceHoursPerWeek;
  const maintenanceKnown = typeof maintenanceHours === "number" && Number.isFinite(maintenanceHours) && maintenanceHours >= 0;
  const dependencies = Array.isArray(independent.dependencies) ? independent.dependencies : null;
  const completeRiskEvidence = unknownRisks.length === 0 && typeof licenceTransferable === "boolean" &&
    typeof contractsTransferable === "boolean" && maintenanceKnown && dependencies !== null &&
    typeof independent.runbookAvailable === "boolean" && typeof independent.supportExpectations === "string";
  const risksExcluded = disallowedRisks.length > 0 || licenceTransferable === false || contractsTransferable === false;
  const netCents = validNet ? decimalCents(validNet.amount) : null;
  const ceilingBeforeCosts = netCents !== null && cap !== null ? Math.min(cap, Math.floor(netCents / 2)) : null;
  const ceilingCents = ceilingBeforeCosts !== null && liabilityCents !== null && transferCents !== null
    ? ceilingBeforeCosts - liabilityCents - transferCents : null;
  const ceilingAvailable = ceilingCents !== null && ceilingCents > 0;
  const screeningCeiling = ceilingAvailable
    ? { status: "available", amountAudCents: ceilingCents, formula: "min(fixed comparison cap, 50% verified trailing-12-month net owner earnings) minus known liabilities and transfer costs", purchaseAuthority: false }
    : { status: "unavailable", reason: cap === null
      ? "No separate fixed AUD comparison cap is configured."
      : "Current independent AUD earnings, liability, or transfer-cost evidence is incomplete.", purchaseAuthority: false };
  const data = {
    ...listing,
    assessment: { independentEvidenceAvailable: Boolean(evidence), sellerAuthority: authority ? "verified" : "unverified",
      financials: validNet ? "verified trailing-12-month AUD net owner earnings" : "seller claims or missing independent evidence",
      materialRisks: completeRiskEvidence ? risksExcluded ? "excluded risk identified" : "independently reviewed" : "incomplete",
      limitations: ["Public evidence is not a guarantee of future earnings.", "Revenue claims are not verified profit.", "No buyer contact or private data-room evidence was read."] },
    screeningCeiling,
    confidenceByCategory: {
      sellerAuthority: authority ? "independent evidence" : facts.sellerIdentity ? "seller claim" : "missing evidence",
      financials: validNet ? "independent evidence" : Array.isArray(facts.revenueHistory) ? "seller claim" : "missing evidence",
      traffic: Array.isArray(facts.trafficClaims) ? "seller claim" : "missing evidence",
      seasonality: Array.isArray(facts.seasonality) ? "seller claim" : "missing evidence",
      rights: typeof licenceTransferable === "boolean" && typeof contractsTransferable === "boolean" ? "independent evidence" : "missing evidence",
      liabilities: liabilityCents !== null ? "independent evidence" : "missing evidence",
    },
    independentEvidence: evidence ? {
      capturedAt: evidence.data.evidence && typeof evidence.data.evidence === "object" && !Array.isArray(evidence.data.evidence)
        ? (evidence.data.evidence as Record<string, unknown>).capturedAt ?? null : null,
      expiresAt: evidence.expiresAt,
    } : null,
  };
  let reason = "All unattended comparison evidence is current.";
  if (immediateMoney) reason = "Excluded: immediate money or a deposit is requested before independent evidence is complete.";
  else if (disallowedRisks.length) reason = `Excluded: material risk evidence identifies ${disallowedRisks.join(", ")}.`;
  else if (licenceTransferable === false || contractsTransferable === false) reason = "Excluded: required rights or material contracts cannot be transferred.";
  else if (!authority) reason = "Excluded: independent seller-authority evidence is missing or unverified.";
  else if (!validNet) reason = "Excluded: independent trailing-12-month net owner earnings evidence is missing or incomplete.";
  else if (liabilityCents === null || transferCents === null || !completeRiskEvidence) reason = "Excluded: a material liability, transfer cost, rights, maintenance, dependency, or risk field is unknown.";
  else if (cap === null) reason = "Evidence is current; no fixed AUD comparison cap is configured, so no indicative ceiling is shown.";
  else if (!ceilingAvailable) reason = "Excluded: known liabilities and transfer costs leave no positive indicative screening ceiling.";
  return { state: reason.startsWith("Excluded:") ? "excluded" : "assessed", reason, data };
}

function recordEvidenceRows(db: Database.Database, canonicalUrl: string, sources: Map<string, StoredSource>, now: number) {
  return db.prepare<[string], { sourceId: string; sourceRevision: number; capturedAt: number; sourceExpiresAt: number | null; dataJson: string }>(
    "SELECT sourceId,sourceRevision,capturedAt,sourceExpiresAt,dataJson FROM business_asset_evidence WHERE canonicalUrl=? ORDER BY capturedAt DESC")
    .all(canonicalUrl).flatMap(row => {
      const source = sources.get(row.sourceId);
      if (!source || source.enabled !== 1 || source.role !== "independent-evidence" || source.revision !== row.sourceRevision) return [];
      const expiresAt = Math.min(row.sourceExpiresAt ?? source.expiresAt, source.expiresAt,
        row.capturedAt + businessAssetResearchLimits.recordFreshnessMs);
      return expiresAt > now ? [{ data: parseJsonRecord(row.dataJson), expiresAt }] : [];
    });
}

function reassessRecord(db: Database.Database, recordId: string, now: number): void {
  const row = db.prepare<[string], { id: string; canonicalUrl: string; listingSourceId: string; listingSourceRevision: number; capturedAt: number; dataJson: string }>(
    "SELECT id,canonicalUrl,listingSourceId,listingSourceRevision,capturedAt,dataJson FROM business_asset_records WHERE id=?").get(recordId);
  if (!row) return;
  const sources = new Map(db.prepare<[], StoredSource>("SELECT * FROM business_asset_sources").all().map(source => [source.id, source]));
  const listingSource = sources.get(row.listingSourceId);
  if (!listingSource || listingSource.enabled !== 1 || listingSource.role !== "listing" ||
      listingSource.revision !== row.listingSourceRevision || listingSource.expiresAt <= now) {
    db.prepare("UPDATE business_asset_records SET state='source-revoked',reason=? WHERE id=?").run("The listing source grant is no longer current.", recordId);
    return;
  }
  const listing = parseJsonRecord(row.dataJson);
  const evidence = recordEvidenceRows(db, row.canonicalUrl, sources, now);
  const result = assessListing(listing, evidence, listingSource.comparisonCapAudCents, now);
  const activeEvidenceExpiry = evidence.length ? Math.max(...evidence.map(item => item.expiresAt)) : null;
  const itemExpiry = typeof listing.listingExpiresAt === "number" && Number.isFinite(listing.listingExpiresAt) ? listing.listingExpiresAt : Number.MAX_SAFE_INTEGER;
  const expiresAt = Math.min(listingSource.expiresAt, activeEvidenceExpiry ?? Number.MAX_SAFE_INTEGER,
    row.capturedAt + businessAssetResearchLimits.recordFreshnessMs, itemExpiry);
  const updated = { ...result.data, capturedAt: row.capturedAt };
  db.prepare("UPDATE business_asset_records SET state=?,reason=?,dataJson=?,expiresAt=?,sourceExpiresAt=? WHERE id=?")
    .run(result.state, result.reason, JSON.stringify(updated), expiresAt, Math.min(listingSource.expiresAt, activeEvidenceExpiry ?? listingSource.expiresAt), recordId);
}

export async function completeBusinessAssetSourceRead(
  reservation: BusinessAssetReadReservation,
  observations: BusinessAssetListingObservation[] | BusinessAssetEvidenceObservation[],
  now = Date.now(),
): Promise<{ committed: boolean; records: number; reason?: string }> {
  const { source, scanId } = reservation;
  const expectedRole = source.role;
  const result = await withFleetLock(fleetDirectory(), "business-asset-research", async () => operationStore(true, db => {
    schema(db);
    return db.transaction(() => {
      const completedAt = Math.max(now, Date.now());
      const current = db.prepare<[string], StoredSource>("SELECT * FROM business_asset_sources WHERE id=?").get(source.id);
      const control = readPaused(db);
      const scan = db.prepare<[string], { state: string }>("SELECT state FROM business_asset_scans WHERE id=?").get(scanId);
      if (!current || current.enabled !== 1 || current.revision !== source.revision || current.expiresAt <= completedAt) {
        db.prepare("UPDATE business_asset_scans SET state='source_revoked',updatedAt=?,reason=? WHERE id=? AND state='running'")
          .run(completedAt, "The source grant changed while the public page was being read; the result was discarded.", scanId);
        return { committed: false, records: 0, reason: "source_revoked" } as const;
      }
      if (control.paused) {
        db.prepare("UPDATE business_asset_scans SET state='paused',updatedAt=?,reason=? WHERE id=? AND state='running'")
          .run(completedAt, "Research was paused while the public page was being read; the result was discarded.", scanId);
        return { committed: false, records: 0, reason: "paused" } as const;
      }
      if (scan?.state !== "running") return { committed: false, records: 0, reason: "read_not_current" } as const;
      if (current.role !== expectedRole) return { committed: false, records: 0, reason: "source_role_changed" } as const;
      const sourceExpiry = current.expiresAt;
      let committedRecords = 0;
      if (expectedRole === "listing") {
        const rows = (observations as BusinessAssetListingObservation[]).slice(0, businessAssetResearchLimits.listingsPerDomainPerUtcDay);
        for (const observation of rows) {
          let exactAsset: { url: string; domain: string };
          try { exactAsset = validateBusinessAssetSourceUrl(observation.canonicalUrl); } catch { continue; }
          if (exactAsset.url !== observation.canonicalUrl || exactAsset.domain !== current.domain) continue;
          const sellerKey = hash((observation.sellerIdentity ?? "unknown seller").trim().toLocaleLowerCase());
          const id = hash(`${observation.canonicalUrl}\0${sellerKey}`);
          const existing = db.prepare<[string,string], { id: string; capturedAt: number }>("SELECT id,capturedAt FROM business_asset_records WHERE canonicalUrl=? AND sellerKey=?").get(observation.canonicalUrl, sellerKey);
          if (existing && completedAt - existing.capturedAt < businessAssetResearchLimits.refreshPerListingMs) continue;
          db.prepare(`INSERT INTO business_asset_records(id,canonicalUrl,sellerKey,sellerIdentity,listingSourceId,listingSourceRevision,capturedAt,sourceExpiresAt,expiresAt,dataJson,state,reason)
            VALUES(@id,@canonicalUrl,@sellerKey,@sellerIdentity,@sourceId,@sourceRevision,@capturedAt,@sourceExpiresAt,@expiresAt,@dataJson,'excluded',@reason)
            ON CONFLICT(canonicalUrl,sellerKey) DO UPDATE SET sellerIdentity=excluded.sellerIdentity,listingSourceId=excluded.listingSourceId,
              listingSourceRevision=excluded.listingSourceRevision,capturedAt=excluded.capturedAt,sourceExpiresAt=excluded.sourceExpiresAt,
              expiresAt=excluded.expiresAt,dataJson=excluded.dataJson,state='excluded',reason=excluded.reason`).run({
              id, canonicalUrl: observation.canonicalUrl, sellerKey, sellerIdentity: observation.sellerIdentity,
              sourceId: current.id, sourceRevision: current.revision, capturedAt: observation.capturedAt,
              sourceExpiresAt: Math.min(sourceExpiry, observation.sourceExpiresAt), expiresAt: Math.min(sourceExpiry, observation.sourceExpiresAt,
                observation.capturedAt + businessAssetResearchLimits.recordFreshnessMs), dataJson: JSON.stringify(observation.data), reason: "Assessment pending current evidence.",
            });
          const record = existing ?? db.prepare<[string,string], { id: string; capturedAt: number }>("SELECT id,capturedAt FROM business_asset_records WHERE canonicalUrl=? AND sellerKey=?").get(observation.canonicalUrl, sellerKey);
          if (record) { reassessRecord(db, record.id, completedAt); committedRecords++; }
        }
      } else {
        for (const observation of (observations as BusinessAssetEvidenceObservation[]).slice(0, businessAssetResearchLimits.listingsPerDomainPerUtcDay)) {
          let exactAsset: { url: string; domain: string };
          try { exactAsset = validateBusinessAssetSourceUrl(observation.canonicalUrl); } catch { continue; }
          if (exactAsset.url !== observation.canonicalUrl) continue;
          const allowedListing = db.prepare<[number, string], { id: string }>(
            "SELECT id FROM business_asset_sources WHERE role='listing' AND enabled=1 AND expiresAt>? AND domain=? LIMIT 1")
            .get(completedAt, exactAsset.domain);
          if (!allowedListing) continue;
          const id = hash(`${observation.canonicalUrl}\0${current.id}`);
          db.prepare(`INSERT INTO business_asset_evidence(id,canonicalUrl,recordId,sourceId,sourceRevision,capturedAt,sourceExpiresAt,dataJson)
            VALUES(?,?,(SELECT id FROM business_asset_records WHERE canonicalUrl=? LIMIT 1),?,?,?,?,?)
            ON CONFLICT(canonicalUrl,sourceId) DO UPDATE SET recordId=(SELECT id FROM business_asset_records WHERE canonicalUrl=excluded.canonicalUrl LIMIT 1),
              sourceRevision=excluded.sourceRevision,capturedAt=excluded.capturedAt,sourceExpiresAt=excluded.sourceExpiresAt,dataJson=excluded.dataJson`)
            .run(id, observation.canonicalUrl, observation.canonicalUrl, current.id, current.revision, observation.capturedAt,
              Math.min(sourceExpiry, observation.sourceExpiresAt), JSON.stringify(observation.data));
          const record = db.prepare<[string], { id: string }>("SELECT id FROM business_asset_records WHERE canonicalUrl=? LIMIT 1").get(observation.canonicalUrl);
          if (record) { reassessRecord(db, record.id, completedAt); committedRecords++; }
        }
      }
      const recordCount = db.prepare<[], { n: number }>("SELECT count(*) AS n FROM business_asset_records").get()?.n ?? 0;
      if (recordCount > businessAssetResearchLimits.retainedRecords) {
        db.prepare(`DELETE FROM business_asset_records WHERE id IN (
          SELECT id FROM business_asset_records ORDER BY capturedAt DESC,id LIMIT -1 OFFSET ?
        )`).run(businessAssetResearchLimits.retainedRecords);
      }
      const evidenceCount = db.prepare<[], { n: number }>("SELECT count(*) AS n FROM business_asset_evidence").get()?.n ?? 0;
      if (evidenceCount > businessAssetResearchLimits.retainedEvidence) {
        db.prepare(`DELETE FROM business_asset_evidence WHERE id IN (
          SELECT id FROM business_asset_evidence ORDER BY capturedAt DESC,id LIMIT -1 OFFSET ?
        )`).run(businessAssetResearchLimits.retainedEvidence);
      }
      const listedCount = expectedRole === "listing" ? Math.min(observations.length, businessAssetResearchLimits.listingsPerDomainPerUtcDay) : 0;
      db.prepare("UPDATE business_asset_scans SET state='complete',updatedAt=?,reason=NULL,listingCount=? WHERE id=? AND state='running'")
        .run(completedAt, listedCount, scanId);
      db.prepare("UPDATE business_asset_sources SET lastSuccessAt=?,lastErrorCode=NULL WHERE id=? AND revision=?")
        .run(completedAt, current.id, current.revision);
      db.prepare("INSERT OR IGNORE INTO business_asset_research_events(id,at,sourceId,sourceRevision,kind,reason) VALUES(?,?,?,?,?,?)")
        .run(hash(`${scanId}:complete`), completedAt, current.id, current.revision, "scan_complete", `Stored ${committedRecords} bounded observations.`);
      return { committed: true, records: committedRecords } as const;
    }).immediate();
  }));
  return result ?? { committed: false, records: 0, reason: "store_busy" };
}

export async function failBusinessAssetSourceRead(reservation: BusinessAssetReadReservation, errorCode: string, now = Date.now()): Promise<void> {
  const code = /^[a-z][a-z0-9_]{0,40}$/.test(errorCode) ? errorCode : "unavailable";
  await withFleetLock(fleetDirectory(), "business-asset-research", async () => operationStore(true, db => {
    schema(db);
    const current = db.prepare<[string], StoredSource>("SELECT * FROM business_asset_sources WHERE id=?").get(reservation.source.id);
    const scan = db.prepare<[string], { state: string }>("SELECT state FROM business_asset_scans WHERE id=?").get(reservation.scanId);
    if (!current || current.revision !== reservation.source.revision || scan?.state !== "running") return;
    const paused = readPaused(db).paused;
    db.prepare("UPDATE business_asset_scans SET state=?,updatedAt=?,reason=? WHERE id=? AND state='running'")
      .run(paused ? "paused" : code === "aborted" ? "source_revoked" : "unavailable", now,
        paused ? "Research was paused while the source page was being read; no result was stored." : `The public source read was not available (${code}).`, reservation.scanId);
    db.prepare("UPDATE business_asset_sources SET lastErrorCode=? WHERE id=? AND revision=?").run(paused ? null : code === "aborted" ? "unavailable" : code, current.id, current.revision);
    db.prepare("INSERT OR IGNORE INTO business_asset_research_events(id,at,sourceId,sourceRevision,kind,reason) VALUES(?,?,?,?,?,?)")
      .run(hash(`${reservation.scanId}:fail`), now, current.id, current.revision, "scan_unavailable", `The exact public source read failed (${code}).`);
  }));
}

export async function pauseBusinessAssetResearch(paused: boolean, expectedRevision: number, now = Date.now()): Promise<BusinessAssetResearchOverview> {
  if (typeof paused !== "boolean" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Error("Reload the current research controls before changing them.");
  const result = await withFleetLock(fleetDirectory(), "business-asset-research", async () => operationStore(true, db => {
    schema(db);
    return db.transaction(() => {
      const current = readPaused(db);
      if (current.revision !== expectedRevision) throw new Error("Research controls changed. Reload before updating them.");
      const revision = current.revision + 1;
      db.prepare("UPDATE business_asset_research_control SET paused=?,revision=?,updatedAt=? WHERE id=1").run(paused ? 1 : 0, revision, now);
      db.prepare("INSERT OR IGNORE INTO business_asset_research_events(id,at,sourceId,sourceRevision,kind,reason) VALUES(?, ?,NULL,NULL,?,?)")
        .run(hash(`control:${revision}`), now, paused ? "pause" : "resume", paused ? "Owner paused asset research." : "Owner resumed the existing exact source grants.");
      return true;
    }).immediate();
  }));
  if (!result) throw new Error("Research controls are busy. Try again shortly.");
  return businessAssetResearchOverview(now);
}

export async function revokeBusinessAssetSource(sourceId: string, expectedRevision: number, now = Date.now()): Promise<BusinessAssetSource> {
  if (!/^[a-f0-9]{64}$/.test(sourceId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Error("Reload the exact source before revoking it.");
  const result = await withFleetLock(fleetDirectory(), "business-asset-research", async () => operationStore(true, db => {
    schema(db);
    return db.transaction(() => {
      const row = db.prepare<[string], StoredSource>("SELECT * FROM business_asset_sources WHERE id=?").get(sourceId);
      if (!row || row.revision !== expectedRevision) throw new Error("The source changed. Reload it before revoking it.");
      const revision = row.revision + 1;
      db.prepare("UPDATE business_asset_sources SET enabled=0,revision=?,revokedAt=?,lastErrorCode=NULL WHERE id=? AND revision=?")
        .run(revision, now, sourceId, expectedRevision);
      db.prepare("UPDATE business_asset_records SET state='source-revoked',reason=? WHERE listingSourceId=?")
        .run("The listing source grant was revoked by the Owner.", sourceId);
      const affected = db.prepare<[string], { id: string }>("SELECT id FROM business_asset_records WHERE canonicalUrl IN (SELECT canonicalUrl FROM business_asset_evidence WHERE sourceId=?)")
        .all(sourceId);
      for (const record of affected) reassessRecord(db, record.id, now);
      db.prepare("INSERT OR IGNORE INTO business_asset_research_events(id,at,sourceId,sourceRevision,kind,reason) VALUES(?,?,?,?,?,?)")
        .run(hash(`${sourceId}:${revision}:revoke`), now, sourceId, revision, "revoke", "Owner revoked the exact source grant.");
      return sourceView({ ...row, enabled: 0, revision, revokedAt: now }, now, readPaused(db).paused);
    }).immediate();
  }));
  if (!result) throw new Error("The source list is busy. Try again shortly.");
  return result;
}
