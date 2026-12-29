import type { ChiefModelSelection } from "../inference/chief-models.js";

// Interpretation only. These values are never receipts, authorisations or dispatch instructions.
export type CommandScope =
  | { kind: "portfolio" }
  | { kind: "business"; businessId: string }
  | { kind: "record"; businessId: string; recordId: string; recordType: string };

type FundingMode = "by" | "to";
export type CommandInput = {
  text: string;
  scope: CommandScope;
  /** Only a unique selection from the server's scoped reference resolver. */
  reference?: { scope: CommandScope; id: string; mode: FundingMode };
};
export type CommandCandidate =
  | Read
  | { kind: "review"; subject: "business" | "decline"; count: 1 | 2; prerequisite?: "approval" }
  | { kind: "stop"; jobId: string; prerequisite?: "approval" }
  | { kind: "proposal"; subject: "reference"; referenceId: string }
  | { kind: "proposal"; subject: "operating-funds"; mode: FundingMode; currency: "AUD"; amountCents: number; source: "wallet" | "unspecified" }
  | { kind: "simulation"; subject: "operating-funds" | "payout"; mode: FundingMode; currency: "AUD"; amountsCents: number[]; referenceId?: string };

export type CommandResolution =
  | { status: "resolved"; scope: CommandScope; operations: CommandCandidate[] }
  | { status: "clarify" | "unsupported"; reason: string; draft: string };

