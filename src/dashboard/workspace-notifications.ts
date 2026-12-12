import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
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

export const notificationRoutes: RouteHandler = async ({ request, response, pathname }) => {
  if (pathname !== "/api/notifications") return false;
  if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Local access only." });
  try {
    if (request.method === "GET") return sendJson(response, 200, notificationHistory());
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
