import { fundingDecisions, fundingDetail } from "../conversations/command-decisions.js";
import { fundingOwner } from "./command-decision-routes.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { agentIds, fleetDirectory } from "../fleet-paths.js";
import { availableHistory } from "../finance-history.js";
import { readFinanceDatabase, readFinanceRecords } from "../manual-finance.js";
import { workerApprovalStatuses } from "../worker-approval.js";
import { activePayments } from "../payment-evidence.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { executionStatus, JobStore } from "../state/jobs.js";
import { usageToReview } from "../state/provider-usage.js";
import { workspaceOwnerDecisions } from "./chief-service.js";
import { businessEvents } from "./live-feed.js";
import { getRevenueGoals } from "./revenue-goals.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";

export type WorkspaceNotification = {
  id: string;
  kind: "decision" | "critical" | "payment" | "milestone" | "customer";
  message: string;
  occurredAt: number;
  reviewUrl: string;
};

function withHistory<T>(run: (db: Database.Database) => T): T {
  const home = fleetDirectory();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const db = new Database(join(home, "notifications.db"));
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, message TEXT NOT NULL,
      occurredAt INTEGER NOT NULL, reviewUrl TEXT NOT NULL,
      read INTEGER DEFAULT 0, dismissed INTEGER DEFAULT 0, resolved INTEGER DEFAULT 0
    )`);
    return run(db);
  } finally {
    db.close();
  }
}

export function recordNotifications(events: readonly (WorkspaceNotification & { resolved?: boolean })[]) {
  return withHistory(db => {
    const insert = db.prepare(`INSERT INTO notifications (id, kind, message, occurredAt, reviewUrl)
      VALUES (@id, @kind, @message, @occurredAt, @reviewUrl) ON CONFLICT(id) DO NOTHING`);
    const resolve = db.prepare("UPDATE notifications SET resolved = 1 WHERE id = ? AND resolved = 0");
    return db.transaction(() => events.filter(event => {
      const url = URL.parse(event.reviewUrl, "http://localhost");
      if (!event.reviewUrl.startsWith("/") || url?.origin !== "http://localhost" ||
          !/^\/(workspace|live|chief|agents|jobs|finance|inbox|settings|work)(\/|$)/.test(url.pathname)) {
        throw new Error("Invalid notification destination");
      }
      const added = insert.run(event).changes > 0;
      if (event.resolved) resolve.run(event.id);
      return added && !event.resolved;
    }))();
  });
}

export function notificationHistory() {
  type Stored = WorkspaceNotification & { read: number; dismissed: number; resolved: number };
  return withHistory(db => {
    const items = db.prepare<[], Stored>("SELECT * FROM notifications ORDER BY occurredAt DESC, id")
      .all().map(row => ({ ...row, read: !!row.read, dismissed: !!row.dismissed, resolved: !!row.resolved }));
    return { unread: items.filter(item => !item.read).length, items };
  });
}

const aud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", currencyDisplay: "code" });

function agentReviews(agent: string, now: number) {
  return readAgentSnapshot(agent, (db, config) => {
    const jobs = new JobStore(db, false);
    const running = jobs.running();
    const active = running && executionStatus(running, now) === "fresh" ? running : undefined;
    const reviews: WorkspaceNotification[] = usageToReview(db, active).map(attempt => ({
      id: `charge:${attempt.attemptId}`, occurredAt: Date.parse(attempt.startedAt), kind: "decision",
      message: `${config.name} · Review model charge`, reviewUrl: `/agents/${agent}?tab=jobs#reviews`,
    }));
    const failures = db.prepare<[number], { id: string; at: number | null; state: string }>(`
      SELECT id, transition_at AS at, state FROM agent_jobs WHERE state='needs_review'
        OR (? AND state='queued' AND (SELECT kind FROM job_transitions
          WHERE job_id=agent_jobs.id ORDER BY sequence DESC LIMIT 1)='pause')
    `).all(Number(!!jobs.pauseReason()));
    for (const job of failures) {
      reviews.push({
        id: `job:${job.id}`, occurredAt: job.at ?? now, kind: "critical",
        message: `${config.name} · ${job.state === "queued" ? "Job paused after a failure" : "Interrupted job needs review"}`,
        reviewUrl: `/jobs/${agent}/${encodeURIComponent(job.id)}`,
      });
    }
    return reviews;
  });
}

function pendingReviews(history: ReturnType<typeof notificationHistory>, now: number, decisions: ReturnType<typeof workspaceOwnerDecisions>) {
  const notices: (WorkspaceNotification & { resolved?: boolean })[] = [];
  function reconcile(scope: string, pending: WorkspaceNotification[]) {
    const prefix = `review:${scope}:`;
    const previous = history.items.filter(item => item.id.startsWith(prefix));
    const current = new Set<string>();
    const generations = new Map<string, number>();
    for (const row of previous) {
      if (!row.resolved) continue;
      const key = row.id.slice(0, row.id.lastIndexOf(":"));
      generations.set(key, (generations.get(key) ?? 0) + 1);
    }
    for (const item of pending) {
      const key = `${prefix}${encodeURIComponent(item.id)}`;
      const id = `${key}:${generations.get(key) ?? 0}`;
      current.add(id);
      notices.push({ ...item, id });
    }
    for (const item of previous) {
      if (!item.resolved && !current.has(item.id)) notices.push({ ...item, resolved: true });
    }
  }
  for (const kind of ["purchase", "proposal", "sales"] as const) {
    if (decisions.unavailable.includes(kind)) continue;
    reconcile(kind, decisions.rows.filter(item => item.kind === kind).map(item => ({
      id: `${item.id}:${item.action}`, occurredAt: now, kind: "decision",
      message: `${item.action} · ${item.title}`, reviewUrl: item.href,
    })));
  }
  for (const agent of agentIds()) {
    try { reconcile(`agent:${agent}`, agentReviews(agent, now)); }
    catch { continue; }
  }
  return notices;
}

