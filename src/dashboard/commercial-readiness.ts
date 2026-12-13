import { financeReadSchema } from "../finance-read-schema.js";
import { readFinanceDatabase, readFinanceOverview } from "../manual-finance.js";
import { operatingMandate, type MandateTerms } from "../operating-mandate.js";
import { dispatcherObservations } from "../state/dispatcher-observations.js";
import { fleetPaused } from "../state/fleet-state.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { remainingMonthlyAllowance, usageToReview } from "../state/provider-usage.js";
import { providerCapabilities } from "../inference/provider-capabilities.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { braveSearchSettings } from "../integrations/brave-search.js";
import { readSales } from "../sales-store.js";
import { demandReads } from "../sales-demand.js";
import { mailStatus } from "../sales-mail.js";
import { orderOperations } from "../order-operations.js";
import { readTradingIdentity } from "../trading-identity.js";
import type { connectionHealth } from "./connection-health.js";

const invoices = "/finance?tab=invoices&agent=chief-of-staff";
const sales = "/work?view=sales";
const policy = "/settings#mandate";
const chiefId = "chief-of-staff";
type Connections = ReturnType<typeof connectionHealth>;

type Check = {
  source: string;
  verification: "manual" | "automatic" | "local";
  freshness: "current" | "missing" | "stale" | "unavailable";
  lastSuccessAt: number | null;
  reason: string | null;
  remedy: string;
  href: string;
};

function confirmation(source: string, days: number, read: () => number | null | undefined,
  remedy: string, href: string, now: number): Check {
  const base = { source, remedy, href, lastSuccessAt: null, verification: "manual" } satisfies Partial<Check>;
  try {
    const at = read();
    if (at == null) return { ...base, freshness: "missing", reason: `${source} needs confirmation.` };
    if (!Number.isSafeInteger(at) || at <= 0 || at > now) throw new Error("Invalid confirmation time.");
    const stale = now - at >= days * 86_400_000;
    return { ...base, lastSuccessAt: at, freshness: stale ? "stale" : "current",
      reason: stale ? `${source} needs review after ${days} days.` : null };
  } catch {
    return { ...base, freshness: "unavailable", reason: `${source} evidence is unavailable.` };
  }
}

function observe<T>(read: () => T) {
  try { return read(); } catch { return undefined; }
}

function access(item: Connections["search"]): Check {
  const { state, provider, lastSuccessAt, remedy, href } = item;
  return { source: provider, verification: "automatic", lastSuccessAt, href, remedy: remedy ?? "Review connection",
    freshness: state === "verified" ? "current" : state === "stale" || state === "expired" ? "stale"
      : state === "unavailable" ? "unavailable" : "missing",
    reason: state === "verified" ? null : `${provider} access is ${state}.` };
}

function stage(scope: string, checks: Check[], available: "manual" | "ready" = "manual") {
  return { scope, state: checks.some(check => check.reason) ? "blocked" : available, checks };
}

function policyCheck(now: number) {
  const saved = observe(operatingMandate);
  const current = saved?.current;
  const evidence = saved ? confirmation("Operating mandate", 180, () => current?.confirmedAt,
    "Review mandate", policy, now) : unavailable("Operating mandate", "Review mandate", policy);
  const terms = current?.terms;
  function permission(allowed: (terms: MandateTerms) => boolean, reason: string): Check {
    if (!current || evidence.reason) return evidence;
    if (saved?.policyVersion !== current.policyVersion) {
      return { ...evidence, freshness: "stale", reason: "The policy changed. Review the new terms." };
    }
    return allowed(current.terms) ? evidence : { ...evidence, reason };
  }
  return { terms, permission };
}

function unavailable(source: string, remedy: string, href: string): Check {
  return { source, remedy, href, verification: "local", lastSuccessAt: null, freshness: "unavailable", reason: `${source} evidence is unavailable.` };
}

function local(source: string, result: string | null | undefined, remedy: string, href: string, now: number): Check {
  if (result === undefined) return unavailable(source, remedy, href);
  return { source, remedy, href, verification: "local", reason: result, lastSuccessAt: result ? null : now, freshness: "current" };
}

function runtime(now: number): Check {
  const observations = dispatcherObservations(now).filter(record => record.automatic && record.lastObservedAt !== null);
  const latest = observations.sort((a, b) => Number(b.lastObservedAt) - Number(a.lastObservedAt))[0];
  if (fleetPaused()) return { ...local("Fleet", "The fleet is paused.", "Review fleet pause", "/workspace", now),
    lastSuccessAt: latest?.lastObservedAt ?? null };
  return { source: "Automatic dispatcher", verification: "automatic", lastSuccessAt: latest?.lastObservedAt ?? null,
    freshness: latest?.fresh ? "current" : latest ? "stale" : "missing",
    reason: latest?.fresh ? null : "No current automatic dispatcher heartbeat.",
    remedy: "Check dispatcher activity", href: "/live" };
}

