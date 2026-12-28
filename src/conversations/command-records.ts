import type { AllocationContext } from "./command-approval.js";
import { normal, position } from "./command-routing.js";
import { referenceCommand } from "./command-references.js";
import { compoundCommand, compoundsEnabled, projectChildren, recordChildren, requireChildAccess, type ChildAccess, type Child } from "./command-compound.js";
import { answerSelectedRecord, parseCommandScope, verifyCommandScope } from "./command-scope.js";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { parseChiefModelSelection, type ChiefModelSelection } from "../inference/chief-models.js";
import { chiefChatJobPrefix } from "../state/jobs.js";
import { conversationIdentifier, ConversationRejected, getConversation, readConversationAgent, withConversationAgent } from "./conversation-records.js";
import { conversationTitle, createWorkSession, decideWorkSession, type SessionRoute } from "./work-sessions.js";
import { reviewActivity, reviewCommand, type ReviewContext } from "./command-execution.js";
import { visibleCommand, type CommandAccess } from "./command-visibility.js";
import { answerChiefCommand } from "./command-reads.js";
import { compareOperatingFunds } from "./command-comparison.js";

const chief = "chief-of-staff";
export const localCommandsEnabled = () => process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL === "1";
export type CommandRequest = ReturnType<typeof parseCommandScope> & {
  requestId: string; referenceId?: string; route: SessionRoute; text: string;
  modelSelection: ChiefModelSelection | null; workMode: "text";
};
export type CommandAnswer = {
  scopeLabel?: string; children?: Child[];
  version: 1; kind: string; operationType: string; state: "completed" | "needs_approval"; observedAt: number;
  proposalId?: string; ownerRef?: string; amountCents?: number; revision?: number;
  currency: string; output: string; rows: Record<string, unknown>[];
  sources: { id: string; kind: string; observedAt: number | null; revision: string | null; availability: string }[];
  coverage: { assessed: number; missing: number; total: number }; next: string[]; jobId: null; approvalId: null;
};
export type LocalCommandHandler = (request: CommandRequest, observedAt: number) => CommandAnswer | undefined;

export type CommandRow = {
  id: string; conversationId: string; request: string; answer: string; createdAt: number; operationId: string;
};
export type CommandReadAccess = CommandAccess & ChildAccess;
export const commandRows = `(SELECT t.*, t.rowid AS messageRow, o.id AS operationId
  FROM cc_turns t JOIN cc_operations o ON o.turnId=t.id AND o.ordinal=0)`;

export function acceptedCommand(row: CommandRow, db: Database.Database, access?: CommandReadAccess) {
  if (!visibleCommand(db, row.id, access)) throw new CommandRejection(403, "access_denied", "Command unavailable.");
  const request: CommandRequest = JSON.parse(row.request);
  const saved = JSON.parse(row.answer) as CommandAnswer | NonNullable<ReturnType<typeof reviewCommand>>["answer"];
  requireChildAccess(db, row.conversationId, request.scope, saved as CommandAnswer, access);
  const answer = "children" in saved && saved.children ? projectChildren(db, saved, saved.children, access) :
    saved.operationType === "business_review" ? { ...saved, ...reviewActivity(db, row.operationId, access) } : saved;
  return { ...answer, ...request, status: "accepted" as const, id: row.id, conversationId: row.conversationId,
    operationId: row.operationId, createdAt: row.createdAt };
}

export class CommandRejection extends ConversationRejected {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

function conflict(): never {
  throw new CommandRejection(409, "identity_conflict", "This message ID belongs to another request.");
}

function findCommand(db: Database.Database, id: string) {
  return db.prepare<[string], CommandRow>(`SELECT * FROM ${commandRows} WHERE id=?`).get(id);
}

export function chiefCommandReceipt(id: string, access?: CommandReadAccess) {
  conversationIdentifier(id);
  return readConversationAgent(chief, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cc_turns'").get()) return { status: "absent" };
    const row = findCommand(db, id);
    return row && visibleCommand(db, row.id, access) ? acceptedCommand(row, db, access) : { status: "absent" };
  });
}

function parseRequest(input: unknown): CommandRequest {
  if (!input || typeof input !== "object") throw new ConversationRejected("Enter valid command details.");
  const data = input as Record<string, unknown>;
  const requestId = conversationIdentifier(data.requestId);
  const keys = ["requestId", "referenceId", "conversationId", "contextConversationId", "scope", "contextRevision", "contextAgent", "text", "workMode", "modelSelection"];
  if (Object.keys(data).some(key => !keys.includes(key)) || data.workMode !== undefined && data.workMode !== "text" ||
      data.conversationId !== null && data.contextConversationId != null ||
      data.modelSelection != null && Object.keys(data.modelSelection).some(key => !["provider", "model"].includes(key))) {
    throw new ConversationRejected("Unsupported command details.");
  }
  if (typeof data.text !== "string" || !data.text.trim() || data.text.length > 4000) throw new ConversationRejected("Enter a question up to 4000 characters.");
  const selectionScope = parseCommandScope(data);
  const route: SessionRoute = data.conversationId === null
    ? { kind: "automatic", contextConversationId: data.contextConversationId == null ? null : conversationIdentifier(data.contextConversationId) }
    : { kind: "selected", conversationId: conversationIdentifier(data.conversationId) };
  let selection;
  try { selection = parseChiefModelSelection(data.modelSelection); }
  catch { throw new ConversationRejected("Choose a valid model."); }
  const reference = data.referenceId === undefined ? {} : { referenceId: conversationIdentifier(data.referenceId) };
  if (data.referenceId !== undefined && selectionScope.scope.kind !== "portfolio" &&
      !(compoundsEnabled() && position.test(normal(data.text)))) throw new ConversationRejected("Choose the original scope to use this reference.");
  return { requestId, ...reference, route, ...selectionScope, text: data.text, workMode: "text", modelSelection: selection ?? null };
}

