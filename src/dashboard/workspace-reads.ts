import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, fleetDirectory } from "../fleet-paths.js";
import { canRunUnattended, loadAgent, stateFile } from "../local-config.js";
import { JobStore, chiefChatJobPrefix, workerChatJobPrefix, conversationJobPrefix, conversationMessageId, executionStatus, jobEvidenceFields, type Job, type JobState } from "../state/jobs.js";
import { dispatcherObservations, fleetPaused } from "../supervisor.js";
import { chiefActivity, responseDraft, type PublicActivity } from "../state/chief-activity.js";
import { fileWorkEvidence, fileWorkScope } from "../state/conversation-files.js";
import { delegatedOutputsForJobs } from "./delegated-files.js";
import { researchEvidence, sourceEvidence } from "../state/conversation-research.js";
import { mailEvidence } from "../state/conversation-mail.js";
import { jobAttempts, usageToReview } from "../inference/openrouter.js";
import { readWorkerProposal } from "../business-playbook.js";

interface JobRow {
  id: string;
  state: JobState;
  dueAt: number;
  title: string;
  output: string | null;
}

type EvidenceRow = Pick<Job, "state" | "startedAt" | "finishedAt" | "lastEventAt" | "lastObservedAt" | "leaseUntil">;
type WorkRow = Omit<JobRow, "output"> & EvidenceRow & { conversationId?: string };

