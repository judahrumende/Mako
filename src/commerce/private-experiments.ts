import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import { operationStore } from "./commercial-store.js";

type DB = Database.Database;
export type ExperimentEvidenceLevel = "synthetic" | "hypothetical" | "estimated" | "observed";
export type ScopedEvidenceRef = { kind: string; id: string; revision: number; workspaceId: string; businessId: string };
export type PrivateExperimentInput = {
  workspaceId: string; businessId: string; requestId: string; hypothesis: string; exclusions: string[];
  successMeasure: string; stopCondition: string; costCeilingMinor: number; currency: string; expiresAt: number;
  evidenceRefs?: ScopedEvidenceRef[];
};
export type PrivateExperiment = PrivateExperimentInput & {
  experimentId: string; revision: number; createdAt: number; updatedAt: number;
  remainingMs: number; expired: boolean;
  evidenceLevel: ExperimentEvidenceLevel | null; evidenceAvailability: "unavailable" | "available";
  actualCostMinor: number | null; reservedCostMinor: number | null; permissionState: "not-granted";
  decision: "private"; nextPermittedStep: string; rehearsal: PrivateRehearsal | null;
};
export type PrivateRehearsal = {
  rehearsalId: string; experimentId: string; revision: number; requestId: string;
  candidateRef: ScopedEvidenceRef; dependenciesRef: ScopedEvidenceRef; contractRef: ScopedEvidenceRef; fixtureRef: ScopedEvidenceRef;
  expectedAnswersRef: ScopedEvidenceRef; status: "held"; reason: string; runtimeRef: ScopedEvidenceRef | null;
  evidenceLevel: ExperimentEvidenceLevel | null; availability: "unavailable"; elapsedMs: number | null;
  costMinor: number | null; currency: string; createdAt: number;
};

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const safeText = (value: unknown, label: string, max = 2000): string => {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw Error(`Invalid ${label}.`);
  return value.trim();
};
function ref(value: unknown, input: Pick<PrivateExperimentInput, "workspaceId" | "businessId">): ScopedEvidenceRef {
  if (!value || typeof value !== "object") throw Error("Invalid evidence reference.");
  const r = value as Partial<ScopedEvidenceRef>;
  if (r.workspaceId !== input.workspaceId || r.businessId !== input.businessId || !Number.isSafeInteger(r.revision) || (r.revision ?? 0) < 1) throw Error("Evidence reference scope mismatch.");
  return { kind: safeText(r.kind, "reference kind", 80), id: safeText(r.id, "reference id", 200), revision: r.revision!, workspaceId: r.workspaceId, businessId: r.businessId };
}
function ensureSchema(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS private_experiments(
    workspaceId TEXT NOT NULL, businessId TEXT NOT NULL, experimentId TEXT NOT NULL,
    currentRevision INTEGER NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
    PRIMARY KEY(workspaceId,businessId,experimentId));
    CREATE TABLE IF NOT EXISTS private_experiment_revisions(
    workspaceId TEXT NOT NULL, businessId TEXT NOT NULL, experimentId TEXT NOT NULL, revision INTEGER NOT NULL,
    requestId TEXT NOT NULL, intent TEXT NOT NULL, snapshot TEXT NOT NULL, createdAt INTEGER NOT NULL,
    PRIMARY KEY(workspaceId,businessId,experimentId,revision),
    UNIQUE(workspaceId,businessId,requestId),
    FOREIGN KEY(workspaceId,businessId,experimentId) REFERENCES private_experiments(workspaceId,businessId,experimentId));
    CREATE TABLE IF NOT EXISTS private_experiment_rehearsals(
    workspaceId TEXT NOT NULL, businessId TEXT NOT NULL, experimentId TEXT NOT NULL, revision INTEGER NOT NULL,
    rehearsalId TEXT NOT NULL, requestId TEXT NOT NULL, intent TEXT NOT NULL, snapshot TEXT NOT NULL, createdAt INTEGER NOT NULL,
    PRIMARY KEY(workspaceId,businessId,rehearsalId), UNIQUE(workspaceId,businessId,requestId),
    FOREIGN KEY(workspaceId,businessId,experimentId,revision) REFERENCES private_experiment_revisions(workspaceId,businessId,experimentId,revision));
    CREATE INDEX IF NOT EXISTS private_experiment_recent ON private_experiments(workspaceId,businessId,updatedAt DESC,experimentId);`);
}
function canonical(input: PrivateExperimentInput): PrivateExperimentInput {
  const workspaceId = safeText(input.workspaceId, "workspace scope", 100), businessId = safeText(input.businessId, "Business scope", 100);
  const requestId = safeText(input.requestId, "request identity", 200);
  if (!Number.isSafeInteger(input.costCeilingMinor) || input.costCeilingMinor < 0 || input.costCeilingMinor > 100_000_000) throw Error("Invalid cost ceiling.");
  if (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= 0) throw Error("Invalid expiry.");
  if (!/^[A-Z]{3}$/.test(input.currency)) throw Error("Invalid currency.");
  if (!Array.isArray(input.exclusions) || input.exclusions.length > 100) throw Error("Invalid exclusions.");
  const scope = { workspaceId, businessId };
  return { ...scope, requestId, hypothesis: safeText(input.hypothesis, "hypothesis"),
    exclusions: input.exclusions.map(x => safeText(x, "exclusion", 300)),
    successMeasure: safeText(input.successMeasure, "success measure"), stopCondition: safeText(input.stopCondition, "stop condition"),
    costCeilingMinor: input.costCeilingMinor, currency: input.currency, expiresAt: input.expiresAt,
    evidenceRefs: (input.evidenceRefs ?? []).map(x => ref(x, scope)) };
}
function project(snapshot: string, experimentId: string, revision: number, createdAt: number, updatedAt: number, rehearsal: PrivateRehearsal | null, now = Date.now()): PrivateExperiment {
  const input = JSON.parse(snapshot) as PrivateExperimentInput;
  const expired = input.expiresAt <= now;
  return { ...input, experimentId, revision, createdAt, updatedAt, remainingMs: Math.max(0,input.expiresAt-now), expired, evidenceLevel: null,
    evidenceAvailability: "unavailable", actualCostMinor: null,
    reservedCostMinor: null, permissionState: "not-granted", decision: "private",
    nextPermittedStep: expired ? "The original expiry has passed; no new revision or rehearsal is permitted." : "Inspect the private plan; saving does not start rehearsal or grant permission.", rehearsal };
}
function readIn(db: DB, workspaceId: string, businessId: string, experimentId: string, revision?: number, now = Date.now()) {
  const row = db.prepare<[string,string,string,number|null], {snapshot:string;revision:number;createdAt:number;updatedAt:number}>(`
    SELECT r.snapshot,r.revision,p.createdAt,r.createdAt updatedAt FROM private_experiments p
    JOIN private_experiment_revisions r USING(workspaceId,businessId,experimentId)
    WHERE p.workspaceId=? AND p.businessId=? AND p.experimentId=? AND r.revision=coalesce(?,p.currentRevision)`)
    .get(workspaceId,businessId,experimentId,revision ?? null);
  if (!row) return null;
  const rehearsalRow = db.prepare<[string,string,string,number],{snapshot:string}>(`SELECT snapshot FROM private_experiment_rehearsals
    WHERE workspaceId=? AND businessId=? AND experimentId=? AND revision=? ORDER BY createdAt DESC LIMIT 1`)
    .get(workspaceId,businessId,experimentId,row.revision);
  return project(row.snapshot,experimentId,row.revision,row.createdAt,row.updatedAt,rehearsalRow ? JSON.parse(rehearsalRow.snapshot) : null,now);
}
function readOnly<T>(empty: T, read: (db: DB) => T): T {
  if (!existsSync(join(fleetDirectory(), "commercial-operation.db"))) return empty;
  return operationStore(false, db => db.prepare("SELECT 1 FROM sqlite_master WHERE name='private_experiments'").get() ? read(db) : empty);
}
export function readPrivateExperiment(workspaceId: string, businessId: string, experimentId: string, revision?: number) {
  return readOnly(null, db => readIn(db,workspaceId,businessId,experimentId,revision));
}
export function listPrivateExperiments(workspaceId: string, businessId: string, limit = 25) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error("Invalid page.");
  return readOnly([], db => {
    return db.prepare<[string,string,number],{experimentId:string;revision:number;createdAt:number;updatedAt:number;snapshot:string}>(`SELECT p.experimentId,p.currentRevision revision,p.createdAt,r.createdAt updatedAt,r.snapshot
      FROM private_experiments p JOIN private_experiment_revisions r USING(workspaceId,businessId,experimentId)
      WHERE p.workspaceId=? AND p.businessId=? AND r.revision=p.currentRevision ORDER BY p.updatedAt DESC,p.experimentId LIMIT ?`)
      .all(workspaceId,businessId,Math.min(limit,50)).map(row => project(row.snapshot,row.experimentId,row.revision,row.createdAt,row.updatedAt,null));
  });
}
export function readPrivateExperiments(workspaceId: string, businessId: string, limit = 25) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error("Invalid page.");
  return readOnly<{availability:"available"|"unavailable";experiments:PrivateExperiment[]}>({availability:"unavailable",experiments:[]}, db => ({
    availability:"available" as const,
    experiments: db.prepare<[string,string,number],{experimentId:string;revision:number;createdAt:number;updatedAt:number;snapshot:string}>(`SELECT p.experimentId,p.currentRevision revision,p.createdAt,r.createdAt updatedAt,r.snapshot
      FROM private_experiments p JOIN private_experiment_revisions r USING(workspaceId,businessId,experimentId)
      WHERE p.workspaceId=? AND p.businessId=? AND r.revision=p.currentRevision ORDER BY p.updatedAt DESC,p.experimentId LIMIT ?`)
      .all(workspaceId,businessId,Math.min(limit,50)).map(row => project(row.snapshot,row.experimentId,row.revision,row.createdAt,row.updatedAt,null)),
  }));
}
export function revisePrivateExperiment(workspaceId: string, businessId: string, experimentId: string,
  expectedRevision: number, value: Omit<PrivateExperimentInput,"workspaceId"|"businessId">, now = Date.now()) {
  const input = canonical({...value,workspaceId,businessId}), intent = hash({experimentId,expectedRevision,input});
  return operationStore(true, db => db.transaction(() => {
    ensureSchema(db);
    const prior = db.prepare<[string,string,string],{intent:string;revision:number}>(`SELECT intent,revision FROM private_experiment_revisions
      WHERE workspaceId=? AND businessId=? AND requestId=?`).get(workspaceId,businessId,input.requestId);
    if (prior) {
      if (prior.intent !== intent) throw Error("Private experiment request conflict.");
      const existing = readIn(db,workspaceId,businessId,experimentId,prior.revision,now);
      if (!existing) throw Error("Original experiment revision unavailable.");
      if (existing.experimentId !== experimentId) throw Error("Private experiment request conflict.");
      return existing;
    }
    const current = readIn(db,workspaceId,businessId,experimentId,undefined,now);
    if (!current || current.revision !== expectedRevision) throw Error("Experiment revision changed.");
    if (current.expired) throw Error("Private experiment has expired.");
    if (input.expiresAt !== current.expiresAt || input.costCeilingMinor > current.costCeilingMinor || input.currency !== current.currency) {
      throw Error("A revision cannot extend the original expiry or increase its cost ceiling.");
    }
    const revision = expectedRevision + 1;
    db.prepare(`INSERT INTO private_experiment_revisions(workspaceId,businessId,experimentId,revision,requestId,intent,snapshot,createdAt) VALUES(?,?,?,?,?,?,?,?)`)
      .run(workspaceId,businessId,experimentId,revision,input.requestId,intent,JSON.stringify(input),now);
    db.prepare(`UPDATE private_experiments SET currentRevision=?,updatedAt=? WHERE workspaceId=? AND businessId=? AND experimentId=? AND currentRevision=?`)
      .run(revision,now,workspaceId,businessId,experimentId,expectedRevision);
    return readIn(db,workspaceId,businessId,experimentId,revision,now)!;
  }).immediate());
}
export function createPrivateExperiment(value: PrivateExperimentInput, now = Date.now()) {
  const input = canonical(value), intent = hash(input);
  return operationStore(true, db => db.transaction(() => {
    ensureSchema(db);
    const prior = db.prepare<[string,string,string],{experimentId:string;revision:number;intent:string}>(`SELECT experimentId,revision,intent FROM private_experiment_revisions
      WHERE workspaceId=? AND businessId=? AND requestId=?`).get(input.workspaceId,input.businessId,input.requestId);
    if (prior) {
      if (prior.intent !== intent) throw Error("Private experiment request conflict.");
      const saved = readIn(db,input.workspaceId,input.businessId,prior.experimentId,prior.revision,now);
      if (!saved) throw Error("Original experiment revision unavailable.");
      return saved;
    }
    if (input.expiresAt <= now) throw Error("Private experiment expiry has already passed.");
    const experimentId = "ex_" + randomUUID();
    db.prepare(`INSERT INTO private_experiments(workspaceId,businessId,experimentId,currentRevision,createdAt,updatedAt) VALUES(?,?,?,1,?,?)`)
      .run(input.workspaceId,input.businessId,experimentId,now,now);
    db.prepare(`INSERT INTO private_experiment_revisions(workspaceId,businessId,experimentId,revision,requestId,intent,snapshot,createdAt) VALUES(?,?,?,1,?,?,?,?)`)
      .run(input.workspaceId,input.businessId,experimentId,input.requestId,intent,JSON.stringify(input),now);
    return readIn(db,input.workspaceId,input.businessId,experimentId,undefined,now)!;
  }).immediate());
}
export type HeldRehearsalInput = {
  workspaceId: string; businessId: string; experimentId: string; revision: number; requestId: string;
  candidateRef: ScopedEvidenceRef; dependenciesRef: ScopedEvidenceRef; contractRef: ScopedEvidenceRef; fixtureRef: ScopedEvidenceRef;
  expectedAnswersRef: ScopedEvidenceRef; runtimeRef?: ScopedEvidenceRef | null; heldReason: string; currency?: string;
};
export function recordHeldRehearsal(value: HeldRehearsalInput, now = Date.now()) {
  const scope = {workspaceId:safeText(value.workspaceId,"workspace scope",100),businessId:safeText(value.businessId,"Business scope",100)};
  if (!Number.isSafeInteger(value.revision) || value.revision < 1) throw Error("Invalid experiment revision.");
  const checked = { ...value, ...scope, requestId:safeText(value.requestId,"request identity",200),
    candidateRef: ref(value.candidateRef,scope), dependenciesRef: ref(value.dependenciesRef,scope),
    contractRef: ref(value.contractRef,scope), fixtureRef: ref(value.fixtureRef,scope),
    expectedAnswersRef: ref(value.expectedAnswersRef,scope), runtimeRef: value.runtimeRef ? ref(value.runtimeRef,scope) : null,
    heldReason: safeText(value.heldReason,"held reason",500), currency: value.currency ?? "AUD" };
  if (!/^[A-Z]{3}$/.test(checked.currency)) throw Error("Invalid currency.");
  const intent = hash(checked);
  return operationStore(true, db => db.transaction(() => {
    ensureSchema(db);
    const prior = db.prepare<[string,string,string],{intent:string;snapshot:string}>(`SELECT intent,snapshot FROM private_experiment_rehearsals
      WHERE workspaceId=? AND businessId=? AND requestId=?`).get(scope.workspaceId,scope.businessId,checked.requestId);
    if (prior) { if (prior.intent !== intent) throw Error("Rehearsal request conflict."); return JSON.parse(prior.snapshot) as PrivateRehearsal; }
    // Fresh requests may only be held against the experiment's current revision; accepted replays above stay valid.
    const current = readIn(db,scope.workspaceId,scope.businessId,value.experimentId,undefined,now);
    if (!current) throw Error("Experiment revision unavailable in this Business.");
    if (current.revision !== value.revision) throw Error("Experiment revision changed.");
    if (current.expired) throw Error("Private experiment has expired.");
    const rehearsal: PrivateRehearsal = { rehearsalId:"rh_"+randomUUID(), experimentId:value.experimentId, revision:value.revision,
      requestId:checked.requestId, candidateRef:checked.candidateRef, contractRef:checked.contractRef,
      dependenciesRef:checked.dependenciesRef, fixtureRef:checked.fixtureRef, expectedAnswersRef:checked.expectedAnswersRef,
      status:"held", reason:checked.heldReason,
      runtimeRef:checked.runtimeRef, evidenceLevel:null, availability:"unavailable", elapsedMs:null, costMinor:null, currency:checked.currency, createdAt:now };
    db.prepare(`INSERT INTO private_experiment_rehearsals(workspaceId,businessId,experimentId,revision,rehearsalId,requestId,intent,snapshot,createdAt) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(scope.workspaceId,scope.businessId,value.experimentId,value.revision,rehearsal.rehearsalId,rehearsal.requestId,intent,JSON.stringify(rehearsal),now);
    return rehearsal;
  }).immediate());
}
