import type Database from "better-sqlite3";
import { fileWorkScope } from "../state/conversation-files.js";
import { JobStore, conversationJobPrefix } from "../state/jobs.js";
import { fleetPaused } from "../state/fleet-state.js";
import { readWorkerProposal } from "../business-playbook.js";
import { workerApprovalStatuses } from "../worker-approval.js";
import { jobExecutionEvidence } from "../jobs/job-execution-evidence.js";
import { workSessionEvidence } from "./work-sessions.js";
import { ConversationInputError, conversationIdentifier, conversationJobId, getConversation, readConversationAgent, type Conversation } from "./conversation-records.js";
import { delegationRecovery, delegationsForJob } from "./delegation-service.js";
import { delegatedOutputs } from "./delegated-files.js";
import { conversationTurnRelation, projectTurn, unlinkedTurnEvidence, type ConversationTurn, type TurnRow } from "./conversation-turns.js";

const chief = "chief-of-staff";

function orderedConversations(agentId: string, db: Database.Database) {
  const sessions = workSessionEvidence(db, conversationJobPrefix(agentId));
  return db.prepare<[], Conversation>("SELECT * FROM chief_conversations").all()
    .map(row => {
      const workSession = sessions.get(row.id);
      const first = db.prepare<[string], { sender: string | null }>("SELECT sender FROM chief_messages WHERE conversationId=? ORDER BY rowid LIMIT 1").get(row.id);
      return { ...row, updatedAt: workSession?.lastActivityAt ?? row.updatedAt, workSession, origin: first?.sender === "Chief of Staff" ? "delegation" : "owner" };
    }).sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
}

function conversationPage(rows: ReturnType<typeof orderedConversations>, archived: boolean, before?: string) {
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

export function conversationLists(agentId: string, db: Database.Database, before?: string, archivedBefore?: string) {
  const rows = orderedConversations(agentId, db);
  const active = conversationPage(rows, false, before);
  const archived = conversationPage(rows, true, archivedBefore);
  return { conversations: active.rows, archivedConversations: archived.rows,
    conversationsNext: active.next, archivedConversationsNext: archived.next };
}

export function agentConversations(agentId: string, before?: string, archivedBefore?: string) {
  return readConversationAgent(agentId, db => {
    const jobs = new JobStore(db, false);
    return { ...conversationLists(agentId, db, before, archivedBefore),
      paused: fleetPaused() || Boolean(jobs.pauseReason()) || jobs.reviews().length > 0 };
  });
}

function publicJob(agentId: string, db: Database.Database, turn: ConversationTurn, reader: ReturnType<typeof jobExecutionEvidence>) {
  const { message } = turn;
  const job = turn.kind === "linked" ? turn.job : undefined;
  const id = conversationJobId(agentId, message.id);
  const evidence = job ? reader.detail(job) : undefined;
  const observation = evidence ?? unlinkedTurnEvidence(message, reader.checkedAt);
  const proposal = agentId === chief && job?.state === "succeeded" && !!job.output && !!readWorkerProposal(job.output);
  const approval = proposal ? workerApprovalStatuses().get(id) : undefined;
  const worker = approval?.state === "created" ? { id: approval.id, name: approval.name } : undefined;
  return {
    id: message.id, text: message.text, createdAt: message.createdAt, jobId: id,
    sender: message.sender ?? "You",
    delegation: message.delegationId && message.originConversationId ? {
      id: message.delegationId, parentId: message.parentDelegationId, originConversationId: message.originConversationId, originJobId: message.originJobId,
    } : undefined,
    delegations: agentId === chief ? delegationsForJob(db, id).map(row => ({ ...row, outputs: delegatedOutputs(row) })) : [],
    workMode: evidence?.workMode ?? (fileWorkScope(db, id)?.agentId === agentId ? "files" : "text"),
    state: job?.state ?? (turn.kind === "blocked" ? "failed" : "queued"),
    jobExists: Boolean(job),
    ownerResolved: observation.ownerResolved,
    hasCommittedOutput: observation.hasCommittedOutput,
    recovery: agentId !== chief && message.delegationId && !evidence?.ownerResolved && (job?.error || message.dispatchError)
      ? delegationRecovery(agentId, job?.error ?? message.dispatchError ?? "", message.conversationId, job?.failureKind) : undefined,
    output: job?.output ?? null, error: job?.error ?? message.dispatchError,
    sources: evidence?.sources ?? [], unassociatedSources: evidence?.unassociatedSources ?? [],
    sourcesUnavailable: evidence?.sourcesUnavailable ?? false,
    evidenceAvailability: evidence?.evidenceAvailability, partialEvidence: evidence?.partialEvidence ?? [],
    connectorEvidenceUnavailable: evidence?.connectorEvidenceUnavailable ?? [],
    activity: evidence?.events ?? [], attempts: evidence?.attempts ?? [], subagents: evidence?.subagents ?? [],
    currentActivity: evidence?.activity, partialOutput: evidence?.partialOutput,
    proposal: proposal && !worker && approval?.state !== "retired", worker,
    checkedAt: observation.checkedAt,
    startedAt: observation.startedAt, finishedAt: observation.finishedAt,
    lastEventAt: observation.lastEventAt, lastObservedAt: observation.lastObservedAt,
    fresh: observation.fresh, execution: observation.execution,
  };
}

export function agentConversation(agentId: string, id: string, before?: string, pageSize: 3 | 50 = 50) {
  return readConversationAgent(agentId, db => {
    const conversation = getConversation(db, conversationIdentifier(id));
    const boundary = before ? db.prepare<[string, string], { rowid: number }>(
      "SELECT rowid FROM chief_messages WHERE conversationId=? AND id=?",
    ).get(id, conversationIdentifier(before)) : undefined;
    if (before && !boundary) throw new ConversationInputError("Conversation page not found.");
    const rows = db.prepare<[string, number | null, number | null, number], TurnRow>(
      `SELECT * FROM ${conversationTurnRelation(db, conversationJobPrefix(agentId))}
       WHERE conversationId=? AND (? IS NULL OR messageRow<?) ORDER BY messageRow DESC LIMIT ?`,
    ).all(id, boundary?.rowid ?? null, boundary?.rowid ?? null, pageSize + 1);
    const page = rows.slice(0, pageSize);
    const workSession = workSessionEvidence(db, conversationJobPrefix(agentId), id).get(id);
    const ordered = orderedConversations(agentId, db);
    const active = ordered.filter(row => !row.archived);
    const index = active.findIndex(row => row.id === id);
    const reader = jobExecutionEvidence(db, agentId);
    const records = page.map(projectTurn);
    reader.prepareDetails(records.flatMap(turn => turn.kind === "linked" ? [turn.job.id] : []));
    return { ...conversation, updatedAt: workSession?.lastActivityAt ?? conversation.updatedAt, workSession,
      origin: ordered.find(row => row.id === id)?.origin ?? "owner",
      archived: Boolean(conversation.archived), messages: records.reverse().map(turn => publicJob(agentId, db, turn, reader)),
      olderConversationId: index >= 0 ? active[index + 1]?.id ?? null : null,
      newerConversationId: index > 0 ? active[index - 1]?.id ?? null : null,
      next: rows.length > pageSize ? page.at(-1)?.id ?? null : null };
  });
}
