import { requireChiefDispatch, requireMandate, withUsdReservation } from "../operating-mandate.js";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnectionStatus } from "../connection-evidence.js";
import { privateRead, privateWrite } from "../inference/chatgpt-session.js";
import { publicSource, salesEmail } from "../sales-store.js";
import { withdrawn } from "../sales-permission.js";
import { businessEvidence, businessMcpCall, businessMcpConnected, connectBusinessMcp, currentBusinessExecution, inboxExecutionCharge, recoverBusinessKey,
  type BusinessMcpTool, type Execution } from "./business-mcp.js";
import { assertSalesLease, type SalesLease } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { fleetCopyMarker, requireExecutionHost } from "../state/fleet-state.js";

const storage = "business-sales.json";
const costs = { search: 8, inbox: 2000, send: 2 };
type Mailbox = { id: string; email: string; expiresAt: number };
type Pending = { mills: number } & (
  | { kind: "create"; name: string }
  | { kind: "renew"; inboxId: string }
  | { kind: "search"; query: string | null }
  | { kind: "send"; messageId: string }
  | { kind: "read-charge" }
  | { kind: "inbox-overrun" }
);
type InboxBill = Execution & { reserved: number; actual: number | null; recovered: boolean; mailboxId?: string; deferred?: true };
type Settings = {
  market: string; enabled: boolean; allowanceMills: number; reservedMills: number;
  confirmedByMonth: Record<string, number>;
  pendingCost?: { started: number; confirmedMills: number | null; logId?: string };
  reportedMills?: number; unreportedCalls?: number;
  unreportedReadCalls?: number;
  inboxBills: InboxBill[];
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

const operationLabels = {
  create: "Create inbox", renew: "Renew inbox", search: "Search", send: "Send email",
  "read-charge": "Unexpected charge for inbox read", "inbox-overrun": "Inbox charge above reservation",
} satisfies Record<Pending["kind"], string>;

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
    case "read-charge": return { kind: "read-charge", mills };
    case "inbox-overrun": return { kind: "inbox-overrun", mills };
  }
  throw new Error("Review invalid saved business tool operation before continuing.");
}

function inboxBills(value: unknown): InboxBill[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("Invalid inbox billing records.");
  const ids = new Set<string>();
  return value.map(item => {
    const bill = object(item);
    const logId = text(bill.logId, 256);
    if (ids.has(logId) || !nonnegative(bill.started) || !nonnegative(bill.finished) ||
        (bill.reserved !== 0 && bill.reserved !== costs.inbox) ||
        typeof bill.recovered !== "boolean" || (bill.recovered && bill.actual === null) ||
        (bill.deferred !== undefined && (bill.deferred !== true || !bill.recovered || !bill.reserved)) ||
        (bill.actual !== null && !nonnegative(bill.actual))) throw new Error("Invalid inbox billing record.");
    ids.add(logId);
    return { logId, sessionId: text(bill.sessionId, 256), started: bill.started, finished: bill.finished,
      mailboxId: bill.mailboxId === undefined ? undefined : text(bill.mailboxId),
      reserved: bill.reserved, actual: bill.actual, recovered: bill.recovered, deferred: bill.deferred };
  });
}

function confirmedCosts(value: unknown, reserved: number) {
  const months: Record<string, number> = {};
  for (const [month, mills] of Object.entries(value === undefined ? {} : object(value))) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !nonnegative(mills) || mills > reserved) {
      throw new Error("Invalid monthly business tool costs.");
    }
    months[month] = mills;
    reserved -= mills;
  }
  return months;
}

function pendingCost(value: unknown, pending: Pending | null, reserved: number) {
  if (value === undefined) return;
  const { started, confirmedMills, logId } = object(value);
  if (!pending || !nonnegative(started) || !Number.isFinite(new Date(started).getTime()) ||
      (confirmedMills !== null && (!nonnegative(confirmedMills) || confirmedMills > reserved))) {
    throw new Error("Invalid pending business tool cost.");
  }
  return { started, confirmedMills, logId: logId === undefined ? undefined : text(logId, 256) };
}

