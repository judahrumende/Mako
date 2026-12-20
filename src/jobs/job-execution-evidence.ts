import type Database from "better-sqlite3";
import { connectorWorkActivity, recordedJobOperations, recordedJobTransitions, responseDraft, type PublicActivity } from "../state/chief-activity.js";
import { fileWorkActivity, fileWorkRecords, fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { delegatedFileReadActivity } from "../state/delegated-file-reads.js";
import { researchAndSourceEvidence, type researchEvidence, type sourceEvidence } from "../state/conversation-research.js";
import { mailEvidence } from "../state/conversation-mail.js";
import { subagentsForJob } from "../state/subagents.js";
import { executionStatus, isSupervisedJob, jobResolvedByOwner, type Job } from "../state/jobs.js";
import { jobAttempts, type JobAttempt } from "../state/provider-usage.js";
import { jobEvidenceGaps, type HistoricalEvidenceCategory } from "../state/job-evidence-coverage.js";

export type EvidenceAvailability = "available" | "not-applicable" | "unavailable";
export type ExecutionJob = Pick<Job, "id" | "state" | "error" | "output" | "startedAt" | "finishedAt" | "lastObservedAt" | "lastEventAt" | "leaseUntil" | "attempts" | "resolution" | "failureKind">;
type Evidence<T> = { value: T; availability: EvidenceAvailability };
type ConnectorSnapshot = {
  research: Evidence<ReturnType<typeof researchEvidence>>;
  mail: Evidence<ReturnType<typeof mailEvidence>>;
  sources: Evidence<ReturnType<typeof sourceEvidence>>;
};
type ActivityCategory = "activity" | "transitions" | "delegatedActivity" | "files" | "attempts" | "research" | "mail" | "sources" | "job";
type EvidenceActivity = PublicActivity & { evidenceCategory: ActivityCategory; observation?: true };

function activityFrom(evidenceCategory: ActivityCategory, events: PublicActivity[]): EvidenceActivity[] {
  return events.map(event => ({ ...event, evidenceCategory }));
}

const emptySources = () => ({ sources: [], unassociated: [] });
function absent<T>(value: T): Evidence<T> { return { value, availability: "not-applicable" }; }
function unavailable<T>(value: T): Evidence<T> { return { value, availability: "unavailable" }; }
export function readEvidence<T>(fallback: T, action: () => T, applicable = true): Evidence<T> {
  if (!applicable) return absent(fallback);
  try { return { value: action(), availability: "available" }; }
  catch { return unavailable(fallback); }
}

export function preserveEvidenceCoverage<T>(gaps: ReadonlySet<HistoricalEvidenceCategory>, category: HistoricalEvidenceCategory, evidence: Evidence<T>): Evidence<T> {
  return gaps.has(category) ? unavailable(evidence.value) : evidence;
}

function noConnectors(availability: "not-applicable" | "unavailable"): ConnectorSnapshot {
  return { research: { value: [], availability }, mail: { value: [], availability },
    sources: { value: emptySources(), availability } };
}

function notices(availability: Record<string, EvidenceAvailability>) {
  return Object.entries(availability).flatMap(([name, status]) => status === "unavailable" ? [name] : []);
}

function requestActivity(attempt: JobAttempt, job: ExecutionJob, fresh: boolean, checkedAt: number): PublicActivity[] {
  const at = Date.parse(attempt.startedAt);
  if (!Number.isFinite(at)) return [];
  const name = attempt.provider === "openai" ? "OpenAI API" : attempt.provider === "chatgpt" ? "ChatGPT plan"
    : attempt.provider === "openrouter" ? "OpenRouter" : "Provider";
  const child = attempt.purpose.startsWith("subagent:");
  const detail = attempt.status === "actual" ? "Usage reported"
    : attempt.status === "rejected" ? "Request rejected"
    : attempt.status === "pending" && fresh && at >= (job.startedAt ?? Infinity) && at <= checkedAt
      ? child ? "Waiting for subagent response" : "Waiting for response" : "Request outcome unconfirmed";
  return [{ label: `${name} request started`, at, detail, ...(child ? { subagentId: attempt.purpose.slice("subagent:".length) } : {}) }];
}

export function jobExecutionEvidence(db: Database.Database, agentId: string, checkedAt = Date.now()) {
  const tables = new Set(db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  const scopes = new Map<string, Evidence<FileWorkScope | undefined>>();
  const summaries = new Map<string, ReturnType<typeof readLocal>>();
  const details = new Map<string, ReturnType<typeof readLocal>>();
  const gaps = new Map<string, ReturnType<typeof jobEvidenceGaps>>();
  let allScopesLoaded = false;
  let allScopesUnavailable = !tables.has("conversation_file_work");
  let batch: ConnectorSnapshot | undefined;

  function coverage(jobId: string) {
    let missing = gaps.get(jobId);
    if (!missing) {
      missing = jobEvidenceGaps(db, [jobId]);
      gaps.set(jobId, missing);
    }
    return missing;
  }

  function historical<T>(jobId: string, category: HistoricalEvidenceCategory, evidence: Evidence<T>): Evidence<T> {
    return preserveEvidenceCoverage(coverage(jobId), category, evidence);
  }

  function scopeFor(jobId: string) {
    if (!allScopesLoaded && !allScopesUnavailable && !scopes.has(jobId)) {
      const scope = readEvidence(undefined, () => {
        const row = fileWorkScope(db, jobId);
        if (row && (typeof row.agentId !== "string" || typeof row.conversationId !== "string"))
          throw new Error("File work scope unavailable.");
        return row?.agentId === agentId ? row : undefined;
      });
      scopes.set(jobId, scope);
    }
    return scopes.get(jobId) ?? (allScopesUnavailable ? unavailable(undefined) : absent(undefined));
  }

  function connectors(jobIds?: readonly string[]): ConnectorSnapshot {
    const missing = jobIds?.filter(id => !scopes.has(id));
    if (!allScopesLoaded && tables.has("conversation_file_work") && (missing === undefined || missing.length)) {
      const rows = readEvidence([], () => db.prepare<{ agent: string; jobs: string | null }, FileWorkScope>(
        `SELECT w.jobId,w.agentId,w.conversationId FROM conversation_file_work w JOIN agent_jobs j ON j.id=w.jobId
         WHERE w.agentId=@agent AND (@jobs IS NULL OR w.jobId IN (SELECT value FROM json_each(@jobs)))`,
      ).all({ agent: agentId, jobs: missing === undefined ? null : JSON.stringify(missing) }));
      if (rows.availability === "unavailable") {
        if (missing === undefined) allScopesUnavailable = true;
        for (const id of missing ?? []) scopes.set(id, unavailable(undefined));
      } else {
        for (const id of missing ?? []) scopes.set(id, absent(undefined));
        for (const row of rows.value) scopes.set(row.jobId, { value: row, availability: "available" });
      }
    }
    if (jobIds === undefined) allScopesLoaded = true;
    const idsInScope = jobIds ?? [...scopes.keys()];
    if (allScopesUnavailable || idsInScope.some(id => scopeFor(id).availability === "unavailable")) return noConnectors("unavailable");
    const relevant = new Set(idsInScope.filter(id => Boolean(scopeFor(id).value)));
    if (!relevant.size) return noConnectors("not-applicable");
    const belongs = (row: FileWorkScope) => row.agentId === agentId && scopeFor(row.jobId).value?.conversationId === row.conversationId
      && relevant.has(row.jobId);
    const ids = [...relevant];
    const all = readEvidence(null, () => researchAndSourceEvidence(agentId, ids));
    const research = all.value?.research.filter(belongs);
    const sources = all.value?.sources;
    const mail = readEvidence([], () => mailEvidence(db, agentId, ids).filter(belongs));
    return {
      research: { value: research ?? [], availability: all.availability },
      sources: { value: sources ? {
        sources: sources.sources.filter(belongs).map(source => ({ ...source, attempts: source.attempts.filter(belongs) })),
        unassociated: sources.unassociated.filter(belongs),
      } : emptySources(), availability: sources ? "available" : "unavailable" },
      mail: tables.has("conversation_mail_operations") ? mail : unavailable(mail.value),
    };
  }

  function connectorsFor(jobId: string): ConnectorSnapshot {
    const scope = scopeFor(jobId);
    if (!scope.value) return noConnectors(scope.availability === "unavailable" ? "unavailable" : "not-applicable");
    if (!batch) return connectors([jobId]);
    return {
      research: { ...batch.research, value: batch.research.value.filter(row => row.jobId === jobId) },
      mail: { ...batch.mail, value: batch.mail.value.filter(row => row.jobId === jobId) },
      sources: { ...batch.sources, value: { sources: batch.sources.value.sources.filter(row => row.jobId === jobId),
        unassociated: batch.sources.value.unassociated.filter(row => row.jobId === jobId) } },
    };
  }

  function readLocal(job: ExecutionJob, complete: boolean) {
    const execution = executionStatus(job, checkedAt);
    const fresh = execution === "fresh";
    const ownerResolved = jobResolvedByOwner(job);
    const hasCommittedOutput = job.state === "succeeded" && Boolean(job.output?.trim());
    const scope = scopeFor(job.id);
    const notStarted = job.state === "queued" && job.startedAt === null && job.attempts === 0;
    const operations = historical(job.id, "activity", readEvidence([], () => recordedJobOperations(db, job.id), tables.has("chief_activity") || !notStarted));
    const transitions = historical(job.id, "transitions", readEvidence([], () => recordedJobTransitions(db, job.id), tables.has("job_transitions") || !notStarted));
    const history = [
      ...activityFrom("transitions", transitions.value.filter(event => event.boundary === "start")),
      ...activityFrom("activity", operations.value),
      ...activityFrom("transitions", transitions.value.filter(event => event.boundary !== "start")),
    ].sort((a, b) => a.at - b.at).slice(-60);
    const files = historical(job.id, "files", scope.value ? readEvidence([], () => fileWorkRecords(db, job.id))
      : scope.availability === "unavailable" ? unavailable<ReturnType<typeof fileWorkRecords>>([]) : absent<ReturnType<typeof fileWorkRecords>>([]));
    const delegated = readEvidence([], () => delegatedFileReadActivity(db, job.id), tables.has("chief_delegated_file_reads"));
    const attempts = historical(job.id, "attempts", readEvidence([], () => jobAttempts(db, job.id, complete ? undefined : 60)));
    const draft = historical(job.id, "partialOutput", tables.has("chief_response_draft") ? readEvidence(undefined, () => responseDraft(db, job.id))
      : { value: undefined, availability: isSupervisedJob(job.id) ? "unavailable" : "not-applicable" } satisfies Evidence<undefined>);
    const events = [
      ...history.filter(event => event.boundary !== "finish"),
      ...activityFrom("files", fileWorkActivity(files.value)),
      ...activityFrom("delegatedActivity", delegated.value),
      ...history.filter(event => event.boundary === "finish"),
    ].sort((a, b) => a.at - b.at);
    const last = events.at(-1);
    const recentAttempts = attempts.value.slice(-60);
    const pending = fresh ? recentAttempts.filter(row => {
      const at = Date.parse(row.startedAt);
      return row.status === "pending" && at >= (job.startedAt ?? Infinity) && at <= checkedAt;
    }).at(-1) : undefined;
    const pendingAt = pending ? Date.parse(pending.startedAt) : null;
    let lastEventAt = job.lastEventAt;
    for (const at of [job.startedAt, job.finishedAt, last?.at, ...recentAttempts.map(row => Date.parse(row.startedAt))]) {
      if (typeof at === "number" && Number.isFinite(at)) lastEventAt = Math.max(lastEventAt ?? at, at);
    }
    const evidenceAvailability = {
      activity: operations.availability, transitions: transitions.availability, delegatedActivity: delegated.availability,
      attempts: attempts.availability, files: files.availability, partialOutput: draft.availability,
    };
    const activity = execution === "unconfirmed" ? "Last activity unconfirmed" : !fresh ? undefined
      : operations.availability === "unavailable" || transitions.availability === "unavailable" || delegated.availability === "unavailable" ||
        files.availability === "unavailable" || attempts.availability === "unavailable" || draft.availability === "unavailable"
        ? "Current activity unavailable"
      : pending ? pending.purpose.startsWith("subagent:") ? "Waiting for subagent response"
        : draft.value?.trim() ? "Writing response" : "Waiting for response"
      : last && last.at >= (job.startedAt ?? Infinity) && last.at <= checkedAt ? last.label
      : "Claim acquired";
    const summary = { checkedAt, startedAt: job.startedAt, finishedAt: job.finishedAt, lastEventAt,
      lastObservedAt: job.lastObservedAt, fresh, execution, activity, ownerResolved, hasCommittedOutput,
      evidenceAvailability, partialEvidence: notices(evidenceAvailability) };
    return { summary, events, attempts: attempts.value, partialOutput: job.output ? undefined : draft.value,
      pendingAt, scope, files: files.value };
  }

  function localFor(job: ExecutionJob, complete: boolean) {
    const cache = complete ? details : summaries;
    let local = details.get(job.id) ?? cache.get(job.id);
    if (!local) {
      local = readLocal(job, complete);
      cache.set(job.id, local);
    }
    return local;
  }

  function summary(job: ExecutionJob) { return localFor(job, false).summary; }

  function withAttempts(job: ExecutionJob) {
    const local = localFor(job, true);
    return { ...local.summary, attempts: local.attempts };
  }

  function detail(job: ExecutionJob) {
    const local = localFor(job, true);
    const recordedConnectors = connectorsFor(job.id);
    const connector = { ...recordedConnectors, mail: historical(job.id, "mail", recordedConnectors.mail) };
    const connectorAvailability = { research: connector.research.availability, mail: connector.mail.availability, sources: connector.sources.availability };
    const connectorEvidenceUnavailable = [
      ...(connectorAvailability.research === "unavailable" ? ["Research searches"] : []),
      ...(connectorAvailability.mail === "unavailable" ? ["Gmail operations"] : []),
      ...(connectorAvailability.sources === "unavailable" ? ["Source records"] : []),
    ];
    const connectorEvents = [
      ...activityFrom("research", connectorWorkActivity({ research: connector.research.value, mail: [], sources: emptySources() })),
      ...activityFrom("mail", connectorWorkActivity({ research: [], mail: connector.mail.value, sources: emptySources() })),
      ...activityFrom("sources", connectorWorkActivity({ research: [], mail: [], sources: connector.sources.value })),
    ];
    const history = [...local.events.filter(event => event.boundary !== "finish"), ...connectorEvents,
      ...local.events.filter(event => event.boundary === "finish")];
    if (job.startedAt !== null && !history.some(event => event.boundary === "start" && event.at === job.startedAt)) {
      history.push({ label: "Execution started", at: job.startedAt, boundary: "start", evidenceCategory: "job" });
    }
    if (job.finishedAt !== null && !history.some(event => event.boundary === "finish" && event.at === job.finishedAt)) {
      history.push({ label: local.summary.ownerResolved ? "Review resolved by owner" : job.state === "failed" ? "Job failed" : "Job marked completed",
        at: job.finishedAt, boundary: "finish", evidenceCategory: "job" });
    }
    const requests = activityFrom("attempts", local.attempts.slice(-60).flatMap(attempt => requestActivity(attempt, job, local.summary.fresh, checkedAt)));
    const pendingAt = local.pendingAt;
    if (local.summary.fresh && pendingAt !== null && Number.isFinite(pendingAt) &&
        (local.summary.activity === "Waiting for response" || local.summary.activity === "Waiting for subagent response") &&
        !history.some(event => event.label === local.summary.activity && event.at >= pendingAt)) {
      history.push({ label: local.summary.activity, at: pendingAt, evidenceCategory: "attempts", observation: true });
    }
    const events = [...history, ...requests].sort((a, b) => a.at - b.at);
    const scope = local.scope.value;
    const subagents = historical(job.id, "subagents", scope ? tables.has("conversation_subagents")
      ? readEvidence([], () => subagentsForJob(db, scope, {
        activity: [...local.events, ...connectorEvents], attempts: local.attempts, files: local.files, connectorEvidenceUnavailable,
        })) : { value: [], availability: job.startedAt === null ? "available" as const : "unavailable" as const }
      : local.scope.availability === "unavailable" ? unavailable([]) : absent([]));
    const evidenceAvailability = { ...local.summary.evidenceAvailability, ...connectorAvailability, subagents: subagents.availability };
    return { ...local.summary, evidenceAvailability, partialEvidence: notices(evidenceAvailability),
      events: scope ? events : events.slice(-60), attempts: local.attempts,
      partialOutput: local.partialOutput,
      subagents: subagents.value.map(child => ({ ...child, evidenceAvailability: {
        files: evidenceAvailability.files, attempts: evidenceAvailability.attempts, ...connectorAvailability,
      } })), workMode: scope ? "files" as const : local.scope.availability === "unavailable" ? "unavailable" as const : "text" as const,
      sources: connector.sources.value.sources, unassociatedSources: connector.sources.value.unassociated,
      sourcesUnavailable: connectorAvailability.sources === "unavailable", connectorEvidenceUnavailable };
  }

  return { checkedAt, summary, withAttempts, detail, connectors, prepareDetails(jobIds: readonly string[]) { batch = connectors(jobIds); } };
}