function hasTable(db: Database.Database, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

export function publicExecution(db: Database.Database, job: EvidenceRow & { id: string }, now: number) {
  const { startedAt, finishedAt, lastObservedAt } = job;
  const execution = executionStatus(job, now);
  const activities = chiefActivity(db, job.id);
  const event = activities.at(-1);
  let lastEventAt = job.lastEventAt;
  if (event && (lastEventAt === null || event.at > lastEventAt)) lastEventAt = event.at;
  let activity: string | undefined;
  if (execution === "unconfirmed") activity = "Last activity unconfirmed";
  if (execution === "fresh") {
    const pending = db.prepare<[string, string], { started_at: string }>(
      "SELECT started_at FROM provider_usage WHERE job_id=? AND status='pending' AND started_at>=? ORDER BY rowid DESC LIMIT 1",
    ).get(job.id, new Date(startedAt ?? now).toISOString());
    if (pending) {
      const issued = Date.parse(pending.started_at);
      if (Number.isFinite(issued)) lastEventAt = Math.max(lastEventAt ?? 0, issued);
      activity = responseDraft(db, job.id)
        ? "Writing response" : "Waiting for response";
    } else activity = event && event.at >= (startedAt ?? now) ? event.label : "Claim acquired";
  }
  return { startedAt, finishedAt, lastEventAt, lastObservedAt, fresh: execution === "fresh", execution, activity };
}

export function publicRunActivity(db: Database.Database, job: Job): PublicActivity[] {
  const history = chiefActivity(db, job.id);
  const requests = db.prepare<[string], { provider: string; status: string; startedAt: string }>(
    "SELECT provider,status,started_at AS startedAt FROM provider_usage WHERE job_id=? ORDER BY rowid DESC LIMIT 60",
  ).all(job.id).reverse().flatMap(({ provider, status, startedAt }): PublicActivity[] => {
    const at = Date.parse(startedAt);
    if (!Number.isFinite(at)) return [];
    const name = provider === "openai" ? "OpenAI API" : provider === "chatgpt" ? "ChatGPT plan"
      : provider === "openrouter" ? "OpenRouter" : "Provider";
    const detail = status === "actual" ? "Usage reported"
      : status === "rejected" ? "Request rejected"
      : status === "pending" && executionStatus(job) === "fresh" && at >= (job.startedAt ?? Infinity)
        ? "Waiting for response" : "Request outcome unconfirmed";
    return [{ label: `${name} request started`, at, detail }];
  });
  if (job.startedAt !== null && !history.some(event => event.boundary === "start" && event.at === job.startedAt)) {
    history.push({ label: "Execution started", at: job.startedAt });
  }
  if (job.finishedAt !== null && !history.some(event => event.boundary === "finish" && event.at === job.finishedAt)) {
    history.push({ label: job.state === "failed" ? "Job failed" : "Job marked completed", at: job.finishedAt });
  }
  const events = [...history, ...requests].sort((left, right) => left.at - right.at);
  return fileWorkScope(db, job.id) ? events : events.slice(-60);
}

export function publicPartialOutput(db: Database.Database, job: Job) {
  return job.output ? undefined : responseDraft(db, job.id);
}

interface JobCursor {
  dueAt: number;
  agentId: string;
  id: string;
}

function readAgent<T>(id: string, read: (db: Database.Database, name: string) => T): T {
  const directory = agentDirectory(id);
  const name = loadAgent(directory).name;
  const db = new Database(stateFile(directory), { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    return db.transaction(() => read(db, name))();
  } finally {
    db.close();
  }
}

function hasConversationMessages(db: Database.Database): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_messages'").get());
}

export function visibleJobPrompt(db: Database.Database, job: Job): string {
  const messageId = conversationMessageId(job.id);
  if (!messageId || !hasConversationMessages(db)) return job.prompt;
  const message = db.prepare<[string], { text: string }>("SELECT text FROM chief_messages WHERE id=?").get(messageId);
  return message?.text ?? job.prompt;
}

function jobTitleExpression(db: Database.Database): string {
  return hasConversationMessages(db)
    ? `COALESCE((SELECT text FROM chief_messages WHERE id=CASE
        WHEN agent_jobs.id LIKE '${chiefChatJobPrefix}%' THEN substr(agent_jobs.id,${chiefChatJobPrefix.length + 1})
        WHEN agent_jobs.id LIKE '${workerChatJobPrefix}%' THEN substr(agent_jobs.id,${workerChatJobPrefix.length + 1}) END),prompt)`
    : "prompt";
}

function fleetIds(): string[] {
  try {
    return fs.readdirSync(path.join(fleetDirectory(), "agents"), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^[a-z][a-z0-9-]{0,31}$/.test(entry.name))
      .map(entry => entry.name);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

export function parseJobCursor(value: string | null): JobCursor | undefined {
  if (value === null) return undefined;
  const match = /^(\d{1,16}):([a-z][a-z0-9-]{0,31}):([a-z0-9-]{1,128})$/i.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) throw new Error("Invalid job page.");
  const dueAt = Number(match[1]);
  if (!Number.isSafeInteger(dueAt)) throw new Error("Invalid job page.");
  return { dueAt, agentId: match[2], id: match[3] };
}

const groupFilters = {
  all: "1 = 1",
  active: "(state = 'running' OR (state = 'queued' AND due_at <= @now))",
  scheduled: "(state = 'queued' AND due_at > @now)",
  finished: "state IN ('succeeded', 'failed')",
  review: "state = 'needs_review'",
} as const;

export type JobGroup = keyof typeof groupFilters;

export function parseJobGroup(value: string | null): JobGroup {
  switch (value) {
    case "active":
    case "scheduled":
    case "finished":
    case "review":
    case "all": return value;
    case null: return "all";
    default: throw new Error("Invalid job filter.");
  }
}

export function workspaceJobs(group: JobGroup, selected: string | null, cursor?: JobCursor, title = "") {
  const pageSize = title ? 12 : 30;
  const ids = selected === null ? fleetIds() : [selected];
  const partial: string[] = [];
  const now = Date.now();
  const query = title.normalize("NFKC").toLocaleLowerCase();
  const rows = ids.flatMap(agentId => {
    try {
      return readAgent(agentId, (db, agentName) => {
        const displayPrompt = jobTitleExpression(db);
        if (query) {
          db.function("matches_sidebar_title", { deterministic: true }, (prompt: unknown) =>
            typeof prompt === "string" && (prompt.slice(0, 96).trim().split(/\r?\n/u)[0] ?? "")
              .normalize("NFKC").toLocaleLowerCase().includes(query) ? 1 : 0);
        }
        const records = db.prepare(`SELECT id, state, due_at AS dueAt, substr(${displayPrompt}, 1, 96) AS title,
          lease_until AS leaseUntil, ${jobEvidenceFields(db)} FROM agent_jobs WHERE ${groupFilters[group]}
          ${query ? `AND matches_sidebar_title(${displayPrompt}) = 1` : ""}
          AND (@due IS NULL OR due_at < @due OR (due_at = @due
            AND (@agent < @cursorAgent OR (@agent = @cursorAgent AND id < @cursorId))))
          ORDER BY due_at DESC, id DESC LIMIT @limit`).all({
          due: cursor?.dueAt ?? null, agent: agentId, cursorAgent: cursor?.agentId ?? null,
          cursorId: cursor?.id ?? null, now, limit: pageSize + 1,
        }) as WorkRow[];
        return records.map(row => ({
           id: row.id, state: row.state, dueAt: row.dueAt, title: row.title, agentId, agentName, ...publicExecution(db, row, Date.now()),
        }));
      });
    } catch {
      partial.push(agentId);
      return [];
    }
  });
  const descending = (left: string, right: string) => left === right ? 0 : left < right ? 1 : -1;
  rows.sort((a, b) => b.dueAt - a.dueAt || descending(a.agentId, b.agentId) || descending(a.id, b.id));
  const jobs = rows.slice(0, pageSize);
  const last = jobs.at(-1);
  return { jobs, partial, next: rows.length > pageSize && last ? `${last.dueAt}:${last.agentId}:${last.id}` : null };
}

export function workspaceJobPreviews(refs: readonly { agentId: string; id: string }[]) {
  const knownAgents = new Set(fleetIds());
  const grouped = new Map<string, Set<string>>();
  for (const { agentId, id } of refs) {
    if (!knownAgents.has(agentId)) continue;
    const ids = grouped.get(agentId) ?? new Set<string>();
    ids.add(id);
    grouped.set(agentId, ids);
  }
  const partial: string[] = [];
  const jobs = Array.from(grouped).flatMap(([agentId, ids]) => {
    try {
      return readAgent(agentId, (db, agentName) => {
        const read = db.prepare<[string], WorkRow>(
          `SELECT id, state, due_at AS dueAt, substr(${jobTitleExpression(db)}, 1, 96) AS title,
            lease_until AS leaseUntil, ${jobEvidenceFields(db)} FROM agent_jobs WHERE id = ?`,
        );
        return Array.from(ids).flatMap(id => {
          const record = read.get(id);
          return record ? [{ id: record.id, state: record.state, dueAt: record.dueAt, title: record.title,
            agentId, agentName, ...publicExecution(db, record, Date.now()) }] : [];
        });
      });
    } catch {
      partial.push(agentId);
      return [];
    }
  });
  return { jobs, partial };
}

export function workspaceJob(agentId: string, jobId: string) {
  return readAgent(agentId, (db, agentName) => {
    const job = new JobStore(db, false).get(jobId);
    if (!job) return null;
    const { id, state, dueAt, trigger, output, error } = job;
    return { id, state, dueAt, trigger, prompt: visibleJobPrompt(db, job), output, error, agentId, agentName,
      conversationId: jobConversationId(db, id),
      ...publicExecution(db, job, Date.now()),
      events: publicRunActivity(db, job),
      partialOutput: publicPartialOutput(db, job),
      attempts: jobAttempts(db, id),
      sources: sourceEvidence(agentId, [id]).sources,
      proposal: agentId === "chief-of-staff" && state === "succeeded" && !!output && !!readWorkerProposal(output),
    };
  });
}

function jobConversationId(db: Database.Database, id: string) {
  const messageId = conversationMessageId(id);
  return messageId && hasConversationMessages(db)
    ? db.prepare<[string], { conversationId: string }>("SELECT conversationId FROM chief_messages WHERE id=?")
      .get(messageId)?.conversationId
    : undefined;
}

export type WorkspaceWork = { kind: "agent" } | { kind: "job" | "conversation"; id: string };

export function parseWorkspaceWork(params: URLSearchParams): WorkspaceWork {
  const job = params.get("job");
  const conversation = params.get("conversation");
  if (job !== null && conversation !== null) throw new Error("Choose one work context.");
  if (job !== null) {
    if (!/^[a-z0-9-]{1,128}$/i.test(job)) throw new Error("Invalid job.");
    return { kind: "job", id: job };
  }
  if (conversation !== null) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(conversation)) throw new Error("Invalid conversation.");
    return { kind: "conversation", id: conversation };
  }
  return { kind: "agent" };
}

