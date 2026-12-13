import { conversationJobId } from "./conversations/conversation-records.js";
import { readDelegationAgent, type Delegation } from "./conversations/delegation-records.js";
import { privateRead } from "./private-storage.js";
import { conversationJobPrefix, jobResolvedByOwner, JobStore, type Job } from "./state/jobs.js";
import { isChief, teamRevision, workerResponsibility } from "./team-ownership.js";

const resources = ["funding", "provider", "network", "hardware"] as const;
interface Comparison {
  managerId: string;
  periodMs: number;
}

type Assignment = Pick<Delegation, "id" | "workerId" | "createdAt" | "updatedAt" | "workerJobId" |
  "resultMessageId" | "originJobId" | "state" | "resolution" | "error" | "failureKind"> & {
  requestedAt: number | null;
  readyAt: number | null;
  revision: number | null;
  correctionId: string | null;
};

function completed(job: Job | undefined) {
  return job && job.attempts === 1 && job.state === "succeeded" && job.failureKind == null && !jobResolvedByOwner(job);
}

function scopedSource(name: string, managerId: string, row: Assignment) {
  const raw = privateRead(name);
  if (!raw) return;
  const record: unknown = JSON.parse(raw);
  if (!record || typeof record !== "object" ||
      !("managerId" in record && record.managerId === managerId) ||
      !("workerId" in record && record.workerId === row.workerId) ||
      !("originJobId" in record && record.originJobId === row.originJobId) ||
      !("delegationId" in record && record.delegationId === row.id)) return;
  return record;
}

function reviewTerms(managerId: string, row: Assignment) {
  const source = `review-terms-${row.id}.json`;
  const terms = scopedSource(source, managerId, row);
  if (!terms || !("setAt" in terms && terms.setAt === row.createdAt) ||
      !("allowanceMs" in terms && typeof terms.allowanceMs === "number" &&
        Number.isSafeInteger(terms.allowanceMs) && terms.allowanceMs > 0) ||
      !("role" in terms && typeof terms.role === "string" && terms.role.trim()) ||
      !("workload" in terms && typeof terms.workload === "string" && terms.workload.trim())) {
    throw new Error("Missing assignment terms.");
  }
  return { source, role: terms.role, workload: terms.workload, allowanceMs: terms.allowanceMs };
}

function capacity(managerId: string, row: Assignment, until: number) {
  const source = `dispatch-delays-${row.id}.json`;
  const sample = scopedSource(source, managerId, row);
  if (!sample || row.requestedAt === null || !("from" in sample && sample.from === row.requestedAt) ||
      !("until" in sample && typeof sample.until === "number" && Number.isSafeInteger(sample.until) &&
        sample.until >= row.createdAt && sample.until <= until) ||
      !("blockedMs" in sample && sample.blockedMs && typeof sample.blockedMs === "object")) return;
  const delays = [];
  for (const resource of resources) {
    const ms: unknown = Reflect.get(sample.blockedMs, resource);
    if (typeof ms !== "number" || !Number.isSafeInteger(ms) || ms < 0 || ms > sample.until - sample.from) return;
    delays.push({ resource, ms });
  }
  return { source, from: sample.from, until: sample.until, delays };
}

