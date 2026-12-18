import type { Page } from "playwright";
import type { BrowserView } from "./agent-browser.js";
import { openBrowserRecords, type BrowserScope } from "./records.js";
import { publicBrowserUrl } from "./network.js";
import { pendingTeaching } from "./teaching.js";

type ViewSession = {
  scope: BrowserScope; page: Page; generation: number; status: BrowserView["status"];
  control: BrowserView["control"]; sensitive: boolean; pointer: BrowserView["pointer"];
  lastStep?: string; verification?: BrowserView["verification"]; tabs: { id: string; page: Page }[];
};

export function browserView(session: ViewSession): BrowserView {
  const db = openBrowserRecords();
  try {
    const actions = db.prepare<[string, string], { action: string; outcome: string; at: number }>(
      "SELECT action,outcome,at FROM actions WHERE agentId=? AND jobId=? ORDER BY at DESC LIMIT 20",
    ).all(session.scope.agentId, session.scope.jobId);
    let site: string | null = null;
    try { site = publicBrowserUrl(session.page.url()).origin; } catch {}
    const teaching = pendingTeaching(session.scope);
    return { ...session.scope, generation: session.generation, status: session.status, site, verification: session.verification,
      tabs: session.tabs.map(tab => {
        let site: string | null = null;
        try { site = publicBrowserUrl(tab.page.url()).origin; } catch {}
        return { id: tab.id, site, active: tab.page === session.page };
      }),
      sensitive: session.sensitive, pointer: session.pointer, lastStep: session.lastStep, control: session.control, teaching: teaching?.state === "recording",
      teachingId: teaching?.id, teachingSince: teaching?.state === "recording" ? teaching.startedAt : null,
      proposal: teaching?.state === "proposed" ? { id: teaching.id, site: teaching.site, steps: teaching.steps } : undefined, actions };
  } finally { db.close(); }
}

