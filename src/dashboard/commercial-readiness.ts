import { financeReadSchema } from "../finance-read-schema.js";
import { readFinanceDatabase, readOperatingFunds } from "../manual-finance.js";
import { operatingMandate, remainingFleetUsdNanos, type MandateTerms } from "../operating-mandate.js";
import { dispatcherObservations } from "../state/dispatcher-observations.js";
import { fleetPaused } from "../state/fleet-state.js";
import { connectivity } from "../state/connectivity.js";
import { JobStore } from "../state/jobs.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { remainingMonthlyAllowance, usageToReview } from "../state/provider-usage.js";
import { minimumReservationNanos } from "../inference/chatgpt.js";
import { providerCapabilities } from "../inference/provider-capabilities.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { braveSearchSettings } from "../integrations/brave-search.js";
import { readSales, salesDraftContext } from "../sales-store.js";
import { invoiceDraftsMatch } from "../sales-orders.js";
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
  key: string;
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
  const base = { key: source, source, remedy, href, lastSuccessAt: null, verification: "manual" } satisfies Partial<Check>;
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
  return { key: item.id, source: provider, verification: "automatic", lastSuccessAt, href, remedy: remedy ?? "Review connection",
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
  const terms = current?.policyVersion === saved?.policyVersion ? current?.terms : undefined;
  function permission(key: string, allowed: (terms: MandateTerms) => boolean, reason: string): Check {
    if (!current || evidence.reason) return evidence;
    if (saved?.policyVersion !== current.policyVersion) {
      return { ...evidence, freshness: "stale", reason: "The policy changed. Review the new terms." };
    }
    return { ...evidence, key, reason: allowed(current.terms) ? null : reason };
  }
  return { terms, permission };
}

function unavailable(source: string, remedy: string, href: string): Check {
  return { key: source, source, remedy, href, verification: "local", lastSuccessAt: null, freshness: "unavailable", reason: `${source} evidence is unavailable.` };
}

function local(source: string, result: string | null | undefined, remedy: string, href: string, now: number): Check {
  if (result === undefined) return unavailable(source, remedy, href);
  return { key: source, source, remedy, href, verification: "local", reason: result, lastSuccessAt: result ? null : now, freshness: "current" };
}

function runtime(now: number): Check {
  const observations = dispatcherObservations(now).filter(record => record.automatic && record.lastObservedAt !== null);
  const latest = observations.sort((a, b) => Number(b.lastObservedAt) - Number(a.lastObservedAt))[0];
  return { key: "dispatcher", source: "Automatic dispatcher", verification: "automatic", lastSuccessAt: latest?.lastObservedAt ?? null,
    freshness: latest?.fresh ? "current" : latest ? "stale" : "missing",
    reason: latest?.fresh ? null : "No current automatic dispatcher heartbeat.",
    remedy: "Check dispatcher activity", href: "/live" };
}

function modelCheck(now: number, fleetNanos: number | undefined) {
  const model = observe(() => readAgentSnapshot(chiefId, (db, config, directory) => {
    const { policy, canAuthorizeWork } = providerCapabilities(config, directory);
    if (policy.monetary?.provider !== "openai") return { reason: "Capped Chief work is not enabled." };
    if (usageToReview(db).length) return { reason: "Resolve unconfirmed model charges." };
    const { budget } = policy.monetary;
    const agentNanos = remainingMonthlyAllowance(db, budget);
    const request = Math.min(agentNanos, budget.maxRequestNanos);
    const reason = !canAuthorizeWork ? "Capped Chief work is not enabled."
      : request < minimumReservationNanos ? "The Chief’s API allowance cannot cover a request." : null;
    return { reason, chiefRemainingNanos: fleetNanos === undefined ? null : Math.min(agentNanos, fleetNanos),
      chiefRequestNanos: fleetNanos === undefined ? null : Math.min(request, fleetNanos) };
  }));
  return { check: local("Chief spending", model?.reason, "Review model costs", "/finance?tab=model-costs&agent=chief-of-staff", now),
    chiefRemainingNanos: model?.chiefRemainingNanos ?? null, chiefRequestNanos: model?.chiefRequestNanos ?? null };
}

