import { agentIds } from "../fleet-paths.js";
import { isChief } from "../team-ownership.js";
import type { Delegation } from "../conversations/delegation-records.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { agentSummaryIndex } from "../state/agent-summary.js";
import { executionStatus, jobEvidenceFields, jobResolvedByOwner, JobStore, type Job } from "../state/jobs.js";
import { readSales, type SalesAcceptance, type Lead } from "../sales-store.js";
import { availableHistory, type FinanceHistory, type Posting } from "../finance-history.js";
import { fleetPaused } from "../state/fleet-state.js";
import { connectivityStatus } from "../state/connectivity.js";
import { usageToReview } from "../state/provider-usage.js";

type ChiefStatus = "chief" | "worker" | "unavailable";

function chiefStatus(agent: string): ChiefStatus {
  try {
    return isChief(agent) ? "chief" : "worker";
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return "unavailable";
    throw error;
  }
}

export type FeedEvent = {
  id: string;
  at: number;
  workerId: string | null;
  label: string;
  href: string;
} & (
  | { category: "Agents"; kind: "completed" | "failed" | "delegation" | "recovery" | "retry" | "pause" | "reviewResolved" }
  | { category: "Customers"; kind: "customer" }
  | { category: "Money"; kind: Exclude<Posting["type"], "opening"> | "payout-debit" | "payout-credit" | "payout-return" | "payout-recovered" | "payout-fee"; currency: "AUD"; amountCents: number }
  | { category: "Costs"; kind: "model-cost"; currency: "USD"; amountNanos: number; estimated: boolean }
  | { category: "Costs"; kind: "operating-cost" | "operating-refund"; currency: "AUD" | "USD"; amountCents: number }
);

type ContinueEvidence = { id: string; reason: string; agentId?: string; href?: string; action?: string };

const chief = "chief-of-staff";
const limit = 60;

const moneyLabels = {
  payment: "Payment confirmed", reversal: "Payment reversed", expense: "Paid expense",
  deposit: "Deposit", withdrawal: "Withdrawal",
};

