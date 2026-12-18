import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { openBrowserRecords, type BrowserScope } from "./records.js";

// Private browser records are outside the workspace and the fleet backup allowlist.
function history<T>(run: (db: Database.Database) => T) {
  const db = openBrowserRecords();
  try {
    db.pragma("secure_delete = ON");
    db.exec(`CREATE TABLE IF NOT EXISTS browser_guides_v1 (
      agentId TEXT NOT NULL, site TEXT NOT NULL, steps TEXT NOT NULL,
      PRIMARY KEY (agentId,site)
    );
    CREATE TABLE IF NOT EXISTS screen_captures_v1 (
      id TEXT PRIMARY KEY, agentId TEXT NOT NULL, jobId TEXT NOT NULL, at INTEGER NOT NULL, image BLOB NOT NULL
    );`);
    return run(db);
  } finally { db.close(); }
}

export function savedBrowserGuide(agentId: string, site: string): string[] {
  return history(db => {
    const row = db.prepare<[string,string],string>("SELECT steps FROM browser_guides_v1 WHERE agentId=? AND site=?")
      .pluck().get(agentId, site);
    return row ? JSON.parse(row) : [];
  });
}

export function saveBrowserGuide(agentId: string, site: string, steps: string[]) {
  if (!steps.length || steps.length > 50 || steps.some(step => step.length > 200)) throw Error("Invalid workflow.");
  history(db => db.prepare("INSERT OR REPLACE INTO browser_guides_v1 VALUES(?,?,?)").run(agentId, site, JSON.stringify(steps)));
}

export function saveScreenshot(scope: BrowserScope, image: Buffer) {
  if (image.length > 4_000_000) throw Error("Capture too large.");
  history(db => db.transaction(() => {
    db.prepare("INSERT INTO screen_captures_v1 VALUES(?,?,?,?,?)").run(randomUUID(), scope.agentId, scope.jobId, Date.now(), image);
    db.prepare(`DELETE FROM screen_captures_v1 WHERE agentId=? AND id NOT IN
      (SELECT id FROM screen_captures_v1 WHERE agentId=? ORDER BY at DESC, rowid DESC LIMIT 10)`).run(scope.agentId, scope.agentId);
  }).immediate());
}

export function screenshot(agentId: string, id: string) {
  return history(db => db.prepare<[string,string],Buffer>("SELECT image FROM screen_captures_v1 WHERE agentId=? AND id=?").pluck().get(agentId, id));
}

export function deleteScreenshots(agentId: string) {
  history(db => db.prepare("DELETE FROM screen_captures_v1 WHERE agentId=?").run(agentId));
}

export function screenHistory(agentId: string, job: string | null) {
  const filter = " WHERE agentId=? AND (? IS NULL OR jobId=?) ORDER BY at DESC, rowid DESC";
  return history(db => ({
    screenshots: db.prepare("SELECT id,jobId,at FROM screen_captures_v1" + filter + " LIMIT 10").all(agentId, job, job),
    actions: db.prepare("SELECT jobId,action,outcome,at FROM actions" + filter + " LIMIT 50").all(agentId, job, job),
  }));
}
