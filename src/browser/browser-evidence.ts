import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { openBrowserRecords, type BrowserScope } from "./records.js";
import { publicBrowserUrl } from "./network.js";

type EvidenceSession = {
  scope: BrowserScope; page: Page; generation: number; protected: boolean; sensitive: boolean;
};

export function checkpointBrowser(session: EvidenceSession, stage: string) {
  let url: string | null = null;
  try {
    const current = publicBrowserUrl(session.page.url());
    if (!session.protected && !session.sensitive && !current.search &&
      /^\/(?:[a-zA-Z_-]{1,30}\/?)*$/.test(current.pathname)) url = current.href;
  } catch {}
  const db = openBrowserRecords();
  try {
    db.prepare(`INSERT INTO browser_checkpoints VALUES (?,?,?,?,?)
      ON CONFLICT(agentId,jobId) DO UPDATE SET url=excluded.url,stage=excluded.stage,at=excluded.at`)
      .run(session.scope.agentId, session.scope.jobId, url, stage, Date.now());
  } finally { db.close(); }
}

export function record(session: EvidenceSession, action: string, outcome: string) {
  const db = openBrowserRecords();
  try {
    db.prepare("INSERT INTO actions VALUES (?,?,?,?,?,?,?)").run(randomUUID(), session.scope.agentId,
      session.scope.jobId, session.generation, action, outcome, Date.now());
  } finally { db.close(); }
}

