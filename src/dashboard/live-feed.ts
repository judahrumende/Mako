import { agentIds } from "../fleet-paths.js";
import type { Delegation } from "../conversations/delegation-records.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { jobEvidenceFields, jobResolvedByOwner, type Job } from "../state/jobs.js";
import { readSales, type SalesAcceptance, type Lead } from "../sales-store.js";
import { readFinanceDatabase } from "../manual-finance.js";

export type FeedEvent = {
  id: string;
  at: number;
  workerId: string | null;
  label: string;
  href: string;
} & (
  | { category: "Agents"; kind: "completed" | "failed" | "delegation" }
  | { category: "Customers"; kind: "customer" }
  | { category: "Money"; kind: "payment" | "reversal"; currency: "AUD"; amountCents: number }
);

const chief = "chief-of-staff";
const limit = 60;

function payments(workerId: string | null, maxRows: number) {
  type Payment = { agent: string; reference: string; amountCents: number; at: number; card: number };
  return readFinanceDatabase(db => db.prepare<{ workerId: string | null; maxRows: number }, Payment>(`
    SELECT * FROM (
      SELECT agent, reference, amountCents, confirmedAt AS at, 0 AS card FROM bank_receipts
        WHERE reference NOT LIKE 'CARD-%' AND reference NOT IN (SELECT batchReference FROM bank_card_allocations)
      UNION ALL
      SELECT agent, reference, -amountCents, reversedAt, 0 FROM bank_reversals JOIN bank_receipts USING(reference)
      UNION ALL
      SELECT c.agent, c.reference, a.grossCents, r.confirmedAt, 1 FROM bank_card_allocations a
        JOIN bank_card_routes c USING(reference)
        JOIN bank_receipts r ON r.reference = a.batchReference
        WHERE c.amountCents = a.grossCents
    ) WHERE @workerId IS NULL OR agent = @workerId
    ORDER BY at DESC, reference, amountCents LIMIT @maxRows`).all({ workerId, maxRows }));
}

export function liveFeed(workerId: string | null = null) {
  const checkedAt = Date.now();
  const agents = agentIds();
  if (workerId !== null && (!agents.includes(workerId) || workerId === chief)) throw new Error("Unknown Business.");
  const { events, unavailable } = businessEvents(workerId, limit);
  for (const agent of agents) {
    if (workerId !== null && agent !== workerId && agent !== chief) continue;
    try {
      readAgentSnapshot(agent, (db, config) => {
        if (agent === chief) {
          type Update = Pick<Delegation, "id" | "workerId" | "workerName" | "originJobId" | "state" | "updatedAt">;
          const updates = db.prepare<[string | null, string | null], Update>(`
            SELECT id, workerId, workerName, originJobId, state, updatedAt FROM chief_delegations
            WHERE ? IS NULL OR workerId = ? ORDER BY updatedAt DESC, id LIMIT ${limit}`).all(workerId, workerId);
          for (const update of updates) {
            events.push({
              category: "Agents", kind: "delegation", workerId: update.workerId,
              id: `delegation:${update.id}:${update.state}:${update.updatedAt}`, at: update.updatedAt,
              label: `${update.workerName} · Delegation ${update.state}`,
              href: `/jobs/${chief}/${encodeURIComponent(update.originJobId)}`,
            });
          }
          if (workerId !== null) return;
        }
        type Outcome = Pick<Job, "id" | "state" | "output" | "finishedAt" | "resolution" | "failureKind" | "error">;
        const jobs = db.prepare<[], Outcome>(`
          SELECT id, state, error, ${jobEvidenceFields(db)}, substr(trim(output),1,180) AS output
          FROM agent_jobs WHERE state IN ('succeeded','failed')
          ORDER BY finishedAt DESC, id LIMIT ${limit}`).all();
        for (const job of jobs) {
          if (job.finishedAt === null) {
            unavailable.add("Agents");
            continue;
          }
          const failed = job.state === "failed";
          const owner = jobResolvedByOwner(job);
          const summary = !owner && !failed && agent === chief && job.output ? ` · ${job.output}` : "";
          events.push({
            category: "Agents", kind: failed ? "failed" : "completed",
            id: `job:${agent}:${job.id}:${job.finishedAt}`, at: job.finishedAt, workerId: agent === chief ? null : agent,
            label: `${config.name} · ${owner ? "Owner marked job" : "Job"} ${failed ? "failed" : "completed"}${summary}`,
            href: `/jobs/${agent}/${encodeURIComponent(job.id)}`,
          });
        }
      });
    } catch { unavailable.add("Agents"); }
  }
  events.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  const counts = new Map<string, number>();
  const recent = events.filter(({ category }) => {
    const count = (counts.get(category) ?? 0) + 1;
    counts.set(category, count);
    return count <= limit;
  });
  return { events: recent, unavailable: [...unavailable], checkedAt, limit };
}

export function businessEvents(workerId: string | null = null, maxRows = -1) {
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
  try {
    for (const payment of payments(workerId, maxRows) ?? []) {
      const { amountCents, agent, reference, at } = payment;
      const reversed = amountCents < 0;
      const kind = reversed ? "reversal" : "payment";
      events.push({
        category: "Money", kind, currency: "AUD", amountCents, at,
        workerId: agent === chief ? null : agent, id: `${payment.card ? "card" : kind}:${reference}`,
        label: `${agent} · Payment ${reversed ? "reversed" : "confirmed"} · ${reference}`,
        href: `/finance?tab=invoices&agent=${encodeURIComponent(agent)}&invoice=${encodeURIComponent(reference)}`,
      });
    }
  } catch { unavailable.add("Money"); }
  return { events, unavailable };
}
