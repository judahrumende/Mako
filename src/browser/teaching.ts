import { randomUUID } from "node:crypto";
import { openBrowserRecords, type BrowserScope } from "./records.js";

type Teaching = { id: string; site: string; steps: string[]; startedAt: number; state: string };
type Row = Omit<Teaching, "steps"> & { steps: string };

function read<T>(fn: (db: ReturnType<typeof openBrowserRecords>) => T): T {
  const db = openBrowserRecords();
  try { return fn(db); } finally { db.close(); }
}

export function pendingTeaching(scope: BrowserScope): Teaching | undefined {
  return read(db => {
    const row = db.prepare<[string,string], Row>(`SELECT id,site,steps,startedAt,state FROM teaching
      WHERE agentId=? AND jobId=? AND state IN ('recording','proposed') ORDER BY startedAt DESC, rowid DESC LIMIT 1`)
      .get(scope.agentId, scope.jobId);
    return row ? { ...row, steps: JSON.parse(row.steps) as string[] } : undefined;
  });
}

// An interrupted recording cannot be reconstructed reliably after the browser exits.
export function discardInterruptedTeaching(scope: BrowserScope) {
  read(db => db.prepare(`UPDATE teaching SET state='discarded',endedAt=?
    WHERE agentId=? AND jobId=? AND state='recording'`).run(Date.now(), scope.agentId, scope.jobId));
}

export function startTeaching(scope: BrowserScope, site: string): Teaching {
  return read(db => db.transaction(() => {
    if (db.prepare("SELECT 1 FROM teaching WHERE agentId=? AND jobId=? AND state IN ('recording','proposed')")
      .get(scope.agentId, scope.jobId)) throw new Error("Resolve the previous teaching session first.");
    const teaching: Teaching = { id: randomUUID(), site, steps: [], startedAt: Date.now(), state: "recording" };
    db.prepare("INSERT INTO teaching(id,agentId,jobId,state,startedAt,site,steps) VALUES(?,?,?,'recording',?,?, '[]')")
      .run(teaching.id, scope.agentId, scope.jobId, teaching.startedAt, site);
    return teaching;
  }).immediate());
}

export function appendTeaching(scope: BrowserScope, id: string, site: string, step: string) {
  read(db => db.transaction(() => {
    const row = db.prepare<[string,string,string,string], { steps: string }>(`SELECT steps FROM teaching
      WHERE id=? AND agentId=? AND jobId=? AND site=? AND state='recording'`).get(id, scope.agentId, scope.jobId, site);
    if (!row) return;
    const steps = JSON.parse(row.steps) as string[];
    if (steps.length >= 50 || !step || step.length > 200 || steps.at(-1) === step) return;
    steps.push(step);
    db.prepare("UPDATE teaching SET steps=? WHERE id=?").run(JSON.stringify(steps), id);
  }).immediate());
}

export function transitionTeaching(scope: BrowserScope, id: string, action: "end" | "discard" | "save") {
  read(db => db.transaction(() => {
    const row = db.prepare<[string,string,string], Row>(`SELECT id,site,steps,startedAt,state FROM teaching
      WHERE id=? AND agentId=? AND jobId=?`).get(id, scope.agentId, scope.jobId);
    if (!row || (action === "end" && row.state !== "recording") ||
      (action === "discard" && !["recording","proposed"].includes(row.state)) ||
      (action === "save" && row.state !== "proposed")) throw new Error("Teaching session changed.");
    if (action === "save") {
      const steps = JSON.parse(row.steps) as string[];
      if (!row.site || !steps.length || steps.length > 50 || steps.some(s => typeof s !== "string" || s.length > 200))
        throw new Error("Invalid workflow.");
      db.exec(`CREATE TABLE IF NOT EXISTS browser_guides_v1 (
        agentId TEXT NOT NULL, site TEXT NOT NULL, steps TEXT NOT NULL, PRIMARY KEY(agentId,site))`);
      db.prepare("INSERT OR REPLACE INTO browser_guides_v1 VALUES(?,?,?)").run(scope.agentId, row.site, row.steps);
    }
    db.prepare("UPDATE teaching SET state=?,endedAt=? WHERE id=?")
      .run(action === "end" ? "proposed" : action === "save" ? "saved" : "discarded", Date.now(), id);
  }).immediate());
}