function notificationSnapshot(now: number) {
  function available<T>(read: () => T) {
    try { return read(); }
    catch { return null; }
  }
  function collect(read: typeof readFinanceDatabase) {
    const ledger = availableHistory(now, read);
    const confirmed = new Set<string>();
    if (ledger?.ordered.some(event => event.type === "payment")) {
      for (const row of read(db => activePayments(db, now)) ?? []) {
        confirmed.add(`${row.rail === "card" ? "card" : "payment"}:${row.reference}`);
      }
    }
    const approvals = available(() => workerApprovalStatuses(read));
    const purchases = available(() => readFinanceRecords(store => store.purchases(), read) ?? []);
    return { ledger, confirmed, finance: { approvals, purchases } };
  }
  const result = available(() => readFinanceDatabase(db => collect(action => action(db))));
  if (result === undefined) return collect(() => undefined);
  return result ?? { ledger: null, confirmed: new Set<string>(), finance: { approvals: null, purchases: null } };
}

function refreshNotifications() {
  const checkedAt = Date.now();
  const { ledger, confirmed, finance } = notificationSnapshot(checkedAt);
  const { events } = businessEvents(ledger);
  const previous = notificationHistory();
  const known = new Set(previous.items.map(item => item.id));
  const notices = pendingReviews(previous, checkedAt, workspaceOwnerDecisions({ finance }));
  const payments = new Map<string, { amountCents: number; label: string }>();
  for (const event of events) {
    if (event.kind !== "payment" && event.kind !== "customer") continue;
    if (event.kind === "payment") {
      if (!confirmed.has(event.id)) continue;
      payments.set(event.id, { amountCents: event.amountCents, label: event.label });
    }
    if (known.has(event.id)) continue;
    notices.push({
      id: event.id, kind: event.kind, occurredAt: event.at, reviewUrl: event.href,
      message: event.kind === "payment" ? `${aud.format(event.amountCents / 100)} · ${event.label}` : event.label,
    });
  }
  for (const goal of getRevenueGoals(checkedAt, { ledger }).milestones) {
    if (goal.achievedAt === null) continue;
    notices.push({
      id: `milestone:${goal.id}:${goal.targetAud}`, kind: "milestone", occurredAt: goal.achievedAt,
      message: `Revenue milestone · ${goal.label} target reached · ${aud.format(goal.targetAud)}`,
      reviewUrl: "/finance?tab=goals",
    });
  }
  const updates = notices.filter(item => item.resolved || !known.has(item.id));
  if (updates.length) recordNotifications(updates);
  const history = updates.length ? notificationHistory() : previous;
  return { unread: history.unread, items: history.items.map(item => ({ ...item, payment: payments.get(item.id) })) };
}

export const notificationRoutes: RouteHandler = async context => {
  const { request, response, pathname } = context;
  if (pathname !== "/api/notifications") return false;
  if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
  try {
    if (request.method === "GET") {
      const history = refreshNotifications();
      // Funding content comes only from the authorised Chief snapshot. The
      // notification store retains read/dismiss preferences, never terms.
      const saved = new Map(history.items.filter(item => item.id.startsWith("funding:")).map(item => [item.id, item]));
      const items = history.items.filter(item => !saved.has(item.id));
      const notices = fundingDecisions(fundingOwner(context), true).map(row => {
        const id = "funding:" + row.id;
        const status = saved.get(id);
        return {
          id, kind: "decision" as const, message: row.title + " · " + row.action,
          occurredAt: row.unresolvedAt, reviewUrl: row.reviewPath, resolved: row.state !== "open",
          read: row.state !== "open" || !!status?.read, dismissed: !!status?.dismissed, decisionState: row.state,
        };
      });
      const combined = [...notices, ...items].sort((a, b) => b.occurredAt - a.occurredAt);
      return sendJson(response, 200, { unread: combined.filter(item => !item.read).length, items: combined });
    }
    if (request.method !== "POST") return sendJson(response, 405, { error: "Use GET or POST." });
    const body = await readJsonBody(request).catch(() => null);
    if (!body || typeof body !== "object" || !("id" in body) || typeof body.id !== "string" ||
        !("action" in body) || (body.action !== "read" && body.action !== "dismiss")) {
      return sendJson(response, 400, { error: "Select a notice to read or dismiss." });
    }
    const column = body.action === "read" ? "read" : "dismissed";
    const funding = body.id.startsWith("funding:");
    if (funding) {
      const owner = fundingOwner(context);
      if (!owner || !fundingDetail(owner, body.id.slice(8))) return sendJson(response, 404, { error: "Notice not found." });
    }
    const result = withHistory(db => funding
      ? db.prepare(`INSERT INTO notifications(id,kind,message,occurredAt,reviewUrl,${column})
          VALUES (?,'decision','',0,'/inbox',1) ON CONFLICT(id) DO UPDATE SET ${column}=1`).run(body.id)
      : db.prepare(`UPDATE notifications SET ${column} = 1 WHERE id = ?`).run(body.id));
    if (!result.changes) return sendJson(response, 404, { error: "Notice not found." });
    sendJson(response, 200, { ok: true });
  } catch {
    sendJson(response, 503, { error: "Notification history unavailable." });
  }
};
