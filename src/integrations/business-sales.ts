import { randomUUID } from "node:crypto";
import { privateRead, privateWrite } from "../inference/chatgpt-session.js";
import { businessMcpCall, businessMcpConnected, type BusinessMcpTool } from "./business-mcp.js";
import { assertSalesLease, type SalesLease } from "../dispatch-lock.js";

const storage = "business-sales.json";
const costs = { search: 8, inbox: 2000, send: 2 };
type Mailbox = { id: string; email: string; expiresAt: number };
type Pending = { operation: string; mills: number };
type Settings = {
  market: string; enabled: boolean; allowanceMills: number; reservedMills: number;
  reportedMills?: number; unreportedCalls?: number;
  pending: Pending | null; mailbox: Mailbox | null; mailboxName: string | null;
  lastPoll: number; cursor: { after: string; before: string; pageToken?: string } | null;
  receivedThrough: string;
  pollError?: boolean;
};
export type BusinessInbound = { id: string; threadId: string; from: string; subject: string; text: string; receivedAt: number };
type Outgoing = { to: string; subject: string; body: string; messageId: string; replyId?: string; threadId?: string };

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid business tool response.");
  return Object.fromEntries(Object.entries(value));
}

function text(value: unknown, max = 1024): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) {
    throw new Error("Invalid business tool response.");
  }
  return value;
}

function date(value: unknown): number {
  const time = Date.parse(text(value));
  if (!Number.isFinite(time)) throw new Error("Invalid business tool timestamp.");
  return time;
}

function read(): Settings {
  const raw = privateRead(storage);
  if (raw) {
    const s = JSON.parse(raw);
    if (!s || typeof s.market !== "string" || typeof s.enabled !== "boolean" ||
        !Number.isSafeInteger(s.allowanceMills) || s.allowanceMills < 0 ||
        !Number.isSafeInteger(s.reservedMills) || s.reservedMills < 0 ||
        typeof s.receivedThrough !== "string" || !Number.isFinite(Date.parse(s.receivedThrough)) ||
        !Number.isSafeInteger(s.lastPoll)) throw new Error("Invalid saved business tool settings.");
    return s;
  }
  return { market: "Australia", enabled: false, allowanceMills: 0, reservedMills: 0, pending: null,
    mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date(Date.now() - 1000).toISOString() };
}

function save(lease: SalesLease, settings: Settings) {
  assertSalesLease(lease);
  privateWrite(storage, JSON.stringify(settings));
}

export function businessSalesStatus() {
  const s = read();
  const connected = businessMcpConnected();
  const active = !!s.mailbox && s.mailbox.expiresAt > Date.now();
  return { connected, enabled: s.enabled, market: s.market, allowanceMills: s.allowanceMills,
    reservedMills: s.reservedMills, reportedMills: s.reportedMills ?? 0, unreportedCalls: s.unreportedCalls ?? 0,
    pending: s.pending, email: s.mailbox?.email ?? null,
    expiresAt: s.mailbox?.expiresAt ?? null, mailboxActive: connected && active, mailboxPending: !!s.mailboxName && !s.mailbox,
    costs, lastPoll: s.lastPoll, pollError: s.pollError ?? false };
}