function modelCheck(now: number) {
  const reason = observe(() => readAgentSnapshot(chiefId, (db, config, directory) => {
    const { policy, canAuthorizeWork } = providerCapabilities(config, directory);
    if (!canAuthorizeWork || policy.monetary?.provider !== "openai") return "Capped Chief work is not enabled.";
    if (usageToReview(db).length) return "Resolve unconfirmed model charges.";
    return remainingMonthlyAllowance(db, policy.monetary.budget) > 0 ? null : "The Chief’s API allowance is exhausted.";
  }));
  return local("Chief spending", reason, "Review model costs", "/finance?tab=model-costs&agent=chief-of-staff", now);
}

function toolAllowance(item: Connections["search"], now: number) {
  const reason = observe(() => {
    if (item.id === "brave") return braveSearchSettings()?.enabled ? null : "Brave discovery is off.";
    if (item.id === "gmail") return null;
    const tools = businessSalesStatus();
    if (tools.pending) return "Resolve the pending business tool charge.";
    if (item.id === "tavily" && !tools.enabled) return "Sales discovery is off.";
    const cost = item.id === "tavily" ? tools.costs.search : tools.costs.send;
    return tools.allowanceMills - tools.reservedMills >= cost ? null : "The business tool allowance is insufficient.";
  });
  return local(`${item.provider} permission and allowance`, reason, "Review Sales tools", `${sales}#sales-connections`, now);
}

function discovery(now: number) {
  const reason = observe(() => {
    const result = readSales(db => {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_experiments'").get()) return;
      const test = demandReads(db).current(now);
      if (!test || test.blocker) return;
      const business = businessSalesStatus();
      if (business.connected && business.reservedMills + business.costs.search > test.businessCeilingMills) {
        return "The approved discovery test allowance is exhausted.";
      }
      const day = new Date(now).toISOString().slice(0, 10);
      return db.prepare("SELECT 1 FROM sales_search_runs WHERE day=?").get(day)
        ? "The daily search has already been claimed. Check its outcome before the next UTC day." : null;
    });
    return result === undefined ? "Approve an active discovery test." : result;
  });
  return local("Discovery test", reason, "Review discovery limits", sales, now);
}

function salesPermission(mailbox: Connections["mailbox"], inboundOnly: boolean, now: number) {
  const reason = observe(() => {
    const tools = businessSalesStatus();
    const account = mailbox.id === "gmail" ? mailStatus().email : tools.email;
    const permitted = readSales(db => {
      const demand = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_experiments'").get() ? demandReads(db) : null;
      const test = demand?.current(now);
      if (test?.blocker || test && mailbox.id === "agentmail" && tools.reservedMills + tools.costs.send > test.businessCeilingMills) return false;
      const leads = db.prepare<[number, number, number, string | null, string | null], { id: string }>(`
        SELECT l.id FROM sales_leads l WHERE stage='qualified' AND consentAt<=? AND consentExpiresAt>?
        AND email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales_suppressed s WHERE s.email=l.email)
        AND (?=0 OR EXISTS (SELECT 1 FROM sales_inbound i WHERE i.leadId=l.id AND i."from"=l.email))
        AND NOT EXISTS (SELECT 1 FROM sales_inbound i WHERE i.leadId=l.id AND i.account IS NOT ?)
        AND NOT EXISTS (SELECT 1 FROM sales_messages m WHERE m.leadId=l.id
          AND (m.state IN ('sending','unconfirmed') OR (m.state='sent' AND m.account IS NOT ?)))`);
      for (const lead of leads.iterate(now, now, Number(inboundOnly), account, account)) {
        if (!demand?.organizationSuppressed(lead.id)) return true;
      }
      return false;
    });
    return permitted ? null : "No eligible quote for this mailbox. Check permission and discovery limits.";
  });
  return local("Recipient permission", reason, "Review permitted contacts", sales, now);
}

