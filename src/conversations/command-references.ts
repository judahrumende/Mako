import { resolveCommand } from "./command-resolver.js";
import type { CommandRequest } from "./command-records.js";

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

export function cancellationCommand(request: CommandRequest, now: number) {
  if (!cancel.test(normal(request.text)) || request.referenceId || request.modelSelection) return;
  return {
    version: 1 as const, kind: "clarification", operationType: "cancel_choice", state: "completed" as const,
    observedAt: now, currency: "AUD", output: "Choose a current Job in this chat to stop. No change was made.",
    choices: [], rows: [], sources: [], next: [], coverage: { assessed: 0, missing: 0, total: 0 }, jobId: null, approvalId: null,
  };
}
