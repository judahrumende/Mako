import { mentionsStop, resolveCommand, type CommandSubject } from "./command-resolver.js";

export const financeSubjects = new Set<CommandSubject>(["earnings", "payments", "spendable", "payouts", "goals"]);

// Recognition here can only block a legacy provider fallback. Admission resolves
// the complete instruction against the authenticated scope.
export function requiresReviewScope(text: string) {
  return mentionsStop(text) || /\b(?:(?:investigate|review|look into|check into) (?:this |the )?(?:(?:(?:two|both|2) )?declines?|business(?:['’]s)?(?: performance)?))(?=$|[.!?,;]| (?:and|only after approval|please)\b)/i
    .test(text.replace(/\s+/g, " "));
}

// Routing is independent of rollout flags and AI availability. It grants no authority.
// Even an incomplete amount, disabled capability or mixed request must not become a paid Job.
export function isLocalChiefQuestion(text: string): boolean {
  if (requiresReviewScope(text)) return true;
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
