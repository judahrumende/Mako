import type Database from "better-sqlite3";
import { agentConversations, agentConversation } from "../conversations/history.js";
import { delegateWork, reviseDelegatedWork } from "../conversations/delegation-service.js";
import { delegationContext } from "../conversations/delegation-records.js";
import { agentIds } from "../fleet-paths.js";
import type { FileWorkScope } from "../state/conversation-files.js";
import type { InferenceToolDefinition } from "../types.js";

type DelegationTool = {
  definition: InferenceToolDefinition;
  advertised: boolean;
  run: (raw: string) => string;
};

const worker = { type: "string", description: "Existing Worker agent ID." };
const conversation = { type: "string", description: "Exact conversation ID from the Worker list." };
const cursor = { type: "string", description: "Earlier page cursor returned by the tool." };

function definition(name: string, description: string, required: string[], properties: Record<string, object>): InferenceToolDefinition {
  return { type: "function", function: { name, description,
    parameters: { type: "object", additionalProperties: false, required, properties } } };
}

function argumentsFor(raw: string) {
  if (raw.length > 20_000) throw new Error("Tool arguments exceed the limit.");
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || !("workerId" in value) || typeof value.workerId !== "string" ||
      value.workerId === "chief-of-staff" || !/^[a-z][a-z0-9-]{0,31}$/.test(value.workerId)) throw new Error("Choose an existing Worker ID.");
  return { ...value, workerId: value.workerId };
}

export function delegationTools(db: Database.Database, scope: FileWorkScope, beforeEffect: () => void): Map<string, DelegationTool> {
  const entries = new Map<string, DelegationTool>();
  function register(toolDefinition: InferenceToolDefinition, run: (raw: string) => string) {
    entries.set(toolDefinition.function.name, { definition: toolDefinition, advertised: true, run: raw => {
      try { return run(raw); }
      catch (error) { return JSON.stringify({ error: error instanceof Error ? error.message : "Worker operation could not be confirmed." }); }
    } });
  }
  const context = delegationContext(db, scope);
  if (context.kind === "review") {
    const review = context.outcome;
    register(definition("revise_delegated_work",
      "Request one bounded improvement to this actual recorded Worker outcome, in the same Work and Business. " +
      "Only use it if necessary within the original owner authority. Never use for report orders, outreach, purchases, external effects or to bypass owner review. " +
      "Finish your review without waiting. If blocked, report the actual reason and ask for the applicable owner decision.",
      ["delegationId", "task"], { delegationId: { type: "string", enum: [review.id] }, task: { type: "string", description: "Exact improvement instructions up to 4000 characters." } }), raw => {
      if (raw.length > 20_000) throw new Error("Tool arguments exceed the limit.");
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== "object" || !("delegationId" in value) || value.delegationId !== review.id ||
          !("task" in value) || typeof value.task !== "string" || !value.task.trim() || value.task.length > 4000) {
        throw new Error("Provide the reviewed delegation ID and exact improvement instructions up to 4000 characters.");
      }
      const row = reviseDelegatedWork(db, scope, review.id, value.task, beforeEffect);
      return JSON.stringify({ id: row.id, parentId: row.parentId, workerId: row.workerId, state: row.state,
        workerConversationId: row.workerConversationId, error: row.error });
    });
    return entries;
  }
  if (context.kind !== "assignment") return entries;
  register(definition("delegate_work",
    "Assign an exact, ordinary local Business task to an existing authorized Worker. This queues real bounded work; results arrive asynchronously in this Chief conversation. " +
    "Never use it for commercial report orders, sales outreach, purchases, external effects other than explicitly owner-authorized ordinary Gmail sends, or to bypass an owner decision. " +
    "Give only the selected Worker's own Business context and the owner's relevant instructions; never disclose peer Worker data. Do not claim work started or completed from a queue acknowledgement.",
    ["workerId", "task"], { workerId: worker, task: { type: "string", description: "Exact routine local task, up to 4000 characters." } }), raw => {
    const value = argumentsFor(raw);
    if (!("task" in value) || typeof value.task !== "string" || !value.task.trim() || value.task.length > 4000) {
      throw new Error("Provide exact task instructions up to 4000 characters.");
    }
    const row = delegateWork(db, scope, value.workerId, value.task, beforeEffect);
    return JSON.stringify({ id: row.id, workerId: row.workerId, state: row.state,
      workerConversationId: row.workerConversationId, error: row.error });
  });
  register(definition("list_worker_conversations", "List conversations for one Worker, including archived work. Use the returned page cursor to inspect earlier records.",
    ["workerId"], { workerId: worker, archive: { type: "boolean" }, before: cursor }), raw => {
    const value = argumentsFor(raw);
    if (!agentIds().includes(value.workerId)) throw new Error("Selected Worker is unavailable.");
    const archive = "archive" in value && value.archive === true;
    const before = "before" in value && typeof value.before === "string" ? value.before : undefined;
    const page = agentConversations(value.workerId, archive ? undefined : before, archive ? before : undefined);
    const source = archive ? page.archivedConversations : page.conversations;
    const rows = source.slice(0, 10).map(({ id, updatedAt }) => ({ id, updatedAt }));
    const last = rows.at(-1);
    return JSON.stringify({ conversations: rows, next: source.length > rows.length && last
      ? `${last.updatedAt}:${last.id}` : archive ? page.archivedConversationsNext : page.conversationsNext });
  });
  register(definition("read_worker_conversation", "Inspect execution status in one Worker conversation. Only status metadata is available. Owner resolution is not a committed result. Use the earlier cursor to continue.",
    ["workerId", "conversationId"], { workerId: worker, conversationId: conversation, before: cursor }), raw => {
    const value = argumentsFor(raw);
    if (!agentIds().includes(value.workerId)) throw new Error("Selected Worker is unavailable.");
    if (!("conversationId" in value) || typeof value.conversationId !== "string") throw new Error("Choose an exact Worker conversation.");
    const page = agentConversation(value.workerId, value.conversationId, "before" in value && typeof value.before === "string" ? value.before : undefined, 3);
    const rows = page.messages.map(message => ({
      jobId: message.jobId, jobExists: message.jobExists, state: message.state,
      ownerResolved: message.ownerResolved, hasCommittedOutput: message.hasCommittedOutput,
      execution: message.execution, startedAt: message.startedAt, finishedAt: message.finishedAt,
      attempts: message.attempts.slice(-3).map(({ provider, status }) => ({ provider, status })),
    }));
    return JSON.stringify({ workerId: value.workerId, conversationId: page.id, messages: rows, next: page.next });
  });
  return entries;
}
