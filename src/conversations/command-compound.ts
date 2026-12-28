import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { canReadReview } from "./command-references.js";
import { fundingHold } from "./command-decisions.js";
import { allocationCommitted, fundingDecisionOwner, prepareAllocation, type AllocationContext } from "./command-approval.js";
import { admitReview, reviewActivity, type ReviewAuthority, type ReviewContext } from "./command-execution.js";
import { readConversationAgent, withConversationAgent } from "./conversation-records.js";
import { readCommandFinance } from "./command-finance.js";
import { portfolioEnabled, readPortfolio } from "./command-portfolio.js";
import { CommandRejection, type CommandAnswer, type CommandRequest } from "./command-records.js";
import { commandContext, ScopeRejected } from "./command-scope.js";
import type { CommandAccess } from "./command-visibility.js";
import { resolveCommand, type CommandCandidate } from "./command-resolver.js";

export const compoundsEnabled = () => process.env.ARCHIPELAGO_COMMAND_CENTRE_COMPOUND === "1";

export type Child = {
  ordinal: number; operationId: string; operationType: string; state: string;
  output: string; dependsOn: string[]; answer?: CommandAnswer; jobId?: string; label?: string;
  proposalId?: string; amountCents?: number;
};
export type ChildAccess = { reviews?: ReviewContext; allocations?: AllocationContext };

// Never infer access from ordinal zero. For example, a public earnings result
// can be followed by private Jobs and a wallet proposal in the same answer.
export function requireChildAccess(db: Database.Database, conversationId: string, scope: CommandRequest["scope"],
  saved: { children?: Child[]; choices?: { operationId: string }[]; targets?: { operationId: string }[] },
  access?: ChildAccess & CommandAccess) {
  const pending = [
    ...saved.children?.flatMap(child => [child.operationId, ...child.dependsOn]) ?? [],
    ...saved.choices?.map(choice => choice.operationId) ?? [],
    ...saved.targets?.map(target => target.operationId) ?? [],
  ];
  if (!pending.length) return;
  const deny = (): never => { throw new CommandRejection(403, "forbidden", "This saved response is unavailable."); };
  const lookup = db.prepare<[string, string, string], {
    type: string; ownerRef: string | null; businessId: string | null; dependsOn: string | null;
  }>(`
    SELECT o.type,o.dependsOn,json_extract(o.canonicalArgs,'$.ownerRef') ownerRef,
      json_extract(o.canonicalArgs,'$.businessId') businessId
    FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId
    WHERE o.id=? AND t.conversationId=? AND json_extract(t.request,'$.scope')=?`);
  const checked = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (checked.has(id)) continue;
    checked.add(id);
    const row = lookup.get(id, conversationId, JSON.stringify(scope)) ?? deny();
    if (row.type === "business_review") {
      if (!row.ownerRef || !row.businessId || !canReadReview(access?.reviews, row.ownerRef, row.businessId)) deny();
    } else if (row.type === "wallet_allocation") {
      if (!row.ownerRef || !access?.allocations || fundingDecisionOwner(access.allocations) !== row.ownerRef) deny();
    }
    if (row.dependsOn) {
      let dependencies: unknown;
      try { dependencies = JSON.parse(row.dependsOn); } catch { deny(); }
      if (!Array.isArray(dependencies) || dependencies.some(value => typeof value !== "string")) deny();
      pending.push(...dependencies as string[]);
    }
  }
}

type Entry = { child: Child; canonicalArgs: string; ownerRef?: string };
type Review = Extract<CommandCandidate, { kind: "review" }>;

function amount(cents: number) {
  return "A$" + (cents / 100).toLocaleString("en-AU", { minimumFractionDigits: cents % 100 ? 2 : 0 });
}

