import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import type Database from "better-sqlite3";
import type { IncomingMessage } from "node:http";
import { agentDirectory, fleetDirectory, loadAgent } from "../local-config.js";
import { providerCapabilities } from "../inference/provider-capabilities.js";
import { OPENAI_MODEL } from "../inference/openai-session.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import type { ChiefModelSelection } from "../inference/chief-models.js";
import { InferenceStop, OwnerStop } from "../inference/client.js";
import { emergencyLockdownActive, fleetPaused } from "../state/fleet-state.js";
import { chiefChatJobPrefix, executionStatus, JobStore } from "../state/jobs.js";
import { conversationIdentifier, countOutstandingTurns, withConversationAgent } from "./conversation-records.js";
import { CommandRejection, type CommandRequest } from "./command-records.js";
import { readPortfolio } from "./command-portfolio.js";
import { commandContext } from "./command-scope.js";
import { reviewReader, type CommandAccess } from "./command-visibility.js";
import { mentionsStop, resolveCommand } from "./command-resolver.js";

const chief = "chief-of-staff";
export const reviewPrefix = chiefChatJobPrefix + "review-";

// Supplied by the authenticated Owner runtime, never by a request payload.
// allows must check the saved session, Business permission, lockdown and executor.
export interface ReviewAuthority {
  owner(request: IncomingMessage): string | undefined;
  canRead(ownerRef: string, businessId: string): boolean;
  allows(ownerRef: string, businessId: string): boolean;
}
export type ReviewContext = { request: IncomingMessage; authority?: ReviewAuthority };
type Review = {
  operationId: string; ownerRef: string; businessId: string; contextRevision?: string;
  subject: "business" | "decline"; modelSelection: ChiefModelSelection | null;
};

function denied(): never {
  throw new CommandRejection(403, "review_unavailable", "Check Business access, automation and the Chief’s spending limits.");
}

// This branch predates fleetWorkBlocked. Honour the Owner-root markers used
// by the emergency lock and installation transfer, including Business roots.
function blocked() {
  const fleet = fleetDirectory();
  const root = /\/businesses\/[a-f0-9]{64}$/.test(fleet) ? resolve(fleet, "../..") : fleet;
  return fleetPaused() || emergencyLockdownActive() || [root + ".migration-freeze.json", join(root, "automation.paused")]
    .some(file => lstatSync(file, { throwIfNoEntry: false }));
}

function terms(input: Review, authority: ReviewAuthority, now: number) {
  if (process.env.ARCHIPELAGO_COMMAND_CENTRE_REVIEWS !== "1" ||
      process.env.ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO !== "1" ||
      process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL !== "1" || blocked() ||
      !input.ownerRef || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.businessId) ||
      authority.canRead(input.ownerRef, input.businessId) !== true ||
      authority.allows(input.ownerRef, input.businessId) !== true) denied();
  const directory = agentDirectory(chief);
  const config = loadAgent(directory);
  const { canAuthorizeWork, policy } = providerCapabilities(config, directory);
  if (!canAuthorizeWork || !config.unattended || !policy.monetary?.automatic) denied();
  const provider = policy.monetary.provider;
  const model = provider === "openai" ? OPENAI_MODEL : OPENROUTER_MODEL;
  if (input.modelSelection && (input.modelSelection.provider !== provider || input.modelSelection.model !== model)) denied();
  const context = commandContext(new URLSearchParams({ kind: "business", id: input.businessId }));
  if (!("contextRevision" in context) || !context.contextRevision ||
      input.contextRevision !== undefined && input.contextRevision !== context.contextRevision) denied();
  const row = readPortfolio({ kind: "business", businessId: input.businessId }, now).rows[0];
  if (!row || row.businessId !== input.businessId || row.status === "closed" ||
      (input.subject === "decline" && row.status !== "improving" && row.status !== "review_due")) denied();
  return { operationId: input.operationId, ownerRef: input.ownerRef, businessId: input.businessId, subject: input.subject,
    contextRevision: context.contextRevision, modelSelection: { provider, model }, revision: row.revision, status: row.status,
    weeklyNetCents: row.weeklyNetCents, ceiling: config.unattended.maxRequestNanos,
    limits: provider === "openai" ? [config.monthlyLimitNanos] : [config.dailyLimitNanos, config.lifetimeLimitNanos] };
}

