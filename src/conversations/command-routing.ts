import { mentionsStop, resolveCommand, type CommandSubject } from "./command-resolver.js";

export const financeSubjects = new Set<CommandSubject>(["earnings", "payments", "spendable", "payouts", "goals"]);

export const cancel = /^(?:please )?(?:cancel|stop|halt) (?:that|it|those|these|the jobs|those jobs|both jobs)$/i;
export const position = /^(?:(?:cancel|stop|halt) )?(?:(?:the )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth)(?: one| job)?|both)$/i;
export const normal = (text: string) => text.trim().replace(/\s+/g, " ").replace(/[.!]+$/, "");

// This broad check is a one-way guard against dispatching an unresolved command.
// Only the full scoped resolver can admit a child.
export function requiresCompoundCommand(text: string) {
  const phrase = normal(text);
  if (mentionsStop(text) || cancel.test(phrase) || position.test(phrase) || /\bonly after approval\b/i.test(phrase)) return true;
  const result = resolveCommand({ text, scope: { kind: "business", businessId: "scope" } });
  return result.status === "resolved" && result.operations.some(op => op.kind === "review" || op.kind === "stop");
}

// Block ambiguous review and stop language from falling through to a paid Job.
// Exact admission still goes through the scoped resolver and selected operation.
export function requiresReviewScope(text: string) {
  return mentionsStop(text) || /\b(?:(?:investigate|review|look into|check into) (?:this |the )?(?:(?:(?:two|both|2) )?declines?|business(?:['’]s)?(?: performance)?))(?=$|[.!?,;]| (?:and|only after approval|please)\b)/i
    .test(text.replace(/\s+/g, " "));
}

// Routing is independent of rollout flags and AI availability. It grants no authority.
// Even an incomplete amount, disabled capability or mixed request must not become a paid Job.
export function isLocalChiefQuestion(text: string): boolean {
  if (requiresCompoundCommand(text)) return true;
  const result = resolveCommand({ text, scope: { kind: "portfolio" } });
  if (result.status === "resolved" && result.operations.some(op =>
      op.kind === "simulation" || op.kind === "proposal" ||
      (op.kind === "read" && (financeSubjects.has(op.subject) ||
        ["wallet", "businesses", "portfolio"].includes(op.subject))))) return true;
  const phrase = text.trim().toLowerCase().replace(/\s+/g, " ").replace(/^chief,? /, "").replace(/^please /, "");
  if (/^allocate\b/.test(phrase)) return true;
  if (/^(?:yes(?:,? do it)?|do it|go ahead(?: with that)?|let['’]s do that|proceed with that|prepare (?:the |a )?(?:funding )?proposal)[.!?]*$/.test(phrase)) return true;
  if (/^(?:what (?:would |will |could )?happen(?:s)? if i (?:gave|give) you|what if i (?:gave|give) you)\b/.test(phrase)) return true;
  if (/^(?:what|how|which|who|when|show|check|list|tell me|give me|is|are|can i|could i|simulate|model|compare|if|would|suppose|imagine|try|increase|allocate|raise|boost|add|set|move|put|top up)\b/.test(phrase)) {
    return /\b(?:operating funds|wallet|earnings?|earned|spendable|profits?|payouts?|portfolio|businesses)\b/.test(phrase) ||
      /^(?:what if|what about|how about|compare|simulate|model|try|increase|allocate|raise|boost|top up)\b.*(?:[$€£]|\b(?:aud|usd|budget)\b)/.test(phrase);
  }
  return false;
}