function confirmCost(s: Settings, started: number, mills: number) {
  const month = new Date(started).toISOString().slice(0, 7);
  s.confirmedByMonth[month] = (s.confirmedByMonth[month] ?? 0) + mills;
}

function read(): Settings {
  requireExecutionHost();
  return parseSettings(privateRead(storage));
}

function parseSettings(raw: string | undefined): Settings {
  if (raw !== undefined) {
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
    const hold = pendingCost(s.pendingCost, pending, s.reservedMills);
    const settledLimit = s.reservedMills - Math.max(pending?.mills ?? 0, hold?.confirmedMills ?? 0);
    return { market: s.market, enabled: s.enabled, allowanceMills: s.allowanceMills, reservedMills: s.reservedMills,
      reportedMills: s.reportedMills, unreportedCalls: s.unreportedCalls, unreportedReadCalls: s.unreportedReadCalls,
      confirmedByMonth: confirmedCosts(s.confirmedByMonth, settledLimit), pendingCost: hold,
      inboxBills: inboxBills(s.inboxBills),
      pending, mailbox, mailboxName, lastPoll: s.lastPoll, cursor, receivedThrough: s.receivedThrough, pollError: s.pollError };
  }
  return { market: "Australia", enabled: false, allowanceMills: 0, reservedMills: 0, pending: null, inboxBills: [], confirmedByMonth: {},
    mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date(Date.now() - 1000).toISOString() };
}

function save(lease: SalesLease, settings: Settings) {
  assertSalesLease(lease);
  if (!settings.pending && settings.pendingCost) {
    const { started, confirmedMills } = settings.pendingCost;
    if (confirmedMills !== null) confirmCost(settings, started, confirmedMills);
    delete settings.pendingCost;
  }
  const deferred = settings.inboxBills.filter(bill => bill.deferred);
  for (const bill of deferred) {
    // The sales lease forbids another purchase while one is pending. Only a verified, disjoint later execution rules this one out.
    if (settings.pending && !deferred.some(other => other.started > bill.finished)) continue;
    confirmCost(settings, bill.started, bill.reserved);
    delete bill.deferred;
  }
  const outstanding = settings.inboxBills.filter(bill => bill.actual === null || bill.deferred);
  const recovered = settings.inboxBills.filter(bill => bill.recovered && !bill.deferred).slice(-8);
  const reported = settings.inboxBills.filter(bill => bill.actual !== null && !bill.recovered).slice(-8);
  privateWrite(storage, JSON.stringify({ ...settings, inboxBills: [...outstanding, ...recovered, ...reported] }));
}

function requireBillingSpace(s: Settings, operation: "ordinary" | "verify-mailbox" = "ordinary") {
  const limit = operation === "verify-mailbox" ? 33 : 32;
  if (s.inboxBills.filter(bill => bill.actual === null).length >= limit) {
    throw new Error("Reconcile outstanding inbox charges before another request.");
  }
}

function inboxChargeReference({ sessionId, logId, started, finished }: Execution) {
  return createHash("sha256").update(JSON.stringify([sessionId, logId, started, finished])).digest("hex");
}

function financialEvidence(s: Settings) {
  const missing = s.inboxBills.filter(bill => bill.actual === null);
  const recovered = s.inboxBills.filter(bill => bill.recovered);
  return {
    confirmedByMonth: s.confirmedByMonth,
    reservedMills: s.reservedMills, reportedMills: s.reportedMills ?? 0,
    outstandingInboxCharges: missing.map(bill => ({
      reference: inboxChargeReference(bill), started: bill.started, reservedMills: bill.reserved,
    })),
    inboxReview: recovered.length ? createHash("sha256").update(JSON.stringify(recovered)).digest("hex") : null,
    unreportedCalls: (s.unreportedCalls ?? 0) + missing.filter(bill => bill.reserved > 0).length,
    pending: s.pending ? { operation: operationLabels[s.pending.kind], mills: s.pending.mills } : null,
    unreportedReadCalls: (s.unreportedReadCalls ?? 0) + missing.filter(bill => !bill.reserved).length,
  };
}

