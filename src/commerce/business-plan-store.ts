import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import { readSales } from "../sales-store.js";
import { generateOfferSample, offerContractForPlan } from "./offer-contract.js";
import { operationStore } from "./commercial-store.js";
import { planDigest, privateProposal, type BusinessPlan, type CreateBusinessPlanInput } from "./business-plans.js";

type DB = Database.Database;

// The local dashboard and Chief both run inside the selected directory.
export function businessPlanWorkspaceId() {
  return /\/businesses\/([a-f0-9]{64})$/.exec(fleetDirectory())?.[1] ?? "main";
}

export function ensureBusinessPlanSchema(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS business_plans(
    workspaceId TEXT NOT NULL, planId TEXT NOT NULL, currentRevision INTEGER NOT NULL,
    controlRevision INTEGER NOT NULL, control TEXT NOT NULL, resumeAt INTEGER, reason TEXT,
    admissionId TEXT, updatedAt INTEGER NOT NULL, offerScope TEXT NOT NULL,
    PRIMARY KEY(workspaceId,planId), UNIQUE(workspaceId,offerScope));
    CREATE TABLE IF NOT EXISTS business_plan_revisions(
      workspaceId TEXT NOT NULL, planId TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL,
      PRIMARY KEY(workspaceId,planId,revision),
      FOREIGN KEY(workspaceId,planId) REFERENCES business_plans(workspaceId,planId));
    CREATE TABLE IF NOT EXISTS business_plan_requests(
      workspaceId TEXT NOT NULL, requestId TEXT NOT NULL, intent TEXT NOT NULL, planId TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY(workspaceId,requestId),
      FOREIGN KEY(workspaceId,planId) REFERENCES business_plans(workspaceId,planId));
    CREATE TABLE IF NOT EXISTS business_plan_legacy(
      workspaceId TEXT NOT NULL, copyId TEXT NOT NULL, snapshotDigest TEXT NOT NULL, businessId TEXT,
      PRIMARY KEY(workspaceId,copyId));
    CREATE INDEX IF NOT EXISTS business_plan_recent ON business_plans(workspaceId,updatedAt DESC,planId);`);
}

export function insertBusinessPlanRevision(db: DB, plan: BusinessPlan) {
  db.prepare("INSERT INTO business_plan_revisions(workspaceId,planId,revision,snapshot) VALUES(?,?,?,?)")
    .run(plan.workspaceId, plan.planId, plan.revision, JSON.stringify(plan));
}

type RecordRow = Pick<BusinessPlan, "currentRevision" | "controlRevision" | "control" | "resumeAt" |
  "reason" | "admissionId" | "updatedAt"> & { snapshot: string };
const selectPlan = `SELECT p.currentRevision,p.controlRevision,p.control,p.resumeAt,p.reason,p.admissionId,
  p.updatedAt,r.snapshot FROM business_plans p JOIN business_plan_revisions r
  ON r.workspaceId=p.workspaceId AND r.planId=p.planId`;
function project({snapshot, ...current}: RecordRow): BusinessPlan {
  return { ...JSON.parse(snapshot), ...current };
}
export function readBusinessPlanIn(db: DB, workspaceId: string, planId: string, revision?: number) {
  const row = db.prepare<[string,string,number | null],RecordRow>(`${selectPlan}
    WHERE p.workspaceId=? AND p.planId=? AND r.revision=coalesce(?,p.currentRevision)`)
    .get(workspaceId, planId, revision ?? null);
  return row ? project(row) : null;
}
function readPlans<T>(empty: T, read: (db: DB) => T): T {
  if (!existsSync(join(fleetDirectory(), "commercial-operation.db"))) return empty;
  return operationStore(false, db => db.prepare("SELECT 1 FROM sqlite_master WHERE name='business_plans'").get()
    ? read(db) : empty);
}
export function readBusinessPlan(workspaceId: string, planId: string, revision?: number) {
  return readPlans(null, db => readBusinessPlanIn(db, workspaceId, planId, revision));
}
export function listBusinessPlans(workspaceId: string, { limit = 25, offset = 0 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) throw Error("Invalid page.");
  return readPlans([], db => db.prepare<[string,number,number],RecordRow>(`${selectPlan}
    WHERE p.workspaceId=? AND r.revision=p.currentRevision ORDER BY p.updatedAt DESC,p.planId LIMIT ? OFFSET ?`)
    .all(workspaceId, Math.min(limit, 50), offset).map(project));
}
// Composition runs only reviewed local transforms on demonstration inputs.
// Persist metadata only. Reading a plan never reruns a capability.
function recordSampleAvailability(plan: BusinessPlan) {
  try {
    const { digest, contractDigest, mediaType, simulatedDependencies } = generateOfferSample(offerContractForPlan(plan));
    plan.sample = { available: true, digest, contractDigest, mediaType, simulatedDependencies };
    if (simulatedDependencies.length) plan.gaps.unshift("Live supplier prices are still unverified.");
  } catch {
    const missing = plan.steps.filter(step => !step.buildDigest || !step.verifierDigest);
    plan.gaps.unshift(...(missing.length ? missing.map(step => "Unverified capability: " + step.capabilityId)
      : ["Sample verification unavailable"]));
  }
}

function offerScope(plan: BusinessPlan) {
  const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  return planDigest([plan.templateId, ...[plan.buyer, plan.market, plan.promise, plan.terms].map(normalize),
    plan.exclusions.map(normalize).sort(), plan.steps.map(s => [s.capabilityId, s.inputType, s.outputType, s.operation]),
    plan.economics.currency, plan.economics.priceMinor]);
}

export function createBusinessPlan(input: CreateBusinessPlanInput, now = Date.now()) {
  if (process.env.MAKO_DISABLE_PLAN_WRITES === "1") throw Error("New Business plan writes disabled.");
  return operationStore(true, db => db.transaction(() => {
    ensureBusinessPlanSchema(db);
    const intent = planDigest(input);
    const receipt = db.prepare<[string,string],{intent:string; planId:string; revision:number}>(
      "SELECT intent,planId,revision FROM business_plan_requests WHERE workspaceId=? AND requestId=?")
      .get(input.workspaceId, input.requestId);
    if (receipt) {
      if (receipt.intent !== intent) throw Error("Business plan request conflict.");
      const saved = readBusinessPlanIn(db, input.workspaceId, receipt.planId, receipt.revision);
      if (!saved) throw Error("Original plan unavailable.");
      return saved;
    }
    const candidate = privateProposal(input, "pl_" + randomUUID(), now);
    if (candidate.alternativeOf !== null) {
      const original = readBusinessPlanIn(db, input.workspaceId, candidate.alternativeOf);
      if (!original || original.opportunityId !== candidate.opportunityId) throw Error("Unknown alternative scope.");
      if (input.familyId !== undefined && input.familyId !== original.familyId) throw Error("Investigation family conflict.");
      candidate.familyId = original.familyId;
    }
    const scope = offerScope(candidate);
    const existing = db.prepare<[string,string],{planId:string}>(
      "SELECT planId FROM business_plans WHERE workspaceId=? AND offerScope=?").get(input.workspaceId, scope);
    const plan = existing ? readBusinessPlanIn(db, input.workspaceId, existing.planId) : candidate;
    if (!plan) throw Error("Original plan unavailable.");
    if (!existing) {
      if (plan.steps.length) recordSampleAvailability(plan);
      db.prepare(`INSERT INTO business_plans(workspaceId,planId,currentRevision,controlRevision,control,updatedAt,offerScope)
        VALUES(?,?,1,1,'running',?,?)`).run(input.workspaceId, plan.planId, now, scope);
      insertBusinessPlanRevision(db, plan);
    }
    db.prepare("INSERT INTO business_plan_requests(workspaceId,requestId,intent,planId,revision) VALUES(?,?,?,?,?)")
      .run(input.workspaceId, input.requestId, intent, plan.planId, plan.revision);
    return plan;
  }).immediate());
}

// Sales owns the original bytes and trial binding. Never regenerate a historical
// proposal from today's template, or match a copy by its display name.
type LegacyCopy = {
  rowid: number; id: string; template: string; brand: string; snapshot: string; experimentId: number | null;
};
function legacyCopies(after: number, limit: number, copyId?: string) {
  return readSales(db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='business_copies'").get()) return [];
    const columns = "SELECT rowid,id,template,brand,snapshot,experimentId FROM business_copies";
    return copyId === undefined
      ? db.prepare<[number,number],LegacyCopy>(columns + " WHERE rowid>? ORDER BY rowid LIMIT ?").all(after, limit)
      : db.prepare<[string],LegacyCopy>(columns + " WHERE id=? LIMIT 2").all(copyId);
  }) ?? [];
}
function legacySnapshot(row: LegacyCopy) {
  try {
    const snapshot = JSON.parse(row.snapshot);
    if (snapshot.template === row.template && snapshot.brand === row.brand &&
        [1, 2].includes(snapshot.version) && typeof snapshot.offer === "string" && typeof snapshot.audience === "string")
      return snapshot as ReturnType<typeof import("./business-templates.js").renderBusinessPlan>;
  } catch { /* An unreadable historical snapshot cannot be reconstructed. */ }
  return null;
}

// Only the committed portfolio admission joins a Sales copy to a Business.
// A trial or a venture job on its own does not establish that identity.
function legacyAdmission(db: DB, row: LegacyCopy) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='portfolio_admissions'").get()) return null;
  const matches = db.prepare<[string,number | null],{businessId:string; copyId:string; trial:number; template:string}>(
    "SELECT businessId,copyId,trial,template FROM portfolio_admissions WHERE copyId=? OR trial=? LIMIT 2")
    .all(row.id, row.experimentId);
  if (!matches.length) return null;
  const [match] = matches;
  if (matches.length !== 1 || match.copyId !== row.id || match.trial !== row.experimentId ||
      match.template !== row.template || !match.businessId) return undefined;
  return match.businessId;
}

export function backfillLegacyBusinessPlans(after = 0, limit = 25) {
  if (process.env.MAKO_DISABLE_PLAN_WRITES === "1") throw Error("New Business plan writes disabled.");
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50)
    throw Error("Invalid legacy page.");
  const workspaceId = businessPlanWorkspaceId();
  const rows = legacyCopies(after, limit);
  return operationStore(true, db => db.transaction(() => {
    ensureBusinessPlanSchema(db);
    const link = db.prepare(`INSERT INTO business_plan_legacy(workspaceId,copyId,snapshotDigest,businessId)
      VALUES(?,?,?,?) ON CONFLICT(workspaceId,copyId) DO UPDATE SET businessId=excluded.businessId
      WHERE business_plan_legacy.businessId IS NULL AND excluded.businessId IS NOT NULL
        AND business_plan_legacy.snapshotDigest=excluded.snapshotDigest`);
    let linked = 0;
    for (const row of rows) {
      const businessId = legacyAdmission(db, row);
      if (businessId !== undefined && legacySnapshot(row))
        linked += link.run(workspaceId, row.id, planDigest(row.snapshot), businessId).changes;
    }
    return { linked, next: rows.length === limit ? rows.at(-1)!.rowid : null };
  }).immediate());
}

export function readLegacyBusinessPlan(workspaceId: string, copyId: string) {
  if (workspaceId !== businessPlanWorkspaceId()) return null;
  const unavailable = { copyId, status: "Original plan unavailable", linked: false, snapshot: null, businessId: null };
  const rows = legacyCopies(0, 1, copyId);
  if (rows.length !== 1) return unavailable;
  const [row] = rows;
  const snapshot = legacySnapshot(row);
  if (!snapshot) return unavailable;
  const original = { copyId, status: "Original plan", linked: false, snapshot, trialId: row.experimentId,
    businessId: null as string | null };
  if (!existsSync(join(fleetDirectory(), "commercial-operation.db"))) return original;
  return operationStore(false, db => db.transaction(() => {
    const businessId = legacyAdmission(db, row);
    if (businessId === undefined) return unavailable;
    const link = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='business_plan_legacy'").get()
      ? db.prepare<[string,string],{snapshotDigest:string; businessId:string | null}>(
          "SELECT snapshotDigest,businessId FROM business_plan_legacy WHERE workspaceId=? AND copyId=?")
          .get(workspaceId, copyId) : undefined;
    if (link && (link.snapshotDigest !== planDigest(row.snapshot) ||
        (link.businessId !== null && link.businessId !== businessId))) return unavailable;
    return { ...original, linked: !!link, businessId };
  })());
}