function agentEvents(agent: string, workerId: string | null) {
  return readAgentSnapshot(agent, (db, config) => {
    const events: FeedEvent[] = [];
    const controls: ContinueEvidence[] = [];
    let partial = false;
    let activeExecution = false;
    const manager = isChief(agent, config);
    if (manager) {
      type Update = Pick<Delegation, "id" | "workerId" | "workerName" | "originJobId" | "state" | "updatedAt">;
      const updates = db.prepare<[string | null, string | null], Update>(`
        SELECT id, workerId, workerName, originJobId, state, updatedAt FROM chief_delegations
        WHERE ? IS NULL OR workerId = ? ORDER BY updatedAt DESC, id LIMIT ${limit}`).all(workerId, workerId);
      for (const update of updates) {
        events.push({
          category: "Agents", kind: "delegation", workerId: update.workerId,
          id: `delegation:${update.id}:${update.state}:${update.updatedAt}`, at: update.updatedAt,
          label: `${update.workerName} · Delegation ${update.state}`,
          href: `/jobs/${agent}/${encodeURIComponent(update.originJobId)}`,
        });
      }
      if (workerId !== null) return { events, controls, activeExecution, partial };
    }
    try {
      const store = new JobStore(db, false);
      const pause = store.pauseReason();
      if (pause) controls.push({ id: `pause:${agent}`, agentId: agent, reason: `${config.name} · ${pause}`,
        href: `/agents/${agent}`, action: "Review pause" });
      for (const job of store.reviews()) controls.push({ id: `review:${agent}:${job.id}`, agentId: agent,
        reason: `${config.name} · Job needs review`, href: `/jobs/${agent}/${encodeURIComponent(job.id)}`, action: "Review job" });
      const running = store.running();
      const active = running && executionStatus(running, Date.now()) === "fresh" ? running : undefined;
      activeExecution = Boolean(active);
      for (const usage of usageToReview(db, active).slice(0, limit)) controls.push({
        id: `charge:${agent}:${usage.attemptId}`, agentId: agent, reason: `${config.name} · Model charge needs review`,
        href: `/agents/${agent}?tab=jobs#reviews`, action: "Review charges",
      });
    } catch { partial = true; }
    type Outcome = Pick<Job, "id" | "state" | "output" | "finishedAt" | "resolution" | "failureKind" | "error">;
    let jobs: Outcome[];
    try {
      jobs = db.prepare<[], Outcome>(`
        SELECT id, state, error, ${jobEvidenceFields(db)}, substr(trim(output),1,180) AS output
        FROM agent_jobs WHERE state IN ('succeeded','failed')
        ORDER BY finishedAt DESC, id LIMIT ${limit}`).all();
    } catch {
      return { events, controls, activeExecution, partial: true };
    }
    for (const job of jobs) {
      if (job.finishedAt === null) {
        partial = true;
        continue;
      }
      const failed = job.state === "failed";
      const owner = jobResolvedByOwner(job);
      const summary = !owner && !failed && agent === chief && job.output ? ` · ${job.output}` : "";
      events.push({
        category: "Agents", kind: failed ? "failed" : "completed",
        id: `job:${agent}:${job.id}:${job.finishedAt}`, at: job.finishedAt, workerId: manager ? null : agent,
        label: `${config.name} · ${owner ? "Owner marked job" : "Job"} ${failed ? "failed" : "completed"}${summary}`,
        href: `/jobs/${agent}/${encodeURIComponent(job.id)}`,
      });
    }
    try {
      type Transition = { sequence: number; job_id: string; kind: "recovery" | "retry" | "pause" | "reviewResolved"; state: string; at: number };
      for (const row of db.prepare<[], Transition>(`SELECT sequence,job_id,kind,state,at FROM job_transitions
        WHERE kind IN ('recovery','retry','pause','reviewResolved') ORDER BY at DESC,sequence DESC LIMIT ${limit}`).all()) {
        const names = { recovery: "Recovery attempted", retry: row.state === "queued" ? "Retry scheduled" : "Retry held",
          pause: "Dispatch paused", reviewResolved: "Owner resolved review" };
        events.push({ category: "Agents", kind: row.kind, workerId: manager ? null : agent,
          id: `transition:${agent}:${row.sequence}`, at: row.at, label: `${config.name} · ${names[row.kind]}`,
          href: `/jobs/${agent}/${encodeURIComponent(row.job_id)}` });
      }
    } catch { partial = true; }
    try {
      type Usage = { attempt_id: string; job_id: string | null; at: string; cost: number; estimated: number };
      const usage = db.prepare<[], Usage>(`SELECT u.attempt_id,u.job_id,u.started_at AS at,u.cost_nanos AS cost,
        (u.provider='openai' AND r.attempt_id IS NULL) AS estimated
        FROM provider_usage u LEFT JOIN usage_reconciliations r USING(attempt_id)
        WHERE u.status='actual' AND u.cost_nanos IS NOT NULL
        ORDER BY u.started_at DESC,u.attempt_id LIMIT ${limit}`).all();
      for (const row of usage) {
        const at = Date.parse(row.at);
        if (!Number.isFinite(at) || !Number.isSafeInteger(row.cost) || row.cost < 0) { partial = true; continue; }
        events.push({ category: "Costs", kind: "model-cost", currency: "USD", amountNanos: row.cost,
          estimated: Boolean(row.estimated), workerId: manager ? null : agent, id: `usage:${agent}:${row.attempt_id}`, at,
          label: `${config.name} · Model cost`, href: row.job_id ? `/jobs/${agent}/${encodeURIComponent(row.job_id)}`
            : `/finance?tab=model-costs&agent=${encodeURIComponent(agent)}` });
      }
    } catch { partial = true; }
    return { events, controls, activeExecution, partial };
  });
}

const feedIndex = agentSummaryIndex((id, now) => {
  const value = agentEvents(id, null);
  return { value, expiresAt: value.partial ? now : value.activeExecution ? now + 5000 : Infinity };
});

export function liveFeed(workerId: string | null = null) {
  const checkedAt = Date.now();
  const agents = agentIds();
  let workerUnavailable = false;
  if (workerId !== null) {
    if (!agents.includes(workerId)) throw new Error("Unknown Business.");
    const status = chiefStatus(workerId);
    if (status === "chief") throw new Error("Unknown Business.");
    workerUnavailable = status === "unavailable";
  }
  const { events, unavailable } = businessEvents(availableHistory(checkedAt), workerId, limit);
  const controls: ContinueEvidence[] = [];
  const unavailableAgents: string[] = [];
  if (fleetPaused()) controls.push({ id: "fleet-pause", reason: "Autopilot paused", href: "/", action: "Review fleet pause" });
  try {
    const state = connectivityStatus().state;
    if (state !== "online") controls.push({ id: "connectivity", reason: state === "offline" ? "Online work paused while offline"
      : state === "awaiting" ? "Checking permissions, funds and pending actions before online work continues"
      : "This host cannot resume online work" });
  } catch { unavailable.add("Agents"); }
  if (workerUnavailable) {
    unavailable.add("Agents");
    if (workerId) unavailableAgents.push(workerId);
  }
  const read = feedIndex(agents, checkedAt);
  for (const agent of agents) {
    try {
      if (workerUnavailable && agent === workerId) continue;
      const scoped = workerId !== null && agent !== workerId;
      if (scoped) {
        const status = chiefStatus(agent);
        if (status === "unavailable") {
          unavailable.add("Agents");
          unavailableAgents.push(agent);
          continue;
        }
        if (status !== "chief") continue;
      }
      const row = scoped ? agentEvents(agent, workerId) : read(agent);
      if (row.partial) {
        unavailable.add("Agents");
        unavailableAgents.push(agent);
      }
      events.push(...row.events);
      controls.push(...row.controls);
    } catch { unavailable.add("Agents"); unavailableAgents.push(agent); }
  }
  events.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  const counts = new Map<string, number>();
  const recent = events.filter(({ category, at }) => {
    if (at > checkedAt) return false;
    const count = (counts.get(category) ?? 0) + 1;
    counts.set(category, count);
    return count <= limit;
  });
  return { events: recent.map(event => ({ ...event })), controls: controls.slice(0, limit), controlCount: controls.length,
    unavailable: [...unavailable], unavailableAgents, checkedAt, limit };
}