export function configureBusinessSales(lease: SalesLease, input: { market: unknown; enabled: unknown; allowance: unknown; approved: unknown }) {
  if (!businessMcpConnected()) throw new Error("Connect business tools first.");
  if (typeof input.market !== "string" || !/^[\p{L}\p{N} .,'-]{1,80}$/u.test(input.market.trim()) ||
      typeof input.enabled !== "boolean" || typeof input.allowance !== "string" ||
      !/^\d{1,3}(?:\.\d{1,2})?$/.test(input.allowance)) throw new Error("Enter a market and a valid USD allowance.");
  const amount = Math.round(Number(input.allowance) * 1000);
  const s = read();
  if (amount < s.reservedMills) throw new Error("Keep the allowance at or above already reserved costs.");
  if ((amount > s.allowanceMills || input.enabled && !s.enabled) && input.approved !== true) {
    throw new Error("Approve the business tool allowance and published rates.");
  }
  save(lease, { ...s, market: input.market.trim(), enabled: input.enabled, allowanceMills: amount });
  return businessSalesStatus();
}

async function paid(lease: SalesLease, tool: BusinessMcpTool, args: Record<string, unknown>, mills: number, operation: string) {
  const s = read();
  if (s.pending) throw new Error("Review the unresolved business tool operation before spending again.");
  if (s.reservedMills + mills > s.allowanceMills) throw new Error("The approved business tool allowance is exhausted.");
  save(lease, { ...s, reservedMills: s.reservedMills + mills, pending: { operation, mills } });
  const { data, chargeMills } = await businessMcpCall(tool, args);
  const latest = read();
  const overrun = Math.max(0, (chargeMills ?? mills) - mills);
  save(lease, { ...latest, reservedMills: latest.reservedMills + overrun,
    reportedMills: (latest.reportedMills ?? 0) + (chargeMills ?? 0),
    unreportedCalls: (latest.unreportedCalls ?? 0) + Number(chargeMills === null),
    enabled: overrun ? false : latest.enabled });
  if (overrun) throw new Error("The reported charge exceeded its reservation. Review provider costs before continuing.");
  return data;
}

async function readTool(lease: SalesLease, tool: BusinessMcpTool, args: Record<string, unknown>) {
  assertSalesLease(lease);
  if (read().pending?.operation === "Unexpected charge for inbox read") throw new Error("Review the unexpected inbox charge first.");
  const { data, chargeMills } = await businessMcpCall(tool, args);
  if (chargeMills) {
    const s = read();
    save(lease, { ...s, enabled: false, reservedMills: s.reservedMills + chargeMills,
      reportedMills: (s.reportedMills ?? 0) + chargeMills,
      pending: s.pending ?? { operation: "Unexpected charge for inbox read", mills: chargeMills } });
    throw new Error("The provider charged for an inbox read. Review business tool costs.");
  }
  return data;
}

export function businessInboxIdentity() {
  const s = read();
  return s.mailbox?.id ?? s.mailboxName ?? undefined;
}

function finishPaid(lease: SalesLease) {
  const s = read();
  save(lease, { ...s, pending: null });
}

export function acknowledgeBusinessCost(lease: SalesLease, approved: unknown) {
  const s = read();
  if (approved !== true) throw new Error("Confirm you checked the provider's usage records.");
  if (s.mailboxName && !s.mailbox && s.pending?.operation === "Create inbox") {
    throw new Error("Check the inbox provisioning result first.");
  }
  finishPaid(lease);
}

function mailboxValue(value: unknown): Mailbox {
  const data = object(value);
  const id = text(data.inbox_id);
  const email = text(data.email ?? data.inbox_id, 1024).split(".agentmail.to")[0] + ".agentmail.to";
  if (!/^[a-z0-9._+-]+@composio\.agentmail\.to$/i.test(email) || !id.startsWith(`${email}.`)) {
    throw new Error("Invalid managed inbox identity.");
  }
  const expiresAt = date(data.deactivate_at);
  return { id, email: email.toLowerCase(), expiresAt };
}

function activeMailbox() {
  const s = read();
  if (!businessMcpConnected() || !s.mailbox || s.mailbox.expiresAt <= Date.now()) {
    throw new Error("Connect or renew the business inbox.");
  }
  return s.mailbox;
}

export async function provisionBusinessInbox(lease: SalesLease, approved: unknown) {
  if (approved !== true) throw new Error("Approve the USD $2 one-month inbox charge.");
  const s = read();
  if (s.mailbox) throw new Error("Use the existing business inbox or renew it.");
  if (s.mailboxName || s.pending) throw new Error("Check the previous business tool operation first.");
  if (!businessMcpConnected() || s.reservedMills + costs.inbox > s.allowanceMills) throw new Error("Connect business tools and approve at least USD $2.");
  const name = `archipelago-${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  save(lease, { ...s, mailboxName: name });
  const mailbox = mailboxValue(await paid(lease, "AGENT_MAIL_CREATE_INBOX", {
    username: name, display_name: "Archipelago business", months: 1,
  }, costs.inbox, "Create inbox"));
  if (mailbox.email !== `${name}@composio.agentmail.to`) throw new Error("The requested inbox identity is unconfirmed.");
  save(lease, { ...read(), mailbox, pending: null });
  return businessSalesStatus();
}

export async function recoverBusinessInbox(lease: SalesLease) {
  const s = read();
  if (!s.mailboxName || s.mailbox && s.pending?.operation !== "Renew inbox") throw new Error("No unresolved business inbox request exists.");
  if (!s.mailbox && !s.pending) {
    save(lease, { ...s, mailboxName: null });
    return businessSalesStatus();
  }
  const result = object(await readTool(lease, "AGENT_MAIL_LIST_POD_INBOXES", { limit: 100 }));
  if (!Array.isArray(result.inboxes)) throw new Error("Invalid inbox list.");
  for (const value of result.inboxes) {
    const candidate = object(value);
    if (typeof candidate.inbox_id !== "string" || !candidate.inbox_id.startsWith(`${s.mailboxName}@composio.agentmail.to.`)) continue;
    const mailbox = mailboxValue(candidate);
    if (s.mailbox && mailbox.expiresAt <= s.mailbox.expiresAt) throw new Error("The provider has not confirmed the requested renewal.");
    save(lease, { ...s, mailbox, pending: null });
    return businessSalesStatus();
  }
  throw new Error("The provider has not confirmed the requested inbox. No second inbox will be created automatically.");
}

export async function renewBusinessInbox(lease: SalesLease, approved: unknown) {
  const s = read();
  if (approved !== true || !s.mailbox) throw new Error("Approve the USD $2 inbox renewal.");
  const mailbox = mailboxValue(await paid(lease, "AGENT_MAIL_EXTEND_INBOX", {
    inbox_id: s.mailbox.id, months: 1,
  }, costs.inbox, "Renew inbox"));
  if (mailbox.id !== s.mailbox.id || mailbox.expiresAt <= s.mailbox.expiresAt) throw new Error("The inbox renewal is unconfirmed.");
  save(lease, { ...read(), mailbox, pending: null });
  return businessSalesStatus();
}

export async function searchBusiness(lease: SalesLease, query: string) {
  const result = object(await paid(lease, "TAVILY_SEARCH", { query, search_depth: "basic", max_results: 8,
    include_answer: false, include_raw_content: false, include_images: false }, costs.search, "Search"));
  if (!Array.isArray(result.results)) throw new Error("Invalid business search results.");
  finishPaid(lease);
  return result.results.slice(0, 8).map(value => {
    const item = object(value);
    return { title: item.title, url: item.url, description: item.content };
  });
}

export function requireBusinessSendBudget() {
  const s = read();
  activeMailbox();
  if (s.pending || s.reservedMills + costs.send > s.allowanceMills) throw new Error("Review the business tool allowance before sending.");
}

export async function sendBusinessMail(lease: SalesLease, input: Outgoing) {
  const mailbox = activeMailbox();
  const common = { inbox_id: mailbox.id, text: input.body, labels: [input.messageId],
    headers: { "X-Archipelago-Message-ID": input.messageId } };
  const response = object(input.replyId ? await paid(lease, "AGENT_MAIL_REPLY_TO_MESSAGE", {
    ...common, message_id: input.replyId, to: input.to, reply_all: false,
  }, costs.send, `Send email ${input.messageId}`) : await paid(lease, "AGENT_MAIL_SEND_MESSAGE", {
    ...common, to: [input.to], subject: input.subject,
  }, costs.send, `Send email ${input.messageId}`));
  const receipt = { id: text(response.message_id), threadId: text(response.thread_id) };
  if (input.threadId && receipt.threadId !== input.threadId) throw new Error("The sent conversation identity is unconfirmed.");
  finishPaid(lease);
  return receipt;
}

export async function readBusinessThread(lease: SalesLease, threadId: string, record: (message: BusinessInbound) => void) {
  const mailbox = activeMailbox();
  const result = object(await readTool(lease, "AGENT_MAIL_GET_THREAD", { inbox_id: mailbox.id, thread_id: threadId, limit: 100 }));
  if (!Array.isArray(result.messages) || result.messages.length > 100) throw new Error("Invalid business conversation.");
  for (const value of result.messages) {
    const item = object(value);
    if (item.thread_id !== threadId) throw new Error("Invalid business conversation identity.");
    const message = inbound(item);
    if (message) record(message);
  }
}

function fromAddress(value: unknown) {
  const address = text(value, 512).trim();
  const match = /<([^<>]+)>$/.exec(address);
  return (match?.[1] ?? address).toLowerCase();
}

function inbound(value: unknown): BusinessInbound | null {
  const item = object(value);
  if (!Array.isArray(item.labels) || !item.labels.includes("received") ||
      item.labels.some(label => ["spam", "blocked", "unauthenticated", "bounced", "complained"].includes(String(label)))) return null;
  const from = fromAddress(item.from);
  const body = item.extracted_text ?? item.text;
  if (typeof body !== "string" || !body.trim()) return null;
  return { id: text(item.message_id), threadId: text(item.thread_id), from,
    subject: typeof item.subject === "string" ? item.subject.slice(0, 150) : "Business enquiry",
    text: body.slice(0, 7900), receivedAt: date(item.timestamp) };
}

export async function checkBusinessMail(lease: SalesLease, force: boolean, record: (message: BusinessInbound) => void) {
  const s = read();
  if (!businessSalesStatus().mailboxActive || !force && Date.now() - s.lastPoll < 15 * 60_000) return;
  const mailbox = activeMailbox();
  const cursor = s.cursor ?? { after: s.receivedThrough, before: new Date().toISOString() };
  save(lease, { ...s, lastPoll: Date.now(), cursor, pollError: false });
  try {
    await pollBusinessMail(lease, mailbox, cursor, record);
  } catch (error) {
    save(lease, { ...read(), pollError: true });
    throw error;
  }
}

async function pollBusinessMail(lease: SalesLease, mailbox: Mailbox, cursor: NonNullable<Settings["cursor"]>, record: (message: BusinessInbound) => void) {
  const result = object(await readTool(lease, "AGENT_MAIL_LIST_MESSAGES", {
    inbox_id: mailbox.id, labels: ["received"], limit: 5, ascending: true,
    after: cursor.after, before: cursor.before, ...(cursor.pageToken ? { page_token: cursor.pageToken } : {}),
  }));
  if (!Array.isArray(result.messages) || result.messages.length > 5) throw new Error("Invalid business inbox page.");
  for (const value of result.messages) {
    const item = object(value);
    const id = text(item.message_id);
    const full = object(await readTool(lease, "AGENT_MAIL_GET_MESSAGE", { inbox_id: mailbox.id, message_id: id }));
    if (full.message_id !== id) throw new Error("Invalid business message identity.");
    const message = inbound(full);
    if (message) record(message);
  }
  const latest = read();
  const next = typeof result.next_page_token === "string" && result.next_page_token ? text(result.next_page_token, 8192) : null;
  save(lease, { ...latest, pollError: false, cursor: next ? { ...cursor, pageToken: next } : null,
    receivedThrough: next ? latest.receivedThrough : new Date(date(cursor.before) - 1000).toISOString() });
}

export async function confirmBusinessMail(lease: SalesLease, input: Outgoing) {
  const mailbox = activeMailbox();
  const result = object(await readTool(lease, "AGENT_MAIL_LIST_MESSAGES", {
    inbox_id: mailbox.id, labels: ["sent", input.messageId], limit: 2,
  }));
  if (!Array.isArray(result.messages) || result.messages.length !== 1) return null;
  const id = text(object(result.messages[0]).message_id);
  const item = object(await readTool(lease, "AGENT_MAIL_GET_MESSAGE", { inbox_id: mailbox.id, message_id: id }));
  const normalize = (value: string) => value.replace(/\r\n/g, "\n").trim();
  if (item.message_id !== id || !Array.isArray(item.labels) || !item.labels.includes("sent") ||
      !item.labels.includes(input.messageId) || fromAddress(item.from) !== mailbox.email ||
      !Array.isArray(item.to) || item.to.length !== 1 || fromAddress(item.to[0]) !== input.to ||
      item.subject !== input.subject || typeof item.text !== "string" || normalize(item.text) !== normalize(input.body)) return null;
  const receipt = { id, threadId: text(item.thread_id) };
  if (input.threadId && receipt.threadId !== input.threadId) return null;
  if (read().pending?.operation === `Send email ${input.messageId}`) finishPaid(lease);
  return receipt;
}