function fleetAllowance(terms: MandateTerms | undefined, now: number) {
  const budget = observe(() => {
    const tools = businessSalesStatus(now);
    if (!terms || tools.unreportedReadCalls || tools.unreportedCalls || tools.pending) return;
    return { remaining: remainingFleetUsdNanos(terms, tools, now), undated: tools.undatedMills > 0, costs: tools.costs };
  });
  function blocker(id: Connections["search"]["id"]) {
    if (!budget) return;
    const { remaining, costs } = budget;
    if (!remaining && budget.undated) return "Undated tool costs limit the fleet’s monthly USD allowance.";
    if (!remaining) return "The monthly fleet USD ceiling is exhausted.";
    const covered = id === "agentmail" ? remaining >= costs.send * 1_000_000
      : remaining >= minimumReservationNanos + (id === "tavily" ? costs.search * 1_000_000 : 0);
    return covered ? null : "The fleet cannot cover this work within its USD ceiling.";
  }
  const check = (item: Connections["search"]) => ({
    ...local("Fleet USD allowance", blocker(item.id), "Review fleet costs", "/finance?tab=model-costs", now),
    key: `fleet-${item.id}`,
  });
  return { check, remaining: terms?.monthlyUsdCents === 0 ? 0 : budget?.undated ? undefined : budget?.remaining };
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

const eligibleThread = `
  l.email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales_suppressed s WHERE s.email=l.email)
  AND (@inboundOnly=0 OR EXISTS (SELECT 1 FROM sales_inbound i WHERE i.leadId=l.id AND i."from"=l.email))
  AND NOT EXISTS (SELECT 1 FROM sales_inbound i WHERE i.leadId=l.id AND i.account IS NOT @account)
  AND NOT EXISTS (SELECT 1 FROM sales_messages p WHERE p.leadId=l.id
    AND (p.state IN ('sending','unconfirmed') OR (p.state='sent' AND p.account IS NOT @account)))
  AND (@newThreads=1 OR EXISTS (SELECT 1 FROM sales_inbound i WHERE i.leadId=l.id)
    OR EXISTS (SELECT 1 FROM sales_messages p WHERE p.leadId=l.id AND p.state='sent'))`;

function threadFilter(mailbox: Connections["mailbox"], inboundOnly: boolean) {
  const tools = businessSalesStatus();
  const gmail = mailbox.id === "gmail";
  return { account: gmail ? mailStatus().email : tools.email, inboundOnly: Number(inboundOnly),
    newThreads: Number(gmail ? !tools.connected : tools.connected) };
}

function salesPermission(mailbox: Connections["mailbox"], inboundOnly: boolean, now: number) {
  const eligible = observe(() => {
    const tools = businessSalesStatus();
    const filter = threadFilter(mailbox, inboundOnly);
    return readSales(db => {
      const demand = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_experiments'").get() ? demandReads(db) : null;
      const test = demand?.current(now);
      if (test?.blocker || test && mailbox.id === "agentmail" && tools.reservedMills + tools.costs.send > test.businessCeilingMills) return false;
      const parameters = { ...filter, now };
      const leads = db.prepare<typeof parameters, { id: string }>(`
        SELECT l.id FROM sales_leads l WHERE stage='qualified' AND consentAt<=@now
        AND COALESCE(consentExpiresAt, consentAt + 30*86400000)>@now AND ${eligibleThread}`);
      let hasDraft = false;
      let canWrite = false;
      let awaitingReply = false;
      for (const lead of leads.iterate(parameters)) {
        if (demand?.organizationSuppressed(lead.id)) continue;
        const { blocker } = salesDraftContext(db, lead.id);
        if (blocker === "draft") hasDraft = true;
        else if (blocker === "reply") awaitingReply = true;
        else if (test && demand?.hasConversation(test.id, lead.id)) return "quote";
        else canWrite = true;
      }
      if (hasDraft) return "draft";
      if (canWrite) return "correspondence";
      return awaitingReply ? "reply" : false;
    }) ?? false;
  });
  const reason = eligible === "reply" ? "Wait for a new buyer reply before preparing a follow-up."
    : eligible === undefined ? undefined : eligible ? null : "Check recipient permission and discovery limits for this mailbox.";
  return { check: local("Recipient permission", reason, "Review permitted contacts", sales, now),
    scope: eligible === "quote" ? "Prepare a qualified quote for exact Owner approval"
      : eligible === "draft" ? "Review the existing draft for exact Owner approval" : "Review permitted correspondence for exact Owner approval" };
}

async function deliveryCheck(mailbox: Connections["mailbox"], inboundOnly: boolean, now: number) {
  const source = "Settled delivery draft";
  const remedy = "Check orders and drafts";
  try {
    const filter = threadFilter(mailbox, inboundOnly);
    const drafts = readSales(db => db.prepare<typeof filter, {
      orderId: string; email: string; inputFingerprint: string; amountCents: number;
    }>(`SELECT m.orderId,l.email,o.inputFingerprint,o.amountCents FROM sales_messages m
      JOIN sales_leads l ON l.id=m.leadId JOIN sales_orders o ON o.leadId=l.id AND o.orderId=m.orderId
      WHERE m.kind='delivery' AND m.state='draft' AND l.stage='invoiced' AND l.consentAt IS NOT NULL
      AND o.issuedAt IS NOT NULL AND ${eligibleThread}`).all(filter));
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

function availableFunds(terms: MandateTerms | undefined, now: number) {
  const funds = observe(() => readOperatingFunds(terms, now));
  const reason = funds === undefined ? undefined : !funds.configured ? "No operating funds are configured."
    : funds.availableAudCents > 0 ? null : "No funds are available above reserves, commitments and the AUD ceiling.";
  return { check: local("Available funds", reason, "Review spending limits", "/finance?tab=purchases", now), funds };
}

async function mailReadiness(connections: Connections, dispatch: Check[], { terms, permission }: ReturnType<typeof policyCheck>,
  allowance: ReturnType<typeof fleetAllowance>, now: number) {
  const inboundOnly = terms?.inboundOnly ?? true;
  async function mailStages(mailbox: Connections["mailbox"]) {
    const paid = mailbox.id === "agentmail";
    const mail = [...dispatch, permission(`mail-policy-${mailbox.id}`, t => t.customerReplies && t.supplierAudits &&
      (!paid || t.agentMail && t.monthlyUsdCents > 0), "Buyer contact or the mailbox is not authorised."),
      access(mailbox), toolAllowance(mailbox, now), ...(paid ? [allowance.check(mailbox)] : [])];
    const recipient = salesPermission(mailbox, inboundOnly, now);
    const draft = await deliveryCheck(mailbox, inboundOnly, now);
    function route(scope: string, evidence: Check) {
      return { eligible: !evidence.reason, assessment: stage(`${mailbox.provider} · ${scope}`, [...mail, evidence]) };
    }
    return { contact: route(recipient.scope, recipient.check), delivery: route("Send a verified report with exact Owner approval", draft) };
  }
  const primary = await mailStages(connections.mailbox);
  const gmail = connections.gmail && await mailStages(connections.gmail);
  function select(name: keyof typeof primary) {
    const alternative = gmail?.[name];
    if (primary[name].assessment.state === "blocked" && alternative?.eligible) return alternative.assessment;
    return primary[name].assessment;
  }
  return { contact: select("contact"), delivery: select("delivery") };
}

type ChiefStatus = "configured" | "missing" | "unavailable";

function chiefDispatch(chief: ChiefStatus, now: number) {
  if (chief !== "configured") return local("Chief", chief === "unavailable" ? undefined : "Set up a Chief first.",
    "Review Chief setup", chief === "missing" ? "/agents/new" : "/agents", now);
  if (fleetPaused()) return local("Fleet", "The fleet is paused.", "Review fleet pause", "/workspace", now);
  return local("Chief", observe(() => readAgentSnapshot(chiefId, db => new JobStore(db, false).pauseReason() ? "The Chief is paused." : null)),
    "Review Chief pause", "/agents/chief-of-staff", now);
}

export async function commercialReadiness(chief: ChiefStatus, connections: Connections,
  mode: "real" | "fixture" | "off", now = Date.now()) {
  const mandate = policyCheck(now);
  const { terms, permission } = mandate;
  const allowance = fleetAllowance(terms, now);
  const configured = chiefDispatch(chief, now);
  const dispatch = [configured];
  const path = observe(() => connectivity()?.state ?? null);
  if (path !== null) dispatch.push(local("Connectivity", path === "offline" ? "Offline."
    : path === "awaiting" ? "Checking recovery." : undefined, "Check connection", "/workspace", now));
  const bank = confirmation("Receiving bank", 90, () => readFinanceDatabase(db =>
    db.prepare<[], number>(financeReadSchema(db).sql(
      "SELECT confirmedAt FROM bank_confirmation CROSS JOIN bank_details")).pluck().get()),
  "Review deposit details", invoices, now);
  const model = modelCheck(now, allowance.remaining);
  const { check: cashCheck, funds } = availableFunds(terms, now);
  const spending = terms ? {
    remainingUsdNanos: allowance.remaining ?? null, chiefRemainingNanos: model.chiefRemainingNanos,
    chiefRequestNanos: model.chiefRequestNanos, remainingAudCents: funds?.remainingAudCents ?? null,
    availableAudCents: funds?.availableAudCents ?? null, protectedAudCents: funds?.protectedAudCents ?? null,
  } : null;
  const research = { spending, ...stage("Chief research with public search", [...dispatch, runtime(now),
    permission("research-policy", t => t.research && t.openAi && t.monthlyUsdCents > 0 && (connections.search.id !== "tavily" || t.tavily),
      "Research, its tools or USD spending are not authorised."),
    access(connections.api), model.check, cashCheck, access(connections.search), toolAllowance(connections.search, now),
    allowance.check(connections.search), discovery(now)], "ready") };
  const { contact, delivery } = await mailReadiness(connections, dispatch, mandate, allowance, now);
  const trading = observe(() => readFinanceDatabase(readTradingIdentity) ?? null);
  const billing = "/finance?tab=checkout";
  const identity = trading === undefined ? unavailable("Trading identity", "Review invoice identity", billing)
    : confirmation("Trading identity", 180, () => trading?.confirmedAt, "Review invoice identity", billing, now);
  if (!identity.reason && trading?.invoiceBlocked) identity.reason = trading.unresolved.join(" ");
  const billingIdentity = trading?.billing;
  const drafts = billingIdentity ? [local("Invoice drafts", observe(() => invoiceDraftsMatch(billingIdentity)
    ? null : "A saved invoice does not match the current trading identity."), "Review invoice drafts", sales, now)] : [];
  const stages = {
    research,
    contact,
    invoice: stage("Prepare a bank invoice after buyer agreement and input checks", [configured,
      permission("invoice-policy", t => t.supplierAudits, "Supplier audits are not authorised."), identity,
      independent("Register evidence", trading?.external ?? null), independent("Adviser review", trading?.professional ?? null),
      bank, ...drafts]),
    settlement: stage("Confirm a bank transfer against the statement", [bank]),
    delivery,
  };
  const checks = Object.values(stages).flatMap(stage => stage.checks).filter(check => check.reason);
  const blockers = [...new Map(checks.map(check => [check.key, check])).values()];
  function independent(source: string, evidence: NonNullable<typeof trading>["external"]) {
    const remedy = "Review signed evidence";
    if (trading === undefined) return unavailable(source, remedy, billing);
    const check = confirmation(source, 180, () => evidence?.checkedAt, remedy, billing, now);
    if (evidence?.status === "conflict" || evidence?.status === "concern") {
      check.reason = `Resolve the ${evidence.status} in Billing.`;
      check.lastSuccessAt = null;
    }
    return check;
  }
  return { ...stages,
    unattended: stage("Operate without the Owner", [...blockers,
    independent("Register evidence", trading?.external ?? null), independent("Adviser review", trading?.professional ?? null), {
      key: "settlement", source: "Bank settlement", verification: "manual", freshness: "missing", lastSuccessAt: null,
      reason: "Bank receipts require manual confirmation.", remedy: "Review receipts", href: invoices,
    }, local("Mail approval", "The Owner must approve each sales message.", "Review Sales", sales, now),
    ...(mode === "fixture" ? [local("Execution", "Simulated execution is not live.", "Review setup", "/settings", now)] : [])]),
  };
}
