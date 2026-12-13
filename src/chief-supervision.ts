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

type Assignment = Pick<Delegation, "id" | "workerId" | "createdAt" | "workerJobId" |
  "resultMessageId" | "originJobId" | "state" | "resolution" | "error" | "failureKind"> & {
  requestedAt: number | null;
  workerEventAt: number | null;
  workerThrottleAt: number | null;
  workerAttempts: number | null;
  role: string | null;
  workload: string | null;
  allowanceMs: number | null;
  readyAt: number | null;
  revision: number | null;
  correctionId: string | null;
};

function completed(job: Job | undefined): job is Job & { startedAt: number; finishedAt: number } {
  return !!job && job.attempts === 1 && job.state === "succeeded" && job.failureKind == null &&
    !jobResolvedByOwner(job) && job.startedAt !== null && job.finishedAt !== null && job.startedAt <= job.finishedAt;
}

function supervisionClock(jobs: (Job | undefined)[]) {
  if (!jobs.every(completed)) throw new Error("Incomplete dispatch history.");
  jobs.sort((a, b) => a.startedAt - b.startedAt || a.finishedAt - b.finishedAt);
  const cumulative = [0];
  for (const [i, job] of jobs.entries()) {
    if (i && jobs[i - 1].finishedAt > job.startedAt) throw new Error("Overlapping Chief work.");
    cumulative.push(cumulative[i] + job.finishedAt - job.startedAt);
  }
  const busyUntil = (at: number) => {
    let lo = 0, hi = jobs.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (jobs[mid].finishedAt <= at) lo = mid + 1;
      else hi = mid;
    }
    return cumulative[lo] + (lo === jobs.length ? 0 : Math.max(0, at - jobs[lo].startedAt));
  };
  return (from: number, until: number) => busyUntil(until) - busyUntil(from);
}

function historicalDelays(managerId: string, row: Assignment, until: number) {
  const source = `dispatch-delays-${row.id}.json`;
  const raw = privateRead(source);
  if (raw === undefined) return;
  const sample: unknown = JSON.parse(raw);
  if (!sample || typeof sample !== "object" ||
      !("managerId" in sample && sample.managerId === managerId) ||
      !("workerId" in sample && sample.workerId === row.workerId) ||
      !("originJobId" in sample && sample.originJobId === row.originJobId) ||
      !("delegationId" in sample && sample.delegationId === row.id) ||
      row.requestedAt === null || !("from" in sample && sample.from === row.requestedAt) ||
      !("until" in sample && typeof sample.until === "number" && Number.isSafeInteger(sample.until) &&
        sample.until >= row.createdAt && sample.until <= until) ||
      !("blockedMs" in sample && sample.blockedMs && typeof sample.blockedMs === "object")) return null;
  const delays = [];
  for (const resource of resources) {
    const ms: unknown = Reflect.get(sample.blockedMs, resource);
    if (typeof ms !== "number" || !Number.isSafeInteger(ms) || ms < 0 || ms > sample.until - sample.from) return null;
    delays.push({ resource, ms });
  }
  return { source, from: sample.from, until: sample.until, delays };
}

