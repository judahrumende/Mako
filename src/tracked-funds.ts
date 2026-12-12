import { agentDirectory, agentIds } from "./fleet-paths.js";
import { loadAgent } from "./local-config.js";
import { readAgentSnapshot } from "./state/agent-snapshot.js";
import { modelCosts } from "./dashboard/profile-finance.js";
import { financeHistory, type Opening, type Posting } from "./finance-history.js";

type Period = { from: number; now?: number; agentId?: string | null };

function workerProfile(agentId: string) {
  try {
    const { name, avatar, createdAt } = loadAgent(agentDirectory(agentId));
    return { name, avatar, createdAt };
  } catch {
    return { name: agentId, profileUnavailable: true };
  }
}

function workerOpening(ledger: ReturnType<typeof financeHistory>, entries: Posting[], createdAt: number | undefined, now: number) {
  if (!ledger.opening || !createdAt || createdAt <= ledger.opening.at || createdAt > now ||
      entries.some(event => event.at < createdAt || (event.receivedAt ?? event.at) < createdAt)) return;
  return { at: createdAt, amountCents: 0 };
}

function project({ snapshot, ordered, opening }: ReturnType<typeof financeHistory>, from: number, now: number) {
  const start = opening ? Math.max(from, opening.at) : null;
  let balance = 0;
  let openingCents = opening?.amountCents ?? null;
  let flows = 0;
  let revenue = 0;
  const events = [];
  const points = new Map<number, { fundsCents: number | null; revenueCents: number | null; performancePercent: number | null }>();
  const point = (at: number) => {
    const fundsCents = start !== null && at >= start ? balance : null;
    const performancePercent = fundsCents !== null && openingCents !== null && openingCents > 0
      ? (fundsCents - openingCents - flows) * 100 / openingCents : null;
    points.set(at, { fundsCents, revenueCents: snapshot?.paymentEvidenceAvailable ? revenue : null, performancePercent });
  };
  if (start !== null && start > from && start <= (ordered[0]?.at ?? now)) {
    point(from);
    point(start);
  }
  for (const event of ordered) {
    if (event.at >= from && !points.size) point(from);
    if (event.type !== "opening" && openingCents !== null && start !== null && event.at < start) {
      openingCents += event.amountCents;
    }
    balance += event.amountCents;
    if (event.at < from) continue;
    if (event.type === "deposit" || event.type === "withdrawal") flows += event.amountCents;
    if (event.type === "payment" || event.type === "reversal") revenue += event.amountCents;
    events.push({ ...event, currency: "AUD" });
    point(event.at);
  }
  if (snapshot) {
    if (!points.size) point(from);
    point(now);
  }
  const changeCents = openingCents === null ? null : balance - openingCents;
  const performanceCents = changeCents === null ? null : changeCents - flows;
  return {
    events, series: Array.from(points, ([at, values]) => ({ at, ...values })),
    coverage: !snapshot ? "missing" : start === from ? "complete" : "partial", coveredFrom: start,
    fundsCents: opening ? balance : null, openingCents, changeCents, performanceCents,
    revenueCents: snapshot?.paymentEvidenceAvailable ? revenue : null, profitCents: null,
    performancePercent: points.get(now)?.performancePercent ?? null,
  };
}

export function businessWatchlist({ from, now = Date.now() }: Omit<Period, "agentId">) {
  const ledger = financeHistory(now);
  const postings = new Map<string, Posting[]>();
  for (const event of ledger.ordered) {
    if (event.agentId === null) continue;
    const entries = postings.get(event.agentId);
    if (entries) entries.push(event);
    else postings.set(event.agentId, [event]);
  }
  function summary(ordered: Posting[], opening: Opening | undefined) {
    const { events, ...values } = project({ ...ledger, ordered, opening }, from, now);
    return { ...values, activityCount: events.length };
  }
  const workers = agentIds().filter(id => id !== "chief-of-staff").map(agentId => {
    const entries = postings.get(agentId) ?? [];
    const { createdAt, ...profile } = workerProfile(agentId);
    return { agentId, ...profile, ...summary(entries, workerOpening(ledger, entries, createdAt, now)) };
  });
  return { from, checkedAt: now, rows: [{ agentId: null, name: "All businesses", ...summary(ledger.ordered, ledger.opening) }, ...workers] };
}

export function trackedFunds({ from, now = Date.now(), agentId = null }: Period) {
  const ledger = financeHistory(now);
  const entries = agentId === null ? ledger.ordered : ledger.ordered.filter(event => event.agentId === agentId);
  const opening = agentId === null ? ledger.opening : workerOpening(ledger, entries, workerProfile(agentId).createdAt, now);
  const costs = (agentId === null ? agentIds() : [agentId]).map(id => {
    try {
      const amounts = readAgentSnapshot(id, db => modelCosts(db, { from, now }));
      return { agentId: id, currency: "USD", ...amounts };
    } catch { return { agentId: id, currency: "USD", unavailable: true }; }
  });
  return { from, checkedAt: now, agentId, currency: "AUD", modelCosts: costs, ...project({ ...ledger, ordered: entries, opening }, from, now) };
}
