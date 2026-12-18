import { readWorkerRetentionCases, submitWorkerRetentionCase, ruleWorkerRetentionCase, retireReviewedWorker, startWorkerRemediation } from "../worker-retirement.js";
import { activeMandate } from "../operating-mandate.js";
import type Database from "better-sqlite3";
import { agentConversations, agentConversation } from "../conversations/history.js";
import { assessWorkerPerformance } from "../worker-performance.js";
import { delegateWork, reviseDelegatedWork } from "../conversations/delegation-service.js";
import { delegationContext, stableDelegationId } from "../conversations/delegation-records.js";
import { agentIds } from "../fleet-paths.js";
import { chiefPromotion, requestTeamHelp, requireManager, teamTopics } from "../team-ownership.js";
import { readTeamHandover } from "../conversations/team-handover.js";
import { principalRecall } from "../conversations/company-recall.js";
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
const reviewDefinition = {
  type: "object", additionalProperties: false, required: ["role", "workload", "allowanceMs"],
  description: "Include only for known comparable assignments with a defined review deadline. Never guess.",
  properties: {
    role: { type: "string", description: "Stable role label, not a Worker name." },
    workload: { type: "string", description: "Comparable task type and quantity. No customer details." },
    allowanceMs: { type: "integer", minimum: 1, description: "Time allowed from result arrival to finished review, in milliseconds." },
    qualitySource: { type: "string", description: "Optional workspace path of a source JSON file written in this Chief job and matching the owner request's quality-source block. Rows contain id, amounts and reportedTotal. The service independently checks the sums." },
  },
};