export function workspaceAgentWork(agentId: string, work: WorkspaceWork) {
  return readAgent(agentId, (db, agentName) => {
    const jobs = new JobStore(db, false);
    const checkedAt = Date.now();
    const hasMessages = hasConversationMessages(db);
    const prefix = conversationJobPrefix(agentId);
    const conversationId = work.kind === "conversation" ? work.id
      : work.kind === "job" ? jobConversationId(db, work.id) : undefined;
    const conversation = conversationId && hasMessages && hasTable(db, "chief_conversations")
      ? db.prepare<[string], { id: string; title: string; updatedAt: number; archived: number }>(
        "SELECT id,title,updatedAt,archived FROM chief_conversations WHERE id=?",
      ).get(conversationId) : undefined;
    const available = work.kind === "agent" || (work.kind === "job" ? Boolean(jobs.get(work.id)) : Boolean(conversation));
    const filter = work.kind === "agent" ? "1=1" : work.kind === "job" ? "id=@id"
      : available ? `id IN (SELECT '${prefix}'||id FROM chief_messages WHERE conversationId=@id)` : "0=1";
    const id = work.kind === "agent" ? null : work.id;
    const fields = `id,state,due_at AS dueAt,substr(${jobTitleExpression(db)},1,96) AS title,
      error,lease_until AS leaseUntil,${jobEvidenceFields(db)}`;
    const closedOrder = "finishedAt IS NULL,finishedAt DESC,dueAt DESC,id DESC";
    const states = [
      { name: "review", where: "state='needs_review'", order: "dueAt ASC,id" },
      { name: "active", where: "state='running'", order: "dueAt ASC,id" },
      { name: "planned", where: "state='queued'", order: "dueAt ASC,id" },
      { name: "closed", where: "state IN ('succeeded','failed')", order: closedOrder },
    ];
    const present = (row: WorkRow & { error: string | null }) => ({
      id: row.id, state: row.state, dueAt: row.dueAt, title: row.title, error: row.error, agentId, agentName,
      conversationId: jobConversationId(db, row.id),
      ...publicExecution(db, row, checkedAt),
    });
    const readGroup = (where: string, order: string) => {
      const rows = db.prepare<{ id: string | null }, WorkRow & { error: string | null }>(
        `SELECT ${fields} FROM agent_jobs WHERE ${filter} AND ${where} ORDER BY ${order} LIMIT 30`,
      ).all({ id });
      const count = db.prepare<{ id: string | null }, { count: number }>(
        `SELECT COUNT(*) AS count FROM agent_jobs WHERE ${filter} AND ${where}`,
      ).get({ id })?.count ?? 0;
      return { jobs: rows.map(present), count };
    };
    const groups = states.map(({ name, where, order }) => ({ name, ...readGroup(where, order) }));
    const results = readGroup("state='succeeded' AND length(trim(COALESCE(output,'')))>0", closedOrder);
    const jobIds = work.kind !== "agent" ? db.prepare<{ id: string | null }, { id: string }>(
      `SELECT id FROM agent_jobs WHERE ${filter}`,
    ).all({ id }).map(row => row.id) : undefined;
    const historicalPartial = Boolean(db.prepare<{ id: string | null }>(
      `SELECT 1 FROM (SELECT id, state, ${jobEvidenceFields(db)} FROM agent_jobs WHERE ${filter})
       WHERE state IN ('succeeded','failed') AND finishedAt IS NULL LIMIT 1`,
    ).get({ id }));
    const schedules = hasTable(db, "recurring_jobs") ? db.prepare<[], {
      id: string; prompt: string; intervalMs: number; nextDueAt: number; enabled: number;
    }>("SELECT id,prompt,interval_ms AS intervalMs,next_due_at AS nextDueAt,enabled FROM recurring_jobs ORDER BY id").all() : [];
    const scheduleId = work.kind === "job" && available ? jobs.scheduleFor(work.id) : undefined;
    const pendingMessages = hasMessages && work.kind !== "job" ? db.prepare<{ id: string | null }, {
      id: string; conversationId: string; title: string; createdAt: number; dispatchError: string | null;
    }>(`SELECT m.id,m.conversationId,substr(m.text,1,96) AS title,m.createdAt,m.dispatchError
      FROM chief_messages m LEFT JOIN agent_jobs j ON j.id='${prefix}'||m.id
      WHERE j.id IS NULL AND (@id IS NULL OR m.conversationId=@id) ORDER BY m.createdAt`).all({ id }) : [];
    const running = jobs.running();
    const usageReviews = hasTable(db, "provider_usage") ? usageToReview(db, running && executionStatus(running, checkedAt) === "fresh" ? running : undefined) : [];
    const chargeReviewCount = usageReviews.filter(review => {
      if (work.kind === "agent") return true;
      if (typeof review !== "object" || !review || !("jobId" in review) || typeof review.jobId !== "string") return false;
      return work.kind === "job" ? review.jobId === work.id : jobConversationId(db, review.jobId) === work.id;
    }).length;
    return { checkedAt, available, work, groups, results, jobIds, historicalPartial, conversation,
      files: fileWorkEvidence(db, agentId, jobIds),
      delegatedOutputs: agentId === "chief-of-staff" ? delegatedOutputsForJobs(db, jobIds) : [],
      research: researchEvidence(agentId, jobIds),
      mail: mailEvidence(db, agentId, jobIds),
      sourceEvidence: sourceEvidence(agentId, jobIds),
      schedules: work.kind === "agent" ? schedules : schedules.filter(row => row.id === scheduleId),
      pendingMessages, chargeReviewCount, pauseReason: fleetPaused() ? "Fleet paused" : jobs.pauseReason() ?? (jobs.reviews().length ? "Awaiting job review" : null) };
  });
}