function observations({ managerId }: Comparison, start: number, end: number) {
  return readDelegationAgent(managerId, db => db.transaction(() => {
    const jobs = new JobStore(db, false);
    const prefix = conversationJobPrefix(managerId);
    const assignments = db.prepare<[string, number, number, string, number, number], Assignment>(`
      SELECT d.id,d.workerId,d.createdAt,o.workerEventAt,d.workerJobId,d.resultMessageId,d.originJobId,
        o.workerAttempts,o.workerThrottleAt,o.role,o.workload,o.allowanceMs,d.state,d.resolution,d.error,d.failureKind,
        (SELECT c.id FROM chief_delegations c WHERE c.parentId=d.id AND c.workerId=d.workerId
          AND c.workIdentity=d.workIdentity AND c.requestedBy='chief' AND c.originJobId=? || d.resultMessageId
          AND c.createdAt BETWEEN result.createdAt AND ?) AS correctionId,
        origin.createdAt AS requestedAt,origin.teamRevision AS revision,result.createdAt AS readyAt
      FROM chief_delegations d
      LEFT JOIN delegation_observations o ON o.delegationId=d.id
      LEFT JOIN chief_messages origin ON origin.id=substr(d.originJobId,?)
        AND ? || origin.id=d.originJobId AND origin.conversationId=d.originConversationId
      LEFT JOIN chief_messages result ON result.id=d.resultMessageId AND result.delegationId=d.id
        AND result.conversationId=d.originConversationId
      WHERE d.parentId IS NULL AND d.requestedBy='chief' AND d.createdAt>=? AND d.createdAt<?
      ORDER BY d.createdAt,d.id`).all(prefix, end, prefix.length + 1, prefix, start, end);
    const history = assignments.map(row => {
      if (!/^[0-9a-f-]{36}$/.test(row.id)) throw new Error("Invalid assignment identity.");
      const review = jobs.get(conversationJobId(managerId, row.resultMessageId));
      const origin = jobs.get(row.originJobId);
      return { row, origin, review, sample: historicalDelays(managerId, row, Math.min(review?.finishedAt ?? end, end)) };
    });
    const throttles = history.flatMap(({ row, origin, review }) => {
      const events = [origin, review].flatMap(job => job?.failureKind === "definitive-throttle"
        ? [{ source: job.id, observedAt: job.lastEventAt }] : []);
      events.push({ source: row.workerJobId, observedAt: row.workerThrottleAt });
      return events.flatMap(({ source, observedAt }) =>
        observedAt !== null && observedAt >= row.createdAt && observedAt <= end
          ? [{ resource: "provider" as const, delegationId: row.id, source, observedAt }] : []);
    });
    const delays = history.flatMap(({ row, sample }) => sample
      ? sample.delays.filter(delay => delay.ms > 0).map(delay => ({
        ...delay, delegationId: row.id, source: sample.source, from: sample.from, until: sample.until,
      })) : []);
    const constraints = [...throttles, ...delays];
    if (constraints.length) return { kind: "resource-constrained", constraints } as const;
    const occupied = supervisionClock(history.flatMap(({ origin, review }) => [origin, review]));
    const records = history.map(({ row, origin, review, sample }) => {
      const current = workerResponsibility(row.workerId);
      if (row.revision === null || current.managerId !== managerId || row.revision < current.revision) {
        throw new Error("Assignment responsibility changed.");
      }
      if (!completed(origin) || !completed(review) || row.state !== "succeeded" || row.failureKind != null ||
          jobResolvedByOwner({ ...row, state: row.state }) || row.readyAt === null || row.requestedAt === null) {
        throw new Error("Incomplete supervision history.");
      }
      if (row.requestedAt > row.createdAt || row.createdAt > row.readyAt || row.readyAt > review.startedAt ||
          review.startedAt > review.finishedAt || review.finishedAt > end) throw new Error("Invalid review chronology.");
      if (!row.role?.trim() || !row.workload?.trim() || row.allowanceMs === null ||
          !Number.isSafeInteger(row.allowanceMs) || row.allowanceMs <= 0) throw new Error("Missing assignment terms.");
      if (origin.startedAt < row.requestedAt || origin.startedAt > row.createdAt ||
          origin.finishedAt < row.createdAt || origin.finishedAt > row.readyAt ||
          row.workerAttempts !== 1 || row.workerEventAt === null ||
          row.workerEventAt < row.createdAt || row.workerEventAt > row.readyAt ||
          sample === null || (sample && sample.until !== review.finishedAt)) throw new Error("Incomplete dispatch history.");
      const assignmentBusyMs = occupied(row.requestedAt, origin.startedAt);
      const reviewBusyMs = occupied(row.readyAt, review.startedAt);
      const reviewDeadline = row.readyAt + row.allowanceMs;
      if (!Number.isSafeInteger(reviewDeadline)) throw new Error("Invalid deadline.");
      return {
        role: row.role, workload: row.workload, allowanceMs: row.allowanceMs, reviewDeadline,
        correctionId: row.correctionId, delegationId: row.id,
        capacity: {
          source: "agent_jobs", assignmentBusyMs, reviewBusyMs,
          assignmentIdleMs: origin.startedAt - row.requestedAt - assignmentBusyMs,
          reviewIdleMs: review.startedAt - row.readyAt - reviewBusyMs,
          assignmentRunMs: origin.finishedAt - origin.startedAt,
          reviewRunMs: review.finishedAt - review.startedAt,
        },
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
  const nonContentionTimes: ((row: Records[number]) => number)[] = [
    row => row.capacity.assignmentIdleMs,
    row => row.capacity.reviewIdleMs,
    row => row.capacity.assignmentRunMs,
    row => row.capacity.reviewRunMs,
    row => row.assignmentWaitMs - row.capacity.assignmentBusyMs,
    row => row.capacity.reviewIdleMs + row.capacity.reviewRunMs,
  ];
  for (const measure of nonContentionTimes) {
    const durations = (period: typeof baseline) => period.assignments.map(measure).sort((a, b) => a - b);
    const prior = durations(baseline);
    if (prior[0] < 0 || recent.some(period => durations(period).some((ms, i) => ms < 0 || ms > prior[i]))) {
      return insufficient("Dispatch gaps or slower execution could explain the change.");
    }
  }
  const contention = (period: typeof baseline, metric: "assignmentBusyMs" | "reviewBusyMs") =>
    median(period.assignments.map(row => row.capacity[metric]));
  const declines = (["assignmentWaitMs", "reviewWaitMs", "corrections", "missedDeadlines"] as const)
    .filter(metric => recent.every(period => {
      const value = period[metric];
      const prior = baseline[metric];
      if (value === null || prior === null || value <= prior) return false;
      if (metric === "corrections") return value > 1;
      if (metric === "missedDeadlines" && value < 2) return false;
      const busy = metric === "assignmentWaitMs" ? "assignmentBusyMs" : "reviewBusyMs";
      const before = contention(baseline, busy);
      const after = contention(period, busy);
      return before !== null && after !== null && after > before;
    }));
  const pressure = declines.length > 0 && recent.every(period => period.reports > baseline.reports);
  return { kind: pressure ? "management-pressure" : "no-persistent-pressure", periods, declines } as const;
}
