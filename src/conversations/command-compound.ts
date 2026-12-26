import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { readCommandFinance } from "./command-finance.js";
import type { CommandAnswer, CommandRequest } from "./command-records.js";
import { resolveCommand, type CommandCandidate } from "./command-resolver.js";

export const compoundsEnabled = () => process.env.ARCHIPELAGO_COMMAND_CENTRE_COMPOUND === "1";

type Child = {
  ordinal: number; operationId: string; operationType: string; state: string;
  output: string; dependsOn: string[]; answer?: CommandAnswer;
};
type Entry = { child: Child; canonicalArgs: string };

function amount(cents: number) {
  return "A$" + (cents / 100).toLocaleString("en-AU", { minimumFractionDigits: cents % 100 ? 2 : 0 });
}

function plan(candidate: CommandCandidate, ordinal: number, request: CommandRequest, now: number): Entry {
  const child = { ordinal, operationId: randomUUID(), dependsOn: [] as string[] };
  const canonicalArgs = JSON.stringify(candidate);
  if (candidate.kind === "read" && candidate.subject === "earnings" && !candidate.period) {
    const answer = readCommandFinance(request.scope, now);
    if (answer) return { canonicalArgs, child: { ...child, operationType: answer.operationType, state: answer.state,
      output: answer.output, answer } };
  }
  if (candidate.kind === "proposal" && candidate.subject === "operating-funds" && candidate.mode === "by") {
    return { canonicalArgs, child: { ...child, operationType: "funding_source", state: "clarify",
      output: `Allocate ${amount(candidate.amountCents)} from your Owner wallet, or review another funding source? No funds have moved.` } };
  }
  return { canonicalArgs, child: { ...child, operationType: candidate.kind, state: "blocked",
    output: "I can’t complete this request here. Check the selected scope and permissions." } };
}

export function compoundCommand(request: CommandRequest, now: number) {
  if (!compoundsEnabled() || request.referenceId || request.modelSelection !== null) return;
  const result = resolveCommand(request);
  if (result.status !== "resolved" || result.operations.length < 2 || result.operations.every(op => op.kind === "read")) return;
  const entries = result.operations.map((op, index) => plan(op, index, request, now));
  const children = entries.map(entry => entry.child);
  const answer = {
    version: 1 as const, kind: "compound", operationType: "compound", state: "completed" as const, observedAt: now,
    currency: "AUD", jobId: null, approvalId: null, rows: [], sources: [], next: [], children,
    coverage: { assessed: 0, missing: 0, total: 0 }, output: children.map(c => c.output).join("\n"),
  };
  return { entries, answer };
}

export function recordChildren(db: Database.Database, turnId: string, entries: Entry[], now: number) {
  const operation = db.prepare(`INSERT INTO cc_operations(id,turnId,ordinal,type,canonicalArgs,dependsOn,state,revision,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,1,?,?)`);
  const event = db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload)
    VALUES (?,?,1,?,'chief-of-staff',?,1,'{}')`);
  for (const { child, canonicalArgs } of entries) {
    operation.run(child.operationId, turnId, child.ordinal, child.operationType, canonicalArgs,
      JSON.stringify(child.dependsOn), child.state, now, now);
    event.run(randomUUID(), child.operationId, child.state, now);
  }
}
