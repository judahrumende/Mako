import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { agentDirectory, loadAgent } from "../local-config.js";
import { parseChiefModelSelection, requireChiefModel } from "../inference/chief-models.js";
import { fileWorkScope, registerFileWork } from "../state/conversation-files.js";
import { JobStore, conversationJobPrefix } from "../state/jobs.js";
import { conversationTitle, createWorkSession, decideWorkSession, type SessionRoute } from "./work-sessions.js";
import { ConversationRejected, conversationIdentifier, conversationJobId, getConversation, withConversationAgent, type Conversation, type Message } from "./conversation-records.js";
import { InferenceStop } from "../inference/openrouter.js";
import { conversationPrompt } from "./conversation-prompt.js";
import { ownerInterventionLink, type Delegation } from "./delegation-records.js";

const chief = "chief-of-staff";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new ConversationRejected("Enter valid conversation details.");
  return value;
}

export function updateAgentConversation(agentId: string, input: unknown) {
  const data = record(input);
  const id = conversationIdentifier(data.id);
  const requestedTitle = data.title;
  if (requestedTitle !== undefined && (typeof requestedTitle !== "string" || requestedTitle.length > 120 || !requestedTitle.trim())) {
    throw new ConversationRejected("Enter a conversation title up to 120 characters.");
  }
  const title = requestedTitle === undefined ? undefined : conversationTitle(requestedTitle.trim(), 120);
  if (data.archive !== undefined && typeof data.archive !== "boolean") throw new ConversationRejected("Invalid archive state.");
  return withConversationAgent(agentId, db => db.transaction(() => {
    const existing = db.prepare<[string], Conversation>("SELECT * FROM chief_conversations WHERE id=?").get(id);
    if (!existing) {
      db.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,?,?)").run(id, title ?? "New chat", Date.now());
      createWorkSession(db, id, "owner-selected");
    } else {
      db.prepare("UPDATE chief_conversations SET title=?, archived=?, updatedAt=? WHERE id=?")
        .run(title ?? existing.title, data.archive === undefined ? existing.archived : Number(data.archive), Date.now(), id);
    }
    return { id };
  }).immediate());
}

export function submitAgentMessage(agentId: string, conversationId: string, input: unknown) {
  return admitMessage(agentId, { kind: "selected", conversationId: conversationIdentifier(conversationId) }, input);
}

export function submitAutomaticAgentMessage(agentId: string, input: unknown) {
  const data = record(input);
  const contextConversationId = data.contextConversationId == null ? null : conversationIdentifier(data.contextConversationId);
  return admitMessage(agentId, { kind: "automatic", contextConversationId }, data);
}

type DelegatedRequest = Pick<Delegation, "id" | "parentId" | "originConversationId" | "originJobId" |
  "workerId" | "workerMessageId" | "task" | "workIdentity">;

type DelegationAdmission = {
  row: DelegatedRequest;
  block: (db: Database.Database) => string | undefined;
};

export function enqueueDelegatedMessage(delegation: DelegatedRequest, block: DelegationAdmission["block"]) {
  return admitMessage(delegation.workerId, {
    kind: "automatic", contextConversationId: null, workIdentity: delegation.workIdentity,
  }, { id: delegation.workerMessageId, text: delegation.task, workMode: "files" }, { row: delegation, block });
}

