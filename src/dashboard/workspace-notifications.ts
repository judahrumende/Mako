import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { agentIds, fleetDirectory } from "../fleet-paths.js";
import { availableHistory } from "../finance-history.js";
import { financeReadSchema } from "../finance-read-schema.js";
import { readFinanceDatabase, readFinanceRecords } from "../manual-finance.js";
import { workerApprovalStatuses } from "../worker-approval.js";
import { activePayments } from "../payment-evidence.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { agentSummaryIndex } from "../state/agent-summary.js";
import { executionStatus, JobStore, nextExecutionChange } from "../state/jobs.js";
import { usageToReview } from "../state/provider-usage.js";
import { workspaceOwnerDecisions } from "./chief-service.js";
import { businessEvents } from "./live-feed.js";
import { getRevenueMilestones } from "./revenue-goals.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";
import { parseBriefPeriod, workspaceBrief } from "./workspace-briefing.js";

export type WorkspaceNotification = {
  id: string;
  kind: "decision" | "critical" | "payment" | "milestone" | "customer";
  message: string;
  occurredAt: number;
  reviewUrl: string;
};

function isFailureGroup(id: string) {
  return id.split(":").some(segment => {
    try { return decodeURIComponent(segment).startsWith("failures:"); }
    catch { return false; }
  });
}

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
    const refreshFailureGroup = db.prepare(`UPDATE notifications
      SET message = ?, occurredAt = ?, reviewUrl = ?
      WHERE id = ? AND kind = 'critical' AND resolved = 0`);
    return db.transaction(() => events.filter(event => {
      const url = URL.parse(event.reviewUrl, "http://localhost");
      if (!event.reviewUrl.startsWith("/") || url?.origin !== "http://localhost" ||
          !/^\/(workspace|live|chief|agents|jobs|finance|inbox|settings|work)(\/|$)/.test(url.pathname)) {
        throw new Error("Invalid notification destination");
      }
      const added = insert.run(event).changes > 0;
      if (!added && !event.resolved && isFailureGroup(event.id)) {
        refreshFailureGroup.run(event.message, event.occurredAt, event.reviewUrl, event.id);
      }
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

const reviewIndex = agentSummaryIndex((agent, now) =>
  readAgentSnapshot(agent, (db, config) => {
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
    return { value: reviews, expiresAt: running ? nextExecutionChange(running, now) : Infinity };
  }));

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
  const agents = agentIds();
  const reviews = reviewIndex(agents, now);
  for (const agent of agents) {
    try {
      const items = reviews(agent);
      const failures = new Map<string, WorkspaceNotification[]>();
      const other = items.filter(item => {
        if (item.kind !== "critical") return true;
        const category = item.message.includes("Job paused after a failure") ? "paused" : "review";
        failures.set(category, [...(failures.get(category) ?? []), item]);
        return false;
      });
      for (const [category, grouped] of failures) {
        const latest = grouped.reduce((current, item) => item.occurredAt >= current.occurredAt ? item : current);
        const count = grouped.length;
        other.push({
          id: `failures:${category}`,
          kind: "critical",
          occurredAt: latest.occurredAt,
          message: category === "paused"
            ? `${latest.message.split(" · ")[0]} · ${count} ${count === 1 ? "Job paused after a failure" : "Jobs paused after failures"}`
            : `${latest.message.split(" · ")[0]} · ${count} ${count === 1 ? "interrupted Job needs review" : "interrupted Jobs need review"}`,
          reviewUrl: latest.reviewUrl,
        });
      }
      reconcile(`agent:${agent}`, other);
    }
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
      const payments = available(() => read(db => {
        const schema = financeReadSchema(db);
        return schema.paymentEvidenceAvailable ? activePayments(db, now, {}, schema.sql) : [];
      }));
      for (const row of payments ?? []) {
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
  for (const goal of getRevenueMilestones(checkedAt, { ledger }).milestones) {
    if (goal.achievedAt === null) continue;
    notices.push({
      id: `milestone:${goal.id}:${goal.targetAud}`, kind: "milestone", occurredAt: goal.achievedAt,
      message: `Revenue milestone · ${goal.label} target reached · ${aud.format(goal.targetAud)}`,
      reviewUrl: "/finance?tab=goals",
    });
  }
  const byId = new Map(previous.items.map(item => [item.id, item]));
  const updates = notices.filter(item => {
    if (item.resolved || !known.has(item.id)) return true;
    const prior = byId.get(item.id);
    return isFailureGroup(item.id) &&
      (prior?.message !== item.message || prior.reviewUrl !== item.reviewUrl || prior.occurredAt !== item.occurredAt);
  });
  if (updates.length) recordNotifications(updates);
  const history = updates.length ? notificationHistory() : previous;
  return { unread: history.unread, items: history.items.map(item => ({ ...item, payment: payments.get(item.id) })) };
}

export const notificationRoutes: RouteHandler = async ({ request, response, pathname }) => {
  if (pathname === "/api/notifications/brief") {
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
    if (request.method !== "GET") return sendJson(response, 405, { error: "Use GET." });
    const period = parseBriefPeriod(new URL(request.url ?? "/", "http://localhost").searchParams.get("period"));
    if (!period) return sendJson(response, 400, { error: "Choose day, week or month." });
    try { return sendJson(response, 200, workspaceBrief(period)); }
    catch { return sendJson(response, 503, { error: "Daily briefing unavailable." }); }
  }
  if (pathname !== "/api/notifications") return false;
  if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
  try {
    if (request.method === "GET") return sendJson(response, 200, refreshNotifications());
    if (request.method !== "POST") return sendJson(response, 405, { error: "Use GET or POST." });
    const body = await readJsonBody(request).catch(() => null);
    if (!body || typeof body !== "object" || !("id" in body) || typeof body.id !== "string" ||
        !("action" in body) || (body.action !== "read" && body.action !== "dismiss")) {
      return sendJson(response, 400, { error: "Select a notice to read or dismiss." });
    }
    const column = body.action === "read" ? "read" : "dismissed";
    const result = withHistory(db => db.prepare(`UPDATE notifications SET ${column} = 1 WHERE id = ?`).run(body.id));
    if (!result.changes) return sendJson(response, 404, { error: "Notice not found." });
    sendJson(response, 200, { ok: true });
  } catch {
    sendJson(response, 503, { error: "Notification history unavailable." });
  }
};
