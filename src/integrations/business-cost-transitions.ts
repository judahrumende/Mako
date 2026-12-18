import type { InboxBill, Settings, Report, Pending, UnmatchedReservation } from "./business-sales-state.js";
import type { Execution, ReadBilling } from "./business-mcp.js";

export function applyExecutionCharge(s: Settings, bill: InboxBill, actual: number) {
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

export function applyReadCharge(s: Settings, { reference, started, actualMills }: Pick<Report, "reference" | "started" | "actualMills">) {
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

export function confirmCost(s: Settings, started: number, mills: number) {
  const month = new Date(started).toISOString().slice(0, 7);
  s.confirmedByMonth[month] = (s.confirmedByMonth[month] ?? 0) + mills;
}

// All monetary mutations pass through these transitions. A reservation remains
// held until provider evidence or an owner-matched statement resolves it.
export function reservePaidCost(s: Settings, pending: Pending, reference: string, account: string, started: number) {
  const category = pending.kind === "search" ? "research" : "email";
  s[category].reservedMills += pending.mills;
  s.unmatchedReservations.push({ reference, category, account, started, reservedMills: pending.mills });
  s.reservedMills += pending.mills;
  s.pending = pending;
  s.pendingCost = { started, confirmedMills: null };
  if (pending.kind === "create") s.mailboxName = pending.name;
}

export function receivePaidCost(s: Settings, reference: string, mills: number, charge: number | null, execution: Execution | null) {
  const reservation = s.unmatchedReservations.find(entry => entry.reference === reference);
  if (!reservation) throw new Error("Missing tool reservation.");
  const { category } = reservation;
  if (execution) {
    if (s.pendingCost) s.pendingCost.logId = execution.logId;
    s.inboxBills.push({ ...execution, category, reserved: mills, actual: charge, recovered: false });
  }
  if (execution || charge !== null) s.unmatchedReservations = s.unmatchedReservations.filter(entry => entry !== reservation);
  s[category].reportedMills += charge ?? 0;
  s.reportedMills = (s.reportedMills ?? 0) + (charge ?? 0);
  const overrun = Math.max(0, (charge ?? mills) - mills);
  if (s.pendingCost && charge !== null) s.pendingCost.confirmedMills = mills + overrun;
  s.reservedMills += overrun;
  if (overrun) s.enabled = false;
  return overrun;
}

export function applyReservationOverrun(s: Settings, entry: UnmatchedReservation, actual: number) {
  const overrun = Math.max(0, actual - entry.reservedMills);
  if (entry.overrunMills && entry.overrunMills !== overrun) throw new Error("Review conflicting tool overrun evidence.");
  if (!overrun || entry.overrunMills) return;
  s.reservedMills += overrun;
  entry.overrunMills = overrun;
  s.enabled = false;
}

export function matchReservationCost(s: Settings, reservation: UnmatchedReservation, reported: boolean, actual: number, credit: number) {
  if (reported) {
    s[reservation.category].reportedMills += actual;
    s.reportedMills = (s.reportedMills ?? 0) + actual;
  } else {
    s[reservation.category].statementMills += actual;
    s[reservation.category].creditMills += credit;
    s.statementMills += actual;
    s.creditMills += credit;
  }
  const overrun = Math.max(0, actual - reservation.reservedMills);
  confirmCost(s, reservation.started, reservation.reservedMills + overrun);
  s.unmatchedReservations = s.unmatchedReservations.filter(entry => entry !== reservation);
  s.reservedMills += overrun - (reservation.overrunMills ?? 0);
  if (overrun) s.enabled = false;
}

export function reserveReadCost(s: Settings, reference: string, started: number, account?: string) {
  s.unmatchedReservations.push({ reference, category: "email", started, account, reservedMills: 0 });
}

export function receiveReadCost(s: Settings, billing: ReadBilling) {
  const { chargeMills, execution, started, reference } = billing;
  if (execution && chargeMills !== 0) s.inboxBills.push({ ...execution, category: "email", mailboxId: s.mailbox?.id,
    reserved: 0, actual: chargeMills, recovered: false });
  // Without a log or a price, retain the original reservation so the owner
  // can match the statement after a restart. Dropping it strands the charge.
  if (chargeMills === null && !execution) {
    const reservation = s.unmatchedReservations.find(entry => entry.reference === reference);
    if (!reservation) throw new Error("Missing inbox read reservation.");
    reservation.completed = true;
    reservation.account ??= billing.account;
    return;
  }
  applyReadCharge(s, { reference, started, actualMills: chargeMills ?? 0 });
}

export function finalizeCosts(settings: Settings) {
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
}

// Statement credits reverse the expense for reporting purposes while retaining
// the original gross reservation and provider charge as evidence.
export function applyStatementCredit(
  totals: Pick<Settings, "research" | "email" | "creditMills">,
  category: "research" | "email",
  credit: number,
) {
  totals[category].creditMills += credit;
  totals.creditMills += credit;
}

export function resolveCostOperation(s: Settings, mailbox?: Settings["mailbox"]) {
  s.pending = null;
  if (mailbox !== undefined) s.mailbox = mailbox;
}
