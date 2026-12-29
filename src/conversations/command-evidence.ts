/** Free text is evidence, never a source of permissions. Apply before excerpting. */
export function minimiseEvidence(value: string, allowRecipient = false): string {
  const safe = value
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi, "[private key]")
    .replace(/\b(?:api[ _-]?key|access[ _-]?token|refresh[ _-]?token|client[ _-]?secret|password|passcode|authorization|secret|token)\b["']?\s*(?:[:=]|is\b)?\s*["']?(?:bearer\s+)?[^\s"',;<>}]+/gi, "[credential]")
    .replace(/\b(?:bearer\s+|sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9._~+/=-]+/gi, "[credential]")
    .replace(/\b(?:bsb|(?:bank\s+)?account(?:[ _-]?(?:no\.?|number))?|routing(?: number)?|card(?: number)?)\b["']?\s*[:=#]?\s*["']?\d[\d -]{3,}\d/gi, "[bank details]")
    .replace(/\b\d{3}-\d{3}\b|\b(?:\d[ -]?){13,19}\b/g, "[bank details]")
    .replace(/\b(?:buyer|customer|client)[ _-]?(?:id|number|ref)\b["']?\s*[:=#]?\s*["']?[\w.-]+/gi, "[customer]");
  return allowRecipient ? safe : safe.replace(/[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]");
}

/** Only the current request can narrow tool access. Never parse pasted material as an instruction. */
export function ownerClause(text: string) {
  return (text.trim().split(/[\r\n:“"‘`>]|(?:^|\s)'|\b(?:says|said|wrote|reads|asks|requested|demands)\s*[:,-]?\s+/i, 1)[0] ?? "").trim();
}

export function ownerDirection(text: string) {
  return ownerClause(text).replace(/^(?:(?:could|can|would) you\s+)?(?:please\s+)?/i, "").trim();
}

/** Keep JSON types and opaque references intact while removing sensitive text and mail headers. */
const stableDelegationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/i;

export function minimiseToolEvidence(raw: string, toolName?: string) {
  if (!/^\s*[\[{]/.test(raw)) return minimiseEvidence(raw);
  try {
    const parsed: unknown = JSON.parse(raw);
    const isDelegationResult = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).workerId === "string" &&
      typeof (parsed as Record<string, unknown>).state === "string";
    return JSON.stringify(parsed, function (key, value: unknown) {
      if (["mailbox", "from", "messageId"].includes(key)) return undefined;
      if (/^(?:apiKey|accessToken|refreshToken|clientSecret|password|passcode|authorization|secret|token|bsb|accountNumber|cardNumber|customerId|buyerId)$/i.test(key)) return "[private]";
      if (isDelegationResult && this === parsed && stableDelegationIdPattern.test(String(value)) &&
          ((toolName === "delegate_work" && key === "id") ||
           (toolName === "revise_delegated_work" && (key === "id" || key === "parentId")))) return value;
      return typeof value === "string" ? minimiseEvidence(value) : value;
    });
  } catch { return minimiseEvidence(raw); }
}
