import type Database from "better-sqlite3";
import { fileWorkScope } from "../state/conversation-files.js";
import { JobStore, conversationJobPrefix } from "../state/jobs.js";
import { fleetPaused } from "../state/fleet-state.js";
import { chiefPromotion, isChief, workerResponsibility } from "../team-ownership.js";
import { readWorkerProposal } from "../business-playbook.js";
import { workerApprovalStatuses, workerProposalPending } from "../worker-approval.js";
import { jobExecutionEvidence, type EvidenceAvailability } from "../jobs/job-execution-evidence.js";
import { agentSchemaVersion } from "../state/database.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { workSessionEvidence } from "./work-sessions.js";
import { ConversationInputError, ConversationRejected, conversationIdentifier, conversationJobId, readConversationAgent, type Conversation } from "./conversation-records.js";
import { delegationRecovery, delegationsForJob } from "./delegation-service.js";
import { delegatedOutputs } from "./delegated-files.js";
import { conversationTurnRelation, projectTurn, unlinkedTurnEvidence, type ConversationTurn, type TurnRow } from "./conversation-turns.js";

const chief = "chief-of-staff";

function historyRead(agentId: string, db: Database.Database, supervisor?: string) {
  const manager = isChief(agentId);
  const prefix = conversationJobPrefix(agentId);
  const tables = new Set(db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  const columns = (table: string) => new Set(db.prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)").all(table).map(row => row.name));
  const messages = columns("chief_messages");
  const jobs = columns("agent_jobs");
  const legacy = agentSchemaVersion(db) < SCHEMA_VERSION;
  const hasSender = messages.has("sender");
  const hasSessions = tables.has("work_sessions");
  if (!legacy && (!hasSender || !hasSessions)) throw new Error("Conversation schema unavailable.");
  const activityColumns = columns("chief_activity");
  const hasActivity = activityColumns.has("job_id") && activityColumns.has("at");
  const hasDelegations = tables.has("chief_delegations");
  const hasSessionTiming = ["started_at", "finished_at", "transition_at"].every(column => jobs.has(column));
  const hasJobTiming = hasSessionTiming && jobs.has("observed_at");
  const sessionActivityComplete = hasActivity && hasSessionTiming && (!manager || hasDelegations);
  const turns = conversationTurnRelation(db, prefix, supervisor ? { managerId: supervisor, workerId: agentId } : undefined);
  const sessions = hasSessions ? workSessionEvidence(db, prefix, undefined, { turns, hasActivity }) : undefined;
  const rows = db.prepare<[], Conversation & { firstOrigin: "delegation" | "owner" | null }>(`
    SELECT c.id,${supervisor ? `(SELECT substr(text,1,96) FROM ${turns}
      WHERE conversationId=c.id ORDER BY messageRow LIMIT 1)` : "c.title"} AS title,c.updatedAt,c.archived,
      (SELECT CASE WHEN sender='Chief of Staff' THEN 'delegation' ELSE 'owner' END
        FROM ${turns} WHERE conversationId=c.id ORDER BY messageRow LIMIT 1) AS firstOrigin
    FROM chief_conversations c
    ${supervisor ? "WHERE firstOrigin IS NOT NULL" : ""}
  `).all().map(({ firstOrigin, ...row }) => {
    const savedSession = sessions?.get(row.id);
    const workSession = savedSession && manager && !hasDelegations && !savedSession.active
      ? { ...savedSession, active: null } : savedSession;
    const observedActivity = workSession?.lastActivityAt ?? row.updatedAt;
    const origin = hasSender ? firstOrigin ?? (legacy ? null : "owner") : null;
    return { ...row, updatedAt: sessionActivityComplete ? observedActivity : Math.max(row.updatedAt, observedActivity), workSession, origin,
      evidenceAvailability: {
        origin: origin === null ? "unavailable" : "available",
        workSession: hasSessions ? "available" : "unavailable",
        workSessionActivity: !hasSessions || workSession && !sessionActivityComplete
          ? "unavailable" : workSession ? "available" : "not-applicable",
      } satisfies Record<string, EvidenceAvailability>,
    };
  }).sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
  return { rows, turns, manager, hasSender, hasDelegations, hasJobTiming, hasFileWork: tables.has("conversation_file_work") };
}

function conversationPage(rows: ReturnType<typeof historyRead>["rows"], archived: boolean, before?: string) {
  const boundary = before === undefined ? null : /^(\d+):(.+)$/.exec(before);
  if (before !== undefined && (!boundary || !Number.isSafeInteger(Number(boundary[1])))) throw new ConversationInputError("Invalid conversation page.");
  const timestamp = boundary ? Number(boundary[1]) : null;
  const id = boundary ? conversationIdentifier(boundary[2]) : null;
  const matching = rows.filter(row => Boolean(row.archived) === archived &&
    (timestamp === null || row.updatedAt < timestamp || (row.updatedAt === timestamp && id !== null && row.id.localeCompare(id) < 0)));
  const page = matching.slice(0, 100);
  const last = page.at(-1);
  return { rows: page, next: matching.length > 100 && last ? `${last.updatedAt}:${last.id}` : null };
}

export function conversationLists(agentId: string, db: Database.Database, before?: string, archivedBefore?: string, supervisor?: string) {
  const { rows } = historyRead(agentId, db, supervisor);
  const active = conversationPage(rows, false, before);
  const archived = conversationPage(rows, true, archivedBefore);
  return { conversations: active.rows, archivedConversations: archived.rows,
    ...(agentId === chief && { promotion: chiefPromotion() }),
    conversationsNext: active.next, archivedConversationsNext: archived.next };
}

export function agentConversations(agentId: string, before?: string, archivedBefore?: string, supervisor?: string) {
  return readConversationAgent(agentId, db => {
    const jobs = new JobStore(db, false);
    return { ...conversationLists(agentId, db, before, archivedBefore, supervisor),
      ...(!isChief(agentId) && { responsibility: workerResponsibility(agentId) }),
      paused: fleetPaused() || Boolean(jobs.pauseReason()) || jobs.reviews().length > 0 };
  });
}

function publicJob(agentId: string, db: Database.Database, turn: ConversationTurn, reader: ReturnType<typeof jobExecutionEvidence>,
  { manager, hasSender, hasFileWork, hasDelegations, hasJobTiming }: Omit<ReturnType<typeof historyRead>, "rows" | "turns">) {
  const { message } = turn;
  const job = turn.kind === "linked" ? turn.job : undefined;
  const error = job?.error ?? message.dispatchError;
  const id = conversationJobId(agentId, message.id);
  const evidence = job ? reader.detail(job) : undefined;
  const observation = evidence ?? unlinkedTurnEvidence(message, reader.checkedAt);
  const proposal = agentId === chief && job?.state === "succeeded" && !!job.output && !!readWorkerProposal(job.output);
  const approval = proposal ? workerApprovalStatuses().get(id) : undefined;
  const worker = approval?.state === "created" ? { id: approval.id, name: approval.name } : undefined;
  const evidenceAvailability = {
    ...observation.evidenceAvailability,
    ...(job && manager && !hasDelegations && { delegations: "unavailable" }),
    ...(job && !hasJobTiming && { executionTiming: "unavailable" }),
  } satisfies Record<string, EvidenceAvailability>;
  return {
    id: message.id, text: message.text, createdAt: message.createdAt, jobId: id,
    sender: hasSender ? message.sender ?? "You" : null,
    delegation: message.delegationId && message.originConversationId ? {
      ...(message.sender === "Chief of Staff" && { managerId: message.managerId ?? chief }),
      id: message.delegationId, parentId: message.parentDelegationId, originConversationId: message.originConversationId, originJobId: message.originJobId,
    } : undefined,
    delegations: hasDelegations && manager ? delegationsForJob(db, id, agentId).map(row => ({ ...row, outputs: delegatedOutputs(row) })) : [],
    workMode: evidence?.workMode ?? (!hasFileWork ? "unavailable" : fileWorkScope(db, id)?.agentId === agentId ? "files" : "text"),
    state: job?.state ?? (turn.kind === "blocked" ? "failed" : "queued"),
    jobExists: Boolean(job),
    ownerResolved: observation.ownerResolved,
    hasCommittedOutput: observation.hasCommittedOutput,
    recovery: !manager && message.delegationId && !evidence?.ownerResolved && error
      ? delegationRecovery(agentId, error, message.conversationId, job?.failureKind) : undefined,
    output: job?.output ?? null, error,
    sources: evidence?.sources ?? [], unassociatedSources: evidence?.unassociatedSources ?? [],
    sourcesUnavailable: evidence?.sourcesUnavailable ?? false,
    evidenceAvailability, partialEvidence: Object.entries(evidenceAvailability).flatMap(([name, status]) => status === "unavailable" ? [name] : []),
    connectorEvidenceUnavailable: evidence?.connectorEvidenceUnavailable ?? [],
    activity: evidence?.events ?? [], attempts: evidence?.attempts ?? [], subagents: evidence?.subagents ?? [],
    currentActivity: evidence?.activity, partialOutput: evidence?.partialOutput,
    proposal: proposal && workerProposalPending(approval), worker,
    checkedAt: observation.checkedAt,
    startedAt: observation.startedAt, finishedAt: observation.finishedAt,
    lastEventAt: observation.lastEventAt, lastObservedAt: observation.lastObservedAt,
    fresh: observation.fresh, execution: observation.execution,
  };
}

export function agentConversation(agentId: string, id: string, before?: string, pageSize: 3 | 50 = 50, supervisor?: string) {
  return readConversationAgent(agentId, db => {
    conversationIdentifier(id);
    const history = historyRead(agentId, db, supervisor);
    const conversation = history.rows.find(row => row.id === id);
    if (!conversation) throw new ConversationRejected("Conversation not found.");
    const boundary = before ? db.prepare<[string, string], { rowid: number }>(
      `SELECT messageRow AS rowid FROM ${history.turns} WHERE conversationId=? AND id=?`,
    ).get(id, conversationIdentifier(before)) : undefined;
    if (before && !boundary) throw new ConversationInputError("Conversation page not found.");
    const rows = db.prepare<[string, number | null, number | null, number], TurnRow>(
      `SELECT * FROM ${history.turns}
       WHERE conversationId=? AND (? IS NULL OR messageRow<?) ORDER BY messageRow DESC LIMIT ?`,
    ).all(id, boundary?.rowid ?? null, boundary?.rowid ?? null, pageSize + 1);
    const page = rows.slice(0, pageSize);
    const active = history.rows.filter(row => !row.archived);
    const index = active.findIndex(row => row.id === id);
    const reader = jobExecutionEvidence(db, agentId);
    const records = page.map(projectTurn);
    reader.prepareDetails(records.flatMap(turn => turn.kind === "linked" ? [turn.job.id] : []));
    return { ...conversation, archived: Boolean(conversation.archived),
      messages: records.reverse().map(turn => publicJob(agentId, db, turn, reader, history)),
      olderConversationId: index >= 0 ? active[index + 1]?.id ?? null : null,
      newerConversationId: index > 0 ? active[index - 1]?.id ?? null : null,
      next: rows.length > pageSize ? page.at(-1)?.id ?? null : null };
  });
}