// Caller records the operation and its Job binding in the same immediate transaction.
// Only allowlisted facts enter the draft. No chat history, credentials or tools.
export function admitReview(db: Database.Database, input: Review, authority: ReviewAuthority, observedAt: number) {
  if (input.subject !== "business" && input.subject !== "decline") denied();
  if (!db.inTransaction) throw Error("Review admission requires an atomic command transaction.");
  const jobId = reviewPrefix + conversationIdentifier(input.operationId);
  const jobs = new JobStore(db, false);
  if (jobs.get(jobId)) throw new CommandRejection(409, "identity_conflict", "This review is already recorded.");
  if (jobs.pauseReason() || jobs.reviews().length) denied();
  if (countOutstandingTurns(db, chief) >= 20) throw new CommandRejection(409, "queue_full", "The Chief’s queue is full.");
  const saved = terms(input, authority, observedAt);
  const prompt = `Investigate the selected Business${input.subject === "decline" ? " decline" : ""}. ` +
    `Assessment: ${saved.status}. Net over seven complete Perth trading days in AUD cents: ${saved.weeklyNetCents ?? "unknown"}. ` +
    "Explain what can be concluded, identify missing evidence and recommend a next step. Do not infer a cause or claim action.";
  jobs.enqueueOnce(jobId, prompt);
  return { jobId, canonicalArgs: JSON.stringify(saved) };
}

