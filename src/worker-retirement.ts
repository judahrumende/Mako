import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { agentIds } from "./fleet-paths.js";
import { activeMandate, requireDispatch } from "./operating-mandate.js";
import { chiefPromotion, requireManager, withTeamLock, workerResponsibilityInLedger } from "./team-ownership.js";
import { delegationContext, readDelegationAgent } from "./conversations/delegation-records.js";
import { JobStore } from "./state/jobs.js";
import type { FileWorkScope } from "./state/conversation-files.js";
import { recordWorkerRemediation, retirementEvidence, type RemediationAction } from "./worker-performance.js";
import { readFinanceDatabase } from "./manual-finance.js";
import { pendingWorkerMail } from "./state/ordinary-mail.js";
import { modelUsageHold } from "./state/provider-usage.js";
import { reportCommitments } from "./order-operations.js";

type Status = "retained" | "deferred" | "awaiting-principal" | "adverse" | "retired";
type Case = {
  id: string; workerId: string; managerId: string; revision: number; status: Status;
  reason: string; defense: string; evidence: string | null; principalReason: string | null; createdAt: number;
};

function schema(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS worker_retirement_cases (
    id TEXT PRIMARY KEY, workerId TEXT NOT NULL, managerId TEXT NOT NULL, revision INTEGER NOT NULL,
    status TEXT NOT NULL, reason TEXT NOT NULL, defense TEXT NOT NULL, evidence TEXT,
    principalReason TEXT, createdAt INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS worker_retirement_history ON worker_retirement_cases(workerId,createdAt);
  CREATE TABLE IF NOT EXISTS worker_retirement_events (
    id INTEGER PRIMARY KEY, caseId TEXT NOT NULL REFERENCES worker_retirement_cases(id),
    actor TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL
  )`);
}

function event(db: Database.Database, caseId: string, actor: string, status: Status, reason: string) {
  db.prepare("INSERT INTO worker_retirement_events(caseId,actor,status,reason,at) VALUES (?,?,?,?,?)")
    .run(caseId, actor, status, reason, Date.now());
}

function activeTurn(db: Database.Database, scope: FileWorkScope) {
  if (delegationContext(db, scope).kind !== "assignment" || new JobStore(db, false).get(scope.jobId)?.state !== "running") {
    throw new Error("A current Chief conversation is required.");
  }
  if (!activeMandate()) throw new Error("A current operating mandate is required.");
  requireDispatch(scope.agentId, "manageTeams");
}

function explanation(value: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 4000) throw new Error("Record a reason up to 4000 characters.");
  return value.trim();
}

function getCase(db: Database.Database, id: string) {
  const row = db.prepare<[string], Case>("SELECT * FROM worker_retirement_cases WHERE id=?").get(id);
  if (!row) throw new Error("Retention case unavailable.");
  return row;
}

function evidenceFor(db: Database.Database, managerId: string, workerId: string) {
  const evidence = retirementEvidence(db, managerId, workerId, Date.now());
  return evidence ? JSON.stringify(evidence) : null;
}

export function submitWorkerRetentionCase(db: Database.Database, scope: FileWorkScope, workerId: string,
  defense: string, beforeEffect: () => void) {
  activeTurn(db, scope);
  requireManager(db, scope.agentId, scope.jobId, workerId);
  const argument = explanation(defense);
  return withTeamLock(teams => {
    schema(teams);
    const current = workerResponsibilityInLedger(teams, workerId);
    if (current.managerId !== scope.agentId) throw new Error("Only the responsible Chief may defend this Worker.");
    const evidence = evidenceFor(teams, scope.agentId, workerId);
    const prior = teams.prepare<[string], Case>(`SELECT * FROM worker_retirement_cases WHERE workerId=?
      AND status IN ('adverse','retired') ORDER BY createdAt DESC LIMIT 1`).get(workerId);
    if (prior) throw new Error("Resolve the existing retirement case first.");
    beforeEffect();
    const principal = chiefPromotion();
    const status: Status = !evidence ? "retained" : principal ? "awaiting-principal" : "deferred";
    const row: Case = { id: randomUUID(), workerId, managerId: scope.agentId, revision: current.revision,
      status, reason: !evidence ? "insufficient-evidence" : principal ? "principal-review" : "no-principal",
      defense: argument, evidence, principalReason: null, createdAt: Date.now() };
    teams.prepare(`INSERT INTO worker_retirement_cases VALUES
      (@id,@workerId,@managerId,@revision,@status,@reason,@defense,@evidence,@principalReason,@createdAt)`).run(row);
    event(teams, row.id, scope.agentId, status, row.reason);
    return { id: row.id, status, reason: row.reason };
  });
}

export function ruleWorkerRetentionCase(db: Database.Database, scope: FileWorkScope, caseId: string,
  decision: "retain" | "adverse", reason: string, beforeEffect: () => void) {
  activeTurn(db, scope);
  const promotion = chiefPromotion();
  if (!promotion || scope.agentId !== promotion.principalId) throw new Error("Only the Principal may rule on a Retention case.");
  if (decision !== "retain" && decision !== "adverse") throw new Error("Choose a ruling.");
  const rationale = explanation(reason);
  return withTeamLock(teams => {
    schema(teams);
    const row = getCase(teams, caseId);
    const current = workerResponsibilityInLedger(teams, row.workerId);
    const reconsider = row.status === "adverse" && decision === "retain";
    if ((row.status !== "awaiting-principal" && !reconsider) || current.managerId !== row.managerId || current.revision !== row.revision) {
      throw new Error("The case needs a current managing Chief review.");
    }
    if (decision === "adverse" && (!row.evidence || evidenceFor(teams, row.managerId, row.workerId) !== row.evidence)) {
      throw new Error("Evidence changed. Retain the Worker and request a fresh review.");
    }
    beforeEffect();
    const status = decision === "retain" ? "retained" : "adverse";
    teams.prepare("UPDATE worker_retirement_cases SET status=?,reason=?,principalReason=? WHERE id=?")
      .run(status, "principal-ruling", rationale, caseId);
    event(teams, caseId, scope.agentId, status, rationale);
    return { id: caseId, status };
  });
}

function obligations(workerId: string, managerId: string) {
  if (pendingWorkerMail(workerId)) return "An external message remains unconfirmed.";
  const allocation = readFinanceDatabase(db => db.prepare(`SELECT 1 FROM sqlite_master
    WHERE name='growth_worker_commitments'`).get() && db.prepare(`SELECT 1 FROM growth_worker_commitments
    WHERE agentId=? AND closedAt IS NULL LIMIT 1`).get(workerId));
  if (allocation) return "The Worker's financial allocation must be reconciled and closed first.";
  const pending = readDelegationAgent(managerId, db =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='chief_delegations'").get() &&
    db.prepare(`SELECT 1 FROM chief_delegations WHERE workerId=? AND state IN ('pending','queued','running','waiting')
      LIMIT 1`).get(workerId));
  if (pending) return "The managing Chief has outstanding Worker assignments.";
  const reports = reportCommitments(workerId);
  if (reports.commitments.length || reports.next) return "Customer or financial report obligations remain.";
  return readDelegationAgent(workerId, db => {
    if (db.prepare("SELECT 1 FROM agent_jobs WHERE state IN ('queued','running','needs_review') LIMIT 1").get()) {
      return "Worker Jobs remain open.";
    }
    if (db.prepare("SELECT 1 FROM recurring_jobs WHERE enabled=1 LIMIT 1").get()) return "Recurring work remains enabled.";
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='provider_usage'").get() && modelUsageHold(db)) {
      return "Provider usage remains unconfirmed.";
    }
  });
}

export function retireReviewedWorker(db: Database.Database, scope: FileWorkScope, caseId: string, beforeEffect: () => void) {
  activeTurn(db, scope);
  return withTeamLock(teams => {
    schema(teams);
    const row = getCase(teams, caseId);
    requireManager(db, scope.agentId, scope.jobId, row.workerId);
    const current = workerResponsibilityInLedger(teams, row.workerId);
    if (current.managerId !== scope.agentId || row.managerId !== scope.agentId || current.revision !== row.revision) {
      throw new Error("Only the current managing Chief may retire this Worker.");
    }
    if (row.status === "retired") return { id: caseId, status: "retired" as const };
    if (row.status !== "adverse" || !row.evidence || !row.principalReason ||
        evidenceFor(teams, row.managerId, row.workerId) !== row.evidence) {
      throw new Error("A current adverse Principal ruling is required.");
    }
    const blocker = obligations(row.workerId, row.managerId);
    if (blocker) throw new Error(blocker);
    if (!agentIds().includes(row.workerId)) throw new Error("Worker identity unavailable.");
    beforeEffect();
    teams.prepare("UPDATE worker_retirement_cases SET status='retired' WHERE id=?").run(caseId);
    event(teams, caseId, scope.agentId, "retired", "Obligations settled and active access removed.");
    return { id: caseId, status: "retired" as const };
  });
}

export function readWorkerRetentionCases(db: Database.Database, scope: FileWorkScope) {
  activeTurn(db, scope);
  const principal = chiefPromotion()?.principalId === scope.agentId;
  return withTeamLock(teams => {
    schema(teams);
    const rows = teams.prepare<[], Case>("SELECT * FROM worker_retirement_cases ORDER BY createdAt DESC, rowid DESC").all();
    return rows.filter(row => {
      if (principal) return true;
      try {
        const current = requireManager(db, scope.agentId, scope.jobId, row.workerId);
        return current.managerId === row.managerId && current.revision === row.revision;
      } catch { return false; }
    }).slice(0, 20).map(row => ({ ...row, evidence: row.evidence ? JSON.parse(row.evidence) as unknown : null,
      events: teams.prepare("SELECT actor,status,reason,at FROM worker_retirement_events WHERE caseId=? ORDER BY id")
        .all(row.id) }));
  });
}

export function startWorkerRemediation(db: Database.Database, scope: FileWorkScope, workerId: string,
  action: RemediationAction, reviewAfter: number, reason: string, beforeEffect: () => void) {
  activeTurn(db, scope);
  requireManager(db, scope.agentId, scope.jobId, workerId);
  const startedAt = new JobStore(db, false).get(scope.jobId)?.startedAt;
  if (startedAt == null || !Number.isSafeInteger(reviewAfter) || reviewAfter <= Date.now() ||
      (action !== "improvement" && action !== "reassignment")) throw new Error("Choose a future review deadline and remediation action.");
  const evidenceReference = JSON.stringify([scope.jobId, explanation(reason)]);
  beforeEffect();
  return recordWorkerRemediation({ managerId: scope.agentId, workerId, action, startedAt, reviewAfter, evidenceReference });
}