export const businessCostsFile = "business-costs.json";

function parseBusinessCosts(value: unknown): ReturnType<typeof financialEvidence> {
  const { reservedMills, reportedMills, unreportedCalls, unreportedReadCalls, inboxReview, outstandingInboxCharges,
    confirmedByMonth, pending } = object(value);
  const digest = (hash: unknown): hash is string => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash);
  if (!nonnegative(reservedMills) || !nonnegative(reportedMills) || !nonnegative(unreportedCalls) ||
      !nonnegative(unreportedReadCalls) || !Array.isArray(outstandingInboxCharges) ||
      (inboxReview !== null && !digest(inboxReview))) throw new Error("Invalid costs.");
  const references = new Set<string>();
  const charges = outstandingInboxCharges.map(item => {
    const { reference, started, reservedMills: held } = object(item);
    if (!digest(reference) || references.has(reference) || !nonnegative(started) ||
        (held !== 0 && held !== costs.inbox)) throw new Error("Invalid charge.");
    references.add(reference);
    return { reference, started, reservedMills: held };
  });
  const reads = charges.filter(charge => !charge.reservedMills).length;
  if (reads > unreportedReadCalls || charges.length - reads > unreportedCalls) throw new Error("Missing charges.");
  let hold = null;
  if (pending !== null) {
    const { operation, mills } = object(pending);
    if (typeof operation !== "string" || !Object.values(operationLabels).includes(operation) ||
        !nonnegative(mills) || !mills || mills > reservedMills) throw new Error("Invalid operation.");
    hold = { operation, mills };
  }
  return { confirmedByMonth: confirmedCosts(confirmedByMonth, reservedMills - (hold?.mills ?? 0)),
    reservedMills, reportedMills, outstandingInboxCharges: charges, inboxReview, unreportedCalls,
    pending: hold, unreportedReadCalls };
}

export function backupBusinessCosts(directory: string) {
  const marker = fleetCopyMarker(directory);
  if (marker) return readBusinessCosts(directory, marker);
  try {
    return parseBusinessCosts(financialEvidence(parseSettings(privateRead(storage, directory))));
  } catch {
    throw new Error("Invalid private Business tools costs. Check the original fleet.");
  }
}

function readBusinessCosts(directory: string, marker: string): ReturnType<typeof financialEvidence> {
  const raw = privateRead(businessCostsFile, directory);
  if (!raw) throw new Error("Missing Business tools costs.");
  try {
    const file = join(directory, marker);
    if (!lstatSync(file).isFile()) throw new Error("Invalid fleet manifest.");
    const { entries, version } = object(JSON.parse(readFileSync(file, "utf8")));
    const hash = createHash("sha256").update(raw).digest("hex");
    if (version !== 2 || !Array.isArray(entries) ||
        !entries.some(entry => entry.path === businessCostsFile && entry.kind === "file" && entry.sha256 === hash)) {
      throw new Error("Missing or mismatched cost digest.");
    }
    const evidence = parseBusinessCosts(JSON.parse(raw));
    if (JSON.stringify(evidence) !== raw) throw new Error("Noncanonical costs.");
    return evidence;
  } catch {
    throw new Error("Invalid Business tools costs.");
  }
}