// Recognition here can only block a legacy provider fallback. Admission always
// resolves the complete instruction against the authenticated scope below.
export function requiresReviewScope(text: string) {
  return mentionsStop(text) || /\b(?:(?:investigate|review|look into|check into) (?:this |the )?(?:(?:(?:two|both|2) )?declines?|business(?:['’]s)?(?: performance)?))(?=$|[.!?,;]| (?:and|only after approval|please)\b)/i
    .test(text.replace(/\s+/g, " "));
}

export function reviewCommand(db: Database.Database, request: CommandRequest, context: ReviewContext | undefined,
  operationId: string, observedAt: number) {
  if (mentionsStop(request.text)) {
    throw new CommandRejection(422, "clarify", "Stop one review by selecting it from the current conversation.");
  }
  if (request.scope.kind !== "business") return;
  const resolution = resolveCommand(request);
  const [op] = resolution.status === "resolved" && resolution.operations.length === 1 ? resolution.operations : [];
  if (op?.kind !== "review" || op.count !== 1 || op.prerequisite) return;
  const ownerRef = context?.authority?.owner(context.request);
  if (!ownerRef || !context?.authority) denied();
  const binding = admitReview(db, { operationId, ownerRef, businessId: request.scope.businessId,
    contextRevision: request.contextRevision, subject: op.subject, modelSelection: request.modelSelection }, context.authority, observedAt);
  return { ...binding, answer: { version: 1 as const, kind: "activity" as const, operationType: "business_review" as const,
    state: "received" as const, observedAt, currency: "AUD", output: "Received", rows: [], sources: [],
    coverage: { assessed: 0, missing: 0, total: 0 }, next: [], jobId: binding.jobId, approvalId: null } };
}

export function reviewActivity(db: Database.Database, operationId: string, access?: CommandAccess) {
  const args = db.prepare<[string, string], string>(
    "SELECT canonicalArgs FROM cc_operations WHERE id=? AND jobId=? AND type='business_review'",
  ).pluck().get(operationId, reviewPrefix + operationId);
  if (!args || access && !reviewReader(args, access)) denied();
  const job = new JobStore(db, false).get(reviewPrefix + operationId);
  const execution = job ? executionStatus(job) : "unconfirmed";
  const requested = stopRequested(db, operationId);
  const stopAcknowledged = requested && (job?.error === stopped || job?.error === acknowledged);
  const live = job?.state === "queued" || job?.state === "running";
  const state = !job ? "unconfirmed"
    : requested && live ? "stop_requested"
    : stopAcknowledged && job.state === "failed" ? "stopped"
    : job.state === "queued" ? "waiting"
    : job.state === "running" ? execution === "fresh" ? "working" : "unconfirmed"
    : job.state === "succeeded" ? "completed" : job.state;
  const output = state === "stop_requested" ? "Stop requested."
    : stopAcknowledged ? "Review stopped. Completed work is preserved." + (state === "needs_review" ? " Check recorded usage in the Job." : "")
    : state === "completed" ? job?.output ?? "Review resolved. Check the Job for details."
    : state === "waiting" ? "Waiting" : state === "working" ? "Working"
    : state === "needs_review" ? "Review needs attention. Check the Job before trying again."
    : state === "failed" ? "I couldn’t complete this review." : "Review status unconfirmed.";
  return { state, output, jobState: job?.state ?? null, stopAcknowledged, cancellable: live && !requested,
    startedAt: job?.startedAt ?? null, finishedAt: job?.finishedAt ?? null, lastEventAt: job?.lastEventAt ?? null,
    lastObservedAt: job?.lastObservedAt ?? null, execution };
}

export function pendingReview(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='cc_operations'").get()) return;
  const row = db.prepare<[number], { id: string; prompt: string; canonicalArgs: string; createdAt: number; state: string }>(`
    SELECT o.id,j.prompt,o.canonicalArgs,o.createdAt,j.state FROM cc_operations o JOIN agent_jobs j ON j.id=o.jobId
    WHERE o.type='business_review' AND (j.state='running' OR (j.state='queued' AND j.due_at<=?))
    ORDER BY j.state='running' DESC,o.createdAt,o.rowid LIMIT 1`).get(Date.now());
  if (row) return { ...row, id: "review-" + row.id, modelSelection: JSON.stringify(JSON.parse(row.canonicalArgs).modelSelection) };
}

export function checkReview(db: Database.Database, jobId: string, authority: ReviewAuthority | undefined) {
  if (stopRequested(db, jobId.slice(reviewPrefix.length))) throw new OwnerStop(acknowledged);
  const args = db.prepare<[string], string>("SELECT canonicalArgs FROM cc_operations WHERE jobId=? AND type='business_review'").pluck().get(jobId);
  try {
    if (!authority || !args) denied();
    const saved = JSON.parse(args);
    if (reviewPrefix + saved.operationId !== jobId || JSON.stringify(terms(saved, authority, Date.now())) !== args) denied();
  } catch {
    throw new InferenceStop("limit", "The Business review is no longer authorised or its evidence changed.");
  }
}

const stopped = "Stopped by owner before dispatch.";
const acknowledged = "Owner requested that this conversation job stop.";

function stopRequested(db: Database.Database, operationId: string) {
  return Boolean(db.prepare("SELECT 1 FROM cc_events WHERE operationId=? AND type='stop_requested'").get(operationId));
}

/** Record the request under the Job's writer lock. An in-flight provider attempt
 * must settle (or require reconciliation) before the worker acknowledges it. */
export function stopReview(operationId: string, body: unknown, context: CommandAccess) {
  conversationIdentifier(operationId);
  if (!body || typeof body !== "object" || !("conversationId" in body) || !("cancellationId" in body) ||
      Object.keys(body).length !== 2) throw new CommandRejection(400, "invalid", "Choose the review to stop.");
  const conversationId = conversationIdentifier(body.conversationId);
  const cancellationId = conversationIdentifier(body.cancellationId);
  return withConversationAgent(chief, db => db.transaction(() => {
    const binding = db.prepare<[string, string, string], { canonicalArgs: string }>(`
      SELECT o.canonicalArgs FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId
      WHERE o.id=? AND t.conversationId=? AND o.type='business_review' AND o.jobId=?`)
      .get(operationId, conversationId, reviewPrefix + operationId);
    const ownerRef = binding && reviewReader(binding.canonicalArgs, context);
    if (!binding || !ownerRef) throw new CommandRejection(404, "missing", "Review unavailable in this chat.");
    const result = stopBoundReview(db, operationId, conversationId, cancellationId, ownerRef);
    return { ...result, ...reviewActivity(db, operationId, context) };
  }).immediate());
}

export function stopBoundReview(db: Database.Database, operationId: string, conversationId: string,
  cancellationId: string, ownerRef: string) {
  if (!db.inTransaction) throw Error("A review stop requires an atomic command transaction.");
  const binding = db.prepare<[string, string, string, string], { jobId: string; revision: number }>(`
    SELECT o.jobId,o.revision FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId
    WHERE o.id=? AND t.conversationId=? AND o.type='business_review' AND o.jobId=?
      AND json_extract(o.canonicalArgs,'$.ownerRef')=?`).get(operationId, conversationId, reviewPrefix + operationId, ownerRef);
  if (!binding) throw new CommandRejection(404, "missing", "Review unavailable in this chat.");
  const prior = db.prepare<[string], { operationId: string; type: string }>(
    "SELECT operationId,type FROM cc_events WHERE eventId=?").get(cancellationId);
  if (prior && (prior.operationId !== operationId || prior.type !== "stop_requested")) {
    throw new CommandRejection(409, "identity_conflict", "This stop request belongs to another action.");
  }
  const jobs = new JobStore(db, false);
  const job = jobs.get(binding.jobId);
  if (!prior && job && (job.state === "queued" || job.state === "running") && !stopRequested(db, operationId)) {
    const now = Date.now();
    db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload)
      SELECT ?,?,COALESCE(MAX(sequence),0)+1,'stop_requested',?,?,?,'{}' FROM cc_events WHERE operationId=?`)
      .run(cancellationId, operationId, ownerRef, now, binding.revision + 1, operationId);
    db.prepare("UPDATE cc_operations SET state='stop_requested',revision=revision+1,updatedAt=? WHERE id=?")
      .run(now, operationId);
    if (job.state === "queued" && job.attempts === 0) jobs.failBeforeStart(job.id, stopped, "owner-stop");
  }
  return { operationId, jobId: binding.jobId, ...reviewActivity(db, operationId) };
}