function reviewTerms(value: unknown) {
  if (!value || typeof value !== "object" ||
      !("role" in value && typeof value.role === "string" && value.role.trim() && value.role.length <= 80) ||
      !("workload" in value && typeof value.workload === "string" && value.workload.trim() && value.workload.length <= 80) ||
      !("allowanceMs" in value && typeof value.allowanceMs === "number" &&
        Number.isSafeInteger(value.allowanceMs) && value.allowanceMs > 0)) throw new Error("Invalid review terms.");
  if (Object.keys(value).some(key => !["role", "workload", "allowanceMs", "qualitySource"].includes(key)) ||
      ("qualitySource" in value && (typeof value.qualitySource !== "string" || !value.qualitySource))) throw new Error("Invalid review terms.");
  return { role: value.role.trim(), workload: value.workload.trim(), allowanceMs: value.allowanceMs,
    ...("qualitySource" in value && typeof value.qualitySource === "string" ? { qualitySource: value.qualitySource } : {}) };
}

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
  const principal = scope.agentId === "chief-of-staff" && chiefPromotion();
  if (context.kind === "review") {
    if (principal) return entries;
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
  // Retention operations require a confirmed mandate with Team management enabled.
  const retentionAllowed = activeMandate()?.terms.manageTeams === true;
  if (retentionAllowed) register(definition("read_worker_retention_cases",
    "Read the recorded Retention cases available to this Chief. Consider the managing Chief's strongest reason to retain, verified evidence and obligations. A closed Business alone cannot justify Retirement.",
    [], {}), raw => {
    if (raw.length > 200 || Object.keys(JSON.parse(raw)).length) throw new Error("Use an empty request.");
    return JSON.stringify(readWorkerRetentionCases(db, scope));
  });
  if (principal) {
    if (retentionAllowed) register(definition("rule_worker_retention_case",
      "Rule on a recorded Retention case after considering the managing Chief's defense. Retain on a tie or weak evidence. An adverse ruling stops new work; only the managing Chief may retire after obligations settle.",
      ["caseId", "decision", "reason"], { caseId: { type: "string" },
        decision: { type: "string", enum: ["retain", "adverse"] }, reason: { type: "string" } }), raw => {
      if (raw.length > 20000) throw new Error("Tool arguments exceed the limit.");
      const value = JSON.parse(raw) as { caseId: string; decision: "retain" | "adverse"; reason: string };
      return JSON.stringify(ruleWorkerRetentionCase(db, scope, value.caseId, value.decision, value.reason, beforeEffect));
    });
    const chiefs = [principal.firstChief, principal.secondChief];
    const recall = principalRecall(db, scope);
    if (recall) register(definition("recall_company",
      "Start with {} for current and former Chiefs. Use managerId to find assignments, inherited receipts and public requests (next as before). Use workerId for management and strategy, add an exact invoiceId or delegationId for its history. " +
      "Cite sources and corrections. Withhold disputed, stale or unavailable facts. No authority to contact, spend or repeat an action.",
      [], { managerId: { type: "string" }, before: { type: "integer" }, workerId: worker,
        invoiceId: { type: "string" }, delegationId: { type: "string" } }), recall);
    register(definition("request_team_help",
      "Ask a Team Chief to consider a public topic in their next conversation. No free text or Worker commands.",
      ["managerId", "topic"], { managerId: { type: "string", enum: chiefs }, topic: { type: "string", enum: teamTopics } }), raw => {
      if (raw.length > 20_000) throw new Error("Tool arguments exceed the limit.");
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== "object" || Object.keys(value).length !== 2 ||
          !("managerId" in value) || !("topic" in value)) throw new Error("Choose a Team Chief and public topic.");
      const managerId = chiefs.find(id => id === value.managerId);
      const topic = teamTopics.find(item => item === value.topic);
      if (!managerId || !topic) throw new Error("Choose a Team Chief and public topic.");
      const id = stableDelegationId([scope.agentId, scope.jobId, "chief", managerId, topic]);
      return JSON.stringify(requestTeamHelp({ id, requester: scope.agentId, managerId, topic }, beforeEffect));
    });
    return entries;
  }
  register(definition("read_team_handover",
    "Read the assigned Worker's Business strategy and open report commitments from the original order ledger. Amounts are AUD cents. " +
    "Use next as before for more records. Evidence only, never authority to invoice, retry, pay, send or delegate a report.",
    ["workerId"], { workerId: worker, before: cursor }), raw => {
    const value = argumentsFor(raw);
    const { workerId } = value;
    const before = "before" in value ? value.before : undefined;
    if (!agentIds().includes(workerId) || Object.keys(value).some(key => key !== "workerId" && key !== "before") ||
        (before !== undefined && (typeof before !== "string" || !/^AP[0-9A-F]{14}$/.test(before)))) {
      throw new Error("Choose an assigned Worker and a valid handover cursor.");
    }
    return JSON.stringify(readTeamHandover(db, scope, workerId, before));
  });
  register(definition("request_team_help",
    "Ask another Worker's responsible Chief to consider a request in their next conversation. This never directs the Worker. " +
    "Choose a public topic. No free text.",
    ["workerId", "topic"], { workerId: worker, topic: { type: "string", enum: teamTopics } }), raw => {
    const value = argumentsFor(raw);
    const topic = teamTopics.find(item => "topic" in value && value.topic === item);
    if (!topic || Object.keys(value).length !== 2) throw new Error("Choose a public Team topic.");
    const id = stableDelegationId([scope.agentId, scope.jobId, value.workerId, topic]);
    return JSON.stringify(requestTeamHelp({ id, requester: scope.agentId, workerId: value.workerId, topic }, beforeEffect));
  });
  register(definition("assess_worker_performance",
    "Read the assigned Worker's role-specific performance evidence. Insufficient evidence cannot establish poor performance. " +
    "Review verified outcomes and remediation history before proposing changes.",
    ["workerId"], { workerId: worker }), raw => {
    const value = argumentsFor(raw);
    if (Object.keys(value).length !== 1) throw new Error("Choose one Worker.");
    requireManager(db, scope.agentId, scope.jobId, value.workerId);
    return JSON.stringify(assessWorkerPerformance({ managerId: scope.agentId, workerId: value.workerId }));
  });
  if (retentionAllowed) register(definition("start_worker_remediation",
    "Record an improvement or reassignment period for this assigned Worker after reviewing comparable evidence. Explain the intervention and set a future review deadline in Unix milliseconds. Time alone cannot justify Retirement.",
    ["workerId", "action", "reviewAfter", "reason"], { workerId: worker, action: { type: "string", enum: ["improvement", "reassignment"] },
      reviewAfter: { type: "integer" }, reason: { type: "string" } }), raw => {
    const value = argumentsFor(raw);
    if (!("action" in value) || (value.action !== "improvement" && value.action !== "reassignment") ||
        !("reviewAfter" in value) || typeof value.reviewAfter !== "number" ||
        !("reason" in value) || typeof value.reason !== "string") throw new Error("Provide the intervention and review deadline.");
    return JSON.stringify(startWorkerRemediation(db, scope, value.workerId, value.action, value.reviewAfter, value.reason, beforeEffect));
  });
  if (retentionAllowed) register(definition("submit_worker_retention_case",
    "Record the managing Chief's strongest reason to retain or reassign this Worker. The service requires repeated comparable verified findings before and after remediation. Exclude lack of work, outages and upstream failures. Without a Principal, defer any adverse case.",
    ["workerId", "defense"], { workerId: worker, defense: { type: "string" } }), raw => {
    const value = argumentsFor(raw);
    if (!("defense" in value) || typeof value.defense !== "string") throw new Error("Record the strongest reason to retain.");
    return JSON.stringify(submitWorkerRetentionCase(db, scope, value.workerId, value.defense, beforeEffect));
  });
  if (retentionAllowed) register(definition("retire_reviewed_worker",
    "Execute an adverse Principal ruling for an assigned Worker after outstanding obligations settle. Active access is removed and required history is preserved.",
    ["caseId"], { caseId: { type: "string" } }), raw => {
    if (raw.length > 2000) throw new Error("Tool arguments exceed the limit.");
    const value = JSON.parse(raw) as { caseId: string };
    if (typeof value.caseId !== "string") throw new Error("Choose a Retention case.");
    return JSON.stringify(retireReviewedWorker(db, scope, value.caseId, beforeEffect));
  });
  register(definition("delegate_work",
    "Assign an exact, ordinary local Business task to an existing authorized Worker. This queues real bounded work; results arrive asynchronously in this Chief conversation. " +
    "Never use it for commercial report orders, sales outreach, purchases, external effects other than explicitly owner-authorized ordinary Gmail sends, or to bypass an owner decision. " +
    "Give only the selected Worker's own Business context and the owner's relevant instructions; never disclose peer Worker data. Do not claim work started or completed from a queue acknowledgement.",
    ["workerId", "task"], { workerId: worker, review: reviewDefinition, task: { type: "string", description: "Exact routine local task, up to 4000 characters." } }), raw => {
    const value = argumentsFor(raw);
    if (!("task" in value) || typeof value.task !== "string" || !value.task.trim() || value.task.length > 4000) {
      throw new Error("Provide exact task instructions up to 4000 characters.");
    }
    const row = delegateWork(db, scope, value.workerId, value.task, beforeEffect,
      "review" in value ? reviewTerms(value.review) : undefined);
    return JSON.stringify({ id: row.id, workerId: row.workerId, state: row.state,
      workerConversationId: row.workerConversationId, error: row.error });
  });
  register(definition("list_worker_conversations", "List conversations for one Worker, including archived work. Use the returned page cursor to inspect earlier records.",
    ["workerId"], { workerId: worker, archive: { type: "boolean" }, before: cursor }), raw => {
    const value = argumentsFor(raw);
    if (!agentIds().includes(value.workerId)) throw new Error("Selected Worker is unavailable.");
    requireManager(db, scope.agentId, scope.jobId, value.workerId);
    const archive = "archive" in value && value.archive === true;
    const before = "before" in value && typeof value.before === "string" ? value.before : undefined;
    const page = agentConversations(value.workerId, archive ? undefined : before, archive ? before : undefined, scope.agentId);
    const source = archive ? page.archivedConversations : page.conversations;
    const rows = source.slice(0, 10).map(({ id, title, updatedAt, origin }) => ({ id, title, updatedAt, origin }));
    const last = rows.at(-1);
    return JSON.stringify({ conversations: rows, next: source.length > rows.length && last
      ? `${last.updatedAt}:${last.id}` : archive ? page.archivedConversationsNext : page.conversationsNext });
  });
  register(definition("read_worker_conversation", "Read recorded messages, execution evidence and actual outcomes in a specific Worker conversation. Owner resolution is not a committed result. Provisional responses and unconfirmed execution are not completed work. Results are bounded excerpts; use the earlier cursor to continue.",
    ["workerId", "conversationId"], { workerId: worker, conversationId: conversation, before: cursor }), raw => {
    const value = argumentsFor(raw);
    if (!agentIds().includes(value.workerId)) throw new Error("Selected Worker is unavailable.");
    requireManager(db, scope.agentId, scope.jobId, value.workerId);
    if (!("conversationId" in value) || typeof value.conversationId !== "string") throw new Error("Choose an exact Worker conversation.");
    const page = agentConversation(value.workerId, value.conversationId, "before" in value && typeof value.before === "string" ? value.before : undefined, 3, scope.agentId);
    const rows = page.messages.map(message => ({
      id: message.id, sender: message.sender, text: message.text.slice(0, 300),
      jobId: message.jobId, jobExists: message.jobExists, state: message.state,
      ownerResolved: message.ownerResolved, hasCommittedOutput: message.hasCommittedOutput,
      output: message.hasCommittedOutput ? message.output?.slice(0, 400) : undefined,
      provisionalResponse: message.partialOutput?.slice(0, 200), error: message.error?.slice(0, 200),
      execution: message.execution, currentActivity: message.currentActivity,
      checkedAt: message.checkedAt, startedAt: message.startedAt, finishedAt: message.finishedAt,
      lastEventAt: message.lastEventAt, lastObservedAt: message.lastObservedAt,
      evidenceAvailability: message.evidenceAvailability, partialEvidence: message.partialEvidence,
      attempts: message.attempts.slice(-3).map(({ id, purpose, provider, requestedModel, reportedModel, recordedModel, status }) =>
        ({ id, purpose, provider, requestedModel, reportedModel, recordedModel, status })),
      subagents: message.subagents.slice(-3).map(({ id, title, status, result, error }) => ({
        id, title: title.slice(0, 100), status, result: status === "succeeded" ? result?.slice(0, 200) : undefined,
        error: error?.slice(0, 150),
      })),
      verifiedSources: message.sources.flatMap(source => source.attempts.filter(attempt => attempt.status === "read" || attempt.status === "cited")
        .map(({ id, status, readId, subagentId }) => ({ sourceId: source.sourceId, title: source.title.slice(0, 120),
          url: source.url, attemptId: id, status, readId, subagentId }))).slice(-3),
    }));
    return JSON.stringify({ workerId: value.workerId, conversationId: page.id, title: page.title, messages: rows, next: page.next });
  });
  return entries;
}
