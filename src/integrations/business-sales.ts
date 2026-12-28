import { randomUUID } from "node:crypto";
import { privateRead, privateWrite } from "../inference/chatgpt-session.js";
import { businessMcpCall, businessMcpConnected, connectBusinessMcp, type BusinessMcpTool } from "./business-mcp.js";
import { assertSalesLease, type SalesLease } from "../dispatch-lock.js";
import { admitRuntimeHostEffect, assertRuntimeHostPermitCurrent, hostEffectDigest, type HostEffectPermit } from "../continuity/host-coordinator.js";

const storage = "business-sales.json";
const costs = { search: 8, inbox: 2000, send: 2 };
const mailboxReadTools = new Set<BusinessMcpTool>([
  "AGENT_MAIL_LIST_POD_INBOXES", "AGENT_MAIL_GET_THREAD", "AGENT_MAIL_LIST_MESSAGES", "AGENT_MAIL_GET_MESSAGE",
]);
type Mailbox = { id: string; email: string; expiresAt: number };
type Pending = { mills: number } & (
  | { kind: "create"; name: string }
  | { kind: "renew"; inboxId: string }
  | { kind: "search"; query: string | null }
  | { kind: "send"; messageId: string }
  | { kind: "read-charge"; operationId?: string }
);
type MailboxRead = { operationId: string; digest: string; tool: BusinessMcpTool; startedAt: number; heldMills: number; state: "dispatched" | "uncertain" };
type Settings = {
  market: string; enabled: boolean; allowanceMills: number; reservedMills: number;
  reportedMills?: number; unreportedCalls?: number;
  unreportedReadCalls?: number;
  mailboxRead?: MailboxRead | null;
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

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function pendingLabel(pending: Pending) {
  switch (pending.kind) {
    case "create": return "Create inbox";
    case "renew": return "Renew inbox";
    case "search": return "Search";
    case "send": return `Send email ${pending.messageId}`;
    case "read-charge": return "Unexpected charge for inbox read";
  }
}

function parsePending(value: unknown, mailbox: Mailbox | null, mailboxName: string | null): Pending | null {
  if (value === null) return null;
  const p = object(value);
  if (!nonnegative(p.mills) || !p.mills) throw new Error("Review invalid saved operation costs.");
  const mills = p.mills;
  const legacy = !Object.hasOwn(p, "kind");
  const kind = !legacy ? p.kind : (p.operation === "Create inbox" ? "create" : p.operation === "Renew inbox" ? "renew" :
    p.operation === "Search" ? "search" : p.operation === "Unexpected charge for inbox read" ? "read-charge" :
    typeof p.operation === "string" && p.operation.startsWith("Send email ") ? "send" : null);
  switch (kind) {
    case "create":
      if (!mailbox && mailboxName && (legacy ? mailboxName : p.name) === mailboxName && mills === costs.inbox) return { kind: "create", name: mailboxName, mills };
      break;
    case "renew":
      if (mailbox && (legacy ? mailbox.id : p.inboxId) === mailbox.id && mills === costs.inbox) return { kind: "renew", inboxId: mailbox.id, mills };
      break;
    case "search":
      if (mills === costs.search) return { kind: "search", query: p.query == null ? null : text(p.query, 4096), mills };
      break;
    case "send":
      if (mailbox && mills === costs.send) return { kind: "send", messageId: text(
        legacy && typeof p.operation === "string" ? p.operation.slice("Send email ".length) : p.messageId), mills };
      break;
    case "read-charge": return { kind: "read-charge", mills,
      ...(p.operationId === undefined ? {} : { operationId: text(p.operationId, 300) }) };
  }
  throw new Error("Review invalid saved business tool operation before continuing.");
}

function parseMailboxRead(value: unknown): MailboxRead | null {
  if (value === undefined || value === null) return null;
  const saved = object(value);
  const operationId = text(saved.operationId, 300);
  if (!operationId.startsWith("business-mail-read:") || typeof saved.tool !== "string" ||
      !mailboxReadTools.has(saved.tool as BusinessMcpTool) || typeof saved.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(saved.digest) || !nonnegative(saved.startedAt) || !nonnegative(saved.heldMills) ||
      !["dispatched", "uncertain"].includes(String(saved.state))) {
    throw new Error("Review the unresolved mailbox read identity.");
  }
  return { operationId, digest: saved.digest, tool: saved.tool as BusinessMcpTool, startedAt: saved.startedAt,
    heldMills: saved.heldMills, state: saved.state as MailboxRead["state"] };
}

function read(): Settings {
  const raw = privateRead(storage);
  if (raw) {
    const s = object(JSON.parse(raw));
    if (typeof s.market !== "string" || typeof s.enabled !== "boolean" ||
        !nonnegative(s.allowanceMills) || !nonnegative(s.reservedMills) ||
        typeof s.receivedThrough !== "string" || !Number.isFinite(Date.parse(s.receivedThrough)) ||
        !nonnegative(s.lastPoll) ||
        (s.reportedMills !== undefined && !nonnegative(s.reportedMills)) ||
        (s.unreportedCalls !== undefined && !nonnegative(s.unreportedCalls)) ||
        (s.unreportedReadCalls !== undefined && !nonnegative(s.unreportedReadCalls)) ||
        (s.pollError !== undefined && typeof s.pollError !== "boolean")) throw new Error("Invalid saved business tool settings.");
    const mailboxName = s.mailboxName === null ? null : text(s.mailboxName);
    if (mailboxName && !/^archipelago-[a-f0-9]{16}$/.test(mailboxName)) throw new Error("Review the saved business inbox name.");
    const mailbox = s.mailbox === null ? null : (() => {
      const value = object(s.mailbox);
      const id = text(value.id), email = text(value.email);
      if (!/^[a-z0-9._+-]+@composio\.agentmail\.to$/i.test(email) || !id.startsWith(`${email}.`) ||
          (mailboxName && email !== `${mailboxName}@composio.agentmail.to`) ||
          !nonnegative(value.expiresAt)) throw new Error("Review the saved business inbox identity.");
      return { id, email, expiresAt: value.expiresAt };
    })();
    const cursor = s.cursor === null ? null : (() => {
      const value = object(s.cursor);
      const after = text(value.after), before = text(value.before);
      if (date(after) > date(before)) throw new Error("Review the saved inbox cursor.");
      return { after, before, ...(value.pageToken === undefined ? {} : { pageToken: text(value.pageToken, 8192) }) };
    })();
    const pending = parsePending(s.pending, mailbox, mailboxName);
    if (pending && pending.mills > s.reservedMills) throw new Error("Review the unresolved business tool reservation.");
    const mailboxRead = parseMailboxRead(s.mailboxRead);
    if (mailboxRead && (mailboxRead.heldMills > s.reservedMills ||
        pending && pending.kind !== "create" && pending.kind !== "renew")) {
      throw new Error("Review the unresolved mailbox read reservation.");
    }
    return { market: s.market, enabled: s.enabled, allowanceMills: s.allowanceMills, reservedMills: s.reservedMills,
      reportedMills: s.reportedMills, unreportedCalls: s.unreportedCalls, unreportedReadCalls: s.unreportedReadCalls,
      mailboxRead, pending, mailbox, mailboxName, lastPoll: s.lastPoll, cursor, receivedThrough: s.receivedThrough, pollError: s.pollError };
  }
  return { market: "Worldwide", enabled: false, allowanceMills: 0, reservedMills: 0, pending: null,
    mailbox: null, mailboxName: null, mailboxRead: null, lastPoll: 0, cursor: null, receivedThrough: new Date(Date.now() - 1000).toISOString() };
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
    pending: s.pending ? { operation: pendingLabel(s.pending), mills: s.pending.mills,
      ...(s.pending.kind === "read-charge" && s.pending.operationId ? { operationId: s.pending.operationId } : {}) } : null,
    mailboxReadPending: s.mailboxRead ? { operationId: s.mailboxRead.operationId, tool: s.mailboxRead.tool,
      startedAt: s.mailboxRead.startedAt, heldMills: s.mailboxRead.heldMills, state: s.mailboxRead.state } : null,
    unreportedReadCalls: s.unreportedReadCalls ?? 0, email: s.mailbox?.email ?? null,
    expiresAt: s.mailbox?.expiresAt ?? null, mailboxActive: connected && active, mailboxPending: !!s.mailboxName && !s.mailbox,
    costs, lastPoll: s.lastPoll, pollError: s.pollError ?? false,
    pollComplete: !!s.lastPoll && !s.cursor && !s.pollError };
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

async function paid<T>(lease: SalesLease, tool: BusinessMcpTool, args: Record<string, unknown>, pending: Pending,
  confirm: (data: unknown) => T, mailboxUpdate?: (result: T) => Mailbox, hostPermit?: HostEffectPermit) {
  const s = read();
  const mills = pending.mills;
  if (s.pending || s.mailboxRead) throw new Error("Review the unresolved business tool operation before spending again.");
  if (s.reservedMills + mills > s.allowanceMills) throw new Error("The approved business tool allowance is exhausted.");
  save(lease, { ...s, reservedMills: s.reservedMills + mills, pending,
    mailboxName: pending.kind === "create" ? pending.name : s.mailboxName });
  const window = pending.kind === "search" ? new Date().toISOString().slice(0, 10) : pending;
  const operationId = `business-tool:${hostEffectDigest({ tool, pending: window })}`;
  const digest = hostEffectDigest({ kind: "business-tool", tool, args, pending });
  const permit = hostPermit ?? await admitRuntimeHostEffect(operationId, digest);
  if (permit) await assertRuntimeHostPermitCurrent(permit);
  const { data, chargeMills } = await businessMcpCall(tool, args);
  if (permit) await assertRuntimeHostPermitCurrent(permit);
  const latest = read();
  const overrun = Math.max(0, (chargeMills ?? mills) - mills);
  save(lease, { ...latest, reservedMills: latest.reservedMills + overrun,
    reportedMills: (latest.reportedMills ?? 0) + (chargeMills ?? 0),
    unreportedCalls: (latest.unreportedCalls ?? 0) + Number(chargeMills === null),
    enabled: overrun ? false : latest.enabled });
  if (overrun) throw new Error("The reported charge exceeded its reservation. Review provider costs before continuing.");
  const result = confirm(data);
  const confirmed = read();
  save(lease, { ...confirmed, pending: null, mailbox: mailboxUpdate ? mailboxUpdate(result) : confirmed.mailbox });
  return result;
}

function accountReadCharge(lease: SalesLease, chargeMills: number | null, operationId?: string) {
  const s = read();
  const operation = operationId ? s.mailboxRead : null;
  if (operationId && operation?.operationId !== operationId) throw new Error("The original mailbox read identity is unavailable for charge accounting.");
  const heldMills = operation?.heldMills ?? 0;
  const baseReservedMills = s.reservedMills - heldMills;
  if (baseReservedMills < 0) throw new Error("The original mailbox read reservation is invalid.");
  if (chargeMills === null) {
    save(lease, { ...s, reservedMills: baseReservedMills, mailboxRead: operation ? null : s.mailboxRead,
      unreportedReadCalls: (s.unreportedReadCalls ?? 0) + 1 });
    return;
  }
  if (!chargeMills) {
    if (operation) save(lease, { ...s, reservedMills: baseReservedMills, mailboxRead: null });
    return;
  }
  const overrun = Math.max(0, chargeMills - heldMills);
  save(lease, { ...s, enabled: overrun ? false : s.enabled, reservedMills: baseReservedMills + chargeMills,
    reportedMills: (s.reportedMills ?? 0) + chargeMills,
    mailboxRead: null,
    pending: s.pending ?? { kind: "read-charge", mills: chargeMills, ...(operation ? { operationId: operation.operationId } : {}) } });
  throw new Error("The provider charged for an inbox read. Review business tool costs.");
}

function beginMailboxRead(lease: SalesLease, tool: BusinessMcpTool, args: Record<string, unknown>): MailboxRead {
  assertSalesLease(lease);
  if (!mailboxReadTools.has(tool)) throw new Error("This Composio operation is not a permitted mailbox read.");
  const s = read();
  if (s.pending && !(tool === "AGENT_MAIL_LIST_POD_INBOXES" && (s.pending.kind === "create" || s.pending.kind === "renew"))) {
    throw new Error("Review the unresolved business tool operation before reading the mailbox.");
  }
  if (s.mailboxRead) throw new Error("The previous mailbox read outcome needs reconciliation before another read.");
  const heldMills = s.allowanceMills - s.reservedMills;
  if (heldMills <= 0) throw new Error("The approved business tool allowance has no available amount to reserve for a mailbox read.");
  const operation: MailboxRead = { operationId: `business-mail-read:${randomUUID()}`,
    digest: hostEffectDigest({ kind: "business-mailbox-read", tool, args }), tool,
    startedAt: Date.now(), heldMills, state: "dispatched" };
  save(lease, { ...s, reservedMills: s.reservedMills + heldMills, mailboxRead: operation });
  return operation;
}

async function withMailboxRead<T>(lease: SalesLease, tool: BusinessMcpTool, args: Record<string, unknown>,
  run: (operation: MailboxRead) => Promise<T>): Promise<T> {
  const operation = beginMailboxRead(lease, tool, args);
  try {
    const permit = await admitRuntimeHostEffect(operation.operationId, operation.digest);
    if (permit) await assertRuntimeHostPermitCurrent(permit);
    const result = await run(operation);
    if (permit) await assertRuntimeHostPermitCurrent(permit);
    return result;
  } catch (error) {
    const latest = read();
    if (latest.mailboxRead?.operationId === operation.operationId) {
      save(lease, { ...latest, mailboxRead: { ...latest.mailboxRead, state: "uncertain" } });
    }
    throw error;
  }
}

async function readTool(lease: SalesLease, tool: BusinessMcpTool, args: Record<string, unknown>) {
  return withMailboxRead(lease, tool, args, async operation => {
    const { data, chargeMills } = await businessMcpCall(tool, args);
    accountReadCharge(lease, chargeMills, operation.operationId);
    return data;
  });
}

export async function connectBusinessSales(lease: SalesLease, key: string) {
  assertSalesLease(lease);
  const s = read();
  if (s.pending?.kind === "read-charge" || s.mailboxRead) throw new Error("Review the unresolved business tool operation first.");
  const expectedInbox = s.mailbox?.id ?? s.mailboxName;
  if (expectedInbox) {
    await withMailboxRead(lease, "AGENT_MAIL_LIST_POD_INBOXES", { expectedInbox }, operation =>
      connectBusinessMcp(key, { expectedInbox, accountRead: charge => accountReadCharge(lease, charge, operation.operationId) }));
  } else {
    await connectBusinessMcp(key);
  }
  return businessSalesStatus();
}

export function reconcileBusinessMailRead(lease: SalesLease, operationId: unknown, chargeMills: unknown, approved: unknown) {
  const s = read();
  if (approved !== true) throw new Error("Confirm you checked the provider's usage records before reconciling the mailbox read.");
  const operation = s.mailboxRead;
  if (!operation || typeof operationId !== "string" || operation.operationId !== operationId) {
    throw new Error("The unresolved mailbox read identity does not match.");
  }
  if (!nonnegative(chargeMills) || chargeMills > 1_000_000_000) throw new Error("Enter the confirmed USD charge in mills.");
  const reservedMills = s.reservedMills - operation.heldMills + chargeMills;
  if (reservedMills < 0) throw new Error("The mailbox read reservation is invalid.");
  const overrun = chargeMills > operation.heldMills;
  save(lease, { ...s, enabled: overrun ? false : s.enabled, reservedMills,
    reportedMills: (s.reportedMills ?? 0) + chargeMills, mailboxRead: null });
  if (overrun) throw new Error("The confirmed mailbox read charge exceeded its reservation. The business tools are paused for review.");
  return businessSalesStatus();
}

function finishPaid(lease: SalesLease) {
  const s = read();
  save(lease, { ...s, pending: null });
}

export function acknowledgeBusinessCost(lease: SalesLease, approved: unknown) {
  const s = read();
  if (approved !== true) throw new Error("Confirm you checked the provider's usage records.");
  if (s.pending?.kind === "create" || s.pending?.kind === "renew") {
    throw new Error("Check the inbox provisioning or renewal result first.");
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
  if (s.mailboxName || s.pending || s.mailboxRead) throw new Error("Check the previous business tool operation first.");
  if (!businessMcpConnected() || s.reservedMills + costs.inbox > s.allowanceMills) throw new Error("Connect business tools and approve at least USD $2.");
  const name = `archipelago-${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await paid(lease, "AGENT_MAIL_CREATE_INBOX", {
    username: name, display_name: "Mako business", months: 1,
  }, { kind: "create", name, mills: costs.inbox }, data => {
    const mailbox = mailboxValue(data);
    if (mailbox.email !== `${name}@composio.agentmail.to`) throw new Error("The requested inbox identity is unconfirmed.");
    return mailbox;
  }, mailbox => mailbox);
  return businessSalesStatus();
}

export async function recoverBusinessInbox(lease: SalesLease) {
  const s = read();
  if (!s.mailboxName || s.mailbox && s.pending?.kind !== "renew" ||
      !s.mailbox && s.pending && s.pending.kind !== "create") throw new Error("No unresolved business inbox request exists.");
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
    if (s.mailbox && (mailbox.id !== s.mailbox.id || mailbox.expiresAt <= s.mailbox.expiresAt)) throw new Error("The provider has not confirmed the requested renewal.");
    save(lease, { ...read(), mailbox, pending: null });
    return businessSalesStatus();
  }
  throw new Error("The provider has not confirmed the requested inbox. No second inbox will be created automatically.");
}

export async function renewBusinessInbox(lease: SalesLease, approved: unknown) {
  const s = read();
  if (approved !== true || !s.mailbox) throw new Error("Approve the USD $2 inbox renewal.");
  const prior = s.mailbox;
  await paid(lease, "AGENT_MAIL_EXTEND_INBOX", {
    inbox_id: s.mailbox.id, months: 1,
  }, { kind: "renew", inboxId: prior.id, mills: costs.inbox }, data => {
    const mailbox = mailboxValue(data);
    if (mailbox.id !== prior.id || mailbox.expiresAt <= prior.expiresAt) throw new Error("The inbox renewal is unconfirmed.");
    return mailbox;
  }, mailbox => mailbox);
  return businessSalesStatus();
}

export async function searchBusiness(lease: SalesLease, query: string) {
  return paid(lease, "TAVILY_SEARCH", { query, search_depth: "basic", max_results: 8,
    include_answer: false, include_raw_content: false, include_images: false }, { kind: "search", query, mills: costs.search }, data => {
    const result = object(data);
    if (!Array.isArray(result.results)) throw new Error("Invalid business search results.");
    return result.results.slice(0, 8).map(value => {
      const item = object(value);
      return { title: item.title, url: item.url, description: item.content };
    });
  });
}

export function requireBusinessSendBudget() {
  const s = read();
  activeMailbox();
  if (s.pending || s.mailboxRead || s.reservedMills + costs.send > s.allowanceMills) throw new Error("Review the business tool allowance before sending.");
}

export async function sendBusinessMail(lease: SalesLease, input: Outgoing, hostPermit?: HostEffectPermit) {
  const mailbox = activeMailbox();
  requireBusinessSendBudget();
  const operationId = `business-mail:${hostEffectDigest(input.messageId)}`;
  const digest = hostEffectDigest({ kind: "business-mail-send", ...input });
  const permit = hostPermit ?? await admitRuntimeHostEffect(operationId, digest);
  if (permit) await assertRuntimeHostPermitCurrent(permit);
  const common = { inbox_id: mailbox.id, text: input.body, labels: [input.messageId],
    headers: { "X-Archipelago-Message-ID": input.messageId } };
  return paid(lease, input.replyId ? "AGENT_MAIL_REPLY_TO_MESSAGE" : "AGENT_MAIL_SEND_MESSAGE", input.replyId ? {
    ...common, message_id: input.replyId, to: input.to, reply_all: false,
  } : {
    ...common, to: [input.to], subject: input.subject,
  }, { kind: "send", messageId: input.messageId, mills: costs.send }, data => {
    const response = object(data);
    const receipt = { id: text(response.message_id), threadId: text(response.thread_id) };
    if (input.threadId && receipt.threadId !== input.threadId) throw new Error("The sent conversation identity is unconfirmed.");
    return receipt;
  }, undefined, permit);
}

export async function readBusinessThread(lease: SalesLease, threadId: string, record: (message: BusinessInbound) => void, requireComplete = false) {
  const mailbox = activeMailbox();
  const result = object(await readTool(lease, "AGENT_MAIL_GET_THREAD", { inbox_id: mailbox.id, thread_id: threadId, limit: 100 }));
  if (!Array.isArray(result.messages) || result.messages.length > 100) throw new Error("Invalid business conversation.");
  if (requireComplete && (result.messages.length >= 100 || result.next_page_token || result.nextPageToken))
    throw new Error("The complete original conversation could not be verified.");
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
  // The reply tool has no subject input; sent-message readback supplies a
  // provider-managed subject. The unique operation label, sender, recipient,
  // thread and exact body still bind the read-back to this reply.
  const subjectMatches = input.replyId !== undefined || item.subject === input.subject;
  if (item.message_id !== id || !Array.isArray(item.labels) || !item.labels.includes("sent") ||
      !item.labels.includes(input.messageId) || fromAddress(item.from) !== mailbox.email ||
      !Array.isArray(item.to) || item.to.length !== 1 || fromAddress(item.to[0]) !== input.to ||
      !subjectMatches || typeof item.text !== "string" || normalize(item.text) !== normalize(input.body)) return null;
  const receipt = { id, threadId: text(item.thread_id) };
  if (input.threadId && receipt.threadId !== input.threadId) return null;
  const pending = read().pending;
  if (pending?.kind === "send" && pending.messageId === input.messageId) finishPaid(lease);
  return receipt;
}
