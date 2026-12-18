import { financeHistory, type FinanceHistory } from "../finance-history.js";
import { invoiceJobReferences } from "../order-operations.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { trackedFunds } from "../tracked-funds.js";
import { getRevenueMilestones } from "./revenue-goals.js";

function achievedGoals(from: number, now: number, ledger: FinanceHistory) {
  try {
    return getRevenueMilestones(now, { readOnly: true, ledger }).milestones.flatMap(goal =>
      goal.achievedAt === null || goal.achievedAt < from ? [] : [{
        id: `milestone:${goal.id}:${goal.targetAud}`, at: goal.achievedAt, type: "milestone",
        reason: `${goal.label} target reached`, amountCents: goal.targetAud * 100,
        href: `/finance?tab=goals&goal=${goal.id}`,
      }]);
  } catch {
    return null;
  }
}

export function portfolioHistory(period: { from: number; now: number; agentId: string | null }) {
  const ledger = financeHistory(period.now);
  const funds = trackedFunds(period, ledger);
  const invoices = new Map<string, string>();
  const jobs = new Map<string, { agent: string; id: string }>();
  const agents = new Set(funds.events.flatMap(event => event.reference && event.agentId ? [event.agentId] : []));
  const proposals = funds.events.flatMap(event => event.proposalId ? [event.proposalId] : []);
  if (proposals.length) agents.add("chief-of-staff");
  for (const agent of agents) {
    try {
      readAgentSnapshot(agent, db => {
        const job = db.prepare("SELECT 1 FROM agent_jobs WHERE id=?");
        for (const { invoiceId, jobId } of invoiceJobReferences(agent)) {
          const key = `invoice:${agent}:${invoiceId}`;
          invoices.set(key, `/finance?tab=invoices&agent=${encodeURIComponent(agent)}&invoice=${encodeURIComponent(invoiceId)}`);
          if (jobId && job.get(jobId)) jobs.set(key, { agent, id: jobId });
        }
        if (agent === "chief-of-staff") {
          for (const id of proposals) if (job.get(id)) jobs.set(`proposal:${id}`, { agent, id });
        }
      });
    } catch {
      continue;
    }
  }
  const events = funds.events.map(event => {
    if (!event.proposalId && !event.reference) return event;
    const key = event.proposalId ? `proposal:${event.proposalId}` : `invoice:${event.agentId}:${event.reference}`;
    return { ...event, href: invoices.get(key) ?? event.href, job: jobs.get(key) };
  });
  const milestones = period.agentId === null && funds.revenueCents !== null ? achievedGoals(period.from, period.now, ledger) : [];
  return { ...funds, events, milestones };
}
