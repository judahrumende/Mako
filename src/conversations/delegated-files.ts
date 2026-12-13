import path from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { manages } from "../team-ownership.js";
import { agentDirectory, loadAgent, stateFile } from "../local-config.js";
import { openWorkspace, WorkspaceReadError } from "../agent/workspace.js";
import { currentFileWrite, fileWorkEvidence, fileWorkScope, type FileWorkScope } from "../state/conversation-files.js";
import { delegatedFileReadReferences } from "../state/delegated-file-reads.js";
import { findDelegation, hasDelegations, hasLinkedWorkerMessage, type Delegation } from "./delegation-records.js";

type Assignment = Pick<Delegation, "id" | "originConversationId" | "originJobId" | "resultMessageId" |
  "workerId" | "workerName" | "workerJobId" | "workerMessageId" | "workerConversationId">;
type FileEvidence = ReturnType<typeof fileWorkEvidence>[number];
type OutputFile = FileEvidence & { operation: "write_file" };

type OutputAssociation = Omit<Assignment, "id" | "workerMessageId" | "resultMessageId"> & { delegationId: string };
export type DelegatedOutputs = OutputAssociation & {
  status: "recorded" | "not-recorded" | "unavailable" | "restricted";
  files: OutputFile[];
  retentionPaths?: string[];
};

export function delegatedOutputs(row: Assignment): DelegatedOutputs {
  const association = {
    delegationId: row.id, originConversationId: row.originConversationId, originJobId: row.originJobId,
    workerId: row.workerId, workerName: row.workerName, workerJobId: row.workerJobId,
    workerConversationId: row.workerConversationId,
  };
  const absent = (status: Exclude<DelegatedOutputs["status"], "recorded">): DelegatedOutputs => ({ ...association, status, files: [] });
  if (!row.workerConversationId) return absent("not-recorded");
  if (row.workerJobId !== `worker-chat-${row.workerMessageId}`) return absent("restricted");
  try {
    const directory = agentDirectory(row.workerId);
    loadAgent(directory);
    const db = new Database(stateFile(directory), { readonly: true, fileMustExist: true, timeout: 100 });
    try {
      const scope = fileWorkScope(db, row.workerJobId);
      if (scope?.agentId !== row.workerId || scope.conversationId !== row.workerConversationId ||
          !hasLinkedWorkerMessage(db, row)) return absent("restricted");
      const files = fileWorkEvidence(db, row.workerId, [row.workerJobId])
        .filter((file): file is OutputFile => file.operation === "write_file" && file.conversationId === row.workerConversationId);
      return { ...association, status: files.length ? "recorded" : "not-recorded", files };
    } finally {
      db.close();
    }
  } catch {
    return absent("unavailable");
  }
}

export function delegatedOutputsForJobs(db: Database.Database, jobIds?: readonly string[]) {
  if (!hasDelegations(db)) return [];
  const inspected = jobIds ? delegatedFileReadReferences(db, jobIds) : [];
  return db.prepare<{ jobs: string | null; inspected: string }, Assignment>(`
    SELECT * FROM chief_delegations WHERE @jobs IS NULL
      OR originJobId IN (SELECT value FROM json_each(@jobs))
      OR 'chief-chat-'||resultMessageId IN (SELECT value FROM json_each(@jobs))
      OR id IN (SELECT value FROM json_each(@inspected))
    ORDER BY createdAt DESC,rowid DESC`).all({
      jobs: jobIds === undefined ? null : JSON.stringify(jobIds),
      inspected: JSON.stringify(inspected.map(reference => reference.delegationId)),
    }).map(row => {
      const output = delegatedOutputs(row);
      if (!jobIds || jobIds.includes(row.originJobId) || jobIds.includes(`chief-chat-${row.resultMessageId}`)) return output;
      const paths = inspected.filter(reference => reference.delegationId === row.id &&
        reference.workerId === row.workerId && reference.workerJobId === row.workerJobId).map(reference => reference.path);
      if (output.status === "unavailable") return { ...output, retentionPaths: paths };
      const files = output.files.filter(file => paths.includes(file.path));
      return { ...output, files, status: files.length ? output.status : output.status === "restricted" ? "restricted" as const : "not-recorded" as const };
    });
}

export function delegatedOutputPage(db: Database.Database, conversationId: string, delegationId: string | null, offset: number, managerId: string) {
  if (!hasDelegations(db)) return { outputs: [], next: null };
  const rows = db.prepare<{ conversation: string; delegation: string | null }, Assignment>(`
    SELECT * FROM chief_delegations WHERE @delegation IS NULL OR id=@delegation
    ORDER BY (originConversationId=@conversation) DESC,createdAt DESC,rowid DESC`)
    .all({ conversation: conversationId, delegation: delegationId });
  const references: (Omit<DelegatedOutputs, "files"> & { file: OutputFile | null })[] = [];
  for (const row of rows) {
    if (!manages(managerId, row.workerId)) continue;
    const { files, ...association } = delegatedOutputs(row);
    references.push(...(files.length ? files.map(file => ({ ...association, file })) : [{ ...association, file: null }]));
    if (references.length > offset + 5) break;
  }
  const outputs = references.slice(offset, offset + 5);
  return { outputs, next: offset + outputs.length < references.length ? offset + outputs.length : null };
}

export function inspectDelegatedFile(db: Database.Database, delegationId: string, filename: string, managerId = "chief-of-staff") {
  const row = hasDelegations(db) ? findDelegation(db, delegationId) : undefined;
  if (!row || !manages(managerId, row.workerId)) return { status: "restricted" as const, reference: null };
  const { files, ...association } = delegatedOutputs(row);
  if (association.status === "unavailable") return { status: "unavailable" as const, reference: null };
  const file = files.find(file => file.path === filename);
  if (!file) return { status: "restricted" as const, reference: null };
  const reference = { ...association, file };
  const result = readCurrentWorkOutput(file);
  return result.status === "read" ? { reference, status: result.status, text: result.bytes.toString("utf8") }
    : { reference, status: result.status };
}

export function readCurrentWorkOutput(file: Pick<FileWorkScope, "agentId" | "jobId"> & { path: string; conversationId?: string }) {
  try {
    const directory = agentDirectory(file.agentId);
    loadAgent(directory);
    const db = new Database(stateFile(directory), { readonly: true, fileMustExist: true, timeout: 100 });
    try {
      const scope = fileWorkScope(db, file.jobId);
      if (!scope || scope.agentId !== file.agentId || (file.conversationId !== undefined && scope.conversationId !== file.conversationId)) {
        return { status: "restricted" as const };
      }
      const workspace = openWorkspace(path.join(directory, "workspace"));
      const bytes = workspace.readBytes(file.path);
      const evidence = currentFileWrite(db, { ...scope, path: file.path });
      if (evidence.status !== "recorded") return { status: evidence.status };
      if (createHash("sha256").update(bytes).digest("hex") !== evidence.digest) return { status: "restricted" as const };
      return { status: "read" as const, bytes };
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof WorkspaceReadError) return { status: error.reason };
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    return { status: code === "ENOENT" ? "missing" as const :
      ["EACCES", "EPERM", "ENOTDIR", "ELOOP"].some(value => value === code) ? "restricted" as const : "unavailable" as const };
  }
}
