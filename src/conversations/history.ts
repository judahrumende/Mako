import { acceptedCommand, commandRows, type CommandReadAccess, type CommandRow } from "./command-records.js";
import { visibleHistory } from "./command-visibility.js";
import type Database from "better-sqlite3";
import { fileWorkScope } from "../state/conversation-files.js";
import { JobStore, conversationJobPrefix } from "../state/jobs.js";
import { fleetPaused } from "../state/fleet-state.js";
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

function historyRead(agentId: string, db: Database.Database, access?: CommandReadAccess) {
  const prefix = conversationJobPrefix(agentId);
  const tables = new Set(db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  const columns = (table: string) => new Set(db.prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)").all(table).map(row => row.name));
  const messages = columns("chief_messages");
  const jobs = columns("agent_jobs");
  const legacy = agentSchemaVersion(db) < SCHEMA_VERSION;
  const visible = agentId === chief && tables.has("cc_turns") ? visibleHistory(db, access) : undefined;
  const commands = visible?.commands;
  const hasCommands = Boolean(commands);
  const hasSender = messages.has("sender");
  const hasSessions = tables.has("work_sessions");
  if (!legacy && (!hasSender || !hasSessions)) throw new Error("Conversation schema unavailable.");
  const activityColumns = columns("chief_activity");
  const hasActivity = activityColumns.has("job_id") && activityColumns.has("at");
  const hasDelegations = tables.has("chief_delegations");
  const hasSessionTiming = ["started_at", "finished_at", "transition_at"].every(column => jobs.has(column));
  const hasJobTiming = hasSessionTiming && jobs.has("observed_at");
  const sessionActivityComplete = hasActivity && hasSessionTiming && (agentId !== chief || hasDelegations);
  const turns = conversationTurnRelation(db, prefix);
  const sessions = hasSessions ? workSessionEvidence(db, prefix, undefined, { turns, hasActivity, commands }) : undefined;
  const rows = db.prepare<[], Conversation & { firstOrigin: "delegation" | "owner" | null }>(`
    SELECT c.id,c.title,c.updatedAt,c.archived,
      (SELECT CASE WHEN sender='Chief of Staff' THEN 'delegation' ELSE 'owner' END
        FROM ${turns} WHERE conversationId=c.id ORDER BY messageRow LIMIT 1) AS firstOrigin
    FROM ${visible?.conversations ?? "chief_conversations"} c
  `).all().map(({ firstOrigin, ...row }) => {
    const savedSession = sessions?.get(row.id);
    const workSession = savedSession && agentId === chief && !hasDelegations && !savedSession.active
      ? { ...savedSession, active: null } : savedSession;
    const observedActivity = workSession?.lastActivityAt ?? row.updatedAt;
    // Command-only v14 chats have no chief_messages row to identify their Owner.
    const origin = hasSender ? firstOrigin ?? (legacy && !hasCommands ? null : "owner") : null;
    return { ...row, updatedAt: sessionActivityComplete ? observedActivity : Math.max(row.updatedAt, observedActivity), workSession, origin,
      evidenceAvailability: {
        origin: origin === null ? "unavailable" : "available",
        workSession: hasSessions ? "available" : "unavailable",
        workSessionActivity: !hasSessions || workSession && !sessionActivityComplete
          ? "unavailable" : workSession ? "available" : "not-applicable",
      } satisfies Record<string, EvidenceAvailability>,
    };
  }).sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
  return { rows, turns, commands, hasCommands, hasSender, hasDelegations, hasJobTiming, hasFileWork: tables.has("conversation_file_work") };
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

export function conversationLists(agentId: string, db: Database.Database, before?: string, archivedBefore?: string, access?: CommandReadAccess) {
  const { rows } = historyRead(agentId, db, access);
  const active = conversationPage(rows, false, before);
  const archived = conversationPage(rows, true, archivedBefore);
  return { conversations: active.rows, archivedConversations: archived.rows,
    conversationsNext: active.next, archivedConversationsNext: archived.next };
}

export function agentConversations(agentId: string, before?: string, archivedBefore?: string, access?: CommandReadAccess) {
  return readConversationAgent(agentId, db => {
    const jobs = new JobStore(db, false);
    return { ...conversationLists(agentId, db, before, archivedBefore, access),
      paused: fleetPaused() || Boolean(jobs.pauseReason()) || jobs.reviews().length > 0 };
  });
}

function publicJob(agentId: string, db: Database.Database, turn: ConversationTurn, reader: ReturnType<typeof jobExecutionEvidence>,
  { hasSender, hasFileWork, hasDelegations, hasJobTiming }: Omit<ReturnType<typeof historyRead>, "rows" | "turns">) {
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
    ...(job && agentId === chief && !hasDelegations && { delegations: "unavailable" }),
    ...(job && !hasJobTiming && { executionTiming: "unavailable" }),
  } satisfies Record<string, EvidenceAvailability>;
  return {
    id: message.id, text: message.text, createdAt: message.createdAt, jobId: id,
    sender: hasSender ? message.sender ?? "You" : null,
    delegation: message.delegationId && message.originConversationId ? {
      id: message.delegationId, parentId: message.parentDelegationId, originConversationId: message.originConversationId, originJobId: message.originJobId,
    } : undefined,
    delegations: agentId === chief && hasDelegations ? delegationsForJob(db, id).map(row => ({ ...row, outputs: delegatedOutputs(row) })) : [],
    workMode: evidence?.workMode ?? (!hasFileWork ? "unavailable" : fileWorkScope(db, id)?.agentId === agentId ? "files" : "text"),
    state: job?.state ?? (turn.kind === "blocked" ? "failed" : "queued"),
    jobExists: Boolean(job),
    ownerResolved: observation.ownerResolved,
    hasCommittedOutput: observation.hasCommittedOutput,
    recovery: agentId !== chief && message.delegationId && !evidence?.ownerResolved && error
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

type TurnKey = { id: string; createdAt: number; origin: number; sequence: number };

// A bare UUID remains a valid legacy message cursor. The two rowid ceilings
// also exclude backdated imports made after the Owner opened the first page.
function mixedPage(db: Database.Database, commands: string, id: string, before: string | undefined, size: number) {
  const limits = db.prepare<[], { jobs: number; local: number }>(`SELECT
    COALESCE((SELECT MAX(rowid) FROM chief_messages),0) AS jobs,
    COALESCE((SELECT MAX(rowid) FROM cc_turns),0) AS local`).get()!;
  const cursor = before && /^cc1:(\d+):(\d+):([a-f0-9-]{36})$/i.exec(before);
  if (cursor) {
    limits.jobs = Number(cursor[1]);
    limits.local = Number(cursor[2]);
    if (!Number.isSafeInteger(limits.jobs) || !Number.isSafeInteger(limits.local)) throw new ConversationInputError("Invalid conversation page.");
  }
  const key = before ? conversationIdentifier(cursor ? cursor[3] : before) : null;
  const sources = ["chief_messages", commands] as const;
  const anchor = key ? db.prepare<[string, string, string, string], TurnKey>(sources.map((table, origin) =>
    `SELECT id,createdAt,${origin} AS origin,rowid AS sequence FROM ${table} WHERE conversationId=? AND id=?`,
  ).join(" UNION ALL ")).get(id, key, id, key) : undefined;
  if (before && !anchor) throw new ConversationInputError("Conversation page not found.");
  const keys = sources.flatMap((table, origin) => db.prepare<unknown[], TurnKey>(
    `SELECT id,createdAt,${origin} AS origin,rowid AS sequence FROM ${table}
      WHERE conversationId=? AND rowid<=?
      ${anchor ? `AND (createdAt,${origin},rowid)<(?,?,?)` : ""}
      ORDER BY createdAt DESC,rowid DESC LIMIT ?`,
  ).all(id, origin ? limits.local : limits.jobs, ...(anchor ? [anchor.createdAt, anchor.origin, anchor.sequence] : []), size + 1));
  keys.sort((a, b) => b.createdAt - a.createdAt || b.origin - a.origin || b.sequence - a.sequence);
  const page = keys.slice(0, size);
  return { page, next: keys.length > size ? `cc1:${limits.jobs}:${limits.local}:${page.at(-1)!.id}` : null };
}

function turnPage(db: Database.Database, history: ReturnType<typeof historyRead>, id: string, before: string | undefined, size: number) {
  // Unmixed transcripts retain their original insertion order, including imported
  // rows with non-monotonic timestamps and cursors saved before the upgrade.
  if (history.commands && db.prepare(`SELECT 1 FROM ${history.commands} WHERE conversationId=? LIMIT 1`).get(id)) {
    const { page, next } = mixedPage(db, history.commands, id, before, size);
    function rows<T>(origin: number, relation: string) {
      const ids = page.filter(key => key.origin === origin).map(key => key.id);
      return ids.length ? db.prepare<string[], T>(`SELECT * FROM ${relation} WHERE id IN (${ids.map(() => "?")})`).all(...ids) : [];
    }
    return { jobs: rows<TurnRow>(0, history.turns), local: rows<CommandRow>(1, history.commands), page, next };
  }
  const boundary = before ? db.prepare<[string, string], { rowid: number }>(
    "SELECT rowid FROM chief_messages WHERE conversationId=? AND id=?",
  ).get(id, conversationIdentifier(before)) : undefined;
  if (before && !boundary) throw new ConversationInputError("Conversation page not found.");
  const rows = db.prepare<[string, number | null, number | null, number], TurnRow>(
    `SELECT * FROM ${history.turns}
     WHERE conversationId=? AND (? IS NULL OR messageRow<?) ORDER BY messageRow DESC LIMIT ?`,
  ).all(id, boundary?.rowid ?? null, boundary?.rowid ?? null, size + 1);
  const jobs = rows.slice(0, size);
  return { jobs, local: [], page: jobs, next: rows.length > size ? jobs.at(-1)!.id : null };
}

function publicCommand(row: CommandRow, db: Database.Database, access?: CommandReadAccess) {
  const command = acceptedCommand(row, db, access);
  const review = "jobState" in command ? command : null;
  return { id: row.id, text: command.text, sender: "You", createdAt: row.createdAt, command,
    state: review ? review.jobState ?? "needs_review" : "succeeded", jobId: command.jobId,
    jobExists: Boolean(review?.jobState), ownerResolved: false, hasCommittedOutput: !review || review.jobState === "succeeded",
    output: command.output, error: null, execution: review?.execution ?? "inactive", checkedAt: review ? Date.now() : command.observedAt,
    startedAt: review?.startedAt ?? null, finishedAt: review ? review.finishedAt : command.observedAt,
    lastEventAt: review?.lastEventAt ?? command.observedAt, lastObservedAt: review?.lastObservedAt ?? null,
    partialOutput: undefined, currentActivity: undefined, evidenceAvailability: {}, partialEvidence: [],
    sources: [], attempts: [], subagents: [], delegations: [] };
}

export function agentConversation(agentId: string, id: string, before?: string, pageSize: 3 | 50 = 50, access?: CommandReadAccess) {
  return readConversationAgent(agentId, db => {
    conversationIdentifier(id);
    const history = historyRead(agentId, db, access);
    const conversation = history.rows.find(row => row.id === id);
    if (!conversation) throw new ConversationRejected("Conversation not found.");
    const { jobs, local, page, next } = turnPage(db, history, id, before, pageSize);
    const active = history.rows.filter(row => !row.archived);
    const index = active.findIndex(row => row.id === id);
    const reader = jobExecutionEvidence(db, agentId);
    const records = jobs.map(projectTurn);
    reader.prepareDetails(records.flatMap(turn => turn.kind === "linked" ? [turn.job.id] : []));
    const results = new Map([...records.map(turn => publicJob(agentId, db, turn, reader, history)), ...local.map(row => publicCommand(row, db, access))]
      .map(message => [message.id, message]));
    return { ...conversation, archived: Boolean(conversation.archived),
      messages: page.reverse().map(key => {
        const result = results.get(key.id);
        if (!result) throw new Error("Conversation history unavailable.");
        return result;
      }),
      olderConversationId: index >= 0 ? active[index + 1]?.id ?? null : null,
      newerConversationId: index > 0 ? active[index - 1]?.id ?? null : null,
      next };
  });
}

/** Search only content the Owner sees. Prompts, private evidence and operation metadata stay out. */
export function searchChiefConversations(input: unknown, access?: CommandReadAccess) {
  if (!input || typeof input !== "object" || !("query" in input) || typeof input.query !== "string" ||
      !input.query.trim() || input.query.length > 200 || !("archived" in input) || typeof input.archived !== "boolean") {
    throw new ConversationRejected("Enter up to 200 characters to search chats.");
  }
  const query = input.query.trim();
  const archived = Number(input.archived);
  const before = "before" in input ? input.before : null;
  const cursor = typeof before === "string" ? /^(\d+):([a-f0-9-]{36})$/i.exec(before) : null;
  if (before != null && (!cursor || !Number.isSafeInteger(Number(cursor[1])))) throw new ConversationRejected("Invalid chat search page.");
  return readConversationAgent(chief, db => {
    const local = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cc_turns'").get();
    const visible = local ? visibleHistory(db, access) : undefined;
    const matches = db.prepare<[Record<string, string | number | null>], Conversation>(`
      SELECT c.id,c.title,c.updatedAt,c.archived FROM ${visible?.conversations ?? "chief_conversations"} c
      WHERE c.archived=@archived AND (@time IS NULL OR (c.updatedAt,c.id)<(@time,@id)) AND (
        instr(lower(c.title),lower(@query)) OR EXISTS (
          SELECT 1 FROM chief_messages m LEFT JOIN agent_jobs j ON j.id='chief-chat-'||m.id
          WHERE m.conversationId=c.id AND (instr(lower(m.text),lower(@query))
            OR (j.state='succeeded' AND instr(lower(j.output),lower(@query))))
        ) ${visible ? `OR EXISTS (
          SELECT 1 FROM ${visible.commands} t WHERE t.conversationId=c.id AND
            (instr(lower(json_extract(t.request,'$.text')),lower(@query))
            OR instr(lower(json_extract(t.answer,'$.output')),lower(@query)))
        )` : ""}
      ) ORDER BY c.updatedAt DESC,c.id DESC LIMIT 51
    `).all({ query, archived, time: cursor ? Number(cursor[1]) : null, id: cursor ? conversationIdentifier(cursor[2]) : null });
    const rows = matches.slice(0, 50);
    const last = rows.at(-1);
    return { rows, next: matches.length > 50 && last ? `${last.updatedAt}:${last.id}` : null };
  });
}
