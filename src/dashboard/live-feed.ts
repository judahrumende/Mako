import { agentIds } from "../fleet-paths.js";
import { isChief } from "../team-ownership.js";
import type { Delegation } from "../conversations/delegation-records.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { agentSummaryIndex } from "../state/agent-summary.js";
import { jobEvidenceFields, jobResolvedByOwner, type Job } from "../state/jobs.js";
import { readSales, type SalesAcceptance, type Lead } from "../sales-store.js";
import { availableHistory, type FinanceHistory, type Posting } from "../finance-history.js";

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
  | { category: "Agents"; kind: "completed" | "failed" | "delegation" }
  | { category: "Customers"; kind: "customer" }
  | { category: "Money"; kind: Exclude<Posting["type"], "opening">; currency: "AUD"; amountCents: number }
);

const chief = "chief-of-staff";
const limit = 60;

const moneyLabels = {
  payment: "Payment confirmed", reversal: "Payment reversed", expense: "Paid expense",
  deposit: "Deposit", withdrawal: "Withdrawal",
};

function agentEvents(agent: string, workerId: string | null) {
  return readAgentSnapshot(agent, (db, config) => {
    const events: FeedEvent[] = [];
    let partial = false;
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
      if (workerId !== null) return { events, partial };
    }
    type Outcome = Pick<Job, "id" | "state" | "output" | "finishedAt" | "resolution" | "failureKind" | "error">;
    let jobs: Outcome[];
    try {
      jobs = db.prepare<[], Outcome>(`
        SELECT id, state, error, ${jobEvidenceFields(db)}, substr(trim(output),1,180) AS output
        FROM agent_jobs WHERE state IN ('succeeded','failed')
        ORDER BY finishedAt DESC, id LIMIT ${limit}`).all();
    } catch {
      return { events, partial: true };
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
    return { events, partial };
  });
}

const feedIndex = agentSummaryIndex((id, now) => {
  const value = agentEvents(id, null);
  return { value, expiresAt: value.partial ? now : Infinity };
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
  if (workerUnavailable) unavailable.add("Agents");
  const read = feedIndex(agents, checkedAt);
  for (const agent of agents) {
    try {
      if (workerUnavailable && agent === workerId) continue;
      const scoped = workerId !== null && agent !== workerId;
      if (scoped) {
        const status = chiefStatus(agent);
        if (status === "unavailable") {
          unavailable.add("Agents");
          continue;
        }
        if (status !== "chief") continue;
      }
      const row = scoped ? agentEvents(agent, workerId) : read(agent);
      if (row.partial) unavailable.add("Agents");
      events.push(...row.events);
    } catch { unavailable.add("Agents"); }
  }
  events.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  const counts = new Map<string, number>();
  const recent = events.filter(({ category }) => {
    const count = (counts.get(category) ?? 0) + 1;
    counts.set(category, count);
    return count <= limit;
  });
  return { events: recent.map(event => ({ ...event })), unavailable: [...unavailable], checkedAt, limit };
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
