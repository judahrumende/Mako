import type Database from "better-sqlite3";
import { isAgentId } from "../fleet-paths.js";
import { activeMandate, requireChiefDispatch } from "../operating-mandate.js";
import { readReportEvidence } from "../order-operations.js";
import type { FileWorkScope } from "../state/conversation-files.js";
import { JobStore, conversationMessageId, executionStatus, jobResolvedByOwner, workerChatJobPrefix } from "../state/jobs.js";
import { chiefPromotion, hasManagedTeam, isChief, recentTeamRequests, teamTransfers, teamRevision, workerResponsibility } from "../team-ownership.js";
import { delegationContext, hasLinkedWorkerMessage, readDelegationAgent, stableDelegationId, type Delegation } from "./delegation-records.js";
import { conversationIdentifier } from "./conversation-records.js";
import { assignedStrategy } from "./team-handover.js";

type Query = { managerId: string; before: number } | { workerId: string } | { workerId: string; invoiceId: string } | { workerId: string; delegationId: string };

function parseQuery(raw: string): Query {
  const input: unknown = raw.length <= 1000 && JSON.parse(raw);
  if (!input || typeof input !== "object") throw new Error("Choose a Chief or an exact Worker record.");
  const keys = Object.keys(input);
  if ("managerId" in input && typeof input.managerId === "string" && isAgentId(input.managerId) &&
      keys.every(key => key === "managerId" || key === "before")) {
    const before = "before" in input ? input.before : Number.MAX_SAFE_INTEGER;
    if (typeof before === "number" && Number.isSafeInteger(before) && before > 0) return { managerId: input.managerId, before };
  }
  if ("workerId" in input && typeof input.workerId === "string" && isAgentId(input.workerId) && keys.length <= 2) {
    const { workerId } = input;
    if (keys.length === 1) return { workerId };
    if ("delegationId" in input) return { workerId, delegationId: conversationIdentifier(input.delegationId) };
    if ("invoiceId" in input && typeof input.invoiceId === "string" && /^AP[0-9A-F]{14}$/.test(input.invoiceId)) {
      return { workerId, invoiceId: input.invoiceId };
    }
  }
  throw new Error("Choose a Chief or an exact Worker record.");
}

function chiefHistory(managerId: string, before: number) {
  type Assignment = Pick<Delegation, "id" | "workerId" | "workerMessageId" | "workerConversationId" | "createdAt"> & { cursor: number };
  const rows = readDelegationAgent(managerId, db => db.prepare<[number], Assignment>(`
    SELECT rowid AS cursor,id,workerId,workerMessageId,workerConversationId,createdAt FROM chief_delegations
    WHERE rowid<? AND parentId IS NULL AND workerConversationId IS NOT NULL ORDER BY rowid DESC LIMIT 11`).all(before));
  let incomplete = false;
  const assignments = rows.slice(0, 10).flatMap(row => {
    try {
      if (readDelegationAgent(row.workerId, db => hasLinkedWorkerMessage(db, row))) {
        return [{ workerId: row.workerId, delegationId: row.id, createdAt: row.createdAt }];
      }
    } catch { incomplete = true; }
    return [];
  });
  return { managerId, source: "chief_delegations", assignments, incomplete, next: rows.length > 10 ? rows[9].cursor : undefined,
    publicRequests: recentTeamRequests(managerId) };
}

type Turn = {
  id: string; delegationId: string; parentId: string | null; managerId: string | null;
  conversationId: string; createdAt: number; originJobId: string; owner: number;
};

function lineage(db: Database.Database, delegationId: string) {
  return db.prepare<[string], Turn>(`WITH RECURSIVE related(id) AS (
    SELECT delegationId FROM chief_messages WHERE delegationId=?
    UNION SELECT m.delegationId FROM chief_messages m JOIN related r ON m.parentDelegationId=r.id
    UNION SELECT m.parentDelegationId FROM chief_messages m JOIN related r ON m.delegationId=r.id
  ) SELECT id,delegationId,parentDelegationId AS parentId,managerId,conversationId,
    createdAt,originJobId,sender IS NULL AS owner FROM chief_messages
    WHERE delegationId IN (SELECT id FROM related) ORDER BY rowid LIMIT 21`).all(delegationId);
}

function chiefAccount(db: Database.Database, workerId: string, turn: Turn) {
  const claim = db.prepare<[string, string, string, string, string, string], Pick<Delegation, "state" | "updatedAt" | "originJobId" | "output">>(
    `SELECT state,updatedAt,originJobId,output FROM chief_delegations
      WHERE workerId=? AND id=? AND workerMessageId=? AND workerConversationId=? AND workerJobId=? AND originJobId=?`)
    .get(workerId, turn.delegationId, turn.id, turn.conversationId, workerChatJobPrefix + turn.id, turn.originJobId);
  const receipt = db.prepare<[string, string, string | null], { id: string; createdAt: number }>(
    `SELECT id,createdAt FROM chief_messages WHERE id=? AND delegationId=? AND originJobId IS ?`)
    .get(stableDelegationId([turn.delegationId, "result"]), turn.delegationId, claim ? null : turn.originJobId);
  const corrections = db.prepare<[string, string, string, string], { id: string }>(`
    SELECT id FROM chief_delegations WHERE workerId=? AND parentId=? AND workerConversationId IS NOT NULL
    UNION SELECT delegationId FROM chief_messages WHERE parentDelegationId=? AND originJobId=?`)
    .all(workerId, turn.delegationId, turn.delegationId, turn.originJobId);
  return { claim, receipt, corrections };
}

