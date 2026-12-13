import type Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { agentDirectory, isAgentId } from "../fleet-paths.js";
import { activeMandate, requireChiefDispatch } from "../operating-mandate.js";
import { readReportEvidence } from "../order-operations.js";
import { recordChiefActivity } from "../state/chief-activity.js";
import type { FileWorkScope } from "../state/conversation-files.js";
import { JobStore, conversationMessageId, executionStatus, jobResolvedByOwner, workerChatJobPrefix } from "../state/jobs.js";
import { chiefPromotion, historicalChiefs, isChief, recentTeamRequests, teamTransfers, teamRevision, transferredSource, workerResponsibility } from "../team-ownership.js";
import { delegationContext, hasLinkedWorkerMessage, readDelegationAgent, stableDelegationId, type Delegation } from "./delegation-records.js";
import { conversationIdentifier, conversationJobId } from "./conversation-records.js";
import { assignedStrategy } from "./team-handover.js";
import { finding } from "./operational-finding.js";

type Query = { directory: true } | { managerId: string; before: number } | { workerId: string } | { workerId: string; invoiceId: string } | { workerId: string; delegationId: string };

function parseQuery(raw: string): Query {
  const input: unknown = raw.length <= 1000 && JSON.parse(raw);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Choose a Chief or an exact Worker record.");
  const keys = Object.keys(input);
  if (!keys.length) return { directory: true };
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
  type Assignment = { cursor: number; id: string; createdAt: number } & (
    { kind: "assigned" } & Pick<Delegation, "workerId" | "workerMessageId" | "workerConversationId"> |
    { kind: "inherited"; receiptId: string; parentId: string | null } |
    { kind: "report" }
  );
  const { rows, reports } = readDelegationAgent(managerId, db => db.transaction(() => {
    const rows = db.prepare<[number], Assignment>(`
    SELECT * FROM (
      SELECT rowid*2 AS cursor,'assigned' AS kind,id,workerId,workerMessageId,workerConversationId,createdAt,
        NULL AS receiptId,NULL AS parentId FROM chief_delegations WHERE parentId IS NULL AND workerConversationId IS NOT NULL
      UNION ALL
      SELECT rowid*2+1,'inherited',delegationId,NULL,NULL,NULL,createdAt,id,parentDelegationId FROM chief_messages
        WHERE delegationId IS NOT NULL AND originJobId IS NOT NULL AND sender='Archipelago'
      UNION ALL
      SELECT rowid*2+1,'report',id,NULL,NULL,NULL,createdAt,NULL,NULL FROM chief_messages
        WHERE delegationId IS NULL AND sender IS NULL
    ) WHERE cursor<? ORDER BY cursor DESC LIMIT 11`).all(before);
    const jobs = new JobStore(db, false);
    const reports = rows.slice(0, 10).flatMap(row => {
      if (row.kind !== "report" || managerId === "chief-of-staff") return [];
      const job = jobs.get(conversationJobId(managerId, row.id));
      if (job?.state !== "succeeded" || jobResolvedByOwner(job)) return [];
      const report = finding(job.output);
      return report ? [{ source: "agent_jobs", jobId: job.id, lastEventAt: job.lastEventAt,
        status: "reported", finding: report }] : [];
    });
    return { rows, reports };
  })());
  let incomplete = false;
  const inherited: { workerId: string; delegationId: string; parentId: string | null;
    source: "chief_messages"; receiptId: string; createdAt: number }[] = [];
  const assignments = rows.slice(0, 10).flatMap(row => {
    if (row.kind === "report") return [];
    try {
      if (row.kind === "inherited") {
        const source = transferredSource(row.id);
        if (source && row.receiptId === stableDelegationId([row.id, "result"]) &&
            readDelegationAgent(source.workerId, db => db.prepare(
              "SELECT 1 FROM chief_messages WHERE id=? AND delegationId=? AND parentDelegationId IS ?"
            ).get(source.messageId, row.id, row.parentId))) {
          inherited.push({ workerId: source.workerId, delegationId: row.id, parentId: row.parentId,
            source: "chief_messages", receiptId: row.receiptId, createdAt: row.createdAt });
        }
        return [];
      }
      if (readDelegationAgent(row.workerId, db => hasLinkedWorkerMessage(db, row))) {
        return [{ workerId: row.workerId, delegationId: row.id, createdAt: row.createdAt }];
      }
    } catch { incomplete = true; }
    return [];
  });
  return { managerId, source: "chief_delegations", assignments, inherited, reports, incomplete, next: rows.length > 10 ? rows[9].cursor : undefined,
    publicRequests: recentTeamRequests(managerId) };
}

type Turn = {
  id: string; delegationId: string; parentId: string | null; managerId: string | null;
  conversationId: string; createdAt: number; originJobId: string; owner: number; blocked: number;
};