// A count is not an instruction to pick the first N rows. Establish a unique
// set across the whole portfolio, then preserve that observation's order.
function targets(op: Review, request: CommandRequest, now: number) {
  if (request.scope.kind === "business" && op.count === 1) return [request.scope.businessId];
  if (request.scope.kind !== "portfolio" || op.subject !== "decline" || !portfolioEnabled()) return [];
  const snapshot = readPortfolio(request.scope, now);
  if (snapshot.summary.declining !== op.count || snapshot.coverage.missing) return [];
  const rows = snapshot.rows.filter(row => row.status === "improving" || row.status === "review_due");
  return rows.length === op.count ? rows.map(row => row.businessId) : [];
}

export function compoundCommand(db: Database.Database, request: CommandRequest, now: number, conversationId: string,
  reviews?: ReviewContext, allocations?: AllocationContext) {
  if (!compoundsEnabled() || request.referenceId || request.modelSelection !== null) return;
  const result = resolveCommand(request);
  if (result.status !== "resolved" || result.operations.every(op => op.kind === "read")) return;
  const operations = result.operations;
  if (operations.length === 1 && !(operations[0].kind === "review" && (operations[0].count === 2 || operations[0].prerequisite))) return;
  const count = operations.reduce((n, op) => n + (op.kind === "review" ? op.count : 1), 0);
  if (count > 8) throw new CommandRejection(422, "split", "Please split this into up to eight requests.");
  const entries: Entry[] = [];
  const proposed = operations.filter(op => op.kind === "proposal");
  for (const op of operations) {
    const canonicalArgs = JSON.stringify(op);
    const entry = (): Entry => ({ canonicalArgs, child: { ordinal: entries.length, operationId: randomUUID(),
      dependsOn: [], operationType: op.kind, state: "blocked", output: "I can’t complete this request here. Check the selected scope and permissions." } });
    if (op.kind === "review") {
      const ids = targets(op, request, now);
      const ownerRef = reviews?.authority?.owner(reviews.request);
      if (!ids.length || !reviews?.authority || !ownerRef ||
          ids.some(id => !canReadReview(reviews, ownerRef, id) || !reviews.authority!.allows(ownerRef, id))) {
        const held = entry();
        held.child.output = "Choose the exact Businesses to investigate and check review permissions.";
        entries.push(held);
        continue;
      }
      for (const businessId of ids) {
        const item = entry();
        const { operationId } = item.child;
        try {
          const context = commandContext(new URLSearchParams({ kind: "business", id: businessId }));
          if (!("label" in context)) throw new CommandRejection(422, "clarify", "Choose an available Business.");
          const intent = { operationId, ownerRef, businessId, contextRevision: request.contextRevision ?? context.contextRevision,
            subject: op.subject, modelSelection: request.modelSelection };
          if (op.prerequisite) {
            item.canonicalArgs = JSON.stringify(intent);
            item.ownerRef = ownerRef;
            Object.assign(item.child, { operationType: "business_review", label: context.label, state: "waiting_approval",
              output: "Waiting for approval of the linked funding proposal." });
            entries.push(item);
            continue;
          }
          const binding = admitReview(db, intent, reviews.authority, now);
          item.canonicalArgs = binding.canonicalArgs;
          Object.assign(item.child, { operationType: "business_review", label: context.label, state: "received",
            output: "Received", jobId: binding.jobId });
          item.ownerRef = ownerRef;
        } catch (error) {
          if (!(error instanceof CommandRejection || error instanceof ScopeRejected)) throw error;
          item.child.output = error.ownerMessage;
        }
        entries.push(item);
      }
      continue;
    }
    const item = entry();
    if (op.kind === "read" && op.subject === "earnings" && !op.period) {
      const answer = readCommandFinance(request.scope, now);
      if (answer) Object.assign(item.child, { operationType: answer.operationType, state: answer.state,
        output: answer.output, answer });
    } else if (op.kind === "proposal" && op.subject === "operating-funds" && op.mode === "by") {
      if (op.source !== "wallet") {
        Object.assign(item.child, { operationType: "funding_source", state: "clarify", amountCents: op.amountCents,
          output: `Allocate ${amount(op.amountCents)} from your Owner wallet, or review another funding source? No funds have moved.` });
      } else if (allocations && request.scope.kind === "portfolio") {
        try {
          const proposal = prepareAllocation(allocations, request, op, now);
          item.ownerRef = proposal.ownerRef;
          item.canonicalArgs = JSON.stringify({ ownerRef: proposal.ownerRef, amountCents: op.amountCents });
          Object.assign(item.child, { operationType: proposal.operationType, state: proposal.state,
            proposalId: proposal.proposalId, amountCents: op.amountCents, output: `Review ${amount(op.amountCents)} from your Owner wallet.` });
        } catch (error) {
          if (!(error instanceof CommandRejection)) throw error;
          item.child.output = error.ownerMessage;
        }
      }
    }
    entries.push(item);
  }
  for (const { child, ownerRef } of entries) {
    if (child.state !== "waiting_approval") continue;
    const current = proposed.length === 1 && entries.find(e => e.child.proposalId && e.ownerRef === ownerRef);
    const chat = request.route.kind === "selected" ? request.route.conversationId : request.route.contextConversationId;
    const pending = !proposed.length && chat === conversationId && ownerRef && allocations &&
      fundingDecisionOwner(allocations) === ownerRef ? db.prepare<[string, string, string], { id: string }>(`
      SELECT o.id FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId
      WHERE t.conversationId=? AND json_extract(t.request,'$.scope')=? AND o.type='wallet_allocation'
        AND o.state IN ('needs_approval','review','shortfall','conflict')
        AND json_extract(o.canonicalArgs,'$.ownerRef')=? LIMIT 2`).all(chat, JSON.stringify(request.scope), ownerRef) : [];
    const prerequisite = (current ? current.child.operationId : undefined) ?? (pending.length === 1 ? pending[0].id : undefined);
    if (prerequisite) child.dependsOn = [prerequisite];
    else {
      child.state = "clarify";
      child.output = "Which funding proposal should this investigation wait for? No Job has started.";
    }
  }
  const children = entries.map(entry => entry.child);
  const answer: CommandAnswer = {
    version: 1, kind: "compound", operationType: "compound", state: "completed", observedAt: now,
    currency: "AUD", jobId: null, approvalId: null, rows: [], sources: [], next: [], children,
    coverage: { assessed: 0, missing: 0, total: 0 }, output: children.map(c => c.output).join("\n"),
  };
  return { entries, answer };
}

