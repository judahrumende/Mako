import { requireChiefDispatch } from "../operating-mandate.js";
import { mailNotice, withdrawn } from "../sales-permission.js";
import { commercialMailAddressKey } from "../sales-retention.js";
import { readSales, salesEmail, type Inbound, type MailNotice } from "../sales-store.js";
import { businessEvidence } from "./business-mcp.js";
import type { SalesLease } from "../dispatch-lock.js";
import { object, text, date, read, save, businessSalesStatus, type Mailbox, type Settings } from "./business-sales-state.js";
import { activeMailbox } from "./business-sales-operations.js";
import { paid, readTool, finishPaid } from "./business-sales-dispatch.js";
import { costs } from "./business-sales-state.js";

export type BusinessInbound = Omit<Inbound, "account"> & (
  | { notice?: MailNotice["kind"]; failedRecipient?: never; withdrawal?: boolean }
  | { notice: "bounce" | "complaint"; failedRecipient: string; failedDraftId?: string; withdrawal?: never }
);
type Outgoing = { to: string; subject: string; body: string; messageId: string; replyId?: string; threadId?: string };

function matchesEnvelope(item: Record<string, unknown>, mailbox: Mailbox, input: Outgoing, failure?: string) {
  requireInbox(item, mailbox);
  if (input.threadId && item.thread_id !== input.threadId) return false;
  if ([item.cc, item.bcc, item.attachments].some(field => field != null && (!Array.isArray(field) || field.length))) return false;
  const labels = item.labels;
  if (!Array.isArray(labels) || !labels.includes("sent") || !labels.includes(input.messageId) ||
      labels.some(label => typeof label !== "string" || label !== failure && ["received", "blocked", "bounced", "complained", "spam", "unauthenticated"].includes(label) ||
        label.endsWith("@archipelago.local") && label !== input.messageId)) return false;
  return fromAddress(item.from) === mailbox.email && Array.isArray(item.to) && item.to.length === 1 &&
    fromAddress(item.to[0]) === input.to && item.subject === input.subject;
}

function matchesReceipt(item: Record<string, unknown>, mailbox: Mailbox, input: Outgoing, failure?: string) {
  if (!matchesEnvelope(item, mailbox, input, failure)) return false;
  const normalize = (value: string) => value.replace(/\r\n/g, "\n");
  return typeof item.text === "string" && normalize(item.text) === normalize(input.body);
}

export async function sendBusinessMail(lease: SalesLease, input: Outgoing & { sender: string; beforeSend: () => void; verifyBeforeSend?: () => Promise<void> }) {
  const mailbox = activeMailbox();
  if (mailbox.email !== input.sender) throw new Error("Use the approved sender mailbox.");
  const evidence = businessEvidence(mailbox.id);
  const common = { inbox_id: mailbox.id, text: input.body, labels: [input.messageId],
    headers: { "X-Archipelago-Message-ID": input.messageId } };
  return paid(lease, input.replyId ? "AGENT_MAIL_REPLY_TO_MESSAGE" : "AGENT_MAIL_SEND_MESSAGE", input.replyId ? {
    ...common, message_id: input.replyId, to: input.to, reply_all: false,
  } : {
    ...common, to: [input.to], subject: input.subject,
  }, { kind: "send", messageId: input.messageId, beforeSend: async () => {
    await input.verifyBeforeSend?.();
    input.beforeSend();
  }, mills: costs.send }, data => {
    const response = object(data);
    if (!matchesReceipt(response, mailbox, input)) throw new Error("The sent conversation identity is unconfirmed.");
    const receipt = { id: text(response.message_id), threadId: text(response.thread_id) };
    evidence?.record("verified", "Mail send");
    return receipt;
  });
}

export async function readBusinessThread(lease: SalesLease, threadId: string, record: (message: BusinessInbound) => void) {
  const mailbox = activeMailbox();
  const evidence = businessEvidence(mailbox.id);
  const result = object(await readTool(lease, "AGENT_MAIL_GET_THREAD", { inbox_id: mailbox.id, thread_id: threadId, limit: 100 }));
  requireInbox(result, mailbox);
  if (!Array.isArray(result.messages) || result.messages.length > 100 || result.next_page_token ||
      result.thread_id !== undefined && result.thread_id !== threadId) throw new Error("Invalid business conversation.");
  for (const value of result.messages) {
    const item = object(value);
    if (item.thread_id !== threadId) throw new Error("Invalid business conversation identity.");
    const message = inbound(item, mailbox);
    if (message) record(message);
  }
  evidence?.record("verified", "Mail request");
}

