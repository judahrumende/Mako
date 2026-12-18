import { requireChiefDispatch, requireMandate, withUsdReservation } from "../operating-mandate.js";
import { requireOnline } from "../state/connectivity.js";
import { randomUUID } from "node:crypto";
import { businessMcpCall, type BusinessMcpTool, type ReadBilling } from "./business-mcp.js";
import { assertSalesLease, type SalesLease } from "../dispatch-lock.js";
import { reconnectAllowed } from "../host-authority.js";
import { reservationLimit, costs, read, save, requireBillingSpace, recordReport, businessSalesStatus, inboxReadLimit, type Pending, type Mailbox } from "./business-sales-state.js";
import { reservePaidCost, receivePaidCost, reserveReadCost, receiveReadCost, resolveCostOperation } from "./business-cost-transitions.js";

type PaidAction = Exclude<Pending, { kind: "send" | "read-charge" | "inbox-overrun" }>
  | (Extract<Pending, { kind: "send" }> & { beforeSend: () => void | Promise<void> });

export async function paid<T>(lease: SalesLease, tool: BusinessMcpTool, args: Record<string, unknown>, pending: PaidAction,
  confirm: (data: unknown) => T, mailboxUpdate?: (result: T) => Mailbox) {
  const s = read();
  const mills = pending.mills;
  if (s.pending) throw new Error("Review the unresolved business tool operation before spending again.");
  requireBillingSpace(s);
  if (s.unmatchedReservations.length >= reservationLimit) throw new Error("Match outstanding tool reservations before spending again.");
  if (s.reservedMills + mills > s.allowanceMills) throw new Error("The approved business tool allowance is exhausted.");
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
      reservePaidCost(current, pending, reference, account, Date.now());
      save(lease, current);
    });
  }, s.mailbox?.id);
  const latest = read();
  const reservation = latest.unmatchedReservations.find(entry => entry.reference === reference);
  if (!reservation) throw new Error("Missing tool reservation.");
  recordReport(reservation, chargeMills, execution ? { settings: latest, execution } : undefined);
  const overrun = receivePaidCost(latest, reference, mills, chargeMills, execution);
  save(lease, latest);
  if (overrun) throw new Error("The reported charge exceeded its reservation. Review provider costs before continuing.");
  const result = confirm(data);
  const confirmed = read();
  resolveCostOperation(confirmed, mailboxUpdate ? mailboxUpdate(result) : undefined);
  save(lease, confirmed);
  return result;
}

export function reserveRead(lease: SalesLease, tool: MailRead, reference: string, started: number, account?: string) {
  const s = read();
  const limit = tool === "AGENT_MAIL_LIST_POD_INBOXES" ? inboxReadLimit(s.pending) : reservationLimit;
  if (s.unmatchedReservations.length >= limit) {
    throw new Error("Match outstanding tool reservations before another inbox read.");
  }
  reserveReadCost(s, reference, started, account);
  save(lease, s);
}

export function accountReadCharge(lease: SalesLease, { chargeMills, execution, started, account, reference }: ReadBilling) {
  const s = read();
  recordReport({ account, started, category: "email", reference }, chargeMills, execution ? { settings: s, execution } : undefined);
  receiveReadCost(s, { chargeMills, execution, started, account, reference });
  save(lease, s);
  if (chargeMills) throw new Error("The provider charged for an inbox read. Review business tool costs.");
}

export type MailRead = "AGENT_MAIL_GET_THREAD" | "AGENT_MAIL_LIST_MESSAGES" | "AGENT_MAIL_GET_MESSAGE" | "AGENT_MAIL_LIST_POD_INBOXES";

export async function readTool(lease: SalesLease, tool: MailRead, args: Record<string, unknown>, purpose: "work" | "reconcile" = "work") {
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

export function finishPaid(lease: SalesLease) {
  const s = read();
  resolveCostOperation(s);
  save(lease, s);
}