export function projectChildren(db: Database.Database, saved: CommandAnswer, original: Child[], access?: CommandAccess) {
  const children = original.map(child => {
    if (child.dependsOn.length) {
      const held = db.prepare<[string], { jobId: string | null; state: string; review: string; expiresAt: number | null }>(`
        SELECT o.jobId,o.state review,p.state,json_extract(e.payload,'$.expiresAt') expiresAt FROM cc_operations o
        JOIN cc_operations p ON p.id=json_extract(o.dependsOn,'$[0]')
        JOIN cc_events e ON e.operationId=p.id AND e.sequence=p.revision WHERE o.id=?`).get(child.operationId);
      if (held?.jobId) return { ...child, jobId: held.jobId, ...reviewActivity(db, child.operationId, access) };
      if (held?.review === "blocked") return { ...child, state: "blocked", output: "The investigation is no longer eligible. Check Business access and permissions." };
      if (!held || held.state === "cancelled" || held.state === "conflict" || held.state === "accepted" ||
          held.state === "review" && held.expiresAt !== null && held.expiresAt <= Date.now()) {
        return { ...child, state: "blocked", output: "Funding approval wasn’t confirmed. No investigation started." };
      }
    }
    if (child.jobId) return { ...child, ...reviewActivity(db, child.operationId, access) };
    if (child.proposalId) {
      const row = db.prepare<[string], { state: string }>("SELECT state FROM cc_operations WHERE id=?").get(child.operationId);
      const state = row?.state === "accepted" ? "unconfirmed" : row?.state ?? "unavailable";
      return { ...child, state };
    }
    return child;
  });
  return { ...saved, children, output: children.map(child => child.output).join("\n") };
}

