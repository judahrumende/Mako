import type Database from "better-sqlite3";
import { chiefChatJobPrefix, workerChatJobPrefix, jobEvidenceFields, type JobState } from "../state/jobs.js";
import type { ExecutionJob } from "../jobs/job-execution-evidence.js";
import type { Message } from "./conversation-records.js";
import { supervisedMessages } from "../team-ownership.js";

type TurnJob = ExecutionJob & { dueAt: number };
type TurnMessage = Pick<Message, "id" | "dispatchError">;
export type ConversationTurn<M extends TurnMessage = Message> =
  | { kind: "linked"; message: M; job: TurnJob }
  | { kind: "undispatched"; message: M }
  | { kind: "blocked"; message: M; error: string };

type JobRecord = Omit<TurnJob, "id" | "state" | "error" | "output"> & {
  jobId: string;
  jobState: JobState;
  jobError: string | null;
  jobOutput: string | null;
};
type UnlinkedRecord = { [K in keyof JobRecord]: null };
export type TurnRow<M extends TurnMessage = Message> = M & (JobRecord | UnlinkedRecord) & {
  messageRow: number;
};

export function conversationTurnRelation(db: Database.Database, prefix: string, supervision?: { managerId: string; workerId: string }) {
  if (prefix !== chiefChatJobPrefix && prefix !== workerChatJobPrefix) throw new Error("Invalid conversation job prefix.");
  const columns = new Set(db.prepare<[], { name: string }>("PRAGMA table_info(chief_messages)").all().map(row => row.name));
  const visible = supervision && supervisedMessages(supervision.managerId, supervision.workerId);
  if (visible) db.function("visible_team_turn", visible);
  const optional = ["modelSelection", "requestRouting", "delegationId", "parentDelegationId", "sender", "originConversationId", "originJobId", "managerId"]
    .map(column => columns.has(column) ? `m.${column}` : `NULL AS ${column}`).join(",");
  return `(SELECT m.id,m.conversationId,m.text,m.prompt,m.createdAt,m.dispatchError,${optional},
    m.rowid AS messageRow,'${prefix}'||m.id AS expectedJobId,j.id AS jobId,j.state AS jobState,
    j.error AS jobError,j.output AS jobOutput,j.dueAt,j.leaseUntil,j.startedAt,j.finishedAt,j.lastEventAt,j.lastObservedAt,j.attempts,
    j.resolution,j.failureKind
    FROM chief_messages m LEFT JOIN
      (SELECT id,state,error,output,attempts,due_at AS dueAt,lease_until AS leaseUntil,${jobEvidenceFields(db)} FROM agent_jobs) j
      ON j.id='${prefix}'||m.id
    ${visible ? "WHERE visible_team_turn(m.teamRevision,m.id,m.delegationId)" : ""})`;
}

export function projectTurn<M extends TurnMessage>(row: TurnRow<M>): ConversationTurn<M> {
  if (row.jobId !== null) {
    return { kind: "linked", message: row, job: {
      id: row.jobId, state: row.jobState, error: row.jobError, output: row.jobOutput, dueAt: row.dueAt,
      leaseUntil: row.leaseUntil, startedAt: row.startedAt, finishedAt: row.finishedAt,
      lastEventAt: row.lastEventAt, lastObservedAt: row.lastObservedAt, attempts: row.attempts,
      resolution: row.resolution, failureKind: row.failureKind,
    } };
  }
  return row.dispatchError !== null ? { kind: "blocked", message: row, error: row.dispatchError }
    : { kind: "undispatched", message: row };
}

// Deliberately different policies: a job awaiting review holds a Work session open but consumes no queue slot.
export const undispatchedTurn = "jobId IS NULL AND dispatchError IS NULL";
export const outstandingTurn = `(dispatchError IS NULL AND (jobId IS NULL OR jobState IN ('queued','running')))`;
export const activeSessionTurn = `(jobState IN ('queued','running','needs_review') OR (${undispatchedTurn}))`;
export const dispatchableTurn = `(dispatchError IS NULL AND (jobId IS NULL OR jobState='running' OR (jobState='queued' AND dueAt<=?)))`;

export function unlinkedTurnEvidence(message: Pick<Message, "createdAt">, checkedAt: number) {
  return {
    checkedAt, startedAt: null, finishedAt: null, lastEventAt: message.createdAt, lastObservedAt: null,
    fresh: false, execution: "inactive" as const, activity: undefined, ownerResolved: false, hasCommittedOutput: false,
    evidenceAvailability: { activity: "not-applicable" as const, transitions: "not-applicable" as const, attempts: "not-applicable" as const,
      files: "not-applicable" as const, partialOutput: "not-applicable" as const }, partialEvidence: [],
  };
}
