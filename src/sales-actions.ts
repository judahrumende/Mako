import type { SalesLead } from "./sales-store.js";
import { currentQuotePermission, freshAcceptanceReplies, liveQuotePermission, mayAcceptReply, mayClaimMessage, mayDraftQuote } from "./sales-policy.js";

export type LeadAction = "qualify" | "draft" | "repeat" | "invoice" | "link" | "demand-evidence" | "close";
export type MessageAction = "set-due-date" | "card-checkout" | "regenerate" | "replace" | "send" | "check-sent" |
  "mailbox-needed" | "blocked" | "review-correction" | "obsolete-terms" | "request-proof";
export type OrderAction = "prepare-renewal" | "wait-renewal" | "record-renewal" | "cancel" | "download" | "manual-correction" |
  "correct" | "outcome" | "delivery";
type PresentedMessage = SalesLead["messages"][number] & { staleOffer?: boolean; staleReplyAnchor?: boolean; reportNeedsReview?: boolean };
type PresentedOrder = SalesLead["orderHistory"][number] & {
  activeTerms?: string | null; renewalQuoteId?: string; renewalReplyId?: string; cancellation?: unknown;
};
export type PresentedLead = Omit<SalesLead, "messages" | "orderHistory"> & {
  messages: PresentedMessage[]; orderHistory: PresentedOrder[];
};
type OrderState = { state: string; cardReference?: string | null };
type Outcome = { orderId: string; kind: string };
type Options = {
  orders?: ReadonlyMap<string, OrderState>; outcomes?: readonly Outcome[];
  connected?: boolean; cardCheckoutEnabled?: boolean; suppressed?: boolean; demandEnabled?: boolean;
  now?: number;
};
export type SalesActions = {
  actions: LeadAction[]; messages: Record<string, MessageAction[]>; orders: Record<string, OrderAction[]>;
  replyIds: string[]; permissionExpired: boolean; senderRequired: boolean;
  stage: string; attention: [number, string, string] | null;
};