export function businessSalesStatus(now = Date.now()) {
  const copy = fleetCopyMarker();
  const s = copy ? parseSettings(undefined) : read();
  const { confirmedByMonth, inboxReview, ...evidence } = copy ? readBusinessCosts(fleetDirectory(), copy) : financialEvidence(s);
  const current = new Date(now).toISOString().slice(0, 7);
  let monthlyMills = Math.max(evidence.reservedMills, evidence.reportedMills);
  let undatedMills = monthlyMills;
  for (const [month, mills] of Object.entries(confirmedByMonth)) {
    undatedMills -= mills;
    if (month < current) monthlyMills -= mills;
  }
  const connected = !copy && businessMcpConnected();
  const active = !!s.mailbox && s.mailbox.expiresAt > Date.now();
  return { connected, monthlyMills, undatedMills, enabled: s.enabled, market: s.market, allowanceMills: s.allowanceMills,
    ...evidence, inboxReview: inboxReview ?? undefined,
    pending: s.pending?.kind === "send" ? { operation: `Send email ${s.pending.messageId}`, mills: s.pending.mills } : evidence.pending,
    email: s.mailbox?.email ?? null,
    expiresAt: s.mailbox?.expiresAt ?? null, mailboxActive: connected && active, mailboxPending: !!s.mailboxName && !s.mailbox,
    costs, lastPoll: s.lastPoll, pollError: s.pollError ?? false };
}

