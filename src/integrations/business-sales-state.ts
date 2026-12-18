import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnectionStatus } from "../connection-evidence.js";
import { privateRead, privateWrite } from "../inference/chatgpt-session.js";
import { billingDigest } from "../state/billing-identity.js";
import { readSales, withSales } from "../sales-store.js";
import { type Execution, businessEvidence, businessMcpConnected } from "./business-mcp.js";
import { assertSalesLease, type SalesLease } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { fleetCopyMarker, requireExecutionHost } from "../state/fleet-state.js";
import { reconnectAllowed } from "../host-authority.js";
import { applyExecutionCharge, applyReadCharge, finalizeCosts, applyReservationOverrun, applyStatementCredit } from "./business-cost-transitions.js";

export const storage = "business-sales.json";
export const reservationLimit = 32;
export const costs = { search: 8, inbox: 2000, send: 2 };
export type Mailbox = { id: string; email: string; expiresAt: number };
export type Pending = { mills: number } & (
  | { kind: "create"; name: string }
  | { kind: "renew"; inboxId: string }
  | { kind: "search"; query: string | null }
  | { kind: "send"; messageId: string }
  | { kind: "read-charge" }
  | { kind: "inbox-overrun" }
);
export type InboxBill = Execution & { category: "email" | "research"; reserved: number; actual: number | null; recovered: boolean; mailboxId?: string; deferred?: true };
export type ToolAmounts = { reservedMills: number; reportedMills: number; statementMills: number; creditMills: number };
export type UnmatchedReservation = { account?: string; reference: string; category: "research" | "email"; started: number;
  reservedMills: number; overrunMills?: number; completed?: true };
export type Settings = {
  unmatchedReservations: UnmatchedReservation[];
  creditMills: number;
  statementMills: number;
  research: ToolAmounts;
  email: ToolAmounts;
  market: string; enabled: boolean; allowanceMills: number; reservedMills: number;
  confirmedByMonth: Record<string, number>;
  pendingCost?: { started: number; confirmedMills: number | null; logId?: string };
  reportedMills?: number; unreportedCalls?: number;
  unreportedReadCalls?: number;
  inboxBills: InboxBill[];
  pending: Pending | null; mailbox: Mailbox | null; mailboxName: string | null;
  lastPoll: number; cursor: { after: string; before: string; pageToken?: string } | null;
  receivedThrough: string;
  lastReceiptCheck?: string;
  pollError?: boolean;
};
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid business tool response.");
  return Object.fromEntries(Object.entries(value));
}

export function text(value: unknown, max = 1024): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) {
    throw new Error("Invalid business tool response.");
  }
  return value;
}

export function date(value: unknown): number {
  const time = Date.parse(text(value));
  if (!Number.isFinite(time)) throw new Error("Invalid business tool timestamp.");
  return time;
}

export function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export const operationLabels = {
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

export function toolAmounts(value: unknown): ToolAmounts {
  const { reservedMills, reportedMills, statementMills = 0, creditMills = 0 } = value === undefined
    ? { reservedMills: 0, reportedMills: 0 } : object(value);
  if (!nonnegative(reservedMills) || !nonnegative(reportedMills) || !nonnegative(statementMills) ||
      !nonnegative(creditMills) || creditMills > statementMills) throw new Error("Invalid business tool amounts.");
  return { reservedMills, reportedMills, statementMills, creditMills };
}

function savedAccount(account: unknown) {
  if (account === undefined) return;
  if (typeof account !== "string" || !/^[a-f0-9]{64}$/.test(account)) throw new Error("Invalid billing account.");
  return account;
}

export function inboxReadLimit(pending: Pending | null) {
  return pending?.kind === "create" || pending?.kind === "renew" ? reservationLimit + 1 : reservationLimit;
}

export function validReservation(category: unknown, mills: unknown): category is UnmatchedReservation["category"] {
  return category === "research" && mills === costs.search ||
    category === "email" && (mills === 0 || mills === costs.send || mills === costs.inbox);
}

function unmatchedReservations(value: unknown, limit: number): UnmatchedReservation[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) throw new Error("Invalid unmatched reservations.");
  const seen = new Set<string>();
  return value.map((item, index) => {
    const { reference, category, started, reservedMills, account, overrunMills, completed } = object(item);
    if (typeof reference !== "string" || !/^[a-f0-9-]{36}$/.test(reference) || seen.has(reference) ||
        !nonnegative(started) || !nonnegative(reservedMills) || (index === reservationLimit && reservedMills !== 0) ||
        (overrunMills !== undefined && !nonnegative(overrunMills)) ||
        (completed !== undefined && (completed !== true || reservedMills !== 0)) ||
        !validReservation(category, reservedMills)) {
      throw new Error("Invalid unmatched reservation.");
    }
    seen.add(reference);
    return { reference, category, started, reservedMills, account: savedAccount(account), overrunMills, completed };
  });
}