async function deliveryCheck(mailbox: Connections["mailbox"], inboundOnly: boolean, now: number) {
  const source = "Settled delivery draft";
  const remedy = "Check orders and drafts";
  try {
    const account = mailbox.id === "gmail" ? mailStatus().email : businessSalesStatus().email;
    const drafts = readSales(db => db.prepare<[number, string | null, string | null], {
      orderId: string; email: string; inputFingerprint: string; amountCents: number;
    }>(`SELECT m.orderId,l.email,o.inputFingerprint,o.amountCents FROM sales_messages m
      JOIN sales_leads l ON l.id=m.leadId JOIN sales_orders o ON o.leadId=l.id AND o.orderId=m.orderId
      WHERE m.kind='delivery' AND m.state='draft' AND l.stage='invoiced' AND l.consentAt IS NOT NULL
      AND o.issuedAt IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales_suppressed s WHERE s.email=l.email)
      AND (?=0 OR EXISTS (SELECT 1 FROM sales_inbound i WHERE i.leadId=l.id AND i."from"=l.email))
      AND NOT EXISTS (SELECT 1 FROM sales_inbound i WHERE i.leadId=l.id AND i.account IS NOT ?)
      AND NOT EXISTS (SELECT 1 FROM sales_messages p WHERE p.leadId=l.id
        AND (p.state IN ('sending','unconfirmed') OR (p.state='sent' AND p.account IS NOT ?)))`)
      .all(Number(inboundOnly), account, account));
    if (!drafts?.length) return local(source, "No permitted delivery draft for this mailbox.", remedy, sales, now);
    const orders = await orderOperations(chiefId).list();
    const ready = drafts.some(draft => orders.some(order => order.id === draft.orderId &&
      order.catalog?.inputFingerprint === draft.inputFingerprint && order.amountCents === draft.amountCents &&
      order.recipient === draft.email && order.state === "delivering"));
    return local(source, ready ? null : "Check the approved files and active settlement for this order.", remedy, sales, now);
  } catch {
    return unavailable(source, remedy, sales);
  }
}

export async function commercialReadiness(chief: "configured" | "missing" | "unavailable", connections: Connections,
  mode: "real" | "fixture" | "off", now = Date.now()) {
  const { terms, permission } = policyCheck(now);
  const configured = local("Chief", chief === "unavailable" ? undefined : chief === "missing" ? "Set up a Chief first." : null,
    "Review Chief setup", chief === "missing" ? "/agents/new" : "/agents", now);
  const bank = confirmation("Receiving bank", 90, () => readFinanceDatabase(db =>
    db.prepare<[], number>(financeReadSchema(db).sql(
      "SELECT confirmedAt FROM bank_confirmation CROSS JOIN bank_details")).pluck().get()),
  "Review deposit details", invoices, now);
  const funds = local("Available funds", observe(() => {
    const { budget } = readFinanceOverview(null);
    if (budget.reserveShortfallCents === null) return undefined;
    if (!budget.configured) return "No operating funds are configured.";
    const extraReserve = Math.max(0, (terms?.reserveAudCents ?? 0) - budget.reserveCents);
    return budget.availableCents > extraReserve ? null : "No funds are available above reserves and commitments.";
  }), "Review spending limits", "/finance?tab=purchases", now);
  const research = stage("Chief research with public search", [configured, runtime(now),
    permission(t => t.research && t.openAi && t.monthlyUsdCents > 0 && (connections.search.id !== "tavily" || t.tavily),
      "Research, its tools or USD spending are not authorised."),
    access(connections.api), modelCheck(now), funds, access(connections.search), toolAllowance(connections.search, now),
    discovery(now)], "ready");
  const mail = [configured, permission(t => t.customerReplies && t.supplierAudits &&
    (connections.mailbox.id !== "agentmail" || t.agentMail && t.monthlyUsdCents > 0),
  "Buyer contact or the mailbox is not authorised."), access(connections.mailbox), toolAllowance(connections.mailbox, now)];
  const recipient = salesPermission(connections.mailbox, terms?.inboundOnly ?? true, now);
  const delivery = await deliveryCheck(connections.mailbox, terms?.inboundOnly ?? true, now);
  const trading = observe(() => readFinanceDatabase(readTradingIdentity) ?? null);
  const billing = "/finance?tab=checkout";
  const identity = trading === undefined ? unavailable("Trading identity", "Review invoice identity", billing)
    : confirmation("Trading identity", 180, () => trading?.confirmedAt, "Review invoice identity", billing, now);
  if (!identity.reason && trading?.invoiceBlocked) identity.reason = trading.unresolved.join(" ");
  const stages = {
    research,
    contact: stage("Send a permitted quote with exact Owner approval", [...mail, recipient]),
    invoice: stage("Prepare a bank invoice after buyer agreement and input checks", [configured,
      permission(t => t.supplierAudits, "Supplier audits are not authorised."), identity, bank]),
    settlement: stage("Confirm a bank transfer against the statement", [bank]),
    delivery: stage("Send a verified report with exact Owner approval", [...mail, delivery]),
  };
  const blockers = [...new Set(Object.values(stages).flatMap(item => item.checks.filter(check => check.reason)))];
  if (trading?.unresolved.length && !identity.reason) {
    blockers.push({ ...identity, source: "Independent trading checks", reason: trading.unresolved.join(" "),
      freshness: "missing", lastSuccessAt: null });
  }
  return { ...stages,
    unattended: stage("Operate without the Owner", [...blockers, {
      source: "Bank settlement", verification: "manual", freshness: "missing", lastSuccessAt: null,
      reason: "Bank receipts require manual confirmation.", remedy: "Review receipts", href: invoices,
    }, local("Mail approval", "The Owner must approve each sales message.", "Review Sales", sales, now),
    ...(mode === "fixture" ? [local("Execution", "Simulated execution is not live.", "Review setup", "/settings", now)] : [])]),
  };
}