export function workspaceProposals(limit = 30) {
  if (!fleetIds().includes("chief-of-staff")) return [];
  return readAgent("chief-of-staff", db => {
    const rows = db.prepare(`SELECT id, due_at AS dueAt, output FROM agent_jobs
      WHERE state = 'succeeded' AND instr(output, 'worker-proposal') > 0
      ORDER BY due_at DESC, id DESC LIMIT ?`).all(limit) as Pick<JobRow, "id" | "dueAt" | "output">[];
    return rows.flatMap(({ id, dueAt, output }) => {
      const found = output && readWorkerProposal(output);
      return found ? [{ id, dueAt, name: found.kind === "business" ? found.proposal.name : found.name }] : [];
    });
  });
}

export interface ChiefPresence {
  lastActivityAt: number | null;
  lastCompletedAt: number | null;
  state: "running" | "queued" | "idle" | "paused" | "unconfirmed" | "unavailable";
  activity?: string;
  partial: boolean;
}

export type ChiefOutput = Pick<WorkRow, "id" | "title" | "finishedAt" | "conversationId"> & {
  agentId: string;
  agentName: string;
};

export function workspaceChiefEvidence(): {
  chiefPresence: ChiefPresence;
  chiefOutputs: ChiefOutput[];
  chiefOutputsPartial: boolean;
} {
  const agentId = "chief-of-staff";
  try {
    return readAgent(agentId, (db, agentName) => {
      const jobs = new JobStore(db, false);
      const now = Date.now();
      const running = jobs.running();
      const execution = running ? publicExecution(db, running, now) : undefined;
      const hasMessages = hasConversationMessages(db);
      const pending = hasMessages && !!db.prepare(`SELECT 1 FROM chief_messages m
        LEFT JOIN agent_jobs j ON j.id='${chiefChatJobPrefix}'||m.id
        WHERE m.dispatchError IS NULL AND j.id IS NULL LIMIT 1`).get();
      const queued = pending || (jobs.next()?.dueAt ?? Infinity) <= now;
      const state: ChiefPresence["state"] = execution?.fresh ? "running"
        : execution?.execution === "unconfirmed" ? "unconfirmed"
        : fleetPaused() || jobs.pauseReason() ? "paused" : queued ? "queued" : "idle";
      const hasOutput = "state='succeeded' AND length(trim(output))>0";
      const history = db.prepare<[], {
        startedAt: number | null; finishedAt: number | null; lastEventAt: number | null;
        lastObservedAt: number | null; lastCompletedAt: number | null; partial: number; outputsPartial: number;
      }>(`SELECT MAX(startedAt) AS startedAt, MAX(finishedAt) AS finishedAt,
          MAX(lastEventAt) AS lastEventAt, MAX(lastObservedAt) AS lastObservedAt,
          MAX(CASE WHEN state='succeeded' THEN finishedAt END) AS lastCompletedAt,
          COUNT(CASE WHEN state IN ('succeeded','failed') AND finishedAt IS NULL THEN 1
            WHEN state IN ('running','needs_review') AND lastEventAt IS NULL THEN 1 END) AS partial,
          COUNT(CASE WHEN ${hasOutput} AND finishedAt IS NULL THEN 1 END) AS outputsPartial
        FROM (SELECT state, output, ${jobEvidenceFields(db)} FROM agent_jobs)`).get()!;
      const eventTimes = ["chief_activity", "job_transitions"].flatMap(table =>
        hasTable(db, table) ? [db.prepare<[], { at: number | null }>(`SELECT MAX(at) AS at FROM ${table}`).get()?.at] : []);
      const lastActivityAt = [history.startedAt, history.finishedAt, history.lastEventAt, history.lastObservedAt,
        execution?.lastEventAt, ...eventTimes].reduce<number | null>((latest, at) =>
        typeof at === "number" && (latest === null || at > latest) ? at : latest, null);
      const outputs = db.prepare<[], Pick<WorkRow, "id" | "title" | "finishedAt">>(`SELECT id,
        substr(${jobTitleExpression(db)},1,96) AS title, ${jobEvidenceFields(db)}
        FROM agent_jobs WHERE ${hasOutput} ORDER BY finishedAt IS NULL, finishedAt DESC, id DESC LIMIT 3`).all();
      return {
        chiefPresence: { lastActivityAt, lastCompletedAt: history.lastCompletedAt, state,
          activity: execution?.activity, partial: history.partial > 0 },
        chiefOutputs: outputs.map(({ id, title, finishedAt }) => ({
          id, title, finishedAt, agentId, agentName,
          conversationId: jobConversationId(db, id),
        })),
        chiefOutputsPartial: history.outputsPartial > 0,
      };
    });
  } catch {
    return { chiefPresence: { lastActivityAt: null, lastCompletedAt: null, state: "unavailable", partial: true },
      chiefOutputs: [], chiefOutputsPartial: true };
  }
}

