import { activeAgentIds } from "../worker-retirement-state.js";
import Database from "better-sqlite3";
import { agentDirectory, agentIds } from "../fleet-paths.js";
import { openRouterKeySource } from "../agent/provider.js";
import { managedRouterKeyStatus } from "../inference/credentials.js";
import { chatGptStatus } from "../inference/chatgpt-session.js";
import { agentSummaryIndex } from "../state/agent-summary.js";
import { JobStore, conversationJobPrefix, executionFreshMs, executionFreshUntil, executionStatus, nextExecutionChange, isSupervisedJob, jobEvidenceFields, type Job, type JobState } from "../state/jobs.js";
import { dispatcherObservations } from "../state/dispatcher-observations.js";
import { connectivity } from "../state/connectivity.js";
import { fleetPaused } from "../state/fleet-state.js";
import { jobExecutionEvidence, readEvidence, preserveEvidenceCoverage, type ExecutionJob } from "./job-execution-evidence.js";
import { jobEvidenceGaps } from "../state/job-evidence-coverage.js";
import { fileWorkEvidence } from "../state/conversation-files.js";
import { delegatedOutputsForJobs } from "../conversations/delegated-files.js";
import { usageToReview } from "../state/provider-usage.js";
import { approvedModelSpending } from "../inference/approved-model-spending.js";
import { openAiStatus } from "../inference/openai-session.js";
import { readWorkerProposal } from "../business-playbook.js";
import { workerApprovalStatuses, workerProposalPending } from "../worker-approval.js";
import { conversationJobId, conversationJobTitleExpression as jobTitleExpression, countUndispatchedConversationMessages, hasConversationMessages, messageForJob, unlinkedConversationMessages } from "../conversations/conversation-records.js";
import { conversationTurnRelation, unlinkedTurnEvidence } from "../conversations/conversation-turns.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import type { WorkforceBlocker } from "../workforce-growth.js";

interface JobRow {
  id: string;
  state: JobState;
  dueAt: number;
  title: string;
  output: string | null;
}

type WorkRow = ExecutionJob & Pick<JobRow, "dueAt" | "title"> & { conversationId?: string };