function inboxBills(value: unknown): InboxBill[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("Invalid inbox billing records.");
  const ids = new Set<string>();
  return value.map(item => {
    const bill = object(item);
    const logId = text(bill.logId, 256);
    const category = bill.category === undefined ? "email" : bill.category;
    const account = savedAccount(bill.account);
    const key = billingDigest(account ?? "", logId);
    if (ids.has(key) || !nonnegative(bill.started) || !nonnegative(bill.finished) ||
        !nonnegative(bill.reserved) || !validReservation(category, bill.reserved) ||
        typeof bill.recovered !== "boolean" || (bill.recovered && bill.actual === null) ||
        (bill.deferred !== undefined && (bill.deferred !== true || !bill.recovered || !bill.reserved)) ||
        (bill.actual !== null && !nonnegative(bill.actual))) throw new Error("Invalid inbox billing record.");
    ids.add(key);
    return { logId, category, account, sessionId: text(bill.sessionId, 256), started: bill.started, finished: bill.finished,
      mailboxId: bill.mailboxId === undefined ? undefined : text(bill.mailboxId),
      reserved: bill.reserved, actual: bill.actual, recovered: bill.recovered, deferred: bill.deferred };
  });
}

export function confirmedCosts(value: unknown, reserved: number) {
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

export function read(): Settings {
  if (!reconnectAllowed()) requireExecutionHost();
  return parseSettings(privateRead(storage));
}

export function parseSettings(raw: string | undefined, directory = fleetDirectory()): Settings {
  if (raw !== undefined) {
    const s = object(JSON.parse(raw));
    if (typeof s.market !== "string" || typeof s.enabled !== "boolean" ||
        !nonnegative(s.allowanceMills) || !nonnegative(s.reservedMills) ||
        typeof s.receivedThrough !== "string" || !Number.isFinite(Date.parse(s.receivedThrough)) ||
        !nonnegative(s.lastPoll) ||
        (s.reportedMills !== undefined && !nonnegative(s.reportedMills)) ||
        (s.statementMills !== undefined && !nonnegative(s.statementMills)) ||
        (s.creditMills !== undefined && (!nonnegative(s.creditMills) || s.creditMills > (s.statementMills ?? 0))) ||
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
    const settings: Settings = { market: s.market, enabled: s.enabled, allowanceMills: s.allowanceMills, reservedMills: s.reservedMills,
      research: toolAmounts(s.research), email: toolAmounts(s.email),
      unmatchedReservations: unmatchedReservations(s.unmatchedReservations, inboxReadLimit(pending)),
      creditMills: s.creditMills ?? 0, statementMills: s.statementMills ?? 0,
      reportedMills: s.reportedMills, unreportedReadCalls: s.unreportedReadCalls,
      unreportedCalls: s.unreportedCalls ?? (s.reservedMills && s.reportedMills === undefined && !s.unmatchedReservations ? 1 : 0),
      confirmedByMonth: confirmedCosts(s.confirmedByMonth, settledLimit), pendingCost: hold,
      inboxBills: inboxBills(s.inboxBills),
      pending, mailbox, mailboxName, lastPoll: s.lastPoll, cursor, receivedThrough: s.receivedThrough, pollError: s.pollError,
      lastReceiptCheck: s.lastReceiptCheck === undefined ? undefined : text(s.lastReceiptCheck) };
    recoverReports(settings, directory);
    return settings;
  }
  return { unmatchedReservations: [], creditMills: 0, statementMills: 0, research: toolAmounts(undefined), email: toolAmounts(undefined),
    market: "Australia", enabled: false, allowanceMills: 0, reservedMills: 0, pending: null, inboxBills: [], confirmedByMonth: {},
    mailbox: null, mailboxName: null, lastPoll: 0, cursor: null, receivedThrough: new Date(Date.now() - 1000).toISOString() };
}

export function save(lease: SalesLease, settings: Settings) {
  assertSalesLease(lease);
  finalizeCosts(settings);
  const outstanding = settings.inboxBills.filter(bill => bill.actual === null || bill.deferred);
  const recovered = settings.inboxBills.filter(bill => bill.recovered && !bill.deferred).slice(-8);
  const reported = settings.inboxBills.filter(bill => bill.actual !== null && !bill.recovered).slice(-8);
  privateWrite(storage, JSON.stringify({ ...settings, inboxBills: [...outstanding, ...recovered, ...reported] }));
}

export function requireBillingSpace(s: Settings, operation: "ordinary" | "verify-mailbox" = "ordinary") {
  if (s.unmatchedReservations.some(entry => !entry.reservedMills && !entry.completed)) {
    throw new Error("Match the interrupted inbox read before another request.");
  }
  const limit = operation === "verify-mailbox" ? 33 : 32;
  if (s.inboxBills.filter(bill => bill.actual === null).length >= limit) {
    throw new Error("Reconcile outstanding inbox charges before another request.");
  }
}

export function inboxChargeReference({ account, sessionId, logId, started, finished }: Execution) {
  if (account) return billingDigest(account, logId);
  return createHash("sha256").update(JSON.stringify([sessionId, logId, started, finished])).digest("hex");
}

export type Report = { reference: string; account: string; category: "research" | "email"; started: number; actualMills: number };

export function recordReport(bill: Omit<Report, "account" | "actualMills"> & { account?: string }, actual: number | null,
  claim?: { settings: Settings; execution: Execution }) {
  if (!claim && (!bill.account || !actual)) return;
  withSales(db => db.transaction(() => {
    if (claim) {
      const { account, logId } = claim.execution;
      const legacy = createHash("sha256").update(logId).digest("hex");
      if (!account || account !== bill.account || claim.settings.inboxBills.some(item =>
        item.logId === logId && (!item.account || item.account === account)) ||
        !db.prepare(`INSERT OR IGNORE INTO sales_billing_logs (digest)
          SELECT ? WHERE NOT EXISTS (SELECT 1 FROM sales_billing_logs WHERE digest=?)`)
          .run(billingDigest(account, logId), legacy).changes) throw new Error("Duplicate business tool billing log.");
    }
    if (bill.account && actual) db.prepare(`INSERT INTO sales_billing_reports (reference, account, category, started, actualMills)
      VALUES (?, ?, ?, ?, ?)`).run(bill.reference, bill.account, bill.category, bill.started, actual);
  }).immediate());
}

export function reports() {
  return readSales(db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='sales_billing_reports'").get()) return [];
    return db.prepare<[], Report & { creditMills: number | null }>(`SELECT r.*, s.creditMills FROM sales_billing_reports r
      LEFT JOIN sales_billing_statements s USING(reference) ORDER BY r.rowid`).all();
  }) ?? [];
}

export function recoverReports(s: Settings, directory: string) {
  const outstanding = s.inboxBills.filter(bill => bill.actual === null && bill.account);
  if (!s.unmatchedReservations.length && !outstanding.length) return;
  readSales(db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='sales_billing_reports'").get()) return;
    const find = db.prepare<[string], Report>("SELECT * FROM sales_billing_reports WHERE reference=?");
    const statement = db.prepare<[string], { actualMills: number }>("SELECT actualMills FROM sales_billing_statements WHERE reference=?");
    for (const entry of s.unmatchedReservations) {
      const report = find.get(entry.reference);
      if (report && (report.category !== entry.category || report.started !== entry.started || entry.account && entry.account !== report.account)) {
        throw new Error("The reported charge conflicts with the reservation.");
      }
      if (!entry.reservedMills && report) {
        applyReadCharge(s, report);
        continue;
      }
      const proof = report ?? statement.get(entry.reference);
      applyReservationOverrun(s, entry, proof?.actualMills ?? 0);
    }
    for (const bill of outstanding) {
      const report = find.get(inboxChargeReference(bill));
      if (!report) continue;
      if (report.category !== bill.category || report.started !== bill.started || report.account !== bill.account) {
        throw new Error("The reported charge conflicts with the saved execution.");
      }
      applyExecutionCharge(s, bill, report.actualMills);
    }
  }, directory);
}