type DispatchState = "manual" | "available" | "paused" | "unknown";
const utcDayMs = 86_400_000;

export function workspaceActivity(at?: number) {
  const checkedAt = at ?? Date.now();
  const recentSince = Math.floor(checkedAt / utcDayMs) * utcDayMs - 6 * utcDayMs;
  const daily = Array.from({ length: 7 }, (_, index) => ({
    day: new Date(recentSince + index * utcDayMs).toISOString().slice(0, 10), completed: 0, failed: 0,
  }));
  const observations = dispatcherObservations(checkedAt);
  const dashboard = observations[0]!;
  const supervisor = observations[1]!;
  const paused = fleetPaused();
  const partial: string[] = [];
  const summary = { running: 0, queued: 0, scheduled: 0, completed: 0, failed: 0, review: 0,
    unconfirmed: 0, undated: 0, recentSince, complete: true, historyComplete: true,
    daily: daily as typeof daily | null };
  const agents = fleetIds().flatMap(agentId => {
    try {
      return readAgent(agentId, (db, agentName) => {
        const jobs = new JobStore(db, false);
        const config = loadAgent(agentDirectory(agentId));
        const pauseReason = jobs.pauseReason();
        const automatic = canRunUnattended(config);
        const observed = automatic && supervisor.fresh && supervisor.automatic ? supervisor
          : automatic && config.providerChain[0] === "openai" ? dashboard : undefined;
        const dispatcherState: DispatchState = paused || pauseReason ? "paused"
          : observed?.fresh && observed.automatic ? "available"
          : !automatic || (dashboard.fresh && (!dashboard.automatic || config.providerChain[0] !== "openai")) ? "manual" : "unknown";
        const chatBlocked = paused || !!pauseReason || jobs.reviews().length > 0;
        const chatAvailable = !chatBlocked && dashboard.fresh && dashboard.chat;
        const dispatcher = { agentId, agentName, state: dispatcherState, lastObservedAt: observed?.lastObservedAt ?? null,
          pauseReason: pauseReason ?? null, pauseScope: paused ? "fleet" : pauseReason ? "agent" : null,
          chatAvailable };
        const hasMessages = hasConversationMessages(db);
        const prefix = conversationJobPrefix(agentId);
        const fields = `id, state, due_at AS dueAt, substr(${jobTitleExpression(db)}, 1, 96) AS title,
          lease_until AS leaseUntil, ${jobEvidenceFields(db)}`;
        const read = (where: string, order: string, limit: number) => db.prepare<[], WorkRow>(
          `SELECT ${fields} FROM agent_jobs WHERE ${where} ORDER BY ${order} LIMIT ${limit}`,
        ).all();
        const present = (row: WorkRow) => ({
          id: row.id, state: row.state, dueAt: row.dueAt, title: row.title, agentId, agentName,
          conversationId: jobConversationId(db, row.id),
          ...publicExecution(db, row, at ?? Date.now()),
        });
        const counts = db.prepare<[], { state: JobState; count: number; scheduled: number; recent: number; undated: number }>(`
          SELECT state, COUNT(*) AS count,
            SUM(CASE WHEN dueAt > ${checkedAt} THEN 1 ELSE 0 END) AS scheduled,
            SUM(CASE WHEN finishedAt >= ${recentSince} AND finishedAt <= ${checkedAt} THEN 1 ELSE 0 END) AS recent,
            SUM(CASE WHEN finishedAt IS NULL THEN 1 ELSE 0 END) AS undated
          FROM (SELECT due_at AS dueAt, state, ${jobEvidenceFields(db)} FROM agent_jobs) GROUP BY state`).all();
        const days = db.prepare<[number, number], { day: string; completed: number; failed: number }>(`
          SELECT date(finishedAt/1000,'unixepoch') AS day,
            SUM(state='succeeded') AS completed, SUM(state='failed') AS failed
          FROM (SELECT state, ${jobEvidenceFields(db)} FROM agent_jobs)
          WHERE state IN ('succeeded','failed') AND finishedAt>=? AND finishedAt<=? GROUP BY day
        `).all(recentSince, checkedAt);
        const waiting = hasMessages ? db.prepare<[], { id: string; text: string; createdAt: number; conversationId: string }>(`
          SELECT m.id,m.text,m.createdAt,m.conversationId FROM chief_messages m LEFT JOIN agent_jobs j ON j.id='${prefix}'||m.id
          WHERE m.dispatchError IS NULL AND j.id IS NULL ORDER BY m.createdAt LIMIT 20`).all() : [];
        const pending = waiting.map(message => ({
          id: prefix + message.id, title: message.text.slice(0, 96), dueAt: message.createdAt,
          state: "queued" as const, agentId, agentName, conversationId: message.conversationId,
          startedAt: null, finishedAt: null, lastEventAt: message.createdAt, lastObservedAt: null,
          fresh: false, execution: "inactive" as const, activity: undefined,
        }));
        const active = read(`state='running' OR (state='queued' AND due_at<=${checkedAt})`,
          "CASE WHEN state='running' THEN 0 ELSE 1 END,dueAt ASC,id", 30).map(present).concat(pending);
        const running = active.filter(row => row.state === "running");
        const freshJob = running.find(row => row.fresh);
        const usageReviewCount = hasTable(db, "provider_usage") ? usageToReview(db, freshJob).length : 0;
        const recent = read("state IN ('succeeded','failed')", "finishedAt IS NULL, finishedAt DESC, dueAt DESC, id DESC", 8).map(present);
        const review = read("state='needs_review'", "dueAt ASC,id", 30).map(present);
        const scheduled = read(`state='queued' AND due_at>${checkedAt}`, "dueAt ASC,id", 30).map(present);
        const schedules = jobs.eligibleSchedules();
        const nextJob = jobs.next();
        const next = [
          ...(nextJob ? [{ kind: "job" as const, id: nextJob.id, title: visibleJobPrompt(db, nextJob).slice(0, 96), dueAt: nextJob.dueAt }] : []),
          ...pending.slice(0, 1).map(row => ({ kind: "job" as const, id: row.id, title: row.title, dueAt: row.dueAt })),
          ...schedules.slice(0, 1).map(row => ({ kind: "schedule" as const, id: row.id, title: row.prompt.slice(0, 96), dueAt: row.dueAt })),
        ].map(row => ({ ...row, agentId, agentName,
          dispatcherState: row.kind === "job" && row.id.startsWith(prefix)
            ? chatBlocked ? "paused" as const : chatAvailable ? "available" as const : "unknown" as const
            : dispatcherState }));
        const byState = (state: JobState) => counts.find(row => row.state === state);
        const queued = byState("queued");
        const completed = byState("succeeded");
        const failed = byState("failed");
        const pendingCount = hasMessages ? Number(db.prepare(`SELECT COUNT(*) FROM chief_messages m LEFT JOIN agent_jobs j ON j.id='${prefix}'||m.id
          WHERE m.dispatchError IS NULL AND j.id IS NULL`).pluck().get()) : 0;
        const runningCount = running.filter(row => row.fresh).length;
        return { dispatcher, active, recent, review, scheduled, next, days, usageReviewCount, counts: {
          running: runningCount, unconfirmed: (byState("running")?.count ?? 0) - runningCount,
          queued: (queued?.count ?? 0) - (queued?.scheduled ?? 0) + pendingCount,
          scheduled: (queued?.scheduled ?? 0) + schedules.length,
          completed: completed?.recent ?? 0, failed: failed?.recent ?? 0,
          undated: (completed?.undated ?? 0) + (failed?.undated ?? 0), review: (byState("needs_review")?.count ?? 0) + usageReviewCount,
        } };
      });
    } catch {
      partial.push(agentId);
      return [];
    }
  });
  for (const agent of agents) {
    for (const key of ["running", "unconfirmed", "queued", "scheduled", "completed", "failed", "undated", "review"] as const) {
      summary[key] += agent.counts[key];
    }
    for (const row of agent.days) {
      const day = daily.find(entry => entry.day === row.day);
      if (day) {
        day.completed += row.completed;
        day.failed += row.failed;
      }
    }
  }
  summary.complete = partial.length === 0;
  summary.historyComplete = summary.complete && summary.undated === 0;
  if (!summary.historyComplete) summary.daily = null;
  const lastObservedAt = Math.max(...observations.map(row => row.lastObservedAt ?? 0)) || null;
  const agentDispatchers = agents.map(row => row.dispatcher);
  const state: DispatchState = paused ? "paused"
    : agentDispatchers.some(row => row.state === "available") ? "available"
    : partial.length || agentDispatchers.some(row => row.state === "unknown") ? "unknown"
    : agentDispatchers.length && agentDispatchers.every(row => row.state === "paused") ? "paused" : "manual";
  const dispatcher = { state, lastObservedAt, agents: agentDispatchers, observations, fleetPaused: paused,
    reason: paused ? "Fleet automation is paused." : state === "unknown" ? "Dispatcher status unknown."
      : state === "manual" ? "Explicit job launch required." : undefined };
  return { checkedAt, summary, dispatcher, partial,
    chargeReviews: agents.filter(row => row.usageReviewCount > 0).map(row => ({
      agentId: row.dispatcher.agentId, agentName: row.dispatcher.agentName, count: row.usageReviewCount })),
    next: agents.flatMap(row => row.next).sort((a, b) => a.dueAt - b.dueAt)[0] ?? null,
    active: agents.flatMap(row => row.active).sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || a.dueAt - b.dueAt).slice(0, 30),
    recent: agents.flatMap(row => row.recent).sort((a, b) => (b.finishedAt ?? -1) - (a.finishedAt ?? -1) || b.dueAt - a.dueAt).slice(0, 8),
    reviews: agents.flatMap(row => row.review).slice(0, 30),
    scheduled: agents.flatMap(row => row.scheduled).sort((a, b) => a.dueAt - b.dueAt).slice(0, 30),
  };
}