function observations({ managerId }: Comparison, start: number, end: number) {
  return readDelegationAgent(managerId, db => db.transaction(() => {
    const jobs = new JobStore(db, false);
    const prefix = conversationJobPrefix(managerId);
    const assignments = db.prepare<[string, number, number, string, number, number], Assignment>(`
      SELECT d.id,d.workerId,d.createdAt,d.updatedAt,d.workerJobId,d.resultMessageId,d.originJobId,
        d.state,d.resolution,d.error,d.failureKind,
        (SELECT c.id FROM chief_delegations c WHERE c.parentId=d.id AND c.workerId=d.workerId
          AND c.workIdentity=d.workIdentity AND c.requestedBy='chief' AND c.originJobId=? || d.resultMessageId
          AND c.createdAt BETWEEN result.createdAt AND ?) AS correctionId,
        origin.createdAt AS requestedAt,origin.teamRevision AS revision,result.createdAt AS readyAt
      FROM chief_delegations d
      LEFT JOIN chief_messages origin ON origin.id=substr(d.originJobId,?)
        AND ? || origin.id=d.originJobId AND origin.conversationId=d.originConversationId
      LEFT JOIN chief_messages result ON result.id=d.resultMessageId AND result.delegationId=d.id
        AND result.conversationId=d.originConversationId
      WHERE d.parentId IS NULL AND d.requestedBy='chief' AND d.createdAt>=? AND d.createdAt<?
      ORDER BY d.createdAt,d.id`).all(prefix, end, prefix.length + 1, prefix, start, end);
    for (const row of assignments) {
      const current = workerResponsibility(row.workerId);
      if (!/^[0-9a-f-]{36}$/.test(row.id) || row.revision === null || current.managerId !== managerId || row.revision < current.revision) {
        throw new Error("Assignment responsibility changed.");
      }
    }
    const history = assignments.map(row => {
      const review = jobs.get(conversationJobId(managerId, row.resultMessageId));
      const origin = jobs.get(row.originJobId);
      return { row, origin, review, sample: capacity(managerId, row, Math.min(review?.finishedAt ?? end, end)) };
    });
    const throttles = history.flatMap(({ row, origin, review }) => {
      const worker = { id: row.workerJobId, failureKind: row.failureKind, lastEventAt: row.updatedAt };
      return [origin, worker, review].flatMap(job =>
        job?.failureKind === "definitive-throttle" && job.lastEventAt !== null &&
        job.lastEventAt >= row.createdAt && job.lastEventAt <= end
          ? [{ resource: "provider" as const, delegationId: row.id, source: job.id, observedAt: job.lastEventAt }] : []);
    });
    const delays = history.flatMap(({ row, sample }) => sample
      ? sample.delays.filter(delay => delay.ms > 0).map(delay => ({
        ...delay, delegationId: row.id, source: sample.source, from: sample.from, until: sample.until,
      })) : []);
    const constraints = [...throttles, ...delays];
    if (constraints.length) return { kind: "resource-constrained", constraints } as const;
    const records = history.map(({ row, origin, review, sample }) => {
      if (!completed(origin) || !review || !completed(review) || row.state !== "succeeded" || row.failureKind != null ||
          jobResolvedByOwner({ ...row, state: row.state }) ||
          row.readyAt === null || row.requestedAt === null || review.startedAt === null || review.finishedAt === null) {
        throw new Error("Incomplete supervision history.");
      }
      if (row.requestedAt > row.createdAt || row.createdAt > row.readyAt || row.readyAt > review.startedAt ||
          review.startedAt > review.finishedAt || review.finishedAt > end) throw new Error("Invalid review chronology.");
      if (!sample || sample.until !== review.finishedAt) throw new Error("Incomplete capacity history.");
      const terms = reviewTerms(managerId, row);
      const reviewDeadline = row.readyAt + terms.allowanceMs;
      if (!Number.isSafeInteger(reviewDeadline)) throw new Error("Invalid deadline.");
      return {
        ...terms, reviewDeadline, correctionId: row.correctionId,
        capacity: sample, delegationId: row.id,
        workerId: row.workerId, originJobId: row.originJobId, reviewJobId: review.id,
        assignedAt: row.createdAt, assignmentWaitMs: row.createdAt - row.requestedAt,
        reviewWaitMs: review.startedAt - row.readyAt, reviewedAt: review.finishedAt,
      };
    });
    return { kind: "observed", records } as const;
  })());
}

function median(values: number[]) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

type Records = Extract<ReturnType<typeof observations>, { kind: "observed" }>["records"];

function summarize(records: Records, from: number, until: number) {
  const assignments = records.filter(row => row.assignedAt >= from && row.assignedAt < until);
  return {
    from, until, assignments,
    reports: new Set(assignments.map(row => row.workerId)).size,
    assignmentWaitMs: median(assignments.map(row => row.assignmentWaitMs)),
    reviewWaitMs: median(assignments.map(row => row.reviewWaitMs)),
    corrections: assignments.filter(row => row.correctionId !== null).length,
    missedDeadlines: assignments.filter(row => row.reviewedAt > row.reviewDeadline).length,
  };
}

export function assessChiefSupervision(input: Comparison) {
  const end = Date.now();
  const start = end - 3 * input.periodMs;
  const insufficient = (reason: string) => ({ kind: "insufficient-evidence", reason } as const);
  if (!Number.isSafeInteger(input.periodMs) || input.periodMs <= 0 || start < 0) return insufficient("Invalid comparison period.");
  let records: Records;
  try {
    const revision = teamRevision();
    if (!isChief(input.managerId)) return insufficient("Select a Chief.");
    const result = observations(input, start, end);
    if (revision !== teamRevision()) return insufficient("Team changed during assessment.");
    if (result.kind === "resource-constrained") return result;
    records = result.records;
  } catch {
    return insufficient("Assignment or review history is incomplete.");
  }
  const baseline = summarize(records, start, start + input.periodMs);
  const recent = [summarize(records, start + input.periodMs, end - input.periodMs),
    summarize(records, end - input.periodMs, end)];
  const periods = [baseline, ...recent];
  const first = records[0];
  if (!first ||
      records.some(row => row.role !== first.role || row.workload !== first.workload || row.allowanceMs !== first.allowanceMs)) {
    return insufficient("Compare the same role, workload and review allowance.");
  }
  if (baseline.assignments.length < 3 || recent.some(period => period.assignments.length !== baseline.assignments.length) ||
      new Set(records.map(row => row.originJobId)).size !== records.length) {
    return insufficient("Each period needs the same volume and at least three independent assignment requests.");
  }
  const declines = (["assignmentWaitMs", "reviewWaitMs", "corrections", "missedDeadlines"] as const)
    .filter(metric => recent.every(period => {
      const value = period[metric];
      const prior = baseline[metric];
      if (value === null || prior === null || value <= prior) return false;
      return metric === "assignmentWaitMs" || metric === "reviewWaitMs" || value > 1;
    }));
  const pressure = declines.length > 0 && recent.every(period => period.reports > baseline.reports);
  return { kind: pressure ? "management-pressure" : "no-persistent-pressure", periods, declines } as const;
}