export function financialEvidence(s: Settings) {
  const missing = s.inboxBills.filter(bill => bill.actual === null);
  const recovered = s.inboxBills.filter(bill => bill.recovered);
  return {
    confirmedByMonth: s.confirmedByMonth,
    reservedMills: s.reservedMills, reportedMills: s.reportedMills ?? 0,
    research: s.research, email: s.email,
    unmatchedReservations: s.unmatchedReservations.map(({ reference, category, started, reservedMills, account }) =>
      ({ reference, category, started, reservedMills, identifiable: !!account })),
    creditMills: s.creditMills, statementMills: s.statementMills,
    outstandingInboxCharges: missing.map(bill => ({
      category: bill.category,
      reference: inboxChargeReference(bill), started: bill.started, reservedMills: bill.reserved,
    })),
    inboxReview: recovered.length ? createHash("sha256").update(JSON.stringify(recovered)).digest("hex") : null,
    unreportedCalls: (s.unreportedCalls ?? 0) + s.unmatchedReservations.filter(entry => entry.reservedMills).length + missing.filter(bill => bill.reserved > 0).length,
    pending: s.pending ? { operation: operationLabels[s.pending.kind], mills: s.pending.mills } : null,
    unreportedReadCalls: (s.unreportedReadCalls ?? 0) + s.unmatchedReservations.filter(entry => !entry.reservedMills).length + missing.filter(bill => !bill.reserved).length,
  };
}

