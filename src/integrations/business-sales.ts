import { requireChiefDispatch, requireMandate, withUsdReservation } from "../operating-mandate.js";
import { requireOnline } from "../state/connectivity.js";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnectionStatus } from "../connection-evidence.js";
import { privateRead, privateWrite } from "../inference/chatgpt-session.js";
import { mailNotice, withdrawn } from "../sales-permission.js";
import { commercialMailAddressKey } from "../sales-retention.js";
import { billingDigest, checkBillingScope } from "../state/billing-identity.js";
import { publicSource, readSales, salesEmail, withSales, type Inbound, type MailNotice } from "../sales-store.js";
import { businessEvidence, businessMcpCall, businessMcpConnected, connectBusinessMcp, currentBusinessExecution, inboxExecutionCharge, recoverBusinessKey,
  type BusinessMcpTool, type Execution, type ReadBilling } from "./business-mcp.js";
import { assertSalesLease, type SalesLease } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { fleetCopyMarker, requireExecutionHost } from "../state/fleet-state.js";
import { reconnectAllowed } from "../host-authority.js";
import { requireHostServiceIdentity } from "../host-service-identities.js";

const storage = "business-sales.json";
const reservationLimit = 32;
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
type InboxBill = Execution & { category: "email" | "research"; reserved: number; actual: number | null; recovered: boolean; mailboxId?: string; deferred?: true };
type ToolAmounts = { reservedMills: number; reportedMills: number; statementMills: number; creditMills: number };
type UnmatchedReservation = { account?: string; reference: string; category: "research" | "email"; started: number;
  reservedMills: number; overrunMills?: number };