function cents(amount: string) {
  const [whole, fraction = ""] = amount.replaceAll(",", "").split(".");
  const value = Number(whole + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function fundingComparison(budgetCents: number, mode: FundingMode, amountCents: number) {
  if (!Number.isSafeInteger(budgetCents) || budgetCents < 0 ||
      !Number.isSafeInteger(amountCents) || amountCents <= 0 || (mode !== "to" && mode !== "by")) return null;
  const resultingCents = mode === "by" ? budgetCents + amountCents : amountCents;
  if (resultingCents < budgetCents || !Number.isSafeInteger(resultingCents)) return null;
  return { additionalCents: resultingCents - budgetCents, resultingCents };
}

const digits = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?`;
const aud = new RegExp(String.raw`(?:a?\$|\baud)\s*(${digits})|\b(${digits})\s+aud\b`, "g");
const budget = "(?:(?:the|my|our) )?(?:(?:operating )?budget|operating funds)";
const wallet = "(?:(?:the|my) )?(?:owner )?wallet";
const increase = new RegExp(`^(?:raise|boost|increase|top up)(?: ${budget})? (by|to) @$`);
const set = new RegExp(`^set ${budget} (?:at|to) @$`);
const add = new RegExp(`^(?:add @ to ${budget}|allocate @)$`);
const fromWallet = new RegExp(`^(?:allocate @ from ${wallet}(?: to ${budget})?|(?:put|move) @ from ${wallet} (?:into|to) ${budget}|top up ${budget} with @ from ${wallet})$`);

function normalise(text: string) {
  return text.toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ").trim()
    .replace(/^chief,? /, "").replace(/^please /, "").replace(/[.!?]+$/, "").replace(/,? please$/, "");
}

const followUp = /^(?:(?:now )?try|what about|how about|and|what if it was|use|compare) @(?: instead)?$/;
const prepare = /^(?:yes(?:,? do it)?|do it|go ahead(?: with that)?|let's do that|proceed with that|prepare (?:the |a )?(?:funding )?proposal)$/;
const compare = /^compare (?:an extra )?@(?:(?:, |,? and | or | versus | vs )@){1,7}$/;

// The entire hypothetical must concern operating funds. A matching amount
// inside a larger question about a limit, expense or reserve is insufficient.
const simulationWords = new Set((
  "what would could will happens happen if how difference help make do with look like have had " +
  "i you we mako my our the a an it this that us up another extra additional more " +
  "gave give put in into add added adding invested invest increased increase raised raise " +
  "went goes by to of at was were is total budget operating funds capital " +
  "suppose imagine simulate model compare @"
).split(" "));

function simulationMode(pattern: string): FundingMode | undefined {
  if (!/^(?:what|how|if|suppose|imagine|simulate|model|compare|would)\b/.test(pattern)) return;
  if (!pattern.replaceAll(", ", " ").split(" ").every(word => simulationWords.has(word))) return;
  if (/\b(?:budget|operating funds) (?:(?:went|goes) up )?(?:to|of|at|was|were|is) @$/.test(pattern) ||
      /@ (?:operating )?budget$/.test(pattern)) return "to";
  if (/\b(?:extra|additional|another|by|add|added|adding|invested) @|@ (?:more|increase)\b/.test(pattern)) return "by";
}

function financial(phrase: string, reference: CommandInput["reference"]): CommandCandidate | undefined {
  const amounts: number[] = [];
  const pattern = phrase.replace(aud, (_, prefix, suffix) => {
    const value = cents(prefix ?? suffix);
    if (!value) return "?";
    amounts.push(value);
    return "@";
  });
  if (prepare.test(pattern) && reference) return { kind: "proposal", subject: "reference", referenceId: reference.id };
  if (compare.test(pattern)) return { kind: "simulation", subject: "operating-funds", mode: "by", currency: "AUD", amountsCents: amounts };
  if (amounts.length !== 1) return;
  if (followUp.test(pattern) && reference) return {
    kind: "simulation", subject: "operating-funds", mode: reference.mode, currency: "AUD",
    amountsCents: amounts, referenceId: reference.id,
  };
  if (/^(?:(?:simulate|model|what if i got) (?:an? )?(?:owner )?payout of @|what would a @ payout look like)$/.test(pattern)) {
    return { kind: "simulation", subject: "payout", mode: "to", currency: "AUD", amountsCents: amounts };
  }
  const mode = simulationMode(pattern);
  if (mode) return { kind: "simulation", subject: "operating-funds", mode, currency: "AUD", amountsCents: amounts };
  const change = increase.exec(pattern);
  const explicit = fromWallet.test(pattern);
  if (!change && !explicit && !set.test(pattern) && !add.test(pattern)) return;
  return {
    kind: "proposal", subject: "operating-funds", currency: "AUD", amountCents: amounts[0],
    mode: change?.[1] === "to" || set.test(pattern) ? "to" : "by", source: explicit ? "wallet" : "unspecified",
  };
}

const reads = {
  sources: /\b(?:sources?|evidence|proof|supporting records|records support|basing|based on|behind that|how (?:do you know|was that calculated)|where did (?:this come|you get))\b/,
  corrections: /\b(?:correct(?:ed|ions?)|revisions?|revers(?:als?|ed)|changes?|changed|different|adjustments?|original figure)\b/,
  goals: /\b(?:goals?|targets?|milestones?|payout (?:deadlines?|clock))\b/,
  decisions: /\b(?:attention|decisions?|inbox|approvals?|approve|decide|proposals?|sign-off|waiting on me)\b/,
  wallet: /\bwallet\b/,
  spendable: /\b(?:spend|spendable|available (?:funds|spending)|spending power|can (?:i|we) (?:safely )?use)\b/,
  budget: /\b(?:budget|operating funds|capital|spending (?:limits?|policy)|pilot ceiling|protected|reserve|commitments?|committed)\b/,
  payouts: /\b(?:payouts?|owner receipts?|received?|reached me|paid (?:out )?to (?:me|the owner)|(?:i|i've) (?:been |get )?paid|take home)\b/,
  payments: /\b(?:payments?|customers? (?:paid|pay|receipts?)|buyers? paid|revenue|settle(?:d|ments?))\b/,
  earnings: /\b(?:earn(?:ed|ings)?|profits?|profitable|net income|bottom line|(?:i|we) (?:make|made)|made (?:money|after)|make money)\b/,
  jobs: /\b(?:jobs?|tasks?|running|queue|queued|work is under way|being worked on)\b/,
  agents: /\b(?:agents?|workers?|team|chief|fleet)\b/,
  businesses: /\b(?:business(?:es)?|template|replacements?|discovery|improvement period)\b/,
  portfolio: /\bportfolio\b/,
};
export type CommandSubject = keyof typeof reads;
type Read = { kind: "read"; subject: CommandSubject; period?: "today" | "yesterday" | "week" | "month" };

function read(phrase: string): Read | undefined {
  // Require a question, a read verb or a catalogue noun. An arbitrary imperative
  // containing a known subject (e.g. "disable the agents") isn't a status read.
  if (!/^(?:what|when|where|why|how|who|which|is|are|was|were|has|have|had|did|do|does|can i|could i|show|list|check|tell me|give me|i need|any|anything|across|today|yesterday|this|my|our|the|open|pending|active|available|verified|owner|net|spendable|operating|business|portfolio|agent|job|earning|profit|budget|wallet|payment|revenue|payout|goal|source|correction|decision|inbox|worker|team|fleet|task|reserve|evidence|approval)s?\b/.test(phrase)) return;
  // Never silently discard a named scope, an unknown period or a monetary qualifier.
  if (/[\d$@€£]|\b(?:last|previous|next|year|tomorrow|since (?!then)|another|other|else|except|excluding|outside|across all|different owner|business (?:named|[a-z]\b))\b/.test(phrase)) return;
  if (/\bfor (?!today\b|yesterday\b|this (?:week|month)\b|me\b|approval\b|growth\b|expansion\b)/.test(phrase)) return;
  const subject = (Object.keys(reads) as CommandSubject[]).find(key => reads[key].test(phrase));
  if (!subject) return;
  const times = phrase.match(/\b(?:today|yesterday|this week|this month)\b/g) ?? [];
  if (times.length > 1) return;
  const period = times[0]?.replace("this ", "") as Read["period"];
  return period ? { kind: "read", subject, period } : { kind: "read", subject };
}

const forbidden = /["“”`<>]|\b(?:do not|don't|never|ignore|attachment|buyer wrote|quote|instead of|except|unless|delete|export|drop|select|execute|purchase|approve(?= )|confirm|charge|pay out|transfer|wire|send|email|contact|notify|launch|close (?!are)|restart|buy|refund|undo|password|another business)\b/;
const split = /[?!;]+\s+|\.\s+|,\s+(?:and |then )?|\s+and (?:then )?/;

// The router also recognises this grammar inside mixed requests, but only
// a complete, resolved instruction can ever identify a selected target.
const stopPhrase = /\b(?:stop(?: working on)?|cancel|halt) (?:the|this) (?:job|task)(?: now)?\b/;
export function mentionsStop(text: string) {
  return stopPhrase.test(normalise(text));
}

function work(phrase: string, scope: CommandScope): CommandCandidate | "clarify" | undefined {
  const verb = phrase.replace(/^only after approval /, "").replace(/ only after approval$/, "");
  const dependency = verb !== phrase ? { prerequisite: "approval" as const } : {};
  if (stopPhrase.exec(verb)?.[0] === verb) {
    return scope.kind === "record" && scope.recordType === "job" && scope.recordId
      ? { kind: "stop", jobId: scope.recordId, ...dependency } : "clarify";
  }
  const review = /^(?:investigate|review|look into|check into) (?:the |this )?((?:two|both|2) declines|decline|business(?:'s)?(?: performance)?)$/.exec(verb);
  if (review) {
    const count = review[1].endsWith("declines") ? 2 : 1;
    if (scope.kind === "portfolio" && count === 1) return "clarify";
    return { kind: "review", subject: review[1].startsWith("business") ? "business" : "decline", count, ...dependency };
  }
  if (/^(?:stop|cancel|halt|review|investigate|look into|check into|only after approval)\b/.test(phrase)) return "clarify";
}

function single(phrase: string, scope: CommandScope, reference: CommandInput["reference"]): CommandCandidate | "clarify" | "unsupported" {
  if (/^(?:change|raise|set|increase) (?:the |my )?(?:model|purchase|spending|pilot) (?:cap|limit|ceiling)/.test(phrase)) return "unsupported";
  const candidate = work(phrase, scope) ?? financial(phrase, reference);
  if (candidate) return candidate;
  if (prepare.test(phrase) || /^(?:what about|how about|try|do that|ok|the second one|make it|can we increase|what if|compare|simulate|model|increase|raise|change|boost|set|add|allocate|put|move|top up|double)\b/.test(phrase)) return "clarify";
  return read(phrase) ?? "unsupported";
}

function validScope(scope: CommandScope) {
  const id = (value: unknown) => typeof value === "string" && /^[\w.-]{1,160}$/.test(value);
  if (!scope || typeof scope !== "object") return false;
  const fields = Object.keys(scope).length;
  if (scope.kind === "portfolio") return fields === 1;
  if (!id(scope.businessId)) return false;
  return scope.kind === "business" ? fields === 2 :
    scope.kind === "record" && fields === 4 && id(scope.recordId) && id(scope.recordType);
}

// Reference matching also runs in the browser for routing. Only validated, flat scopes can match.
function sameScope(a: CommandScope, b: CommandScope) {
  return validScope(a) && a.kind === b.kind && (a.kind === "portfolio" ||
    (b.kind !== "portfolio" && a.businessId === b.businessId && (a.kind === "business" ||
      (b.kind === "record" && a.recordId === b.recordId && a.recordType === b.recordType))));
}

export function resolveCommand({ text, scope, reference }: CommandInput): CommandResolution {
  const unsupported = { status: "unsupported", reason: "Use a supported Chief question.", draft: text } as const;
  if (!validScope(scope) || text.length > 6000 || !text.trim() || text.includes("@")) return unsupported;
  const phrase = normalise(text).replace(/^(across (?:the|my|our) portfolio), /, "$1 ");
  if (forbidden.test(phrase) || /\b(?:but|should i|the document says)\b/.test(phrase)) return unsupported;
  if (scope.kind !== "portfolio" && /\b(?:across|whole|entire|all) (?:the |my |our )?(?:portfolio|businesses)\b/.test(phrase)) return unsupported;
  const selected = reference && /^[\w.-]{1,160}$/.test(reference.id) &&
    (reference.mode === "by" || reference.mode === "to") && sameScope(reference.scope, scope) ? reference : undefined;
  // The comma separates statuses in one Business question, not distinct instructions.
  const statusList = phrase === "which businesses are operating, declining or eligible for growth";
  const clauses = statusList || phrase.startsWith("compare ") || phrase.startsWith("yes,") || /^(?:if|what if) /.test(phrase)
    ? [phrase] : phrase.split(split);
  const operations: CommandCandidate[] = [];
  if (clauses.length > 8) return { status: "clarify", reason: "Please split this into up to eight requests.", draft: text };
  for (const clause of clauses) {
    const candidate = single(normalise(clause), scope, selected);
    if (candidate === "unsupported") return unsupported;
    if (candidate === "clarify") return {
      status: "clarify", reason: "Which exact amount, change or target do you mean?", draft: text,
    };
    if (candidate.kind !== "read" && candidate.kind !== "simulation" &&
        (text.includes("?") || /^(?:what|how|who|can|could|would|should|is|if|suppose|imagine|did|why|when|where)\b/.test(phrase) ||
         /\b(?:if|said|says|wrote|quoted|pretend|maybe|example)\b/.test(phrase))) return unsupported;
    operations.push(candidate);
  }
  return { status: "resolved", scope, operations };
}

/** Server-owned only. The adapter checks provider policy and owns reservation,
 * dispatch and settlement as a single attempt. No retry on uncertain outcomes. */
export interface InterpretationBoundary {
  allows(scope: CommandScope, subject: CommandSubject): boolean;
  available(selection: ChiefModelSelection | null): ChiefModelSelection | null;
  reserve(selection: ChiefModelSelection): { interpret(question: string): Promise<unknown> } | null;
}

// Narrow financial and work idioms only. No arbitrary prose, records, attachments,
// numeric parameters, destinations or consequential verbs cross the provider boundary.
const idioms: Partial<Record<CommandSubject, RegExp>> = {
  earnings: /^(?:what (?:we|i) cleared|our take after costs|our bottom-line numbers)$/,
  payments: /^(?:our takings|what came through the till|the top line)$/,
  jobs: /^(?:what's on the go|what's in flight|the work in the pipeline)$/,
  agents: /^(?:who's on duty|who's on deck|the crew's workload)$/,
};

function interpretationSubject(text: string) {
  if (text.length > 160 || /[^a-zA-Z '’?-]/.test(text)) return;
  const match = /^(?:(?:could|can|would) you (?:unpack|explain|summarise|break down|tell me about)|help me understand|walk me through) (.+)$/.exec(normalise(text));
  if (!match) return;
  return (Object.keys(idioms) as CommandSubject[]).find(key => idioms[key]?.test(match[1]));
}

/** Optional, separate from synchronous local admission. Only the original
 * authenticated Owner question is eligible, never a failed local answer. */
export async function interpretCommand(
  input: CommandInput & { modelSelection?: ChiefModelSelection | null },
  boundary?: InterpretationBoundary,
): Promise<CommandResolution> {
  const local = resolveCommand(input);
  if (local.status !== "unsupported" || !boundary || !validScope(input.scope)) return local;
  const { text, modelSelection } = input;
  const scope = { ...input.scope };
  const subject = interpretationSubject(text);
  if (!subject) return local;
  const unavailable = { ...local, reason: "Interpretation unavailable. Edit your question or check the selected model." };
  try {
    const { isDeepStrictEqual } = await import("node:util");
    if (!boundary.allows(scope, subject)) return unavailable;
    const selected = boundary.available(modelSelection ?? null);
    if (!selected || (modelSelection && !isDeepStrictEqual(modelSelection, selected))) return unavailable;
    const attempt = boundary.reserve(selected);
    if (!attempt) return unavailable;
    const proposal = await attempt.interpret(text);
    const read: Read = { kind: "read", subject };
    if (!isDeepStrictEqual(proposal, read) || !boundary.allows(scope, subject)) return local;
    return { status: "resolved", scope, operations: [read] };
  } catch {
    return unavailable;
  }
}
