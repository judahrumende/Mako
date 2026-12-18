import fs from "node:fs";
import Database from "better-sqlite3";
import { agentDirectory, agentIds, fleetDirectory } from "./fleet-paths.js";
import { loadAgent, stateFile, createConfiguredAgent, type NewAgentInput } from "./local-config.js";
import { parseBusinessAssignment, parseProposalApproval, type BusinessAssignment, type ProposalApproval } from "./business-playbook.js";
import { readFinanceDatabase, withFinanceDatabase } from "./manual-finance.js";
import { growthAccounting, growthReleasedWorkerCommitments, growthWorkerCommitments } from "./growth-accounting.js";
import { growthProposalAuthority, growthWorkerActive, reserveGrowthWorkerInTransaction } from "./commerce/growth-service.js";
import { reviewWorkerAssignment } from "./commerce/business-review.js";
import { checkRevenueExpansion } from "./strict-revenue.js";
import { activeMandate, requireChiefDispatch } from "./operating-mandate.js";
import { withFleetLock } from "./dispatch-lock.js";
import { recordChiefActivity, type ActivityKind } from "./state/chief-activity.js";
import { readAgentSnapshot } from "./state/agent-snapshot.js";
import { agentSummaryIndex } from "./state/agent-summary.js";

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
  legacyEligibleCents?: number | null;
};

