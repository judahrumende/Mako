import { requireChiefDispatch, requireMandate, withUsdReservation } from "../operating-mandate.js";
import { randomUUID } from "node:crypto";
import { privateRead } from "../inference/chatgpt-session.js";
import { publicSource } from "../sales-store.js";
import { businessEvidence, businessMcpConnected, connectBusinessMcp, recoverBusinessKey } from "./business-mcp.js";
import { assertSalesLease, type SalesLease } from "../dispatch-lock.js";
import { reconnectAllowed } from "../host-authority.js";
import { requireHostServiceIdentity } from "../host-service-identities.js";
import { storage, costs, object, text, date, read, save, requireBillingSpace, financialEvidence, parseSettings, businessSalesStatus, type Mailbox } from "./business-sales-state.js";
import { paid, readTool, finishPaid, reserveRead, accountReadCharge } from "./business-sales-dispatch.js";
import { mailboxExecution } from "./business-sales-billing.js";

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

export function activeMailbox() {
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