export const businessCostsFile = "business-costs.json";

function parseBusinessCosts(value: unknown): ReturnType<typeof financialEvidence> {
  const { reservedMills, reportedMills, unreportedCalls, unreportedReadCalls, inboxReview, outstandingInboxCharges,
    confirmedByMonth, pending, research, email, unmatchedReservations: reservations, creditMills, statementMills } = object(value);
  const digest = (hash: unknown): hash is string => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash);
  if (!nonnegative(reservedMills) || !nonnegative(reportedMills) || !nonnegative(unreportedCalls) ||
      !nonnegative(unreportedReadCalls) || !Array.isArray(outstandingInboxCharges) || !Array.isArray(reservations) ||
      !nonnegative(creditMills) || !nonnegative(statementMills) || creditMills > statementMills ||
      (inboxReview !== null && !digest(inboxReview))) throw new Error("Invalid costs.");
  const references = new Set<string>();
  const charges = outstandingInboxCharges.map(item => {
    const { reference, started, reservedMills: held, category } = object(item);
    if (!digest(reference) || references.has(reference) || !nonnegative(started) ||
        !nonnegative(held) || !validReservation(category, held)) throw new Error("Invalid charge.");
    references.add(reference);
    return { category, reference, started, reservedMills: held };
  });
  let hold = null;
  if (pending !== null) {
    const { operation, mills } = object(pending);
    if (typeof operation !== "string" || !Object.values(operationLabels).includes(operation) ||
        !nonnegative(mills) || !mills || mills > reservedMills) throw new Error("Invalid operation.");
    hold = { operation, mills };
  }
  const provisioning = hold?.operation === operationLabels.create || hold?.operation === operationLabels.renew;
  const unmatched = unmatchedReservations(reservations, provisioning ? reservationLimit + 1 : reservationLimit).map(({ reference, category, started, reservedMills }, index) => {
    const { identifiable } = object(reservations[index]);
    if (typeof identifiable !== "boolean") throw new Error("Invalid reservation.");
    return { reference, category, started, reservedMills, identifiable };
  });
  const outstanding = [...charges, ...unmatched];
  const reads = outstanding.filter(charge => !charge.reservedMills).length;
  if (reads > unreportedReadCalls || outstanding.length - reads > unreportedCalls ||
      outstanding.reduce((sum, charge) => sum + charge.reservedMills, 0) > reservedMills) throw new Error("Missing charges.");
  return { confirmedByMonth: confirmedCosts(confirmedByMonth, reservedMills - (hold?.mills ?? 0)),
    research: toolAmounts(research), email: toolAmounts(email), unmatchedReservations: unmatched, creditMills, statementMills,
    reservedMills, reportedMills, outstandingInboxCharges: charges, inboxReview, unreportedCalls,
    pending: hold, unreportedReadCalls };
}