export function recordChildren(db: Database.Database, turnId: string, entries: Entry[], now: number) {
  const operation = db.prepare(`INSERT INTO cc_operations(id,turnId,ordinal,type,canonicalArgs,dependsOn,state,revision,createdAt,updatedAt,jobId,proposalId)
    VALUES (?,?,?,?,?,?,?,1,?,?,?,?)`);
  const event = db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload)
    VALUES (?,?,1,?,?,?,1,'{}')`);
  for (const { child, canonicalArgs, ownerRef } of entries) {
    operation.run(child.operationId, turnId, child.ordinal, child.operationType, canonicalArgs,
      JSON.stringify(child.dependsOn), child.state, now, now, child.jobId ?? null, child.proposalId ?? null);
    event.run(randomUUID(), child.operationId, child.state, ownerRef ?? "chief-of-staff", now);
  }
}

// Called by confirmed allocation POSTs and the existing dashboard dispatcher only.
// The Chief writer serialises restarts and concurrent confirmations. A saved
// review must still pass the normal admission and dispatch checks.
export function reconcileDependentReviews(authority: ReviewAuthority | undefined, parent?: string) {
  if (!authority || !compoundsEnabled() || process.env.ARCHIPELAGO_COMMAND_CENTRE_LOCAL !== "1" ||
      process.env.ARCHIPELAGO_COMMAND_CENTRE_REVIEWS !== "1") return;
  const chief = "chief-of-staff";
  const candidates = `SELECT o.id,o.canonicalArgs,p.id AS parent,p.proposalId FROM cc_operations o
    JOIN cc_operations p ON p.id=json_extract(o.dependsOn,'$[0]') AND p.type='wallet_allocation'
    JOIN cc_turns t ON t.id=o.turnId JOIN cc_turns source ON source.id=p.turnId
    JOIN chief_conversations c ON c.id=t.conversationId
    WHERE o.type='business_review' AND o.state='waiting_approval' AND o.jobId IS NULL AND o.revision=1
      AND p.state IN ('accepted','completed') AND (? IS NULL OR p.id=?) AND c.archived=0
      AND t.conversationId=source.conversationId AND json_extract(t.request,'$.scope')=json_extract(source.request,'$.scope')
    ORDER BY o.rowid LIMIT 8`;
  const eligible = (db: Database.Database) => db.prepare<[string | null, string | null],
    { id: string; canonicalArgs: string; parent: string; proposalId: string }>(candidates).all(parent ?? null, parent ?? null);
  if (!readConversationAgent(chief, db => eligible(db).length)) return;
  withConversationAgent(chief, db => db.transaction(() => {
    for (const row of eligible(db)) {
      const intent = JSON.parse(row.canonicalArgs) as Parameters<typeof admitReview>[1];
      if (intent.operationId !== row.id || !row.proposalId || fundingHold(db, {
        ownerRef: intent.ownerRef, businessId: null, beneficiaryId: chief, commitmentId: row.proposalId,
      }) || !allocationCommitted(db, row.parent, intent.ownerRef)) continue;
      const at = Date.now();
      let binding;
      try { binding = admitReview(db, intent, authority, at); }
      catch (error) {
        if (!(error instanceof CommandRejection || error instanceof ScopeRejected)) throw error;
      }
      const state = binding ? "received" : "blocked";
      const changed = db.prepare(`UPDATE cc_operations SET canonicalArgs=?,jobId=?,state=?,revision=2,updatedAt=?
        WHERE id=? AND revision=1 AND state='waiting_approval' AND jobId IS NULL`)
        .run(binding?.canonicalArgs ?? row.canonicalArgs, binding?.jobId ?? null, state, at, row.id);
      if (changed.changes !== 1) throw Error("Review changed during admission.");
      db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload)
        VALUES (?,?,2,?,'chief-of-staff',?,2,'{}')`).run(randomUUID(), row.id, state, at);
    }
  }).immediate());
}