type Settings = {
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
export type BusinessInbound = Omit<Inbound, "account"> & (
  | { notice?: MailNotice["kind"]; failedRecipient?: never; withdrawal?: boolean }
  | { notice: "bounce" | "complaint"; failedRecipient: string; failedDraftId?: string; withdrawal?: never }
);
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

function toolAmounts(value: unknown): ToolAmounts {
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

function inboxReadLimit(pending: Pending | null) {
  return pending?.kind === "create" || pending?.kind === "renew" ? reservationLimit + 1 : reservationLimit;
}

function validReservation(category: unknown, mills: unknown): category is UnmatchedReservation["category"] {
  return category === "research" && mills === costs.search ||
    category === "email" && (mills === 0 || mills === costs.send || mills === costs.inbox);
}

function unmatchedReservations(value: unknown, limit: number): UnmatchedReservation[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) throw new Error("Invalid unmatched reservations.");
  const seen = new Set<string>();
  return value.map((item, index) => {
    const { reference, category, started, reservedMills, account, overrunMills } = object(item);
    if (typeof reference !== "string" || !/^[a-f0-9-]{36}$/.test(reference) || seen.has(reference) ||
        !nonnegative(started) || !nonnegative(reservedMills) || (index === reservationLimit && reservedMills !== 0) ||
        (overrunMills !== undefined && !nonnegative(overrunMills)) ||
        !validReservation(category, reservedMills)) {
      throw new Error("Invalid unmatched reservation.");
    }
    seen.add(reference);
    return { reference, category, started, reservedMills, account: savedAccount(account), overrunMills };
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
  if (!reconnectAllowed()) requireExecutionHost();
  return parseSettings(privateRead(storage));
}

function parseSettings(raw: string | undefined, directory = fleetDirectory()): Settings {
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
  if (s.unmatchedReservations.some(entry => !entry.reservedMills)) {
    throw new Error("Match the interrupted inbox read before another request.");
  }
  const limit = operation === "verify-mailbox" ? 33 : 32;
  if (s.inboxBills.filter(bill => bill.actual === null).length >= limit) {
    throw new Error("Reconcile outstanding inbox charges before another request.");
  }
}

function inboxChargeReference({ account, sessionId, logId, started, finished }: Execution) {
  if (account) return billingDigest(account, logId);
  return createHash("sha256").update(JSON.stringify([sessionId, logId, started, finished])).digest("hex");
}

type Report = { reference: string; account: string; category: "research" | "email"; started: number; actualMills: number };

function recordReport(bill: Omit<Report, "account" | "actualMills"> & { account?: string }, actual: number | null,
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

function reports() {
  return readSales(db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='sales_billing_reports'").get()) return [];
    return db.prepare<[], Report & { creditMills: number | null }>(`SELECT r.*, s.creditMills FROM sales_billing_reports r
      LEFT JOIN sales_billing_statements s USING(reference) ORDER BY r.rowid`).all();
  }) ?? [];
}

function recoverReports(s: Settings, directory: string) {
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
      const overrun = Math.max(0, (proof?.actualMills ?? 0) - entry.reservedMills);
      if (entry.overrunMills && entry.overrunMills !== overrun) throw new Error("Review conflicting tool overrun evidence.");
      if (!overrun || entry.overrunMills) continue;
      s.reservedMills += overrun;
      entry.overrunMills = overrun;
      s.enabled = false;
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

function financialEvidence(s: Settings) {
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
  const copy = reconnectAllowed() ? undefined : fleetCopyMarker();
  const s = copy ? parseSettings(undefined) : read();
  const { confirmedByMonth, inboxReview, ...evidence } = copy ? readBusinessCosts(fleetDirectory(), copy) : financialEvidence(s);
  const reportedCharges = reports().flatMap(({ account: _, creditMills, ...report }) => {
    if (evidence.unmatchedReservations.some(entry => entry.reference === report.reference)) return [];
    if (creditMills === null) return [report];
    evidence[report.category].creditMills += creditMills;
    evidence.creditMills += creditMills;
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
  | (Extract<Pending, { kind: "send" }> & { beforeSend: () => void | Promise<void> });

async function paid<T>(lease: SalesLease, tool: BusinessMcpTool, args: Record<string, unknown>, pending: PaidAction,
  confirm: (data: unknown) => T, mailboxUpdate?: (result: T) => Mailbox) {
  const s = read();
  const mills = pending.mills;
  if (s.pending) throw new Error("Review the unresolved business tool operation before spending again.");
  requireBillingSpace(s);
  if (s.unmatchedReservations.length >= reservationLimit) throw new Error("Match outstanding tool reservations before spending again.");
  if (s.reservedMills + mills > s.allowanceMills) throw new Error("The approved business tool allowance is exhausted.");
  const category = pending.kind === "search" ? "research" : "email";
  const reference = randomUUID();
  function checkAuthority() {
    requireOnline();
    const cost = { usdNanos: mills * 1_000_000 };
    if (reconnectAllowed() && pending.kind === "search") requireMandate("research", "tavily", cost);
    else if (pending.kind === "search") requireChiefDispatch("research", "tavily", cost);
    else requireChiefDispatch("agentMail", cost);
  }
  checkAuthority();
  const { data, chargeMills, execution } = await businessMcpCall(tool, args, async account => {
    if (pending.kind === "send") await pending.beforeSend();
    const current = read();
    if (current.pending) throw new Error("Review the unresolved business tool operation before spending again.");
    requireBillingSpace(current);
    if (current.unmatchedReservations.length >= reservationLimit) throw new Error("Match outstanding tool reservations before spending again.");
    if (current.reservedMills + mills > current.allowanceMills) throw new Error("The approved business tool allowance is exhausted.");
    withUsdReservation(businessSalesStatus, check => {
      checkAuthority();
      check(mills * 1_000_000);
      current[category].reservedMills += mills;
      const started = Date.now();
      current.unmatchedReservations.push({ reference, category, account, started, reservedMills: mills });
      save(lease, { ...current, reservedMills: current.reservedMills + mills, pending,
        pendingCost: { started, confirmedMills: null },
        mailboxName: pending.kind === "create" ? pending.name : current.mailboxName });
    });
  }, s.mailbox?.id);
  const latest = read();
  const reservation = latest.unmatchedReservations.find(entry => entry.reference === reference);
  if (!reservation) throw new Error("Missing tool reservation.");
  recordReport(reservation, chargeMills, execution ? { settings: latest, execution } : undefined);
  if (execution) {
    if (latest.pendingCost) latest.pendingCost.logId = execution.logId;
    latest.inboxBills.push({ ...execution, category, reserved: mills, actual: chargeMills, recovered: false });
  }
  if (execution || chargeMills !== null) {
    latest.unmatchedReservations = latest.unmatchedReservations.filter(entry => entry.reference !== reference);
  }
  latest[category].reportedMills += chargeMills ?? 0;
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

export function matchBusinessCost(lease: SalesLease, input: Record<string, unknown>) {
  assertSalesLease(lease);
  const s = read();
  const { statementLine, actualMills, creditMills = 0 } = input;
  const reservation = s.unmatchedReservations.find(entry => entry.reference === input.reference);
  const report = reports().find(entry => entry.reference === input.reference);
  const bill = reservation ?? report;
  if (!bill || (report && actualMills !== report.actualMills) ||
      (!reservation && (report?.creditMills !== null || !creditMills)) || (s.pending && reservation?.reservedMills !== 0) ||
      input.approved !== true || input.currency !== "USD" ||
      typeof statementLine !== "string" || !statementLine.trim() || statementLine.length > 256 ||
      !nonnegative(actualMills) || actualMills > 1_000_000_000 || !nonnegative(creditMills) || creditMills > actualMills) {
    throw new Error("Confirm an outstanding reservation and its exact USD statement line.");
  }
  if (!bill.account) {
    const { statementTime } = input;
    const sameSecond = (entry: UnmatchedReservation) => entry.category === bill.category &&
      Math.floor(entry.started / 1000) === Math.floor(bill.started / 1000);
    if (statementTime !== new Date(bill.started).toISOString().replace(/\.\d{3}Z$/, "Z") ||
        s.unmatchedReservations.filter(sameSecond).length !== 1) {
      throw new Error("The provider statement must identify one reservation in this category at that UTC second.");
    }
  }
  const legacy = createHash("sha256").update(statementLine.trim()).digest("hex");
  const digest = bill.account ? billingDigest(bill.account, "statement", statementLine.trim()) : legacy;
  withSales(db => db.transaction(() => {
    checkBillingScope(db, "sales_billing_statements", digest, legacy);
    if (!db.prepare(`INSERT INTO sales_billing_statements (digest, reference, actualMills, creditMills, legacyDigest)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(digest) DO UPDATE SET legacyDigest=excluded.legacyDigest
      WHERE reference=excluded.reference AND actualMills=excluded.actualMills AND creditMills=excluded.creditMills`)
      .run(digest, bill.reference, actualMills, creditMills, legacy).changes) throw new Error("This statement line has already been matched.");
  }).immediate());
  if (!reservation) return businessSalesStatus();
  if (report) {
    s[reservation.category].reportedMills += actualMills;
    s.reportedMills = (s.reportedMills ?? 0) + actualMills;
  } else {
    s[reservation.category].statementMills += actualMills;
    s[reservation.category].creditMills += creditMills;
    s.statementMills += actualMills;
    s.creditMills += creditMills;
  }
  const overrun = Math.max(0, actualMills - reservation.reservedMills);
  confirmCost(s, reservation.started, reservation.reservedMills + overrun);
  save(lease, { ...s, unmatchedReservations: s.unmatchedReservations.filter(entry => entry !== reservation),
    reservedMills: s.reservedMills + overrun - (reservation.overrunMills ?? 0), enabled: overrun ? false : s.enabled });
  return businessSalesStatus();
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
  applyExecutionCharge(s, bill, actual);
  recordReport({ ...bill, reference: inboxChargeReference(bill) }, actual);
  save(lease, s);
  return businessSalesStatus();
}

function applyExecutionCharge(s: Settings, bill: InboxBill, actual: number) {
  const overrun = Math.max(0, actual - bill.reserved);
  if (overrun && s.pending) throw new Error("Review the pending business tool operation first.");
  bill.actual = actual;
  bill.recovered = true;
  s[bill.category].reportedMills += actual;
  s.reportedMills = (s.reportedMills ?? 0) + actual;
  const legacyPurchase = !s.pendingCost && (s.pending?.kind === "create" || s.pending?.kind === "renew");
  if (overrun) {
    s.pendingCost = { started: bill.started, confirmedMills: bill.reserved + overrun, logId: bill.logId };
    s.pending = { kind: bill.reserved ? "inbox-overrun" : "read-charge", mills: overrun };
    s.reservedMills += overrun;
    s.enabled = false;
  } else if (bill.reserved && legacyPurchase) bill.deferred = true;
  else if (bill.reserved && s.pendingCost?.logId === bill.logId) s.pendingCost.confirmedMills = bill.reserved;
  else if (bill.reserved) confirmCost(s, bill.started, bill.reserved);
}

function reserveRead(lease: SalesLease, tool: MailRead, reference: string, started: number, account?: string) {
  const s = read();
  const limit = tool === "AGENT_MAIL_LIST_POD_INBOXES" ? inboxReadLimit(s.pending) : reservationLimit;
  if (s.unmatchedReservations.length >= limit) {
    throw new Error("Match outstanding tool reservations before another inbox read.");
  }
  s.unmatchedReservations.push({ reference, category: "email", started, account, reservedMills: 0 });
  save(lease, s);
}

function applyReadCharge(s: Settings, { reference, started, actualMills }: Pick<Report, "reference" | "started" | "actualMills">) {
  s.unmatchedReservations = s.unmatchedReservations.filter(entry => entry.reference !== reference);
  if (!actualMills) return;
  s.email.reportedMills += actualMills;
  s.reportedMills = (s.reportedMills ?? 0) + actualMills;
  s.reservedMills += actualMills;
  s.enabled = false;
  if (s.pending) confirmCost(s, started, actualMills);
  else {
    s.pendingCost = { started, confirmedMills: actualMills };
    s.pending = { kind: "read-charge", mills: actualMills };
  }
}

function accountReadCharge(lease: SalesLease, { chargeMills, execution, started, account, reference }: ReadBilling) {
  const s = read();
  recordReport({ account, started, category: "email", reference }, chargeMills, execution ? { settings: s, execution } : undefined);
  if (execution && chargeMills !== 0) s.inboxBills.push({ ...execution, category: "email", mailboxId: s.mailbox?.id,
    reserved: 0, actual: chargeMills, recovered: false });
  if (chargeMills === null && !execution) s.unreportedReadCalls = (s.unreportedReadCalls ?? 0) + 1;
  applyReadCharge(s, { reference, started, actualMills: chargeMills ?? 0 });
  save(lease, s);
  if (chargeMills) throw new Error("The provider charged for an inbox read. Review business tool costs.");
}

type MailRead = "AGENT_MAIL_GET_THREAD" | "AGENT_MAIL_LIST_MESSAGES" | "AGENT_MAIL_GET_MESSAGE" | "AGENT_MAIL_LIST_POD_INBOXES";

async function readTool(lease: SalesLease, tool: MailRead, args: Record<string, unknown>, purpose: "work" | "reconcile" = "work") {
  assertSalesLease(lease);
  const authorize = purpose === "reconcile" ? requireMandate : requireChiefDispatch;
  authorize("agentMail");
  const s = read();
  if (s.pending?.kind === "read-charge" || s.pending?.kind === "inbox-overrun") throw new Error("Review the unexpected inbox charge first.");
  requireBillingSpace(s);
  const result = await businessMcpCall(tool, args, (account, reference, started) => {
    withUsdReservation(businessSalesStatus, check => {
      authorize("agentMail");
      if (tool !== "AGENT_MAIL_LIST_POD_INBOXES") check("mailbox-read");
      reserveRead(lease, tool, reference, started, account);
    });
  }, s.mailbox?.id);
  accountReadCharge(lease, result);
  return result.data;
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
    beforeDispatch: (reference, started) => {
      if (reconnectAllowed()) {
        requireMandate("agentMail");
        withUsdReservation(businessSalesStatus, check => check("mailbox-read"));
      } else requireChiefDispatch("agentMail");
      reserveRead(lease, "AGENT_MAIL_LIST_POD_INBOXES", reference, started);
    },
    accountRead: billing => accountReadCharge(lease, billing),
  } : undefined);
  return businessSalesStatus();
}

// A fixed, owner-approved diagnostic uses the ordinary search reservation
// and charge reconciliation. It cannot send mail or start business work.
export async function reconnectBusinessSales(lease: SalesLease, key: string, approved: boolean) {
  if (!reconnectAllowed() || !approved) throw new Error("Confirm the Business tools verification cost.");
  requireHostServiceIdentity("business", key);
  await connectBusinessSales(lease, key);
  await searchBusiness(lease, "Public search connection check");
  return businessSalesStatus();
}

export function requireReconnectedBusinessReconciled() {
  const costs = financialEvidence(parseSettings(privateRead(storage)));
  if (costs.pending || costs.unreportedReadCalls || costs.unreportedCalls || costs.unmatchedReservations.length) {
    throw new Error("Reconcile Business tools charges before activation.");
  }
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
