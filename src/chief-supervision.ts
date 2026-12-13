import { conversationJobId } from "./conversations/conversation-records.js";
import { readDelegationAgent, type Delegation } from "./conversations/delegation-records.js";
import { conversationJobPrefix, jobResolvedByOwner, JobStore, type Job } from "./state/jobs.js";
import { isChief, teamRevision, workerResponsibility } from "./team-ownership.js";

const resources = ["funding", "provider", "network", "hardware"] as const;
export interface ReviewEvidence {
  source: string;
  role: string;
  workload: string;
  reviewDeadline: number | null;
  quality: "accepted" | "correction" | null;
  resources: Record<typeof resources[number], "clear" | "constrained" | "unknown">;
}

interface Comparison {
  managerId: string;
  periodMs: number;
  evidence: ReadonlyMap<string, ReviewEvidence>;
}

type Assignment = Pick<Delegation, "id" | "workerId" | "createdAt" | "resultMessageId" | "originJobId" | "state" | "resolution"> & {
  requestedAt: number | null;
  readyAt: number | null;
  revision: number | null;
};

function completed(job: Job | undefined) {
  return job && job.attempts === 1 && job.state === "succeeded" && !jobResolvedByOwner(job);
}

function observations({ managerId, evidence }: Comparison, start: number, end: number) {
  return readDelegationAgent(managerId, db => db.transaction(() => {
    const jobs = new JobStore(db, false);
    const prefix = conversationJobPrefix(managerId);
    const assignments = db.prepare<[number, string, number, number], Assignment>(`
      SELECT d.id,d.workerId,d.createdAt,d.resultMessageId,d.originJobId,d.state,d.resolution,
        origin.createdAt AS requestedAt,origin.teamRevision AS revision,result.createdAt AS readyAt
      FROM chief_delegations d
      LEFT JOIN chief_messages origin ON origin.id=substr(d.originJobId,?)
        AND ? || origin.id=d.originJobId AND origin.conversationId=d.originConversationId
      LEFT JOIN chief_messages result ON result.id=d.resultMessageId AND result.delegationId=d.id
        AND result.conversationId=d.originConversationId
      WHERE d.parentId IS NULL AND d.requestedBy='chief' AND d.createdAt>=? AND d.createdAt<?
      ORDER BY d.createdAt,d.id`).all(prefix.length + 1, prefix, start, end);
    const scoped = assignments.filter(row => {
      const current = workerResponsibility(row.workerId);
      if (row.revision === null) throw new Error("Unknown assignment lineage.");
      return current.managerId === managerId && row.revision >= current.revision;
    });
    const constraints = scoped.flatMap(({ id: delegationId }) => {
      const observation = evidence.get(delegationId);
      if (!observation?.source.trim()) return [];
      return resources.filter(resource => observation.resources[resource] === "constrained")
        .map(resource => ({ resource, delegationId, source: observation.source }));
    });
    if (constraints.length) return { kind: "resource-constrained", constraints } as const;
    const records = scoped.map(row => {
      const observation = evidence.get(row.id);
      const origin = jobs.get(row.originJobId);
      const review = jobs.get(conversationJobId(managerId, row.resultMessageId));
      if (!completed(origin) || !review || !completed(review) || row.state !== "succeeded" || row.resolution ||
          row.readyAt === null || row.requestedAt === null || review.startedAt === null || review.finishedAt === null) {
        throw new Error("Incomplete supervision history.");
      }
      if (row.requestedAt > row.createdAt || row.createdAt > row.readyAt || row.readyAt > review.startedAt ||
          review.startedAt > review.finishedAt || review.finishedAt > end) throw new Error("Invalid review chronology.");
      if (!observation?.source.trim() || observation.reviewDeadline === null ||
          !Number.isSafeInteger(observation.reviewDeadline) || observation.reviewDeadline < row.readyAt ||
          (observation.quality !== "accepted" && observation.quality !== "correction")) {
        throw new Error("Missing independent review evidence.");
      }
      return {
        source: observation.source, role: observation.role, workload: observation.workload,
        quality: observation.quality, reviewDeadline: observation.reviewDeadline,
        resources: { ...observation.resources }, delegationId: row.id,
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
    corrections: assignments.filter(row => row.quality === "correction").length,
    missedDeadlines: assignments.filter(row => row.reviewedAt > row.reviewDeadline).length,
  };
}

/** Diagnostic only. Quality, review deadlines and resource conditions require separate evidence keyed by Delegation. */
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
  if (records.some(row => resources.some(resource => row.resources[resource] !== "clear"))) {
    return insufficient("Resource conditions are unknown.");
  }
  const first = records[0];
  if (!first?.role.trim() || !first.workload.trim() ||
      records.some(row => row.role !== first.role || row.workload !== first.workload)) {
    return insufficient("Compare the same role and workload.");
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