function fromAddress(value: unknown) {
  const address = text(value, 512).trim();
  const match = /^(?:[^"<>,@\r\n]|"(?:[^"\\\r\n]|\\[^\r\n])*")*<([^<>]+)>$/.exec(address);
  return (match?.[1] ?? address).toLowerCase();
}

function requireInbox(item: Record<string, unknown>, mailbox: Mailbox) {
  if (item.inbox_id !== undefined && item.inbox_id !== mailbox.id && item.inbox_id !== mailbox.email) {
    throw new Error("The provider returned a different business inbox.");
  }
}

function inbound(item: Record<string, unknown>, mailbox: Mailbox): BusinessInbound | null {
  requireInbox(item, mailbox);
  if (!Array.isArray(item.labels)) throw new Error("Cannot verify business message labels.");
  const failure = item.labels.includes("complained") ? "complaint" : item.labels.includes("bounced") ? "bounce" : undefined;
  if (item.labels.includes("sent")) {
    if (!failure) return null;
    if (item.labels.includes("received") || fromAddress(item.from) !== mailbox.email || !Array.isArray(item.to) || item.to.length !== 1 ||
        [item.cc, item.bcc].some(field => field != null && (!Array.isArray(field) || field.length))) {
      throw new Error("Cannot verify the original business message.");
    }
    return { id: text(item.message_id), threadId: text(item.thread_id), from: mailbox.email,
      notice: failure, subject: "", text: "", receivedAt: date(item.timestamp), failedRecipient: salesEmail(fromAddress(item.to[0])) };
  }
  if (!item.labels.includes("received") ||
      item.labels.some(label => ["spam", "blocked", "unauthenticated"].includes(String(label)))) return null;
  if (!Array.isArray(item.to) || !item.to.some(address => fromAddress(address) === mailbox.email)) {
    throw new Error("Cannot verify the business message recipient.");
  }
  const from = salesEmail(fromAddress(item.from));
  const subject = typeof item.subject === "string" ? item.subject : "Business enquiry";
  const notice = failure ?? mailNotice(from, subject, item.labels.includes("automated"));
  const body = item.extracted_text ?? item.text;
  const content = typeof body === "string" && body.trim() ? body : withdrawn(subject) ? subject : "";
  if (!content && !notice) throw new Error("Cannot verify the business message text.");
  const withdrawal = withdrawn(content) || withdrawn(subject);
  return { id: text(item.message_id), threadId: text(item.thread_id), from, notice, withdrawal,
    subject: subject.slice(0, 150), text: content.slice(0, 7900), receivedAt: date(item.timestamp) };
}

export async function checkBusinessMail(lease: SalesLease, force: boolean, record: (message: BusinessInbound) => void, draftId?: string) {
  const s = read();
  if (!businessSalesStatus().mailboxActive || !force && Date.now() - s.lastPoll < 15 * 60_000) return;
  requireChiefDispatch("agentMail");
  const mailbox = activeMailbox();
  const evidence = businessEvidence(mailbox.id);
  const cursor = s.cursor ?? { after: s.receivedThrough, before: new Date().toISOString() };
  save(lease, { ...s, lastPoll: Date.now(), cursor, pollError: false });
  try {
    const complete = await pollBusinessMail(lease, mailbox, cursor, record)
      .finally(() => recheckSentMessages(lease, mailbox, s.lastReceiptCheck, record, draftId));
    if (complete) evidence?.record("verified");
    return complete && !s.cursor;
  } catch (error) {
    save(lease, { ...read(), pollError: true });
    throw error;
  }
}

type PriorMail = { id: string; providerId: string | null; threadId: string | null; recipient: string; subject: string; body: string };

async function recheckSentMessages(lease: SalesLease, mailbox: Mailbox, after: string | undefined,
  record: (message: BusinessInbound) => void, draftId?: string) {
  const limit = 16;
  const history = readSales(db => {
    const query = `SELECT m.id,m.providerId,m.threadId,l.email AS recipient,m.subject,m.body
      FROM sales_messages m JOIN sales_leads l ON l.id=m.leadId
      WHERE m.account=? AND m.state IN ('sent','sending','unconfirmed')`;
    if (!draftId) return db.prepare<[string, string], PriorMail>(
      `${query} ORDER BY m.id<=?, m.id LIMIT 1`).all(mailbox.email, after ?? "");
    const buyer = db.prepare<[string], { email: string }>(`SELECT l.email FROM sales_messages m
      JOIN sales_leads l ON l.id=m.leadId WHERE m.id=? AND m.state='draft'`).get(draftId);
    if (!buyer?.email) throw new Error("Review the draft and original recipient before sending.");
    db.function("mail_key", commercialMailAddressKey);
    return db.prepare<[string, string, number], PriorMail>(`${query} AND mail_key(l.email)=? LIMIT ?`)
      .all(mailbox.email, commercialMailAddressKey(buyer.email), limit + 1);
  }) ?? [];
  if (history.length > limit) throw new Error("Review the buyer's message history before sending. Too many receipts to verify.");
  for (const sent of history) {
    if (!draftId) save(lease, { ...read(), lastReceiptCheck: sent.id });
    const outgoing = { to: sent.recipient, subject: sent.subject, body: sent.body,
      messageId: `${sent.id}@archipelago.local`, threadId: sent.threadId ?? undefined };
    if (!sent.providerId) {
      if (draftId) throw new Error("Check the unconfirmed message before sending.");
      await lookupReceipt(lease, mailbox, outgoing, record, "work");
      continue;
    }
    const full = object(await readTool(lease, "AGENT_MAIL_GET_MESSAGE", { inbox_id: mailbox.id, message_id: sent.providerId }));
    if (full.message_id !== sent.providerId || !sent.threadId || full.thread_id !== sent.threadId ||
        !Array.isArray(full.labels) || !full.labels.includes("sent")) throw new Error("Cannot verify the original business message.");
    const message = inbound(full, mailbox);
    if (message) record(message);
    if (draftId && (message || !matchesEnvelope(full, mailbox, outgoing))) {
      throw new Error("Review the original business message before further contact.");
    }
  }
}

async function pollBusinessMail(lease: SalesLease, mailbox: Mailbox, cursor: NonNullable<Settings["cursor"]>, record: (message: BusinessInbound) => void) {
  const result = object(await readTool(lease, "AGENT_MAIL_LIST_MESSAGES", {
    inbox_id: mailbox.id, labels: [], limit: 5, ascending: true,
    after: cursor.after, before: cursor.before, ...(cursor.pageToken ? { page_token: cursor.pageToken } : {}),
  }));
  if (!Array.isArray(result.messages) || result.messages.length > 5) throw new Error("Invalid business inbox page.");
  requireInbox(result, mailbox);
  let invalid = false;
  for (const value of result.messages) {
    let item, id;
    try {
      item = object(value);
      requireInbox(item, mailbox);
      id = text(item.message_id);
    } catch {
      invalid = true;
      continue;
    }
    const data = await readTool(lease, "AGENT_MAIL_GET_MESSAGE", { inbox_id: mailbox.id, message_id: id });
    let message;
    try {
      const full = object(data);
      if (full.message_id !== id || item.thread_id !== undefined && full.thread_id !== item.thread_id ||
          !Array.isArray(full.labels) || !full.labels.includes("received") && !full.labels.includes("sent")) {
        throw new Error("Cannot verify the received business message.");
      }
      message = inbound(full, mailbox);
    } catch {
      invalid = true;
      continue;
    }
    if (message) record(message);
  }
  if (invalid) throw new Error("Cannot verify the received business message.");
  const latest = read();
  const next = result.next_page_token == null || result.next_page_token === "" ? null : text(result.next_page_token, 8192);
  save(lease, { ...latest, pollError: false, cursor: next ? { ...cursor, pageToken: next } : null,
    receivedThrough: next ? latest.receivedThrough : new Date(date(cursor.before) - 1000).toISOString() });
  return !next;
}

async function lookupReceipt(lease: SalesLease, mailbox: Mailbox, input: Outgoing, record: (message: BusinessInbound) => void,
  purpose: "work" | "reconcile") {
  const result = object(await readTool(lease, "AGENT_MAIL_LIST_MESSAGES", {
    inbox_id: mailbox.id, labels: ["sent", input.messageId], limit: 2,
  }, purpose));
  requireInbox(result, mailbox);
  if (!Array.isArray(result.messages) || result.messages.length !== 1 || result.next_page_token) return null;
  const candidate = object(result.messages[0]);
  requireInbox(candidate, mailbox);
  const id = text(candidate.message_id);
  const item = object(await readTool(lease, "AGENT_MAIL_GET_MESSAGE", { inbox_id: mailbox.id, message_id: id }, purpose));
  const failure = ["complained", "bounced"].find(label => Array.isArray(item.labels) && item.labels.includes(label));
  if (item.message_id !== id || candidate.thread_id !== undefined && candidate.thread_id !== item.thread_id ||
      !matchesReceipt(item, mailbox, input, failure) || !matchesReceipt({ ...item, ...candidate }, mailbox, input, failure)) return null;
  if (failure) {
    const message = inbound(item, mailbox);
    if (message?.failedRecipient) record({ ...message, failedDraftId: input.messageId.split("@")[0] });
    return null;
  }
  return { id, threadId: text(item.thread_id) };
}

export async function confirmBusinessMail(lease: SalesLease, input: Outgoing, record: (message: BusinessInbound) => void) {
  const mailbox = activeMailbox();
  const evidence = businessEvidence(mailbox.id);
  const receipt = await lookupReceipt(lease, mailbox, input, record, "reconcile");
  if (!receipt) return null;
  evidence?.record("verified", "Mail request");
  const pending = read().pending;
  if (pending?.kind === "send" && pending.messageId === input.messageId) finishPaid(lease);
  return receipt;
}