function lineage(db: Database.Database, delegationId: string) {
  return db.prepare<[string], Turn>(`WITH RECURSIVE related(id) AS (
    SELECT delegationId FROM chief_messages WHERE delegationId=?
    UNION SELECT m.delegationId FROM chief_messages m JOIN related r ON m.parentDelegationId=r.id
    UNION SELECT m.parentDelegationId FROM chief_messages m JOIN related r ON m.delegationId=r.id
  ) SELECT id,delegationId,parentDelegationId AS parentId,managerId,conversationId,
    createdAt,originJobId,sender IS NULL AS owner,dispatchError IS NOT NULL AS blocked FROM chief_messages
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
  const followups = db.prepare<[string, string, string, string], { id: string }>(`
    SELECT id FROM chief_delegations WHERE workerId=? AND parentId=? AND workerConversationId IS NOT NULL
    UNION SELECT delegationId FROM chief_messages WHERE parentDelegationId=? AND originJobId=?`)
    .all(workerId, turn.delegationId, turn.delegationId, turn.originJobId);
  return { claim, receipt, followups };
}

function recallLineage(workerId: string, delegationId: string, managers: Set<string>, chiefs: Set<string>) {
  const turns = readDelegationAgent(workerId, db => db.transaction(() => {
    const jobs = new JobStore(db, false);
    return lineage(db, delegationId).map(turn => ({ turn, job: jobs.get(workerChatJobPrefix + turn.id) }));
  })());
  if (!turns.length || turns.length > 20 || turns[0].turn.parentId) return { status: "unavailable" };
  for (const { turn } of turns) {
    if (turn.managerId && chiefs.has(turn.managerId)) managers.add(turn.managerId);
  }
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
  const observed = turns.map(({ turn, job }) => {
    const { delegationId, parentId, createdAt } = turn;
    const rows = accounts.filter(row => row.delegationId === delegationId);
    const reported = job?.state === "succeeded" && !jobResolvedByOwner(job);
    const claims = rows.flatMap(({ managerId, claim }) => claim ? [{ managerId, source: "chief_delegations",
      finding: reported && claim.state === "succeeded" && job.output ? finding(claim.output) : undefined,
      originJobId: claim.originJobId, state: claim.state, updatedAt: claim.updatedAt }] : []);
    const receipts = rows.flatMap(({ managerId, receipt }) => receipt ? [{ managerId, source: "chief_messages", ...receipt }] : []);
    const missingFollowup = rows.some(row => row.followups.some(child => !turns.some(t => t.turn.delegationId === child.id)));
    const conflict = rows.some(({ claim }) => claim && (claim.state !== (turn.blocked ? "blocked" : job?.state) ||
      claim.output !== null && claim.output !== job?.output));
    const confirmed = turn.owner ? delegationId === stableDelegationId([workerId, turn.id, "owner-intervention"]) &&
      (claims.length > 0 || receipts.length > 0)
      : claims.some(claim => claim.managerId === (turn.managerId ?? "chief-of-staff"));
    const status = !confirmed || missingFollowup || unavailable.length ? "unavailable"
      : turn.blocked ? "blocked" : !job ? "unavailable" : conflict ? "conflict"
      : executionStatus(job) === "unconfirmed" ? "stale" : reported ? "verified" : job.state === "failed" ? "failed" : "unverified";
    return { delegationId, parentId, createdAt, requestedBy: turn.owner ? "owner" : "chief",
      status, conflict, claims, receipts,
      job: job && { source: "agent_jobs", id: job.id, state: job.state, lastEventAt: job.lastEventAt,
        finding: reported && confirmed ? finding(job.output) : undefined,
        ownerResolved: jobResolvedByOwner(job), execution: executionStatus(job) } };
  });
  const history = observed.map(row => {
    const metric = row.job?.finding?.metric;
    const supersededBy = observed.filter(child => child.parentId === row.delegationId && child.status === "verified" &&
      child.job?.finding?.kind === "Correction" && child.job.finding.metric === metric).map(child => child.delegationId);
    return { ...row, supersededBy, status: supersededBy.length ? "superseded" : row.status };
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
  const chiefs = new Set([...managers, ...historicalChiefs()]);
  if ("directory" in query) return { chiefs: [...chiefs], promotion, source: "teams.db" };
  if ("managerId" in query) {
    if (!chiefs.has(query.managerId)) throw new Error("Choose a Team Chief.");
    try { return chiefHistory(query.managerId, query.before); }
    catch { return { managerId: query.managerId, status: "unavailable" }; }
  }
  const { workerId } = query;
  const transfers = teamTransfers(workerId);
  if (!transfers || chiefs.has(workerId)) throw new Error("Choose a Worker.");
  for (const transfer of transfers) {
    managers.add(transfer.managerId);
    if (transfer.previousManagerId) managers.add(transfer.previousManagerId);
  }
  try {
    const directory = agentDirectory(workerId);
    if (!fs.lstatSync(directory).isDirectory() ||
        (fs.lstatSync(path.join(directory, "agent.json"), { throwIfNoEntry: false }) && isChief(workerId))) return { status: "unavailable" };
    if ("invoiceId" in query) return { workerId, transfers, report: readReportEvidence(workerId, query.invoiceId) ?? { status: "unavailable" } };
    if ("delegationId" in query) return { workerId, transfers, ...recallLineage(workerId, query.delegationId, managers, chiefs) };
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
    recordChiefActivity(db, scope.jobId, "companyRecall");
    return JSON.stringify({ observedAt: Date.now(), authority: "none", ...result });
  };
}
