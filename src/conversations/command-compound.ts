import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { prepareAllocation, type AllocationContext } from "./command-approval.js";
import { admitReview, reviewActivity, type ReviewContext } from "./command-execution.js";
import { readCommandFinance } from "./command-finance.js";
import { portfolioEnabled, readPortfolio } from "./command-portfolio.js";
import { CommandRejection, type CommandAnswer, type CommandRequest } from "./command-records.js";
import { resolveCommand, type CommandCandidate } from "./command-resolver.js";

export const compoundsEnabled = () => process.env.ARCHIPELAGO_COMMAND_CENTRE_COMPOUND === "1";

export type Child = {
  ordinal: number; operationId: string; operationType: string; state: string;
  output: string; dependsOn: string[]; answer?: CommandAnswer; jobId?: string; label?: string;
  proposalId?: string; amountCents?: number;
};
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

export function compoundCommand(db: Database.Database, request: CommandRequest, now: number,
  reviews?: ReviewContext, allocations?: AllocationContext) {
  if (!compoundsEnabled() || request.referenceId || request.modelSelection !== null) return;
  const result = resolveCommand(request);
  if (result.status !== "resolved" || result.operations.every(op => op.kind === "read")) return;
  const operations = result.operations;
  if (operations.length === 1 && !(operations[0].kind === "review" && operations[0].count === 2)) return;
  const count = operations.reduce((n, op) => n + (op.kind === "review" ? op.count : 1), 0);
  if (count > 8) throw new CommandRejection(422, "split", "Please split this into up to eight requests.");
  const entries: Entry[] = [];
  for (const op of operations) {
    const canonicalArgs = JSON.stringify(op);
    const entry = (): Entry => ({ canonicalArgs, child: { ordinal: entries.length, operationId: randomUUID(),
      dependsOn: [], operationType: op.kind, state: "blocked", output: "I can’t complete this request here. Check the selected scope and permissions." } });
    if (op.kind === "review") {
      const ids = targets(op, request, now);
      const ownerRef = reviews?.authority?.owner(reviews.request);
      if (!ids.length || !reviews?.authority || !ownerRef || op.prerequisite ||
          ids.some(id => !reviews.authority!.allows(ownerRef, id))) {
        const held = entry();
        held.child.output = "Choose the exact Businesses to investigate and check review permissions.";
        entries.push(held);
        continue;
      }
      for (const businessId of ids) {
        const item = entry();
        const { operationId } = item.child;
        try {
          const binding = admitReview(db, { operationId, ownerRef, businessId,
            subject: op.subject, modelSelection: request.modelSelection }, reviews.authority, now);
          item.canonicalArgs = binding.canonicalArgs;
          Object.assign(item.child, { operationType: "business_review", label: businessId, state: "received",
            output: "Received", jobId: binding.jobId });
          item.ownerRef = ownerRef;
        } catch (error) {
          if (!(error instanceof CommandRejection)) throw error;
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
  const children = entries.map(entry => entry.child);
  const answer: CommandAnswer = {
    version: 1, kind: "compound", operationType: "compound", state: "completed", observedAt: now,
    currency: "AUD", jobId: null, approvalId: null, rows: [], sources: [], next: [], children,
    coverage: { assessed: 0, missing: 0, total: 0 }, output: children.map(c => c.output).join("\n"),
  };
  return { entries, answer };
}

export function projectChildren(db: Database.Database, saved: CommandAnswer, original: Child[]) {
  const children = original.map(child => {
    if (child.jobId) return { ...child, ...reviewActivity(db, child.operationId) };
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