function recallLineage(workerId: string, delegationId: string, managers: Set<string>) {
  const turns = readDelegationAgent(workerId, db => db.transaction(() => {
    const jobs = new JobStore(db, false);
    return lineage(db, delegationId).map(turn => ({ turn, job: jobs.get(workerChatJobPrefix + turn.id) }));
  })());
  if (!turns.length || turns.length > 20 || turns[0].turn.parentId) return { status: "unavailable" };
  const unavailable: string[] = [];
  const accounts = [...managers].flatMap(managerId => {
    try {
      return readDelegationAgent(managerId, db => db.transaction(() =>
        turns.map(({ turn }) => ({ managerId, delegationId: turn.delegationId, ...chiefAccount(db, workerId, turn) })))());
    } catch {
      unavailable.push(managerId);
      return [];
    }
  });
  const history = turns.map(({ turn, job }) => {
    const { delegationId, parentId, createdAt } = turn;
    const rows = accounts.filter(row => row.delegationId === delegationId);
    const claims = rows.flatMap(({ managerId, claim }) => claim ? [{ managerId, source: "chief_delegations",
      originJobId: claim.originJobId, state: claim.state, updatedAt: claim.updatedAt }] : []);
    const receipts = rows.flatMap(({ managerId, receipt }) => receipt ? [{ managerId, source: "chief_messages", ...receipt }] : []);
    const supersededBy = turns.filter(child => child.turn.parentId === delegationId).map(child => child.turn.delegationId);
    const missingCorrection = rows.some(row => row.corrections.some(child => !supersededBy.includes(child.id)));
    const conflict = rows.some(({ claim }) => claim && (claim.state !== job?.state ||
      claim.output !== null && claim.output !== job?.output));
    const confirmed = turn.owner ? delegationId === stableDelegationId([workerId, turn.id, "owner-intervention"])
      : claims.some(claim => claim.managerId === (turn.managerId ?? "chief-of-staff"));
    const status = !job || !confirmed || missingCorrection || unavailable.length ? "unavailable"
      : supersededBy.length ? "superseded" : conflict ? "conflict"
      : executionStatus(job) === "unconfirmed" ? "stale" : "verified";
    return { delegationId, parentId, createdAt, requestedBy: turn.owner ? "owner" : "chief",
      status, supersededBy, conflict, claims, receipts,
      job: job && { source: "agent_jobs", id: job.id, state: job.state, lastEventAt: job.lastEventAt,
        ownerResolved: jobResolvedByOwner(job), execution: executionStatus(job) } };
  });
  return { history, unavailable };
}

function currentPrincipalClaim(db: Database.Database, scope: FileWorkScope) {
  const job = new JobStore(db, false).get(scope.jobId);
  if (job?.state !== "running" || !job.leaseUntil || job.leaseUntil <= Date.now() ||
      delegationContext(db, scope).kind !== "assignment" || chiefPromotion()?.principalId !== scope.agentId ||
      db.prepare("SELECT teamRevision FROM chief_messages WHERE id=?").pluck().get(conversationMessageId(scope.jobId)) !== teamRevision()) return;
  return job.claim;
}

function evidence(query: Query) {
  const promotion = chiefPromotion();
  if (!promotion) throw new Error("Principal unavailable.");
  const managers = new Set([promotion.principalId, promotion.firstChief, promotion.secondChief]);
  if ("managerId" in query) {
    if (!managers.has(query.managerId) && !hasManagedTeam(query.managerId)) throw new Error("Choose a Team Chief.");
    try { return chiefHistory(query.managerId, query.before); }
    catch { return { managerId: query.managerId, status: "unavailable" }; }
  }
  const { workerId } = query;
  const transfers = teamTransfers(workerId);
  if (!transfers || managers.has(workerId)) throw new Error("Choose a Worker.");
  for (const transfer of transfers) managers.add(transfer.managerId);
  try {
    if (!transfers.length && isChief(workerId)) return { status: "unavailable" };
    if ("invoiceId" in query) return { workerId, transfers, report: readReportEvidence(workerId, query.invoiceId) ?? { status: "unavailable" } };
    if ("delegationId" in query) return { workerId, transfers, ...recallLineage(workerId, query.delegationId, managers) };
    const strategy = assignedStrategy(workerId);
    return { workerId, transfers, source: transfers.length ? "transfers" : "chief_promotion",
      responsibility: workerResponsibility(workerId), strategy: strategy && { source: "agent.json", ...strategy } };
  } catch {
    return { workerId, transfers, status: "unavailable" };
  }
}

export function principalRecall(db: Database.Database, scope: FileWorkScope) {
  const claim = currentPrincipalClaim(db, scope);
  const revision = activeMandate()?.revision;
  if (!claim || !revision) return;
  function checkAccess() {
    requireChiefDispatch("manageTeams");
    if (activeMandate()?.revision !== revision || currentPrincipalClaim(db, scope) !== claim) {
      throw new Error("Start a current Principal turn to recall Team history.");
    }
  }
  return (raw: string) => {
    checkAccess();
    const result = evidence(parseQuery(raw));
    checkAccess();
    return JSON.stringify({ observedAt: Date.now(), authority: "none", ...result });
  };
}
