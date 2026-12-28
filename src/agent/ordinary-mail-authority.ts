import type Database from "better-sqlite3";
import { requiresCommercialMailReview } from "../sales.js";
import type { FileWorkScope } from "../state/conversation-files.js";
import { OrdinarySendBlocked } from "../state/ordinary-mail.js";
import type { LocalMailDraft } from "../state/conversation-mail.js";
import { ownerClause } from "../conversations/command-evidence.js";
import { ownerTaskEvidence } from "../conversations/delegation-records.js";

type Draft = LocalMailDraft & { threadId: string | null; jobId: string };

const commercial = /\b(?:sales?|sell(?:ing)?|prospects?|leads?|customers?|clients?|quotes?|quotations?|pricing|prices?|discounts?|offers?|proposals?|pitches?|invoices?|bill(?:ing)?|payment?s?|paid|settlements?|audits?|report[ -]?delivery|deliver(?:ing)?\b.{0,40}\breport|purchase(?:s)?|orders?|renewals?|remittance|campaigns?|bulk|mailing list|mass[ -]?mail|outreach|cold[ -]?email|marketing|promotions?|advertis(?:e|ing)|unsubscribe|opt[ -]?out|solicit(?:ation)?|fundrais(?:ing|e))\b|[$€£¥]\s*\d|\b(?:AUD|USD|GBP|EUR)\s+\d/i;
const sensitive = /\b(?:passwords?|passcodes?|credentials?|(?:api|private|access)[ -]?keys?|secret(?:s)?|impersonat(?:e|ion)|pretend|spoof|mislead|wire[ -]?transfer|bank[ -]?(?:details|account)|credit[ -]?card|attachments?)\b/i;
const uncertain = /\b(?:draft[ -]?only|only (?:prepare|draft|write|compose)|(?:do not|don't|never|not to|without)\s+(?:send|reply|email|contact)|(?:before|until) (?:approval|approved)|ask (?:me|the owner)|(?:if|when) (?:approved|authorized)|review (?:before|first)|for (?:my|owner|your) (?:review|approval)|pending approval|approval (?:required|needed))\b/i;
const action = /(?:^|[.!?;\n]\s*|\b(?:please|then|and|to|you)\s+)(?:send|email|mail|reply|respond|notify|write back)\b/i;
const prepareOnly = /\b(?:draft|prepare|compose|write(?! back\b))\b/i;
const routinePurpose = /\b(?:confirm(?:ing|ation)?|schedul(?:e|ing)|reschedul(?:e|ing)|meeting|appointment|availability|minutes|agenda|delivery|arrival|pickup|collection|logistics|status|updates?|reminder|deadline|thank(?:s|ing)?|acknowledg(?:e|ment|ing)|office|administrative|coordination|arrangements?|attendance|handover|progress|results?|question|clarification|follow[ -]?up)\b/i;
const addresses = (value: string) => value.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [];

function taskAllowsSend(text: string, draft: Draft) {
  if (ownerClause(text) !== text.trim() || !action.test(text) || !routinePurpose.test(text) || uncertain.test(text) || commercial.test(text) || sensitive.test(text) ||
    prepareOnly.test(text) && !/\b(?:and|then)\s+send\b/i.test(text) && !/\bsend (?:the |this )?draft\b/i.test(text)) return false;
  const recipients = [...new Set(addresses(text).map(value => value.toLowerCase()))];
  if (recipients.length) return recipients.length === 1 && recipients[0] === draft.to;
  return Boolean(draft.threadId && text.includes(draft.threadId));
}

export function requireOrdinaryMailAuthority(db: Database.Database, scope: FileWorkScope, mailbox: string, draft: Draft,
  reply: { participants: string[]; text: string } = { participants: [], text: "" }, assignedTask?: string) {
  const authority = ownerTaskEvidence(db, scope);
  const tasks = authority?.tasks ?? [];
  const content = [...tasks, assignedTask ?? "", draft.subject, draft.body, reply.text].join("\n");
  for (const recipient of new Set([draft.to, ...reply.participants.filter(address => address !== mailbox)])) {
    if (requiresCommercialMailReview(mailbox, recipient, draft.threadId, content)) {
      throw new OrdinarySendBlocked("Use the existing commercial sales or paid report review workflow for this mail.");
    }
  }
  if (!authority || !tasks.every(task => taskAllowsSend(task, draft)) ||
    (draft.jobId !== scope.jobId && !tasks.some(task => task.includes(draft.id)))) {
    throw new OrdinarySendBlocked("The current owner task does not clearly authorize sending this exact draft to its recipient or thread. Use owner review.");
  }
  if (assignedTask !== undefined && !taskAllowsSend(assignedTask, draft)) {
    throw new OrdinarySendBlocked("The assigned helper task does not clearly authorize sending this exact draft to its recipient or thread.");
  }
  if (commercial.test(content) || sensitive.test(content) || !routinePurpose.test(`${draft.subject}\n${draft.body}`) ||
    addresses(draft.subject + "\n" + draft.body).some(
    address => ![draft.to, mailbox].includes(address.toLowerCase()))) {
    throw new OrdinarySendBlocked("Mail intent is commercial, sensitive or ambiguous. Use the applicable owner review workflow.");
  }
  return authority.ownerTaskAt;
}
