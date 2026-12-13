import { activePayments } from "../payment-evidence.js";
import { readFinanceDatabase } from "../manual-finance.js";
import { availableHistory } from "../finance-history.js";
import { readSales } from "../sales-store.js";
import { liveFeed, businessEvents } from "./live-feed.js";
import { workspaceOwnerDecisions } from "./chief-service.js";

const dayMs = 24 * 60 * 60 * 1000;
const periods = ["day", "week", "month"] as const;
export type BriefPeriod = typeof periods[number];

function bounds(period: BriefPeriod, now: number) {
  const end = Math.floor(now / dayMs) * dayMs + dayMs;
  const days = period === "day" ? 1 : period === "week" ? 7 : 30;
  return { start: end - days * dayMs, end };
}

export function parseBriefPeriod(value: string | null): BriefPeriod | null {
  if (value === null) return "day";
  return periods.find(period => period === value) ?? null;
}

export function workspaceBrief(period: BriefPeriod, now = Date.now()) {
  const range = bounds(period, now);
  const ledger = availableHistory(now);
  const { events, unavailable: eventUnavailable } = businessEvents(ledger);
  const confirmed = new Set<string>();
  if (ledger?.ordered.some(event => event.type === "payment")) {
    try {
      for (const row of readFinanceDatabase(db => activePayments(db, now)) ?? []) {
        confirmed.add(`${row.rail === "card" ? "card" : "payment"}:${row.reference}`);
      }
    } catch {}
  }

  const inPeriod = (at: number) => at >= range.start && at < range.end;
  const totals = events.reduce((result, event) => {
    if (event.category !== "Money" || !inPeriod(event.at)) return result;
    if (event.kind === "payment" && confirmed.has(event.id)) {
      result.receipts.count++;
      result.receipts.amountCents += event.amountCents;
    }
    if (event.kind === "expense") {
      result.costs.count++;
      result.costs.amountCents += Math.abs(event.amountCents);
    }
    return result;
  }, { receipts: { count: 0, amountCents: 0 }, costs: { count: 0, amountCents: 0 } });
  const unavailable = new Set<string>(eventUnavailable);
  if (!ledger?.snapshot) unavailable.add("Money");

  let sales = { leads: 0, replies: 0, sentDeliveries: 0 };
  try {
    const result = readSales(db => {
      const tables = new Set(db.prepare<[], { name: string }>(
        "SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
      if (!tables.has("sales_leads") || !tables.has("sales_replies")) throw new Error("Sales history unavailable.");
      const leads = db.prepare<[number, number], { count: number }>(
        "SELECT count(*) AS count FROM sales_leads WHERE discoveredAt >= ? AND discoveredAt < ?")
        .get(range.start, range.end)?.count ?? 0;
      const replies = db.prepare<[number, number], { count: number }>(
        "SELECT count(*) AS count FROM sales_replies WHERE receivedAt >= ? AND receivedAt < ?")
        .get(range.start, range.end)?.count ?? 0;
      const columns = tables.has("sales_messages")
        ? new Set(db.prepare<[], { name: string }>("PRAGMA table_info(sales_messages)").all().map(row => row.name))
        : new Set<string>();
      const sentDeliveries = columns.has("kind") && columns.has("sentAt")
        ? db.prepare<[number, number], { count: number }>(
          "SELECT count(*) AS count FROM sales_messages WHERE kind='delivery' AND state='sent' AND sentAt >= ? AND sentAt < ?")
          .get(range.start, range.end)?.count ?? 0
        : 0;
      return { leads, replies, sentDeliveries };
    });
    if (result) sales = result;
    else unavailable.add("Customers");
  } catch {
    unavailable.add("Customers");
  }

  let decisions: ReturnType<typeof workspaceOwnerDecisions> | null = null;
  try { decisions = workspaceOwnerDecisions(); } catch {}
  if (decisions === null || decisions.unavailable.length) unavailable.add("Decisions");
  const decisionRows = decisions?.rows ?? [];

  const feed = liveFeed();
  if (feed.unavailable.length) for (const source of feed.unavailable) unavailable.add(source);
  const failures = feed.events.filter(event =>
    event.category === "Agents" && event.kind === "failed" && !event.label.includes("Owner marked job") && inPeriod(event.at));
  const grouped = new Map<string, { responsible: string; count: number; latestAt: number; href: string }>();
  for (const failure of failures) {
    const match = /^\/jobs\/([^/]+)\//.exec(failure.href);
    const agent = match?.[1] ?? "fleet";
    const group = grouped.get(agent) ?? {
      responsible: failure.label.split(" · ")[0], count: 0, latestAt: 0, href: failure.href,
    };
    group.count++;
    if (failure.at >= group.latestAt) {
      group.latestAt = failure.at;
      group.href = failure.href;
    }
    grouped.set(agent, group);
  }
  const problems = [...grouped].map(([, group]) => ({
    label: `${group.responsible} · Failed Jobs`,
    ...group,
  })).sort((a, b) => b.latestAt - a.latestAt);
  const pending = decisionRows.slice(0, 1).map(row => ({ label: row.action, href: row.href }));
  const priority = problems[0]
    ? { label: "Review failed work", href: problems[0].href }
    : pending[0] ?? { label: "No owner action is waiting", href: "/inbox" };

  return {
    period: { id: period, start: range.start, end: range.end },
    checkedAt: now,
    receipts: totals.receipts,
    costs: totals.costs,
    commitments: { pendingDecisions: decisionRows.length },
    leads: { count: sales.leads },
    replies: { count: sales.replies },
    deliveriesSent: { count: sales.sentDeliveries },
    problems,
    priority,
    unavailable: [...unavailable].sort(),
  };
}