function admitMessage(agentId: string, route: SessionRoute, input: unknown, assignment?: DelegationAdmission) {
  const data = record(input);
  const id = conversationIdentifier(data.id);
  const message = data.text;
  if (typeof message !== "string" || message.length > 4000 || !message.trim()) throw new ConversationRejected("Enter a message up to 4000 characters.");
  const workMode = data.workMode === undefined ? "text" : data.workMode;
  if (workMode !== "text" && workMode !== "files") throw new ConversationRejected("Choose a valid conversation work mode.");
  let selection: ReturnType<typeof parseChiefModelSelection>;
  try { selection = parseChiefModelSelection(data.modelSelection); }
  catch { throw new ConversationRejected("Choose a valid model."); }
  if (selection && agentId !== chief) throw new ConversationRejected("Choose the Worker's configured model.");
  const savedSelection = selection ? JSON.stringify(selection) : null;
  const requestRouting = JSON.stringify(route);
  const prefix = conversationJobPrefix(agentId);
  const jobId = conversationJobId(agentId, id);
  const delegation = assignment?.row;
  return withConversationAgent(agentId, db => db.transaction(() => {
    const prior = db.prepare<[string], Message>("SELECT * FROM chief_messages WHERE id=?").get(id);
    if (prior) {
      const sameRoute = prior.requestRouting === requestRouting || (prior.requestRouting === null &&
        route.kind === "selected" && prior.conversationId === route.conversationId);
      if (!sameRoute || prior.text !== message || prior.modelSelection !== savedSelection ||
          (delegation ? prior.delegationId !== delegation.id : prior.sender !== null) ||
          (!(delegation && prior.dispatchError) && Boolean(fileWorkScope(db, jobId)) !== (workMode === "files"))) {
        throw new ConversationRejected("This message ID belongs to another request.");
      }
      return { id, conversationId: prior.conversationId };
    }
    if (selection) {
      if (workMode === "files" && selection.provider === "chatgpt") throw new ConversationRejected("Authorized work requires a provider with an approved monetary request limit.");
      try { requireChiefModel(selection, loadAgent(agentDirectory(agentId)), agentDirectory(agentId)); }
      catch (error) {
        if (error instanceof InferenceStop && error.kind === "auth") throw new ConversationRejected(error.message);
        throw error;
      }
    }
    const jobs = new JobStore(db, false);
    if (jobs.get(jobId)) throw new ConversationRejected("This message ID belongs to another request.");
    const now = Date.now();
    const decision = decideWorkSession(db, prefix, route, message, now);
    const conversationId = decision.kind === "continue" ? decision.conversationId : randomUUID();
    if (decision.kind === "start") {
      db.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,?,?)").run(conversationId, conversationTitle(message), now);
      createWorkSession(db, conversationId, decision.grouping, decision.workIdentity, decision.relatedSessionId);
    }
    const conversation = getConversation(db, conversationId);
    if (conversation.archived) throw new ConversationRejected("Open a new chat to send a message.");
    const pending = db.prepare<[string]>(`SELECT 1 FROM chief_messages m LEFT JOIN agent_jobs j ON j.id='${prefix}'||m.id
      WHERE m.conversationId=? AND m.dispatchError IS NULL AND (j.id IS NULL OR j.state IN ('queued','running'))`).get(conversationId);
    if (pending && !delegation) throw new ConversationRejected("Wait for the current response before sending another message.");
    const outstanding = db.prepare(`SELECT COUNT(*) FROM chief_messages m LEFT JOIN agent_jobs j ON j.id='${prefix}'||m.id
      WHERE m.dispatchError IS NULL AND (j.id IS NULL OR j.state IN ('queued','running'))`).pluck().get();
    const queueFull = typeof outstanding === "number" && outstanding >= 20;
    const rejection = assignment?.block(db) ?? (delegation?.parentId && queueFull ? "Worker's conversation queue is full." : undefined);
    if (!rejection && queueFull) throw new ConversationRejected("Your agent has too many queued messages.");
    const ownerLink = !delegation && route.kind === "selected"
      ? ownerInterventionLink(db, agentId, conversationId, id)
      : undefined;
    const hasHistory = db.prepare("SELECT 1 FROM chief_messages WHERE conversationId=? LIMIT 1").get(conversationId);
    const prompt = conversationPrompt({ db, agentId, conversationId, message, delegated: Boolean(delegation) });
    db.prepare(`INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,modelSelection,requestRouting,
      delegationId,parentDelegationId,sender,originConversationId,originJobId,dispatchError)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, conversationId, message, prompt, now, savedSelection, requestRouting,
      delegation?.id ?? ownerLink?.delegationId ?? null,
      delegation?.parentId ?? ownerLink?.parentDelegationId ?? null, delegation ? "Chief of Staff" : null,
      delegation?.originConversationId ?? ownerLink?.originConversationId ?? null,
      delegation?.originJobId ?? ownerLink?.originJobId ?? null, rejection ?? null);
    if (!rejection) {
      jobs.enqueueOnce(jobId, prompt);
      if (workMode === "files") registerFileWork(db, { agentId, conversationId, jobId });
    }
    db.prepare("UPDATE chief_conversations SET title=?,updatedAt=? WHERE id=?")
      .run(conversation.title === "New chat" && !hasHistory ? conversationTitle(message) : conversation.title, now, conversationId);
    return { id, conversationId };
  }).immediate());
}