export function businessEvents(ledger: FinanceHistory | null, workerId: string | null = null, maxRows = -1) {
  const events: FeedEvent[] = [];
  const unavailable = new Set<FeedEvent["category"]>();
  if (workerId === null) try {
    type Customer = Pick<SalesAcceptance, "leadId" | "acceptedAt"> & Pick<Lead, "organization">;
    const customers = readSales(db => db.prepare<[number], Customer>(`
      SELECT leadId, organization, min(acceptedAt) AS acceptedAt FROM sales_orders
      JOIN sales_leads ON sales_leads.id = leadId
      GROUP BY leadId ORDER BY acceptedAt DESC, leadId LIMIT ?`).all(maxRows));
    for (const customer of customers ?? []) {
      events.push({
        category: "Customers", kind: "customer", workerId: null,
        id: `customer:${customer.leadId}`, at: customer.acceptedAt,
        label: `New customer · ${customer.organization} accepted a first order`,
        href: `/work?view=sales&lead=${encodeURIComponent(customer.leadId)}`,
      });
    }
  } catch { unavailable.add("Customers"); }
  if (ledger) {
    const { ordered, snapshot } = ledger;
    if (snapshot && !snapshot.paymentEvidenceAvailable) unavailable.add("Money");
    if (snapshot?.operating === null) {
      unavailable.add("Costs");
      if (workerId === null) unavailable.add("Money");
    }
    const operating = snapshot?.operating;
    if (operating) {
      // Owner transfers belong to the fleet. A debit is pending evidence until
      // the independently observed receiving credit arrives.
      if (workerId === null) for (const row of operating.payouts) {
        if (row.at > ledger.checkedAt) continue;
        const labels = { debit: "Owner payout sent, awaiting receipt", credit: "Owner payout received",
          return: "Owner payout returned", recovered: "Returned payout recovered", fee: "Payout fee" };
        events.push({ category: "Money", kind: `payout-${row.kind}` as Extract<FeedEvent, { category: "Money" }>["kind"],
          currency: "AUD", amountCents: row.amountCents, id: `payout:${row.statementId}`, at: row.at,
          workerId: null, label: labels[row.kind as keyof typeof labels],
          href: `/finance?tab=overview#payout-${row.statementId}` });
      }
      for (const row of operating.expenses) {
        if (row.status !== "settled" || row.settledAt === null || row.settledAt > ledger.checkedAt ||
          (workerId !== null && row.agent !== workerId)) continue;
        events.push({ category: "Costs", kind: "operating-cost", currency: row.currency, amountCents: row.amountCents,
          id: `operating:${row.id}`, at: row.settledAt, workerId: row.agent === chief ? null : row.agent,
          label: `${row.agent} · ${row.service} paid`, href: `/finance?tab=overview#expense-${encodeURIComponent(row.id)}` });
        for (const refund of operating.refunds.filter(item => item.id === row.id && item.at <= ledger.checkedAt)) {
          events.push({ category: "Costs", kind: "operating-refund", currency: refund.currency, amountCents: -refund.amountCents,
            id: `operating-refund:${row.id}`, at: refund.at, workerId: row.agent === chief ? null : row.agent,
            label: `${row.agent} · ${row.service} refund`, href: `/finance?tab=overview#expense-${encodeURIComponent(row.id)}` });
        }
      }
    }
    for (const { id, type, at, amountCents, agentId, reference, href } of ordered) {
      if (type === "opening" || (workerId !== null && workerId !== agentId)) continue;
      events.push({
        category: "Money", kind: type, currency: "AUD", amountCents, at, id,
        workerId: agentId === chief ? null : agentId,
        label: [agentId ?? "Fleet", moneyLabels[type], reference].filter(Boolean).join(" · "),
        href: reference && href.includes("tab=invoices") ? `${href}&invoice=${encodeURIComponent(reference)}` : href,
      });
    }
  } else unavailable.add("Money");
  return { events, unavailable };
}