export function backupBusinessCosts(directory: string) {
  const marker = fleetCopyMarker(directory);
  if (marker) return readBusinessCosts(directory, marker);
  try {
    return parseBusinessCosts(financialEvidence(parseSettings(privateRead(storage, directory), directory)));
  } catch {
    throw new Error("Invalid private Business tools costs. Check the original fleet.");
  }
}

export function readBusinessCosts(directory: string, marker: string): ReturnType<typeof financialEvidence> {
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
  const copy = reconnectAllowed() ? undefined : fleetCopyMarker();
  const s = copy ? parseSettings(undefined) : read();
  const { confirmedByMonth, inboxReview, ...evidence } = copy ? readBusinessCosts(fleetDirectory(), copy) : financialEvidence(s);
  const reportedCharges = reports().flatMap(({ account: _, creditMills, ...report }) => {
    if (evidence.unmatchedReservations.some(entry => entry.reference === report.reference)) return [];
    if (creditMills === null) return [report];
    applyStatementCredit(evidence, report.category, creditMills);
    return [];
  });
  if (evidence.creditMills > evidence.statementMills + evidence.reportedMills) throw new Error("Review unmatched tool credits.");
  const categoryCosts = (costs: ToolAmounts) => ({
    reservedMills: costs.reservedMills,
    reportedMills: evidence.research.reportedMills + evidence.email.reportedMills === evidence.reportedMills ? costs.reportedMills : null,
    statementMills: evidence.research.statementMills + evidence.email.statementMills === evidence.statementMills ? costs.statementMills : null,
    creditMills: evidence.research.creditMills + evidence.email.creditMills === evidence.creditMills ? costs.creditMills : null,
  });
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
    ...evidence, research: categoryCosts(evidence.research), emailCosts: categoryCosts(evidence.email), reportedCharges,
    inboxReview: inboxReview ?? undefined,
    pending: s.pending?.kind === "send" ? { operation: `Send email ${s.pending.messageId}`, mills: s.pending.mills } : evidence.pending,
    email: s.mailbox?.email ?? null,
    expiresAt: s.mailbox?.expiresAt ?? null, mailboxActive: connected && active, mailboxPending: !!s.mailboxName && !s.mailbox,
    costs, lastPoll: s.lastPoll, pollError: s.pollError ?? false };
}

export function businessInboxHealth(): ConnectionStatus | undefined {
  const { mailbox, pollError } = parseSettings(privateRead(storage));
  if (!mailbox) return;
  const result = businessEvidence(mailbox.id)?.status(mailbox.expiresAt <= Date.now());
  return result && pollError && result.state === "verified" ? { ...result, state: "unavailable" } : result;
}

// The encrypted host transfer carries operating state separately from the
// provider connection. It never includes the Composio API key.
export function exportBusinessHostState() {
  const raw = privateRead(storage);
  if (raw !== undefined) {
    const settings = parseSettings(raw);
    if ((settings.enabled || settings.mailbox || settings.mailboxName) && !businessMcpConnected()) {
      throw new Error("Reconnect the original Business tools before handover.");
    }
  }
  return raw ?? null;
}
export function restoreBusinessHostState(raw: string | null, directory: string) {
  if (raw === null) return;
  parseSettings(raw, directory);
  writeFileSync(join(directory, storage), raw, { flag: "wx", mode: 0o600, flush: true });
}
