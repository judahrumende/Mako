import fs from "node:fs";
import Database from "better-sqlite3";
import { agentDirectory, agentIds, fleetDirectory } from "./fleet-paths.js";
import { loadAgent, stateFile, createConfiguredAgent, type NewAgentInput } from "./local-config.js";
import { parseBusinessAssignment, parseProposalApproval, type BusinessAssignment, type ProposalApproval } from "./business-playbook.js";
import { readFinanceDatabase, withFinanceDatabase } from "./manual-finance.js";
import { growthAccounting, growthWorkerCommitments } from "./growth-accounting.js";
import { growthProposalAuthority, growthWorkerActive, reserveGrowthWorkerInTransaction } from "./commerce/growth-service.js";
import { reviewWorkerAssignment } from "./commerce/business-review.js";
import { checkRevenueExpansion } from "./strict-revenue.js";
import { withFleetLock } from "./dispatch-lock.js";
import { recordChiefActivity, type ActivityKind } from "./state/chief-activity.js";

type ApprovedWorkerRequest = Pick<NewAgentInput, "id" | "name" | "instructions"> & {
  provider: NonNullable<NewAgentInput["provider"]>;
  approval: ProposalApproval;
};

type CreationRow = {
  jobId: string;
  agentId: string;
  request: string;
  assignment: string;
  reference: string;
  reserved: number;
  confirmedAt: number | null;
  retiredAt?: number | null;
};

export type WorkerCreation = {
  request: ApprovedWorkerRequest;
  assignment: BusinessAssignment;
  reference: string;
  reserved: boolean;
  confirmedAt: number | null;
  retiredAt: number | null;
};

export class WorkerApprovalConflict extends Error {
  constructor(message: string, readonly status: 400 | 409 = 400) { super(message); }
}