export function salesActions(lead: PresentedLead, options: Options = {}): SalesActions {
  const now = options.now ?? Date.now();
  const order = lead.orderId ? options.orders?.get(lead.orderId) : undefined;
  const bounce = lead.notices.some(item => item.kind === "bounce");
  const expired = lead.stage === "qualified" && !liveQuotePermission(lead, now);
  const last = lead.messages.at(-1);
  const revised = last?.id === lead.consentAfter && lead.replies.some(reply =>
    reply.receivedAt >= (last.sentAt ?? Infinity) && reply.id !== last.replyId);
  const actions: LeadAction[] = [];
  if (!options.suppressed && (lead.stage === "found" || expired || lead.stage === "qualified" &&
      (lead.messages.some(message => message.state === "sent") || !lead.consentSender))) actions.push("qualify");
  if (!bounce && mayDraftQuote(lead, false, Boolean(options.suppressed), now) && (!last || revised)) actions.push("draft");
  if (options.demandEnabled) actions.push("demand-evidence");
  if (lead.stage !== "declined") actions.push("close", "link");
  const replyIds = freshAcceptanceReplies(lead).map(reply => reply.id);
  const previous = lead.orderHistory.at(-1);
  const pending = previous && previous.issuedAt === null;
  const latest = lead.messages.at(-1);
  const freshRequest = latest?.state === "sent" && lead.replies.some(reply =>
    replyIds.includes(reply.id) && reply.receivedAt >= (latest.sentAt ?? Infinity) && reply.id !== latest.replyId);
  if (mayDraftQuote(lead, true, Boolean(options.suppressed), now) && !pending && freshRequest) actions.push("repeat");
  if (mayAcceptReply(lead, Boolean(options.suppressed)) && replyIds.length &&
      (!pending || previous.activeTerms !== null)) actions.push("invoice");
  const messages: Record<string, MessageAction[]> = {};
  for (const message of lead.messages) {
    const flags: MessageAction[] = [];
    const state = message.orderId ? options.orders?.get(message.orderId)?.state : undefined;
    const claimable = mayClaimMessage(lead, message, Boolean(options.suppressed)) && !bounce &&
      (message.kind !== "delivery" || ["queued", "delivering"].includes(state ?? "")) &&
      (message.kind !== "correction" || state === "delivered");
    if (message.state === "draft" && !message.orderId && ["quote", "repeat"].includes(message.kind)) flags.push("set-due-date");
    if (message.state === "draft" && bounce) flags.push("blocked");
    else if (claimable) {
      if (options.cardCheckoutEnabled && message.kind === "invoice" && state === "awaiting_payment") flags.push("card-checkout");
      if ((message.kind === "delivery" || message.kind === "correction") && (message.reportNeedsReview || !message.reportDigest)) {
        flags.push(message.kind === "delivery" ? "regenerate" : "review-correction");
      } else if (message.kind === "quote" && !message.orderId &&
        !currentQuotePermission(lead, lead.lastSentId ?? null, now)) { /* Fresh permission is required. */ }
      else if (message.staleOffer || message.staleReplyAnchor) {
        flags.push("replace", options.connected ? "send" : "mailbox-needed");
      }
      else if (message.kind === "quote" && message.orderId &&
        !lead.orderHistory.some(row => row.orderId === message.orderId && "renewalQuoteId" in row && row.renewalQuoteId === message.id)) flags.push("obsolete-terms");
      else flags.push(options.connected ? "send" : "mailbox-needed");
      if (message.orderId && (!lead.consentSender || !liveQuotePermission(lead, now))) flags.push("request-proof");
    }
    if ((message.state === "unconfirmed" || message.state === "sending") && options.connected) flags.push("check-sent");
    messages[message.id] = flags;
  }
  const orders: Record<string, OrderAction[]> = {};
  for (const entry of lead.orderHistory) {
    const row = entry;
    const state = options.orders?.get(row.orderId)?.state;
    const flags: OrderAction[] = [];
    if (!row.cancellation) {
      if (!row.activeTerms && lead.stage !== "declined") flags.push(row.renewalReplyId ? "record-renewal" : row.renewalQuoteId ? "wait-renewal" : "prepare-renewal");
      if (row.issuedAt !== null) flags.push("cancel");
    }
    if (state === "delivered") {
      if (row.inputFingerprint) {
        flags.push("download");
        const buyer = lead.replies.find(reply => reply.id === row.replyId);
        if (lead.stage === "invoiced" && buyer?.from.toLowerCase() === lead.email) flags.push("manual-correction");
      }
      const correction = options.outcomes?.filter(item => item.orderId === row.orderId &&
        ["correction", "resolved"].includes(item.kind)).at(-1);
      if (correction?.kind === "correction") flags.push("correct");
      flags.push("outcome");
    }
    if (lead.stage === "invoiced" && ["queued", "delivering"].includes(state ?? "") &&
      !lead.messages.some(message => message.orderId === row.orderId && message.kind === "delivery")) flags.push("delivery");
    orders[row.orderId] = flags;
  }
  const attention = salesAttention(lead, order, bounce, expired);
  const stage = lead.notices.some(item => item.kind === "complaint") ? "Complaint · contact stopped"
    : lead.stage === "declined" ? "Closed"
    : lead.messages.some(message => ["sending", "unconfirmed"].includes(message.state)) ? "Send outcome unconfirmed"
    : bounce ? "Email bounced" : expired ? "Permission expired"
    : lead.stage === "invoiced" && order?.state === "reversed" ? "Payment reversed"
    : lead.messages.some(message => message.state === "draft") ? "Draft to review"
    : lead.orderId ? orderStage(order?.state) : lead.stage === "found" ? "Needs qualification"
    : lead.replies.length ? "Buyer replied" : last?.state === "sent" ? "Awaiting reply" : "Contact approved";
  return { actions, messages, orders, replyIds, permissionExpired: expired, senderRequired: !lead.consentSender, stage, attention };
}
const orderStages: Record<string, string> = { awaiting_payment: "Awaiting bank payment", paid: "Paid · report pending", queued: "Paid · report queued",
    delivering: "Delivery prepared", delivered: "Delivered", reversed: "Payment reversed" };
function orderStage(state?: string) {
  return orderStages[state ?? ""] ?? "Invoice issued";
}
function salesAttention(lead: SalesLead | PresentedLead, order: OrderState | undefined, bounce: boolean, expired: boolean): SalesActions["attention"] {
  if (lead.stage === "declined") return null;
  if (lead.messages.some(message => ["sending", "unconfirmed"].includes(message.state))) return [0, "Check unconfirmed email", "Check the original mailbox. Don’t resend this message."];
  if (bounce) return [1, "Review bounced email", "Check the delivery failure in the original mailbox. Further email is blocked."];
  if (expired) return [1, "Renew recipient permission", "Record current permission before further outreach."];
  if (order?.state === "reversed") return [1, "Review reversed payment", "Check the invoice before releasing any report."];
  if (lead.messages.some(message => message.state === "draft")) return [2, "Review email draft", "Check the exact message and recipient. Sending requires your approval."];
  if (lead.stage === "qualified" && lead.replies.length) return [3, "Review buyer reply", "Confirm any acceptance and comparable files before creating an invoice."];
  if (order?.state === "awaiting_payment") return [4, "Check bank settlement", "Work starts only after the matching bank receipt is confirmed."];
  if (lead.stage === "invoiced" && ["queued", "delivering"].includes(order?.state ?? "")) return [5, "Review report delivery", "Check verified report availability and the active bank receipt."];
  if (lead.stage === "found") return [6, "Qualify prospect", "Public information isn’t consent to contact."];
  if (lead.stage === "qualified" && !lead.messages.length) return [7, "Prepare offer", "Review the approved scope and the recipient’s permission."];
  return null;
}
