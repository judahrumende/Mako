import type { Lead, Message, SalesLead } from "./sales-store.js";

export function liveQuotePermission(lead: Lead, now = Date.now()) {
  return Boolean(lead.consentAt && lead.consentAt <= now &&
    (lead.consentExpiresAt ?? lead.consentAt + 30 * 86_400_000) > now);
}

export function currentQuotePermission(lead: Lead, priorId: string | null, now = Date.now()) {
  return liveQuotePermission(lead, now) && Boolean(lead.email && lead.consent && lead.consentSender &&
    lead.consentBasis && lead.consentRequestedAt) && lead.consentAfter === priorId;
}


export function mayDraftQuote(lead: Lead, repeat: boolean, suppressed: boolean, now = Date.now()) {
  return lead.stage === (repeat ? "invoiced" : "qualified") && Boolean(lead.email && lead.consentAt) &&
    !suppressed && (repeat || liveQuotePermission(lead, now));
}

export function mayClaimMessage(lead: Lead, message: Message, suppressed: boolean): lead is Lead & { email: string } {
  const orderDraft = lead.stage === "invoiced" && (message.orderId !== null || message.repeatOffer !== null);
  return message.state === "draft" && message.kind !== "unknown" &&
    (lead.stage === "qualified" || orderDraft) && Boolean(lead.email && lead.consentAt) && !suppressed;
}

export function mayAcceptReply(lead: Lead, suppressed: boolean) {
  return ["qualified", "invoiced"].includes(lead.stage) && Boolean(lead.email && lead.consentAt) && !suppressed;
}

export function freshAcceptanceReplies(lead: SalesLead) {
  const previous = lead.orderHistory.at(-1);
  const priorReply = lead.replies.find(reply => reply.id === previous?.replyId);
  return lead.replies.filter(reply => !previous || (previous.issuedAt === null
    ? reply.id === previous.replyId
    : reply.receivedAt >= previous.acceptedAt && Boolean(priorReply && reply.receivedAt > priorReply.receivedAt)));
}