function initialize(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals (
    jobId TEXT PRIMARY KEY, agentId TEXT NOT NULL UNIQUE, request TEXT NOT NULL,
    assignment TEXT NOT NULL, reference TEXT NOT NULL,
    reserved INTEGER NOT NULL CHECK(reserved IN (0,1)), confirmedAt INTEGER, retiredAt INTEGER
  )`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('worker_approvals') WHERE name='retiredAt'").get()) {
    db.exec("ALTER TABLE worker_approvals ADD COLUMN retiredAt INTEGER");
  }
}

function hasApprovals(db: Database.Database) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='worker_approvals'").get());
}

function decode(row: CreationRow): WorkerCreation {
  const value: unknown = JSON.parse(row.request);
  if (!value || typeof value !== "object" || !("id" in value) || value.id !== row.agentId ||
      !("name" in value) || typeof value.name !== "string" ||
      !("instructions" in value) || typeof value.instructions !== "string" ||
      !("provider" in value) ||
      !("approval" in value)) throw new Error("The recorded Worker approval needs owner resolution.");
  const approval = parseProposalApproval(value.approval);
  if (approval.jobId !== row.jobId) throw new Error("The recorded Worker approval needs owner resolution.");
  const provider = value.provider;
  if (provider !== "openrouter" && provider !== "chatgpt" && provider !== "openai") throw new Error("Invalid recorded Worker provider.");
  return {
    request: { id: row.agentId, name: value.name, instructions: value.instructions, provider, approval },
    assignment: parseBusinessAssignment(JSON.parse(row.assignment)),
    reference: row.reference, reserved: Boolean(row.reserved), confirmedAt: row.confirmedAt, retiredAt: row.retiredAt ?? null,
  };
}

function findCreation(db: Database.Database, jobId: string): WorkerCreation | undefined {
  if (!hasApprovals(db)) return undefined;
  const row = db.prepare<[string], CreationRow>("SELECT * FROM worker_approvals WHERE jobId=?").get(jobId);
  return row && decode(row);
}

export function workerCreation(jobId: string): WorkerCreation | undefined {
  return readFinanceDatabase(db => findCreation(db, jobId));
}

function requestFor(input: NewAgentInput, approval: ProposalApproval): ApprovedWorkerRequest {
  return { id: input.id.trim(), name: input.name.trim(), instructions: input.instructions.trim(),
    provider: input.provider ?? "openrouter", approval: parseProposalApproval(approval) };
}

function publication(creation: WorkerCreation): "absent" | "confirmed" | "unconfirmed" {
  const { request, assignment } = creation;
  const directory = agentDirectory(request.id);
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) return "absent";
  if (!entry.isDirectory()) return "unconfirmed";
  try {
    const saved = loadAgent(directory);
    const state = stateFile(directory);
    if (saved.proposalJobId !== request.approval.jobId || !fs.lstatSync(state, { throwIfNoEntry: false })?.isFile()) {
      return "unconfirmed";
    }
    if (creation.confirmedAt !== null) return "confirmed";
    if (saved.name !== request.name || saved.instructions !== request.instructions || saved.providerMode !== request.provider ||
        JSON.stringify(saved.businessAssignment) !== JSON.stringify(parseBusinessAssignment(assignment))) return "unconfirmed";
    const db = new Database(state, { readonly: true, fileMustExist: true, timeout: 100 });
    try {
      const identity = db.prepare<[], { value: string }>("SELECT value FROM identity WHERE key='archipelago_id'").get();
      return identity?.value === request.id ? "confirmed" : "unconfirmed";
    } finally { db.close(); }
  } catch {
    return "unconfirmed";
  }
}

type ApprovalStatus =
  | { state: "created"; id: string; name: string }
  | { state: "pending" | "needs_review" | "retired"; id: string };

function approvalStatus(creation: WorkerCreation): ApprovalStatus {
  const { request } = creation;
  if (creation.retiredAt !== null) return { state: "retired", id: request.id };
  const state = publication(creation);
  if (state === "confirmed") return { state: "created", id: request.id, name: request.name };
  return { state: state === "unconfirmed" || creation.confirmedAt !== null ? "needs_review" : "pending", id: request.id };
}

export function recordedWorkerApproval(jobId: string) {
  const creation = workerCreation(jobId);
  if (!creation) return undefined;
  const status = approvalStatus(creation);
  if (status.state === "pending") {
    try { requireCurrentAuthority(creation); }
    catch {
      const canRetire = canRetireCreation(creation, readFinanceDatabase(growthWorkerCommitments) ?? []);
      return { kind: "creation" as const, state: "needs_review" as const, id: status.id, canRetire };
    }
    return { kind: "creation" as const, state: "pending" as const, request: creation.request, canRetire: true };
  }
  return { kind: "creation" as const, state: status.state, id: status.id };
}

export function prepareWorkerCreation(input: NewAgentInput, approval: ProposalApproval): WorkerCreation {
  const request = requestFor(input, approval);
  const saved = workerCreation(approval.jobId);
  if (saved) {
    if (saved.retiredAt !== null) throw new WorkerApprovalConflict("This Worker approval was retired.");
    if (JSON.stringify(saved.request) !== JSON.stringify(request)) {
      throw new WorkerApprovalConflict("A Worker approval is already recorded. Resume the originally approved setup.");
    }
    return saved;
  }
  checkRevenueExpansion();
  if (workerApprovalStatuses().has(approval.jobId)) throw new WorkerApprovalConflict("A worker was already created from this proposal.");
  if (fs.lstatSync(agentDirectory(request.id), { throwIfNoEntry: false })) throw new Error("Agent already exists.");
  const { assignment, reservation } = reviewWorkerAssignment(request.approval, request.id);
  return withFinanceDatabase((db, finance) => db.transaction(() => {
    initialize(db);
    const reserved = reserveGrowthWorkerInTransaction(db, finance, reservation);
    db.prepare(`INSERT INTO worker_approvals (jobId,agentId,request,assignment,reference,reserved)
      VALUES (?,?,?,?,?,?)`).run(approval.jobId, request.id, JSON.stringify(request), JSON.stringify(assignment),
        reservation.reference, Number(reserved));
    return { request, assignment, reference: reservation.reference, reserved, confirmedAt: null, retiredAt: null };
  }).immediate());
}

function complete(creation: WorkerCreation) {
  withFinanceDatabase(db => {
    initialize(db);
    db.prepare("UPDATE worker_approvals SET confirmedAt=COALESCE(confirmedAt,?) WHERE jobId=? AND retiredAt IS NULL")
      .run(Date.now(), creation.request.approval.jobId);
  });
}

function releaseAbsentCreation(creation: WorkerCreation) {
  if (publication(creation) !== "absent") return;
  const { id, approval } = creation.request;
  withFinanceDatabase(db => db.transaction(() => {
    if (creation.reserved) {
      const accounting = growthAccounting(db);
      accounting.releaseFailedWorker(approval.jobId, id);
      if (accounting.allocations().some(row => row.jobId === approval.jobId)) return;
    }
    db.prepare("DELETE FROM worker_approvals WHERE jobId=? AND confirmedAt IS NULL").run(approval.jobId);
  }).immediate());
}

function requireCurrentAuthority(creation: WorkerCreation) {
  checkRevenueExpansion();
  const { request, reserved, reference } = creation;
  const snapshot = growthProposalAuthority();
  if (!reserved) {
    if (snapshot.configured) throw new WorkerApprovalConflict("Review the current growth allocation before resuming the Worker setup.");
    return;
  }
  const allocation = snapshot.workers.find(row => row.jobId === request.approval.jobId &&
    row.agentId === request.id && row.reference === reference);
  if (!snapshot.configured || !snapshot.authority.reconciled || !allocation || allocation.actualCents !== 0 ||
      allocation.closedAt !== null || !growthWorkerActive(request.id)) {
    throw new WorkerApprovalConflict("The recorded Worker approval needs owner resolution. Review its funding before resuming.");
  }
}

function canRetireCreation(creation: WorkerCreation, commitments: ReturnType<typeof growthWorkerCommitments>) {
  if (creation.confirmedAt !== null || creation.retiredAt !== null || publication(creation) !== "absent") return false;
  if (!creation.reserved) return true;
  return commitments.some(row => row.jobId === creation.request.approval.jobId && row.agentId === creation.request.id &&
    row.reference === creation.reference && row.actualCents === 0);
}

export async function retireWorkerApproval(jobId: string) {
  const result = await withFleetLock(fleetDirectory(), "worker-approval", async () =>
    withFinanceDatabase(db => db.transaction(() => {
      initialize(db);
      const creation = findCreation(db, jobId);
      if (!creation) throw new WorkerApprovalConflict("No recorded Worker approval.");
      if (creation.retiredAt !== null) return { state: "retired" as const, id: creation.request.id };
      if (!canRetireCreation(creation, growthWorkerCommitments(db))) {
        throw new WorkerApprovalConflict("This Worker approval cannot be retired while publication or actual costs are unconfirmed.");
      }
      if (creation.reserved) growthAccounting(db).closeWorker(creation.request.id);
      db.prepare("UPDATE worker_approvals SET retiredAt=? WHERE jobId=?").run(Date.now(), jobId);
      return { state: "retired" as const, id: creation.request.id };
    }).immediate()));
  if (!result) throw new WorkerApprovalConflict("Another Worker approval is being saved. Check again before retrying.", 409);
  return result;
}

export async function reconcileWorkerCreations() {
  const published = readFinanceDatabase(db => {
    if (!hasApprovals(db)) return [];
    return db.prepare<[], CreationRow>("SELECT * FROM worker_approvals WHERE confirmedAt IS NULL").all()
      .flatMap(row => {
        try { return approvalStatus(decode(row)).state === "created" ? [row.jobId] : []; }
        catch { return []; }
      });
  });
  if (!published?.length) return;
  await withFleetLock(fleetDirectory(), "worker-approval", async () => {
    for (const jobId of published) {
      const creation = workerCreation(jobId);
      if (creation && creation.confirmedAt === null && approvalStatus(creation).state === "created") complete(creation);
    }
  });
}

export async function publishWorkerCreation(creation: WorkerCreation, openRouterKey?: string) {
  if (creation.retiredAt !== null) throw new WorkerApprovalConflict("This Worker approval was retired.");
  const state = publication(creation);
  if (state === "confirmed") {
    complete(creation);
    return "confirmed" as const;
  }
  if (state === "unconfirmed" || creation.confirmedAt !== null) throw new WorkerApprovalConflict("The recorded Worker approval needs owner resolution.");
  requireCurrentAuthority(creation);
  const { approval, ...request } = creation.request;
  try {
    await createConfiguredAgent({ ...request, openRouterKey, businessAssignment: creation.assignment, proposalJobId: approval.jobId });
  } catch (error) {
    releaseAbsentCreation(creation);
    throw error;
  }
  if (publication(creation) !== "confirmed") throw new Error("The Worker creation could not be confirmed.");
  complete(creation);
  return "created" as const;
}

function creationActivity(jobId: string, kind: ActivityKind) {
  try {
    const db = new Database(stateFile(agentDirectory("chief-of-staff")), { fileMustExist: true, timeout: 100 });
    try { recordChiefActivity(db, jobId, kind); }
    finally { db.close(); }
  } catch {}
}

export async function createWorkerFromApproval(input: NewAgentInput, approval: ProposalApproval) {
  const saved = await withFleetLock(fleetDirectory(), "worker-approval", async () => {
    const creation = prepareWorkerCreation(input, approval);
    try {
      if (creation.confirmedAt === null) creationActivity(approval.jobId, "creating");
      const result = await publishWorkerCreation(creation, input.openRouterKey);
      if (result === "created" || creation.confirmedAt === null) {
        creationActivity(approval.jobId, "created");
        creationActivity(approval.jobId, "assigned");
      }
    } catch (error) {
      creationActivity(approval.jobId, "creationFailed");
      throw error;
    }
    return { id: creation.request.id, name: creation.request.name };
  });
  if (!saved) throw new WorkerApprovalConflict("Another worker approval is being saved. Check the workspace before retrying.", 409);
  return saved;
}

export function workerApprovalStatuses(): Map<string, ApprovalStatus> {
  const statuses = readFinanceDatabase(db => {
    const result = new Map<string, ApprovalStatus>();
    if (hasApprovals(db)) {
      for (const row of db.prepare<[], CreationRow>("SELECT * FROM worker_approvals").all()) {
        try {
          result.set(row.jobId, approvalStatus(decode(row)));
        } catch { result.set(row.jobId, { state: "needs_review", id: row.agentId }); }
      }
    }
    for (const row of growthWorkerCommitments(db)) {
      if (result.has(row.jobId)) continue;
      try {
        const directory = agentDirectory(row.agentId);
        if (fs.existsSync(stateFile(directory))) result.set(row.jobId, { state: "created", id: row.agentId, name: loadAgent(directory).name });
        else result.set(row.jobId, { state: "needs_review", id: row.agentId });
      } catch { result.set(row.jobId, { state: "needs_review", id: row.agentId }); }
    }
    return result;
  }) ?? new Map<string, ApprovalStatus>();
  for (const id of agentIds()) {
    if (id === "chief-of-staff") continue;
    try {
      const directory = agentDirectory(id);
      const config = loadAgent(directory);
      if (config.proposalJobId && fs.existsSync(stateFile(directory)) && !statuses.has(config.proposalJobId)) {
        statuses.set(config.proposalJobId, { state: "created", id, name: config.name });
      }
    } catch {}
  }
  return statuses;
}