export function submitChiefCommand(input: unknown, handle: LocalCommandHandler = answerChiefCommand,
  access?: CommandAccess, allocationContext?: AllocationContext) {
  const requestId = conversationIdentifier(input && typeof input === "object" && "requestId" in input ? input.requestId : null);
  return withConversationAgent(chief, db => db.transaction(() => {
    const prior = findCommand(db, requestId);
    if (prior && !visibleCommand(db, requestId, access)) throw new CommandRejection(403, "access_denied", "Command unavailable.");
    if (db.prepare("SELECT 1 FROM chief_messages WHERE id=?").get(requestId) ||
        db.prepare("SELECT 1 FROM agent_jobs WHERE id=?").get(chiefChatJobPrefix + requestId)) conflict();
    let request: CommandRequest;
    try { request = parseRequest(input); }
    catch (error) { if (prior) conflict(); throw error; }
    if (prior) {
      if (prior.request !== JSON.stringify(request)) conflict();
      const reviewContext: ReviewContext | undefined = access && { request: access.request, authority: access.reviewAuthority };
      return acceptedCommand(prior, db, access && { ...access, reviews: reviewContext, allocations: allocationContext });
    }
    if (!localCommandsEnabled()) throw new CommandRejection(403, "disabled", "Local answers are disabled.");
    const { route, text } = request;
    const contextId = route.kind === "selected" ? route.conversationId : route.contextConversationId;
    if (contextId && getConversation(db, contextId).archived) {
      throw new ConversationRejected("Open a current conversation to continue.");
    }
    const now = Date.now();
    const context = verifyCommandScope(request, access);
    const reviewContext: ReviewContext | undefined = access && { request: access.request, authority: access.reviewAuthority };
    // A local follow-up can change subject in the same active conversation.
    const decision = decideWorkSession(db, chiefChatJobPrefix, route, text, now, { continueContext: true });
    const conversationId = decision.kind === "continue" ? decision.conversationId : randomUUID();
    if (decision.kind === "start") {
      db.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,?,?)").run(conversationId, conversationTitle(text), now);
      createWorkSession(db, conversationId, decision.grouping, decision.workIdentity, decision.relatedSessionId);
    }
    const conversation = getConversation(db, conversationId);
    if (conversation.archived) throw new ConversationRejected("Open a new chat to send a message.");
    const operationId = randomUUID();
    const compound = compoundCommand(db, request, now, conversationId, reviewContext, allocationContext);
    const reference = compoundsEnabled() ? referenceCommand(db, request, now, conversationId, reviewContext, allocationContext, access) : undefined;
    const review = request.referenceId || compound || reference ? undefined : reviewCommand(db, request, reviewContext, operationId, now);
    const answer = compound?.answer ?? reference ?? review?.answer ?? (request.referenceId ? undefined :
      context ? answerSelectedRecord(request, context, now) : handle(request, now)) ??
      (context ? undefined : compareOperatingFunds(request, now, db, conversationId));
    if (answer && "clarification" in answer) throw new CommandRejection(422, "clarify", answer.clarification);
    if (context && !answer) throw new CommandRejection(422, "unsupported_scope", "I can’t answer that for this record. Try “What is the status?” or change the scope.");

    if (!answer) throw new CommandRejection(422, "unsupported", "I couldn’t answer this locally. Edit your question and try again.");
    const { ownerRef, ...visible } = answer as Omit<CommandAnswer, "state" | "jobId"> & { state: string; jobId: string | null };
    const args = ownerRef ? { ownerRef, amountCents: visible.amountCents } : {};
    const row = { id: requestId, conversationId, request: JSON.stringify(request), answer: JSON.stringify(context ? { ...visible, scopeLabel: context.label } : visible),
      createdAt: now, operationId: compound?.entries[0].child.operationId ?? operationId };
    db.prepare("INSERT INTO cc_turns(id,conversationId,request,kind,createdAt,answer) VALUES (?,?,?,?,?,?)")
      .run(requestId, conversationId, row.request, answer.kind, now, row.answer);
    if (compound) recordChildren(db, requestId, compound.entries, now);
    else {
      db.prepare(`INSERT INTO cc_operations(id,turnId,ordinal,type,canonicalArgs,state,revision,createdAt,updatedAt,jobId,proposalId)
        VALUES (?,?,0,?,?,?,1,?,?,?,?)`).run(row.operationId, requestId, answer.operationType, review?.canonicalArgs ?? JSON.stringify(args),
          answer.state, now, now, answer.jobId, visible.proposalId ?? null);
      db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload)
        VALUES (?,?,1,?,?,?,1,'{}')`).run(randomUUID(), row.operationId, answer.state, ownerRef ?? chief, now);
    }
    db.prepare("UPDATE chief_conversations SET title=?, updatedAt=? WHERE id=?")
      .run(conversation.title === "New chat" ? conversationTitle(text) : conversation.title, now, conversationId);
    return acceptedCommand(row, db, access && { ...access, reviews: reviewContext, allocations: allocationContext });
  }).immediate());
}