export function businessInboxHealth(): ConnectionStatus | undefined {
  const { mailbox, pollError } = read();
  if (!mailbox) return;
  const result = businessEvidence(mailbox.id)?.status(mailbox.expiresAt <= Date.now());
  return result && pollError && result.state === "verified" ? { ...result, state: "unavailable" } : result;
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

type PaidAction = Exclude<Pending, { kind: "send" | "read-charge" | "inbox-overrun" }>
  | (Extract<Pending, { kind: "send" }> & { beforeSend: () => void });

async function paid<T>(lease: SalesLease, tool: BusinessMcpTool, args: Record<string, unknown>, pending: PaidAction,
  confirm: (data: unknown) => T, mailboxUpdate?: (result: T) => Mailbox) {
  const s = read();
  const mills = pending.mills;
  if (s.pending) throw new Error("Review the unresolved business tool operation before spending again.");
  if (pending.kind === "create" || pending.kind === "renew") requireBillingSpace(s);
  if (s.reservedMills + mills > s.allowanceMills) throw new Error("The approved business tool allowance is exhausted.");
  function checkAuthority() {
    const cost = { usdNanos: mills * 1_000_000 };
    if (pending.kind === "search") requireChiefDispatch("research", "tavily", cost);
    else requireChiefDispatch("agentMail", cost);
  }
  checkAuthority();
  const { data, chargeMills, execution } = await businessMcpCall(tool, args, () => withUsdReservation(businessSalesStatus, check => {
    checkAuthority();
    check(mills * 1_000_000);
    if (pending.kind === "send") pending.beforeSend();
    save(lease, { ...s, reservedMills: s.reservedMills + mills, pending,
      pendingCost: { started: Date.now(), confirmedMills: null },
      mailboxName: pending.kind === "create" ? pending.name : s.mailboxName });
  }), s.mailbox?.id);
  const latest = read();
  if (execution && (pending.kind === "create" || pending.kind === "renew")) {
    if (latest.inboxBills.some(bill => bill.logId === execution.logId)) {
      save(lease, { ...latest, unreportedCalls: (latest.unreportedCalls ?? 0) + 1 });
      throw new Error("Duplicate inbox billing log.");
    }
    if (latest.pendingCost) latest.pendingCost.logId = execution.logId;
    latest.inboxBills.push({ ...execution, reserved: mills, actual: chargeMills, recovered: false });
  } else if (chargeMills === null) {
    latest.unreportedCalls = (latest.unreportedCalls ?? 0) + 1;
  }
  const overrun = Math.max(0, (chargeMills ?? mills) - mills);
  if (latest.pendingCost && chargeMills !== null) latest.pendingCost.confirmedMills = mills + overrun;
  save(lease, { ...latest, reservedMills: latest.reservedMills + overrun,
    reportedMills: (latest.reportedMills ?? 0) + (chargeMills ?? 0),
    enabled: overrun ? false : latest.enabled });
  if (overrun) throw new Error("The reported charge exceeded its reservation. Review provider costs before continuing.");
  const result = confirm(data);
  const confirmed = read();
  save(lease, { ...confirmed, pending: null, mailbox: mailboxUpdate ? mailboxUpdate(result) : confirmed.mailbox });
  return result;
}

function mailboxExecution(s: Settings) {
  return currentBusinessExecution(s.inboxBills.filter(bill => bill.actual === null &&
    (bill.reserved > 0 || (bill.mailboxId !== undefined && bill.mailboxId === s.mailbox?.id))));
}

export async function reconcileInboxCost(lease: SalesLease, reference?: string) {
  assertSalesLease(lease);
  const s = read();
  const outstanding = s.inboxBills.filter(entry => entry.actual === null);
  const bill = reference === undefined
    ? mailboxExecution(s) ?? currentBusinessExecution(outstanding) ?? outstanding[0]
    : outstanding.find(entry => inboxChargeReference(entry) === reference);
  if (!bill) throw new Error("No identifiable inbox charge is ready for review.");
  const actual = await inboxExecutionCharge(bill);
  const overrun = Math.max(0, actual - bill.reserved);
  if (overrun && s.pending) throw new Error("Review the pending business tool operation first.");
  bill.actual = actual;
  bill.recovered = true;
  const legacyPurchase = !s.pendingCost && (s.pending?.kind === "create" || s.pending?.kind === "renew");
  if (overrun) {
    s.pendingCost = { started: bill.started, confirmedMills: bill.reserved + overrun, logId: bill.logId };
  } else if (bill.reserved && legacyPurchase) bill.deferred = true;
  else if (bill.reserved && s.pendingCost?.logId === bill.logId) s.pendingCost.confirmedMills = bill.reserved;
  else if (bill.reserved) confirmCost(s, bill.started, bill.reserved);
  save(lease, { ...s, reportedMills: (s.reportedMills ?? 0) + actual, reservedMills: s.reservedMills + overrun,
    enabled: overrun ? false : s.enabled,
    pending: overrun ? { kind: bill.reserved ? "inbox-overrun" : "read-charge", mills: overrun } : s.pending });
  return businessSalesStatus();
}

function accountReadCharge(lease: SalesLease, chargeMills: number | null, execution: Execution | null) {
  const s = read();
  if (execution && s.inboxBills.some(bill => bill.logId === execution.logId)) {
    save(lease, { ...s, unreportedReadCalls: (s.unreportedReadCalls ?? 0) + 1 });
    throw new Error("Duplicate inbox billing log.");
  }
  if (chargeMills === 0) return;
  if (execution) s.inboxBills.push({ ...execution, mailboxId: s.mailbox?.id, reserved: 0, actual: chargeMills, recovered: false });
  if (chargeMills === null) {
    if (!execution) s.unreportedReadCalls = (s.unreportedReadCalls ?? 0) + 1;
    save(lease, s);
    return;
  }
  if (!s.pending) s.pendingCost = { started: execution?.started ?? Date.now(), confirmedMills: chargeMills };
  save(lease, { ...s, enabled: false, reservedMills: s.reservedMills + chargeMills,
    reportedMills: (s.reportedMills ?? 0) + chargeMills,
    pending: s.pending ?? { kind: "read-charge", mills: chargeMills } });
  throw new Error("The provider charged for an inbox read. Review business tool costs.");
}

type MailRead = "AGENT_MAIL_GET_THREAD" | "AGENT_MAIL_LIST_MESSAGES" | "AGENT_MAIL_GET_MESSAGE" | "AGENT_MAIL_LIST_POD_INBOXES";

async function readTool(lease: SalesLease, tool: MailRead, args: Record<string, unknown>, purpose: "work" | "reconcile" = "work") {
  assertSalesLease(lease);
  const authorize = purpose === "reconcile" ? requireMandate : requireChiefDispatch;
  authorize("agentMail");
  const s = read();
  if (s.pending?.kind === "read-charge" || s.pending?.kind === "inbox-overrun") throw new Error("Review the unexpected inbox charge first.");
  requireBillingSpace(s);
  const { data, chargeMills, execution } = await businessMcpCall(tool, args, () => {
    if (tool === "AGENT_MAIL_LIST_POD_INBOXES") return authorize("agentMail");
    withUsdReservation(businessSalesStatus, check => {
      authorize("agentMail");
      check("mailbox-read");
    });
  }, s.mailbox?.id);
  accountReadCharge(lease, chargeMills, execution);
  return data;
}

export async function connectBusinessSales(lease: SalesLease, key: string) {
  assertSalesLease(lease);
  const s = read();
  const outstanding = mailboxExecution(s);
  if (outstanding) {
    await recoverBusinessKey(key, outstanding, () => requireChiefDispatch("agentMail"));
    return businessSalesStatus();
  }
  if (s.pending?.kind === "read-charge" || s.pending?.kind === "inbox-overrun") throw new Error("Review the unexpected inbox charge first.");
  const expectedInbox = s.mailbox ?? (s.mailboxName ? { name: s.mailboxName } : null);
  if (expectedInbox) requireBillingSpace(s, s.mailbox ? "verify-mailbox" : "ordinary");
  await connectBusinessMcp(key, expectedInbox ? {
    expectedInbox,
    beforeDispatch: () => requireChiefDispatch("agentMail"),
    accountRead: (charge, execution) => accountReadCharge(lease, charge, execution),
  } : undefined);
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
  if (s.mailboxName || s.pending) throw new Error("Check the previous business tool operation first.");
  if (!businessMcpConnected() || s.reservedMills + costs.inbox > s.allowanceMills) throw new Error("Connect business tools and approve at least USD $2.");
  const name = `archipelago-${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await paid(lease, "AGENT_MAIL_CREATE_INBOX", {
    username: name, display_name: "Archipelago business", months: 1,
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
  const result = object(await readTool(lease, "AGENT_MAIL_LIST_POD_INBOXES", { limit: 100 }, "reconcile"));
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
  const evidence = businessEvidence();
  return paid(lease, "TAVILY_SEARCH", { query, search_depth: "basic", max_results: 8,
    include_answer: false, include_raw_content: false, include_images: false }, { kind: "search", query, mills: costs.search }, data => {
    try {
      const result = object(data);
      if (!Array.isArray(result.results) || result.results.length > 8) throw new Error("Invalid business search results.");
      const items = result.results.map(value => {
        const item = object(value);
        return {
          title: text(item.title, 240),
          url: publicSource(item.url),
          description: item.content === undefined ? undefined : text(item.content, 1200),
        };
      });
      evidence?.record("verified");
      return items;
    } catch (error) {
      evidence?.record("unavailable");
      throw error;
    }
  });
}

export function requireBusinessSendBudget() {
  requireChiefDispatch("agentMail", { usdNanos: costs.send * 1_000_000 });
  const s = read();
  activeMailbox();
  if (s.pending || s.reservedMills + costs.send > s.allowanceMills) throw new Error("Review the business tool allowance before sending.");
}

export async function sendBusinessMail(lease: SalesLease, input: Outgoing & { sender: string; beforeSend: () => void }) {
  const mailbox = activeMailbox();
  if (mailbox.email !== input.sender) throw new Error("Use the approved sender mailbox.");
  const evidence = businessEvidence(mailbox.id);
  const common = { inbox_id: mailbox.id, text: input.body, labels: [input.messageId],
    headers: { "X-Archipelago-Message-ID": input.messageId } };
  return paid(lease, input.replyId ? "AGENT_MAIL_REPLY_TO_MESSAGE" : "AGENT_MAIL_SEND_MESSAGE", input.replyId ? {
    ...common, message_id: input.replyId, to: input.to, reply_all: false,
  } : {
    ...common, to: [input.to], subject: input.subject,
  }, { kind: "send", messageId: input.messageId, beforeSend: input.beforeSend, mills: costs.send }, data => {
    const response = object(data);
    const receipt = { id: text(response.message_id), threadId: text(response.thread_id) };
    if (input.threadId && receipt.threadId !== input.threadId) throw new Error("The sent conversation identity is unconfirmed.");
    evidence?.record("verified", "Mail send");
    return receipt;
  });
}

export async function readBusinessThread(lease: SalesLease, threadId: string, record: (message: BusinessInbound) => void) {
  const mailbox = activeMailbox();
  const evidence = businessEvidence(mailbox.id);
  const result = object(await readTool(lease, "AGENT_MAIL_GET_THREAD", { inbox_id: mailbox.id, thread_id: threadId, limit: 100 }));
  if (!Array.isArray(result.messages) || result.messages.length > 100) throw new Error("Invalid business conversation.");
  for (const value of result.messages) {
    const item = object(value);
    if (item.thread_id !== threadId) throw new Error("Invalid business conversation identity.");
    const message = inbound(item);
    if (message) record(message);
  }
  evidence?.record("verified", "Mail request");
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
  const from = salesEmail(fromAddress(item.from));
  const subject = typeof item.subject === "string" ? item.subject.slice(0, 150) : "Business enquiry";
  const body = item.extracted_text ?? item.text;
  const content = typeof body === "string" && body.trim() ? body : withdrawn(subject) ? subject : "";
  if (!content) throw new Error("Cannot verify the business message text.");
  return { id: text(item.message_id), threadId: text(item.thread_id), from,
    subject, text: content.slice(0, 7900), receivedAt: date(item.timestamp) };
}

export async function checkBusinessMail(lease: SalesLease, force: boolean, record: (message: BusinessInbound) => void) {
  const s = read();
  if (!businessSalesStatus().mailboxActive || !force && Date.now() - s.lastPoll < 15 * 60_000) return;
  requireChiefDispatch("agentMail");
  const mailbox = activeMailbox();
  const evidence = businessEvidence(mailbox.id);
  const cursor = s.cursor ?? { after: s.receivedThrough, before: new Date().toISOString() };
  save(lease, { ...s, lastPoll: Date.now(), cursor, pollError: false });
  try {
    const complete = await pollBusinessMail(lease, mailbox, cursor, record);
    if (complete) evidence?.record("verified");
    return complete && !s.cursor;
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
    if (full.message_id !== id || !Array.isArray(full.labels) || !full.labels.includes("received")) {
      throw new Error("Cannot verify the received business message.");
    }
    const message = inbound(full);
    if (message) record(message);
  }
  const latest = read();
  const next = result.next_page_token == null || result.next_page_token === "" ? null : text(result.next_page_token, 8192);
  save(lease, { ...latest, pollError: false, cursor: next ? { ...cursor, pageToken: next } : null,
    receivedThrough: next ? latest.receivedThrough : new Date(date(cursor.before) - 1000).toISOString() });
  return !next;
}

export async function confirmBusinessMail(lease: SalesLease, input: Outgoing) {
  const mailbox = activeMailbox();
  const evidence = businessEvidence(mailbox.id);
  const result = object(await readTool(lease, "AGENT_MAIL_LIST_MESSAGES", {
    inbox_id: mailbox.id, labels: ["sent", input.messageId], limit: 2,
  }, "reconcile"));
  if (!Array.isArray(result.messages) || result.messages.length !== 1) return null;
  const id = text(object(result.messages[0]).message_id);
  const item = object(await readTool(lease, "AGENT_MAIL_GET_MESSAGE", { inbox_id: mailbox.id, message_id: id }, "reconcile"));
  const normalize = (value: string) => value.replace(/\r\n/g, "\n").trim();
  if (item.message_id !== id || !Array.isArray(item.labels) || !item.labels.includes("sent") ||
      !item.labels.includes(input.messageId) || fromAddress(item.from) !== mailbox.email ||
      !Array.isArray(item.to) || item.to.length !== 1 || fromAddress(item.to[0]) !== input.to ||
      item.subject !== input.subject || typeof item.text !== "string" || normalize(item.text) !== normalize(input.body)) return null;
  const receipt = { id, threadId: text(item.thread_id) };
  if (input.threadId && receipt.threadId !== input.threadId) return null;
  evidence?.record("verified", "Mail request");
  const pending = read().pending;
  if (pending?.kind === "send" && pending.messageId === input.messageId) finishPaid(lease);
  return receipt;
}