function hasTable(db: Database.Database, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

interface JobCursor {
  dueAt: number;
  agentId: string;
  id: string;
}

function readAgent<T>(id: string, read: (db: Database.Database, name: string) => T): T {
  return readAgentSnapshot(id, (db, config) => read(db, config.name));
}

export function visibleJobPrompt(db: Database.Database, job: Job): string {
  return messageForJob(db, job.id)?.text ?? job.prompt;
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

function readJobPage<T extends { id: string; agentId: string; dueAt: number }>(
  group: JobGroup, selected: string | ReadonlySet<string> | null, pageSize: number,
  project: (records: WorkRow[], db: Database.Database, agentId: string, agentName: string, now: number) => T[],
  cursor?: JobCursor, title = "",
) {
  const ids = selected === null ? agentIds({ order: "filesystem" }) : typeof selected === "string" ? [selected] : [...selected];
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
          error, output, attempts, lease_until AS leaseUntil, ${jobEvidenceFields(db)} FROM agent_jobs WHERE ${groupFilters[group]}
          ${query ? `AND matches_sidebar_title(${displayPrompt}) = 1` : ""}
          AND (@due IS NULL OR due_at < @due OR (due_at = @due
            AND (@agent < @cursorAgent OR (@agent = @cursorAgent AND id < @cursorId))))
          ORDER BY due_at DESC, id DESC LIMIT @limit`).all({
          due: cursor?.dueAt ?? null, agent: agentId, cursorAgent: cursor?.agentId ?? null,
          cursorId: cursor?.id ?? null, now, limit: pageSize + 1,
        }) as WorkRow[];
        return project(records, db, agentId, agentName, now);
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

export function workspaceJobs(group: JobGroup, selected: string | null, cursor?: JobCursor, title = "") {
  return readJobPage(group, selected, title ? 12 : 30, (records, db, agentId, agentName, now) => {
    const reader = jobExecutionEvidence(db, agentId, now);
    return records.map(row => {
      const conversationId = messageForJob(db, row.id)?.conversationId;
      return {
        id: row.id, state: row.state, dueAt: row.dueAt, title: row.title, agentId, agentName,
        ...(conversationId ? { conversationId } : {}), ...reader.summary(row),
      };
    });
  }, cursor, title);
}

export function supportingJobs(group: "active" | "review" | "finished", visible?: ReadonlySet<string>) {
  const { jobs, partial } = readJobPage(group, visible ?? null, 30, (records, _db, agentId, agentName, now) =>
    records.map(row => ({ id: row.id, dueAt: row.dueAt, agentId, agentName, title: row.title,
      state: row.state, execution: executionStatus(row, now) })));
  return {
    jobs: jobs.filter(job => !isSupervisedJob(job.id)).slice(0, 10)
      .map(({ agentName, title, state, execution }) => ({
        agentName, title, state: state === "running" && execution !== "fresh" ? "execution unconfirmed" : state,
      })),
    partial,
  };
}

export function workspaceJobPreviews(refs: readonly { agentId: string; id: string }[]) {
  const now = Date.now();
  const knownAgents = new Set(agentIds({ order: "filesystem" }));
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
        const reader = jobExecutionEvidence(db, agentId, now);
        const read = db.prepare<[string], WorkRow>(
          `SELECT id, state, due_at AS dueAt, substr(${jobTitleExpression(db)}, 1, 96) AS title,
            error, output, attempts, lease_until AS leaseUntil, ${jobEvidenceFields(db)} FROM agent_jobs WHERE id = ?`,
        );
        return Array.from(ids).flatMap(id => {
          const record = read.get(id);
          return record ? [{ id: record.id, state: record.state, dueAt: record.dueAt, title: record.title,
            agentId, agentName, ...reader.summary(record) }] : [];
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
      conversationId: messageForJob(db, id)?.conversationId,
      ...jobExecutionEvidence(db, agentId).detail(job),
      proposal: agentId === "chief-of-staff" && state === "succeeded" && !!output && !!readWorkerProposal(output),
    };
  });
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
    const reader = jobExecutionEvidence(db, agentId, checkedAt);
    const hasMessages = hasConversationMessages(db);
    const prefix = conversationJobPrefix(agentId);
    const conversationId = work.kind === "conversation" ? work.id
      : work.kind === "job" ? messageForJob(db, work.id)?.conversationId : undefined;
    const conversation = conversationId && hasMessages && hasTable(db, "chief_conversations")
      ? db.prepare<[string], { id: string; title: string; updatedAt: number; archived: number }>(
        "SELECT id,title,updatedAt,archived FROM chief_conversations WHERE id=?",
      ).get(conversationId) : undefined;
    const available = work.kind === "agent" || (work.kind === "job" ? Boolean(jobs.get(work.id)) : Boolean(conversation));
    const filter = work.kind === "agent" ? "1=1" : work.kind === "job" ? "id=@id"
      : available ? `id IN (SELECT jobId FROM ${conversationTurnRelation(db, prefix)} WHERE conversationId=@id)` : "0=1";
    const id = work.kind === "agent" ? null : work.id;
    const jobIds = work.kind !== "agent" ? db.prepare<{ id: string | null }, { id: string }>(
      `SELECT id FROM agent_jobs WHERE ${filter}`,
    ).all({ id }).map(row => row.id) : undefined;
    const gaps = jobEvidenceGaps(db, jobIds);
    const recordedConnectors = reader.connectors(jobIds);
    const connectors = { ...recordedConnectors, mail: preserveEvidenceCoverage(gaps, "mail", recordedConnectors.mail) };
    const fields = `id,state,due_at AS dueAt,substr(${jobTitleExpression(db)},1,96) AS title,
      error,output,attempts,lease_until AS leaseUntil,${jobEvidenceFields(db)}`;
    const closedOrder = "finishedAt IS NULL,finishedAt DESC,dueAt DESC,id DESC";
    const states = [
      { name: "review", where: "state='needs_review'", order: "dueAt ASC,id" },
      { name: "active", where: "state='running'", order: "dueAt ASC,id" },
      { name: "planned", where: "state='queued'", order: "dueAt ASC,id" },
      { name: "closed", where: "state IN ('succeeded','failed')", order: closedOrder },
    ];
    const present = (row: WorkRow & { error: string | null }) => ({
      id: row.id, state: row.state, dueAt: row.dueAt, title: row.title, error: row.error, agentId, agentName,
      conversationId: messageForJob(db, row.id)?.conversationId,
      ...reader.summary(row),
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
    const historicalPartial = Boolean(db.prepare<{ id: string | null }>(
      `SELECT 1 FROM (SELECT id, state, ${jobEvidenceFields(db)} FROM agent_jobs WHERE ${filter})
       WHERE state IN ('succeeded','failed') AND finishedAt IS NULL LIMIT 1`,
    ).get({ id }));
    const schedules = readEvidence([], () => {
      const scheduleId = work.kind === "job" ? jobs.scheduleFor(work.id) : undefined;
      return db.prepare<{ id: string | null; all: number }, {
        id: string; prompt: string; intervalMs: number; nextDueAt: number; enabled: number;
      }>(`SELECT id,prompt,interval_ms AS intervalMs,next_due_at AS nextDueAt,enabled FROM recurring_jobs
        WHERE @all=1 OR id=@id ORDER BY id`).all({ id: scheduleId ?? null, all: work.kind === "agent" ? 1 : 0 });
    }, available && work.kind !== "conversation" && hasTable(db, "recurring_jobs")
      && (work.kind === "agent" || Boolean(db.prepare("SELECT 1 FROM pragma_table_info('agent_jobs') WHERE name='schedule_id'").get())));
    const pendingMessages = work.kind === "job" ? [] : unlinkedConversationMessages(db, agentId, {
      conversationId: work.kind === "conversation" ? work.id : undefined, includeBlocked: true,
    }).map(({ text: _, ...message }) => message);
    const chargeReviews = readEvidence(0, () => {
      const running = jobs.running();
      return usageToReview(db, running && executionStatus(running, checkedAt) === "fresh" ? running : undefined).filter(review => {
        if (work.kind === "agent") return true;
        if (typeof review !== "object" || !review || !("jobId" in review) || typeof review.jobId !== "string") return false;
        return work.kind === "job" ? review.jobId === work.id : messageForJob(db, review.jobId)?.conversationId === work.id;
      }).length;
    }, available && hasTable(db, "provider_usage"));
    const files = preserveEvidenceCoverage(gaps, "files", readEvidence([], () => fileWorkEvidence(db, agentId, jobIds),
      available && hasTable(db, "conversation_file_work")));
    const delegatedOutputs = readEvidence([], () => delegatedOutputsForJobs(db, jobIds),
      available && agentId === "chief-of-staff" && hasTable(db, "chief_delegations"));
    const evidence = { ...connectors, files, delegatedOutputs, schedules, chargeReviews };
    return { checkedAt, available, work, groups, results, jobIds, historicalPartial, conversation,
      files: files.value,
      delegatedOutputs: delegatedOutputs.value,
      research: connectors.research.value,
      mail: connectors.mail.value,
      sourceEvidence: connectors.sources.value,
      sourcesUnavailable: connectors.sources.availability === "unavailable",
      evidenceAvailability: { research: connectors.research.availability, mail: connectors.mail.availability, sources: connectors.sources.availability,
        files: files.availability, delegatedOutputs: delegatedOutputs.availability, schedules: schedules.availability, chargeReviews: chargeReviews.availability },
      partialEvidence: Object.entries(evidence).flatMap(([name, evidence]) => evidence.availability === "unavailable" ? [name] : []),
      schedules: schedules.value,
      pendingMessages, chargeReviewCount: chargeReviews.value,
      pauseReason: [fleetPaused() && "Fleet paused", jobs.pauseReason(), jobs.reviews().length && "Awaiting job review"]
        .filter(Boolean).join(" · ") || null };
  });
}

export function workspacePendingProposals(limit = 30, observed?: ReturnType<typeof workerApprovalStatuses>) {
  if (!agentIds({ order: "filesystem" }).includes("chief-of-staff")) return [];
  return readAgent("chief-of-staff", db => {
    let approvals = observed;
    const rows = db.prepare<[], Pick<JobRow, "id" | "dueAt" | "output">>(`SELECT id, due_at AS dueAt, output FROM agent_jobs
      WHERE state = 'succeeded' AND instr(output, 'worker-proposal') > 0
      ORDER BY due_at DESC, id DESC`);
    const proposals: { id: string; dueAt: number; name: string; needsResolution?: true }[] = [];
    for (const { id, dueAt, output } of rows.iterate()) {
      if (limit >= 0 && proposals.length >= limit) break;
      approvals ??= workerApprovalStatuses();
      const approval = approvals.get(id);
      if (!workerProposalPending(approval) || !output) continue;
      try {
        const found = readWorkerProposal(output);
        if (found) proposals.push({ id, dueAt, name: found.kind === "business" ? found.proposal.name : found.name,
          ...(approval?.state === "needs_review" ? { needsResolution: true } : {}) });
      } catch { /* Unparseable output is not an actionable proposal. */ }
    }
    return proposals;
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

export function workspaceChiefEvidence(now = Date.now()): {
  chiefPresence: ChiefPresence;
  chiefOutputs: ChiefOutput[];
  chiefOutputsPartial: boolean;
} {
  const agentId = "chief-of-staff";
  try {
    return readAgent(agentId, (db, agentName) => {
      const jobs = new JobStore(db, false);
      const running = jobs.running();
      const execution = running ? jobExecutionEvidence(db, agentId, now).summary(running) : undefined;
      const pending = unlinkedConversationMessages(db, agentId, { limit: 1 }).length > 0;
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
          conversationId: messageForJob(db, id)?.conversationId,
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

function firstActivityDay(checkedAt: number) {
  return Math.floor(checkedAt / utcDayMs) * utcDayMs - 6 * utcDayMs;
}

const activityIndex = agentSummaryIndex((agentId, checkedAt) =>
  readAgentSnapshot(agentId, (db, config) => {
    const recentSince = firstActivityDay(checkedAt);
    const agentName = config.name;
    const jobs = new JobStore(db, false);
    const pauseReason = jobs.pauseReason();
    const monetary = approvedModelSpending(config).monetary;
    const automatic = monetary?.automatic ?? false;
    const apiBackup = monetary?.provider === "openai";
    const originalChat = agentId === "chief-of-staff" && hasTable(db, "chief_conversations")
      ? db.prepare<[], { id: string }>("SELECT id FROM chief_conversations ORDER BY rowid LIMIT 1").get()?.id
      : undefined;
    const fields = `id, state, due_at AS dueAt, substr(${jobTitleExpression(db)}, 1, 96) AS title,
      error, output, attempts, lease_until AS leaseUntil, ${jobEvidenceFields(db)}`;
    const read = (where: string, order: string, limit: number) => db.prepare<[], WorkRow>(
      `SELECT ${fields} FROM agent_jobs WHERE ${where} ORDER BY ${order} LIMIT ${limit}`,
    ).all();
    const reader = jobExecutionEvidence(db, agentId, checkedAt);
    const present = (row: WorkRow) => ({
      id: row.id, state: row.state, dueAt: row.dueAt, title: row.title, agentId, agentName,
      conversationId: messageForJob(db, row.id)?.conversationId,
      ...reader.summary(row),
    });
    const counts = db.prepare<[], { state: JobState; count: number; scheduled: number; recent: number; undated: number; future: number | null }>(`
      SELECT state, COUNT(*) AS count,
        MIN(CASE WHEN finishedAt > ${checkedAt} THEN finishedAt END) AS future,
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
    const waiting = unlinkedConversationMessages(db, agentId, { limit: 20 });
    const pending = waiting.map(message => ({
      id: conversationJobId(agentId, message.id), title: message.text.slice(0, 96), dueAt: message.createdAt,
      state: "queued" as const, agentId, agentName, conversationId: message.conversationId,
      ...unlinkedTurnEvidence(message, checkedAt),
    }));
    const claims = read(`state='running' OR (state='queued' AND due_at<=${checkedAt})`,
      "CASE WHEN state='running' THEN 0 ELSE 1 END,dueAt ASC,id", 30);
    const active = [...claims.map(present), ...pending];
    const running = active.filter(row => row.state === "running");
    const freshJob = running.find(row => row.fresh);
    const claim = claims.find(row => row.id === freshJob?.id);
    const working = freshJob && claim
      ? [{ ...freshJob, avatar: config.avatar ?? config.chiefProfile?.avatar,
          expiresAt: executionFreshUntil(claim) }] : [];
    const usageReviewCount = hasTable(db, "provider_usage") ? usageToReview(db, freshJob).length : 0;
    const recent = read("state IN ('succeeded','failed')", "finishedAt IS NULL, finishedAt DESC, dueAt DESC, id DESC", 8).map(present);
    const review = read("state='needs_review'", "dueAt ASC,id", 30).map(present);
    const scheduled = read(`state='queued' AND due_at>${checkedAt}`, "dueAt ASC,id", 30).map(present);
    const schedules = jobs.eligibleSchedules();
    const upcoming = [
      scheduled[0]?.dueAt, schedules.find(row => row.dueAt > checkedAt)?.dueAt,
    ].filter((at): at is number => at !== undefined);
    const nextJob = jobs.next();
    const next = [
      ...(nextJob ? [{ kind: "job" as const, id: nextJob.id, title: visibleJobPrompt(db, nextJob).slice(0, 96), dueAt: nextJob.dueAt }] : []),
      ...pending.slice(0, 1).map(row => ({ kind: "job" as const, id: row.id, title: row.title, dueAt: row.dueAt })),
      ...schedules.slice(0, 1).map(row => ({ kind: "schedule" as const, id: row.id, title: row.prompt.slice(0, 96), dueAt: row.dueAt })),
    ];
    const byState = (state: JobState) => counts.find(row => row.state === state);
    const queued = byState("queued");
    const completed = byState("succeeded");
    const failed = byState("failed");
    const pendingCount = countUndispatchedConversationMessages(db, agentId);
    const runningCount = running.filter(row => row.fresh).length;
    const unconfirmed = (byState("running")?.count ?? 0) - runningCount;
    let expiresAt = Math.min(recentSince + 7 * utcDayMs, ...upcoming, completed?.future ?? Infinity, failed?.future ?? Infinity);
    for (const row of claims) expiresAt = Math.min(expiresAt, nextExecutionChange(row, checkedAt));
    // After clock rollback an earlier pending attempt can become current before the latest event.
    if (running.some(row => row.lastEventAt !== null && row.lastEventAt > checkedAt)) expiresAt = checkedAt;
    const totals = {
      running: runningCount, unconfirmed,
      queued: (queued?.count ?? 0) - (queued?.scheduled ?? 0) + pendingCount,
      scheduled: (queued?.scheduled ?? 0) + schedules.length,
      completed: completed?.recent ?? 0, failed: failed?.recent ?? 0,
      undated: (completed?.undated ?? 0) + (failed?.undated ?? 0), review: (byState("needs_review")?.count ?? 0) + usageReviewCount,
    };
    return { expiresAt, value: {
      agentName, teamChief: config.teamChief === true, avatar: config.avatar?.startsWith("data:") ? undefined : config.avatar,
      createdAt: config.createdAt,
      providerChain: config.providerChain, keyEnv: config.keyEnv, originalChat,
      pauseReason, businessPaused: jobs.pauses().business, automatic, apiBackup, working, upcoming, active, recent,
      review, scheduled, next, days, usageReviewCount, counts: totals,
    } };
  }));

