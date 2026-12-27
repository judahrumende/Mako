import { resolveCommand } from "./command-resolver.js";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { allocationOwner, cancelBoundProposal, type AllocationContext } from "./command-approval.js";
import { reviewActivity, stopBoundReview, type ReviewContext } from "./command-execution.js";
import { CommandRejection, type CommandRequest } from "./command-records.js";

const cancel = /^(?:please )?(?:cancel|stop|halt) (?:that|it|those|these|the jobs|those jobs|both jobs)$/i;
const position = /^(?:(?:cancel|stop|halt) )?(?:(?:the )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth)(?: one| job)?|both)$/i;
const normal = (text: string) => text.trim().replace(/\s+/g, " ").replace(/[.!]+$/, "");

// This broad check is a one-way guard against dispatching an unresolved command.
// Only the full scoped resolver can admit a child.
export function requiresCompoundCommand(text: string) {
  const phrase = normal(text);
  if (cancel.test(phrase) || position.test(phrase) || /\bonly after approval\b/i.test(phrase)) return true;
  const result = resolveCommand({ text, scope: { kind: "business", businessId: "scope" } });
  return result.status === "resolved" && result.operations.length > 1 && result.operations.some(op => op.kind !== "read");
}

type Choice = { operationId: string; label: string; revision: number; jobId: string | null };
type Target = Choice & { businessId: string | null; ownerRef: string; amountCents: number };
const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"];

function unclear(): never {
  throw new CommandRejection(422, "clarify", "Choose a current action in this chat and scope. Nothing was cancelled.");
}

function available(db: Database.Database, conversationId: string, request: CommandRequest,
  reviews: ReviewContext | undefined, allocations: AllocationContext | undefined, jobsOnly: boolean) {
  const owner = reviews?.authority?.owner(reviews.request);
  let walletOwner;
  if (!jobsOnly && allocations) {
    try { walletOwner = allocationOwner(allocations); }
    catch (error) { if (!(error instanceof CommandRejection)) throw error; }
  }
  const rows = db.prepare<[string, string, string | null, string | null], Target>(`
    SELECT o.id operationId,o.jobId,o.revision,json_extract(o.canonicalArgs,'$.businessId') businessId,
      json_extract(o.canonicalArgs,'$.ownerRef') ownerRef,json_extract(o.canonicalArgs,'$.amountCents') amountCents,
      coalesce(json_extract(t.answer,'$.children['||o.ordinal||'].label'),json_extract(t.answer,'$.scopeLabel')) label
    FROM cc_turns t JOIN cc_operations o ON o.turnId=t.id LEFT JOIN agent_jobs j ON j.id=o.jobId
    WHERE t.conversationId=? AND json_extract(t.request,'$.scope')=?
      AND ((o.type='business_review' AND j.state IN ('queued','running') AND o.state!='stop_requested'
        AND json_extract(o.canonicalArgs,'$.ownerRef')=?)
      OR (o.type='wallet_allocation' AND o.state IN ('needs_approval','review','shortfall','conflict')
        AND json_extract(o.canonicalArgs,'$.ownerRef')=?))
    ORDER BY t.createdAt,t.rowid,o.ordinal LIMIT 9`).all(conversationId, JSON.stringify(request.scope), owner ?? null, walletOwner ?? null);
  if (rows.length > 8) return [];
  return rows.filter(row => !row.jobId || row.businessId && reviews?.authority?.allows(row.ownerRef, row.businessId) === true &&
    reviewActivity(db, row.operationId).cancellable).map(row => ({
      ...row, label: row.jobId ? row.label : "Owner wallet · A$" + (row.amountCents / 100).toLocaleString("en-AU"),
    }));
}

// An implicit ordinal can only answer the uninterrupted cancellation question.
// An explicit reply may return to an older question. Never renumber the list.
function question(db: Database.Database, request: CommandRequest, conversationId: string) {
  const row = db.prepare<[string, string | null, string | null], { id: string; answer: string; scope: string; createdAt: number }>(`
    SELECT id,answer,json_extract(request,'$.scope') scope,createdAt FROM cc_turns
    WHERE conversationId=? AND (? IS NULL OR id=?) ORDER BY createdAt DESC,rowid DESC LIMIT 1`)
    .get(conversationId, request.referenceId ?? null, request.referenceId ?? null);
  if (!row || row.scope !== JSON.stringify(request.scope) ||
      !request.referenceId && db.prepare("SELECT 1 FROM chief_messages WHERE conversationId=? AND createdAt>=? LIMIT 1")
        .get(conversationId, row.createdAt)) unclear();
  const answer = JSON.parse(row.answer);
  if (answer.version !== 1 || answer.operationType !== "cancel_choice" || !answer.choices?.length) unclear();
  return { id: row.id, choices: answer.choices as Choice[] };
}

export function cancellationCommand(db: Database.Database, request: CommandRequest, now: number, conversationId: string,
  reviews?: ReviewContext, allocations?: AllocationContext) {
  const phrase = normal(request.text);
  const choosing = position.test(phrase);
  if (!cancel.test(phrase) && !choosing) return;
  const chat = request.route.kind === "selected" ? request.route.conversationId : request.route.contextConversationId;
  if (request.modelSelection || chat !== conversationId) unclear();
  const base = { version: 1 as const, state: "completed" as const, observedAt: now, currency: "AUD",
    rows: [], sources: [], next: [], coverage: { assessed: 0, missing: 0, total: 0 }, jobId: null, approvalId: null };
  if (!choosing) {
    if (request.referenceId) unclear();
    const rows = available(db, conversationId, request, reviews, allocations, /jobs$/i.test(phrase));
    const choices = rows.map(({ operationId, revision, jobId, label }, index) => ({
      operationId, revision, jobId, label: rows.some((row, i) => i !== index && row.label === label) ? label + " · " + (index + 1) : label,
    }));
    return { ...base, kind: "clarification", operationType: "cancel_choice", choices,
      output: choices.length ? "Which action would you like to cancel?" : "Choose a current action in this chat. Nothing was cancelled." };
  }

  const source = question(db, request, conversationId);
  const both = /\bboth$/i.test(phrase);
  const index = ordinals.findIndex(word => phrase.toLowerCase().split(" ").includes(word));
  const selected = both && source.choices.length === 2 ? source.choices : [source.choices[index]];
  const current = available(db, conversationId, request, reviews, allocations, selected.every(c => c?.jobId));
  const verified = selected.map(choice => current.find(row => row.operationId === choice?.operationId &&
    row.revision === choice.revision && row.jobId === choice.jobId) ?? unclear());
  const targets = verified.map(row => {
    const { operationId, jobId } = row;
    if (!jobId) return cancelBoundProposal(db, operationId, row.revision, randomUUID(), allocations!);
    const { state, output } = stopBoundReview(db, operationId, conversationId, randomUUID(), row.ownerRef);
    return { operationId, jobId, state, output };
  });
  return { ...base, kind: "answer", operationType: "cancel_selected", parentRequestId: source.id, targets,
    output: targets.map((result, i) => `${selected[i].label} · ${result.output}`).join("\n") };
}
