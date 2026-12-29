import { comparisonsEnabled, scenario } from "./command-comparison.js";
import { resolveCommand } from "./command-resolver.js";
import { cancel, normal, position } from "./command-routing.js";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { allocationOwner, cancelBoundProposal, type AllocationContext } from "./command-approval.js";
import { reviewActivity, stopBoundReview, type ReviewContext } from "./command-execution.js";
import { CommandRejection, type CommandRequest } from "./command-records.js";
import { visibleCommand, type CommandAccess } from "./command-visibility.js";

type Choice = { operationId: string; label: string; revision: number; jobId: string | null };
type Target = Choice & { businessId: string | null; ownerRef: string; amountCents: number };
const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"];

// Execution permission never supplies disclosure authority. A host without
// the synchronous read check cannot reveal a saved Business or its Jobs.
export function canReadReview(context: ReviewContext | undefined, ownerRef: string, businessId: string) {
  const authority = context?.authority;
  return !!authority && authority.owner(context.request) === ownerRef && "canRead" in authority &&
    typeof authority.canRead === "function" && authority.canRead(ownerRef, businessId) === true;
}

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
  const access = reviews && { request: reviews.request, reviewAuthority: reviews.authority };
  return rows.filter(row => !row.jobId || row.businessId && canReadReview(reviews, row.ownerRef, row.businessId) &&
    reviewActivity(db, row.operationId, access).cancellable).map(row => ({
      ...row, label: row.jobId ? row.label : "Owner wallet · A$" + (row.amountCents / 100).toLocaleString("en-AU"),
    }));
}

// An implicit ordinal can only answer the uninterrupted cancellation question.
// An explicit reply may return to an older question. Never renumber the list.
function question(db: Database.Database, request: CommandRequest, conversationId: string, access?: CommandAccess) {
  const row = db.prepare<[string, string | null, string | null], { id: string; scope: string; createdAt: number }>(`
    SELECT id,json_extract(request,'$.scope') scope,createdAt FROM cc_turns
    WHERE conversationId=? AND (? IS NULL OR id=?) ORDER BY createdAt DESC,rowid DESC LIMIT 1`)
    .get(conversationId, request.referenceId ?? null, request.referenceId ?? null);
  if (!row || row.scope !== JSON.stringify(request.scope) ||
      !visibleCommand(db, row.id, access) ||
      !request.referenceId && db.prepare("SELECT 1 FROM chief_messages WHERE conversationId=? AND createdAt>=? LIMIT 1")
        .get(conversationId, row.createdAt)) unclear();
  const answer = db.prepare<[string], { answer: string }>("SELECT answer FROM cc_turns WHERE id=?").get(row.id);
  if (!answer) unclear();
  return { id: row.id, answer: JSON.parse(answer.answer) };
}

function fundingChoice(db: Database.Database, request: CommandRequest, conversationId: string, index: number,
  selectedId?: string) {
  if (request.scope.kind !== "portfolio" || !comparisonsEnabled()) return;
  const source = scenario(db, conversationId, selectedId ?? request.referenceId);
  if (!source || source.mode === "to") return;
  const { id, alternatives, assumptions } = source;
  if (index < 0) {
    const resolved = resolveCommand({ ...request, reference: { id, scope: request.scope, mode: "by" } });
    const [intent] = resolved.status === "resolved" && resolved.operations.length === 1 ? resolved.operations : [];
    if (intent?.kind !== "proposal" || intent.subject !== "reference" || intent.referenceId !== id ||
        alternatives && alternatives.length !== 1) return;
  }
  const amountCents = index < 0 ? assumptions.additionalOperatingCents : alternatives?.[index]?.additionalCents;
  if (!amountCents || !Number.isSafeInteger(amountCents) || amountCents < 0) return;
  const amount = (amountCents / 100).toLocaleString("en-AU", { minimumFractionDigits: amountCents % 100 ? 2 : 0 });
  return { kind: "clarification", operationType: "funding_source", parentRequestId: id, amountCents,
    output: `Allocate A$${amount} from your Owner wallet, or review another funding source? No funds have moved.` };

}

export function referenceCommand(db: Database.Database, request: CommandRequest, now: number, conversationId: string,
  reviews?: ReviewContext, allocations?: AllocationContext, access?: CommandAccess) {
  const phrase = normal(request.text);
  const choosing = position.test(phrase);
  const prepare = /^(?:yes(?:,? do it)?|do it|go ahead(?: with that)?|let['’]s do that|proceed with that|prepare (?:the |a )?(?:funding )?proposal)$/i.test(phrase);
  if (!cancel.test(phrase) && !choosing && !prepare) return;
  const chat = request.route.kind === "selected" ? request.route.conversationId : request.route.contextConversationId;
  if (request.modelSelection || chat !== conversationId) {
    if (prepare) return;
    unclear();
  }
  const base = { version: 1 as const, state: "completed" as const, observedAt: now, currency: "AUD",
    rows: [], sources: [], next: [], coverage: { assessed: 0, missing: 0, total: 0 }, jobId: null, approvalId: null };
  if (prepare) {
    const choice = fundingChoice(db, request, conversationId, -1);
    return choice && { ...base, ...choice };
  }
  if (!choosing) {
    if (request.referenceId) unclear();
    const rows = available(db, conversationId, request, reviews, allocations, /jobs$/i.test(phrase));
    const choices = rows.map(({ operationId, revision, jobId, label }, index) => ({
      operationId, revision, jobId, label: rows.some((row, i) => i !== index && row.label === label) ? label + " · " + (index + 1) : label,
    }));
    return { ...base, kind: "clarification", operationType: "cancel_choice", choices,
      output: choices.length ? "Which action would you like to cancel?" : "Choose a current action in this chat. Nothing was cancelled." };
  }

  const source = question(db, request, conversationId, access);
  const both = /\bboth$/i.test(phrase);
  const index = ordinals.findIndex(word => phrase.toLowerCase().split(" ").includes(word));
  if (source.answer.kind === "simulation" && index >= 0 && !/^(?:cancel|stop|halt) | job$/i.test(phrase)) {
    const choice = fundingChoice(db, request, conversationId, index, source.id);
    if (choice) return { ...base, ...choice };
  }
  if (source.answer.version !== 1 || source.answer.operationType !== "cancel_choice" || !source.answer.choices?.length) unclear();
  const choices = source.answer.choices as Choice[];
  // A numbered Job must also occupy that position among the recorded Jobs.
  // Never reinterpret a proposal at the same position as a Job cancellation.
  if (/ job$/i.test(phrase) && (!choices[index]?.jobId || choices.filter(c => c.jobId)[index] !== choices[index])) unclear();
  const selected = both && choices.length === 2 ? choices : [choices[index]];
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