const routerKeyIndex = agentSummaryIndex((id, now) => {
  const value = managedRouterKeyStatus(agentDirectory(id));
  return { value, expiresAt: value === "unavailable" ? now : Infinity };
}, "openrouter");

export function workspaceRoster() {
  const ids = activeAgentIds();
  const now = Date.now();
  const activity = activityIndex(ids, now);
  const routerKey = routerKeyIndex(ids, now);
  let subscription: boolean | undefined, api: boolean | undefined;
  const paused = fleetPaused();
  return ids.map(id => {
    try {
      const { counts, agentName, avatar, pauseReason, next, usageReviewCount, teamChief, providerChain, keyEnv, originalChat, createdAt } = activity(id);
      const state = counts.running || counts.unconfirmed ? "running" : paused || pauseReason ? "paused"
        : counts.queued || counts.scheduled ? "queued" : "idle";
      const keys = state === "running" ? [] : providerChain.map(provider => {
        if (provider === "chatgpt") return (subscription ??= chatGptStatus().connected) ? "present" : "missing";
        if (provider === "openai") return (api ??= openAiStatus().connected) ? "present" : "missing";
        if (openRouterKeySource({ keyEnv }).kind !== "managed") return "external";
        try {
          return routerKey(id);
        } catch {
          return "unavailable";
        }
      });
      const needsKey = keys.includes("missing");
      const blockers: WorkforceBlocker[] = [];
      if (paused) blockers.push({ kind: "pause", reason: "Fleet automation is paused." });
      if (pauseReason) blockers.push({ kind: "pause", reason: pauseReason });
      if (state === "paused" && blockers.length === 0) blockers.push({ kind: "pause", reason: "Agent work is paused." });
      if (state === "running" && counts.running === 0) {
        blockers.push({ kind: "stale-execution", reason: "Running work has no fresh execution evidence." });
      }
      if (needsKey) blockers.push({ kind: "provider-missing", reason: "A required provider connection is missing." });
      if (keys.includes("unavailable")) {
        blockers.push({ kind: "provider-unavailable", reason: "Provider availability could not be confirmed." });
      }
      return {
        id, name: agentName, teamChief, avatar, needsKey, originalChat, createdAt, blockers,
        state: keys.includes("unavailable") ? "unavailable" : state,
        fresh: counts.running > 0, usageReviewCount, needsReview: counts.review - usageReviewCount,
        attentionCount: counts.review + Number(needsKey), nextJobAt: next.length ? new Date(Math.min(...next.map(job => job.dueAt))).toISOString() : null,
      };
    } catch {
      return {
        id, name: id, state: "unavailable",
        blockers: [{ kind: "profile-unavailable" as const, reason: "Agent profile or job state could not be confirmed." }],
      };
    }
  });
}