export type WorkerCreation = {
  request: ApprovedWorkerRequest;
  assignment: BusinessAssignment;
  reference: string;
  reserved: boolean;
  confirmedAt: number | null;
  retiredAt: number | null;
  legacyEligibleCents?: number | null;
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
  if (!db.prepare("SELECT 1 FROM pragma_table_info('worker_approvals') WHERE name='legacyEligibleCents'").get()) {
    db.exec("ALTER TABLE worker_approvals ADD COLUMN legacyEligibleCents INTEGER");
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
    legacyEligibleCents: row.legacyEligibleCents ?? null,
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

function workerIdentityMatches(directory: string, id: string): boolean {
  const state = stateFile(directory);
  if (!fs.lstatSync(state, { throwIfNoEntry: false })?.isFile()) return false;
  const db = new Database(state, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    const identity = db.prepare<[], { value: string }>("SELECT value FROM identity WHERE key='archipelago_id'").get();
    return identity?.value === id;
  } finally { db.close(); }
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
    return workerIdentityMatches(directory, request.id) ? "confirmed" : "unconfirmed";
  } catch {
    return "unconfirmed";
  }
}

type ApprovalStatus =
  | { state: "created"; id: string; name: string }
  | { state: "pending" | "needs_review" | "retired"; id: string };

export function workerProposalPending(approval: ApprovalStatus | undefined): boolean {
  return approval?.state !== "created" && approval?.state !== "retired";
}

function approvalStatus(creation: WorkerCreation): ApprovalStatus {
  const { request } = creation;
  if (creation.retiredAt !== null) return { state: "retired", id: request.id };
  const state = publication(creation);
  if (state === "confirmed") return { state: "created", id: request.id, name: request.name };
  return { state: state === "unconfirmed" || creation.confirmedAt !== null ? "needs_review" : "pending", id: request.id };
}

type LegacyCommitment = ReturnType<typeof growthWorkerCommitments>[number];

function previouslyRetiredLegacyJobs(db: Database.Database): Set<string> {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_worker_approval_retirements'").get()) return new Set();
  return new Set(db.prepare<[], { jobId: string }>("SELECT jobId FROM legacy_worker_approval_retirements").all().map(row => row.jobId));
}

function legacyApprovalStatus({ jobId, agentId: id }: LegacyCommitment, retired: boolean): ApprovalStatus {
  if (retired) return { state: "retired", id };
  try {
    const directory = agentDirectory(id);
    if (fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
      const saved = loadAgent(directory);
      if (saved.proposalJobId === jobId && workerIdentityMatches(directory, id)) {
        return { state: "created", id, name: saved.name };
      }
    }
  } catch { /* An unreadable Worker is not confirmed. */ }
  return { state: "needs_review", id };
}

function canRetireLegacyCommitment(db: Database.Database, row: LegacyCommitment): boolean {
  if (row.actualCents !== 0 || row.evidence !== null || row.closedAt !== null) return false;
  try {
    if (fs.lstatSync(agentDirectory(row.agentId), { throwIfNoEntry: false })) return false;
    if (agentIds({ missing: "error" }).some(id => id !== "chief-of-staff" && loadAgent(agentDirectory(id)).proposalJobId === row.jobId)) return false;
    if (db.prepare(`SELECT 1 FROM purchase_requests WHERE agent=@id
      UNION ALL SELECT 1 FROM bank_receipts WHERE agent=@id
      UNION ALL SELECT 1 FROM bank_card_routes WHERE agent=@id LIMIT 1`).get({ id: row.agentId })) return false;
    return readAgentSnapshot("chief-of-staff", chiefDb =>
      Boolean(chiefDb.prepare("SELECT 1 FROM agent_jobs WHERE id=? AND state='succeeded'").get(row.jobId)) &&
      !chiefDb.prepare("SELECT 1 FROM chief_activity WHERE job_id=? AND kind IN ('created','assigned')").get(row.jobId));
  } catch { return false; }
}

export function recordedWorkerApproval(jobId: string) {
  const saved = readFinanceDatabase(db => {
    const creation = findCreation(db, jobId);
    if (creation) return { kind: "exact" as const, creation };
    const released = growthReleasedWorkerCommitments(db).find(row => row.jobId === jobId);
    if (released) return { kind: "legacy" as const, detail: { kind: "creation" as const, state: "retired" as const, id: released.agentId } };
    const legacy = growthWorkerCommitments(db).find(row => row.jobId === jobId);
    if (!legacy) return undefined;
    const status = legacyApprovalStatus(legacy, previouslyRetiredLegacyJobs(db).has(jobId));
    const resolution = status.state === "needs_review"
      ? { reason: "legacy_commitment" as const, canRetire: canRetireLegacyCommitment(db, legacy) } : {};
    return { kind: "legacy" as const, detail: { kind: "creation" as const, state: status.state, id: status.id, ...resolution } };
  });
  if (!saved) return undefined;
  if (saved.kind === "legacy") return saved.detail;
  const { creation } = saved;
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
  requireChiefDispatch("manageTeams");
  checkRevenueExpansion();
  const existing = collectWorkerApprovals(readFinanceDatabase, agentIds()).get(approval.jobId);
  if (existing?.state === "retired") throw new WorkerApprovalConflict("This Worker approval was retired.");
  if (existing?.state === "needs_review") throw new WorkerApprovalConflict("This older Worker approval cannot be resumed. Review it in Inbox.");
  if (existing) throw new WorkerApprovalConflict("A worker was already created from this proposal.");
  if (fs.lstatSync(agentDirectory(request.id), { throwIfNoEntry: false })) throw new Error("Agent already exists.");
  const { assignment, reservation } = reviewWorkerAssignment(request.approval, request.id);
  return withFinanceDatabase((db, finance) => db.transaction(() => {
    initialize(db);
    const legacyCapital = activeMandate() ? null : finance.cashCapital().capital;
    const reserved = reserveGrowthWorkerInTransaction(db, finance, reservation);
    const legacyEligibleCents = reserved && legacyCapital?.reconciled && !activeMandate()
      ? Math.max(0, legacyCapital.contributionCents - (legacyCapital.review?.holdsCents ?? 0)) : null;
    db.prepare(`INSERT INTO worker_approvals (jobId,agentId,request,assignment,reference,reserved,legacyEligibleCents)
      VALUES (?,?,?,?,?,?,?)`).run(approval.jobId, request.id, JSON.stringify(request), JSON.stringify(assignment),
        reservation.reference, Number(reserved), legacyEligibleCents);
    return { request, assignment, reference: reservation.reference, reserved, confirmedAt: null, retiredAt: null, legacyEligibleCents };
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
  requireChiefDispatch({ monthlyAudCents: snapshot.monthlyAudCents, remainingCashCents: snapshot.remainingCashCents },
    { growthCommittedCents: snapshot.growthCommittedCents, growthAllocationCents: snapshot.payoutBlocked || activeMandate() || creation.legacyEligibleCents == null
      ? snapshot.growthAllocationCents
      : Math.max(snapshot.growthAllocationCents, Math.min(Math.floor(creation.legacyEligibleCents * snapshot.legacyGrowthPercent / 100),
        Math.floor(snapshot.legacyEligibleCents * snapshot.legacyGrowthPercent / 100))) });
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
      const commitments = growthWorkerCommitments(db);
      const blocked = "This Worker approval cannot be retired while publication or actual costs are unconfirmed.";
      if (creation) {
        const { id } = creation.request;
        if (creation.retiredAt !== null) return { state: "retired" as const, id };
        if (!canRetireCreation(creation, commitments)) throw new WorkerApprovalConflict(blocked);
        if (creation.reserved) growthAccounting(db).closeWorker(id);
        db.prepare("UPDATE worker_approvals SET retiredAt=? WHERE jobId=?").run(Date.now(), jobId);
        return { state: "retired" as const, id };
      }
      const released = growthReleasedWorkerCommitments(db).find(row => row.jobId === jobId);
      if (released) return { state: "retired" as const, id: released.agentId };
      const legacy = commitments.find(row => row.jobId === jobId);
      if (!legacy) throw new WorkerApprovalConflict("No recorded Worker approval.");
      const retired = { state: "retired" as const, id: legacy.agentId };
      if (previouslyRetiredLegacyJobs(db).has(jobId)) return retired;
      if (!canRetireLegacyCommitment(db, legacy)) throw new WorkerApprovalConflict(blocked);
      growthAccounting(db).releaseUnpublishedWorker(jobId, Date.now());
      return retired;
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

export async function publishWorkerCreation(requested: WorkerCreation, openRouterKey?: string) {
  const creation = workerCreation(requested.request.approval.jobId);
  if (!creation || JSON.stringify(creation.request) !== JSON.stringify(requested.request)) {
    throw new WorkerApprovalConflict("The recorded Worker approval needs owner resolution.");
  }
  if (creation.retiredAt !== null) throw new WorkerApprovalConflict("This Worker approval was retired.");
  const state = publication(creation);
  if (state === "confirmed") {
    complete(creation);
    return "confirmed" as const;
  }
  if (state === "unconfirmed" || creation.confirmedAt !== null) throw new WorkerApprovalConflict("The recorded Worker approval needs owner resolution.");
  requireChiefDispatch("manageTeams", { usdNanos: creation.assignment.workerCapUsdCents * 10_000_000 });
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

function readProposalProfile(id: string) {
  const directory = agentDirectory(id);
  const { proposalJobId, name } = loadAgent(directory);
  return proposalJobId && fs.existsSync(stateFile(directory)) ? { proposalJobId, name } : undefined;
}

const proposalProfiles = agentSummaryIndex(id => ({ value: readProposalProfile(id), expiresAt: Infinity }));

export function workerApprovalStatuses(read = readFinanceDatabase) {
  const ids = agentIds();
  return collectWorkerApprovals(read, ids, proposalProfiles(ids, Date.now()));
}

function collectWorkerApprovals(read: typeof readFinanceDatabase, ids: string[], observedProfile?: typeof readProposalProfile) {
  const statuses = read(db => {
    const result = new Map<string, ApprovalStatus>();
    if (hasApprovals(db)) {
      for (const row of db.prepare<[], CreationRow>("SELECT * FROM worker_approvals").all()) {
        try {
          const creation = decode(row);
          if (observedProfile && creation.confirmedAt !== null && creation.retiredAt === null) {
            const { id, name } = creation.request;
            result.set(row.jobId, observedProfile(id)?.proposalJobId === row.jobId
              ? { state: "created", id, name } : { state: "needs_review", id });
          } else result.set(row.jobId, approvalStatus(creation));
        } catch { result.set(row.jobId, { state: "needs_review", id: row.agentId }); }
      }
    }
    for (const row of growthReleasedWorkerCommitments(db)) {
      if (!result.has(row.jobId)) result.set(row.jobId, { state: "retired", id: row.agentId });
    }
    const retired = previouslyRetiredLegacyJobs(db);
    for (const row of growthWorkerCommitments(db)) {
      if (!result.has(row.jobId)) result.set(row.jobId, legacyApprovalStatus(row, retired.has(row.jobId)));
    }
    return result;
  }) ?? new Map<string, ApprovalStatus>();
  const profile = observedProfile ?? readProposalProfile;
  for (const id of ids) {
    if (id === "chief-of-staff") continue;
    try {
      const config = profile(id);
      if (config && !statuses.has(config.proposalJobId)) {
        statuses.set(config.proposalJobId, { state: "created", id, name: config.name });
      }
    } catch {}
  }
  return statuses;
}
