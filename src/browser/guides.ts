import type Database from "better-sqlite3";

export function ensureBrowserGuides(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS browser_guides_v1 (
    agentId TEXT NOT NULL, site TEXT NOT NULL, steps TEXT NOT NULL, PRIMARY KEY(agentId,site))`);
}

// The caller supplies its transaction so saving a guide and its teaching state
// share the same commit.
export function writeBrowserGuide(db: Database.Database, agentId: string, site: string, steps: string[]) {
  ensureBrowserGuides(db);
  db.prepare("INSERT OR REPLACE INTO browser_guides_v1 VALUES(?,?,?)").run(agentId, site, JSON.stringify(steps));
}

export function readBrowserGuide(db: Database.Database, agentId: string, site: string): string[] {
  ensureBrowserGuides(db);
  const row = db.prepare<[string,string],string>("SELECT steps FROM browser_guides_v1 WHERE agentId=? AND site=?").pluck().get(agentId, site);
  return row ? JSON.parse(row) : [];
}