export function workspaceActivity(at?: number) {
  const checkedAt = at ?? Date.now();
  const recentSince = firstActivityDay(checkedAt);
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
  const ids = agentIds({ order: "filesystem" });
  const activity = activityIndex(ids, checkedAt);
  let connected: boolean | undefined;
  const agents = ids.flatMap(agentId => {
    try {
      const row = activity(agentId);
      const { automatic, apiBackup, pauseReason, agentName } = row;
      const backupNeeded = automatic && apiBackup && !(connected ??= openAiStatus().connected);
      const observed = automatic && supervisor.fresh && supervisor.automatic ? supervisor
        : automatic && apiBackup ? dashboard : undefined;
      const state: DispatchState = paused || pauseReason || backupNeeded ? "paused"
        : observed?.fresh && observed.automatic ? "available"
        : !automatic || (dashboard.fresh && (!dashboard.automatic || !apiBackup)) ? "manual" : "unknown";
      const chatBlocked = paused || !!pauseReason || row.review.length > 0;
      const chatAvailable = !chatBlocked && dashboard.fresh && dashboard.chat;
      const upcoming = state === "paused" ? [] : row.upcoming;
      const dispatcher = { agentId, agentName, state, lastObservedAt: observed?.lastObservedAt ?? null,
        pauseReason: pauseReason ?? (backupNeeded ? "Connect the capped OpenAI API backup in Settings." : null),
        pauseScope: paused ? "fleet" : row.businessPaused ? "business" : pauseReason || backupNeeded ? "agent" : null,
        chatAvailable, unconfirmed: row.counts.unconfirmed, nextScheduledAt: upcoming.length ? Math.min(...upcoming) : null };
      const next = row.next.map(job => ({ ...job, agentId, agentName,
        dispatcherState: job.kind === "job" && job.id.startsWith(conversationJobPrefix(agentId))
          ? chatBlocked ? "paused" as const : chatAvailable ? "available" as const : "unknown" as const
          : state }));
      return { ...row, dispatcher, upcoming, next, working: state === "paused" ? [] : row.working };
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
  const limits = observations.filter(row => row.fresh && row.throttle);
  const limit = limits.find(row => !row.hostLimit) ?? limits[0];
  const pressure = limits.find(row => row.hardware)?.hardware;
  const hardware = pressure && limits.every(row => row.hostLimit === pressure.resource) &&
    state === "available" && !partial.length && readEvidence(false, () => !connectivity()).value
    ? pressure : null;
  const dispatcher = { state, lastObservedAt, agents: agentDispatchers, hardware, fleetPaused: paused,
    observations: observations.map(({ hardware: _, ...row }) => row),
    limitExpiresAt: limit?.checkedAt && !paused ? (hardware?.at ?? limit.checkedAt) + executionFreshMs : null,
    reason: paused ? "Fleet automation is paused." : limit?.throttle ??
      (state === "unknown" ? "Dispatcher status unknown."
      : state === "manual" ? "Explicit job launch required."
      : state === "paused" ? agentDispatchers.find(row => row.pauseReason)?.pauseReason ?? undefined : undefined) };
  const present = <T extends { checkedAt: number }>(row: T) => structuredClone({ ...row, checkedAt });
  return { checkedAt, summary, dispatcher, partial,
    working: agents.flatMap(row => row.working).sort((a, b) => a.agentId.localeCompare(b.agentId)).map(present),
    nextScheduledAt: partial.length ? null : agents.flatMap(row => row.upcoming).sort((a, b) => a - b)[0] ?? null,
    chargeReviews: agents.filter(row => row.usageReviewCount > 0).map(row => ({
      agentId: row.dispatcher.agentId, agentName: row.dispatcher.agentName, count: row.usageReviewCount })),
    next: agents.flatMap(row => row.next).sort((a, b) => a.dueAt - b.dueAt)[0] ?? null,
    active: agents.flatMap(row => row.active).sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || a.dueAt - b.dueAt).slice(0, 30).map(present),
    recent: agents.flatMap(row => row.recent).sort((a, b) => (b.finishedAt ?? -1) - (a.finishedAt ?? -1) || b.dueAt - a.dueAt).slice(0, 8).map(present),
    reviews: agents.flatMap(row => row.review).slice(0, 30).map(present),
    scheduled: agents.flatMap(row => row.scheduled).sort((a, b) => a.dueAt - b.dueAt).slice(0, 30).map(present),
  };
}
