import { randomUUID } from "node:crypto";
import { openBrowserRecords, type BrowserScope } from "./records.js";
import { browserMemoryAvailable, lockBrowser } from "./capacity.js";

const waiting = new Map<string, BrowserScope>();
export function queuedBrowserScope(agentId: string) {
  return [...waiting.values()].find(scope => scope.agentId === agentId);
}

export async function reserveBrowser(scope: BrowserScope, profile: string, active: () => void, occupied: () => boolean) {
  // The queue is durable and shared by server processes. The oldest eligible
  // request gets the single fleet slot; the execution guard bounds the wait.
  const ticket = randomUUID();
  const queue = openBrowserRecords();
  let release: (() => void) | undefined;
  try {
    queue.prepare("INSERT INTO browser_queue VALUES (?,?,?,?,?,?)")
      .run(ticket, scope.agentId, scope.jobId, process.pid, 0, Date.now());
    waiting.set(ticket, scope);
    const until = Date.now() + 120_000;
    while (!release) {
      active();
      const rows = queue.prepare<[], { id: string; pid: number }>(
        "SELECT id,pid FROM browser_queue ORDER BY priority DESC,requestedAt,id"
      ).all();
      for (const row of rows) {
        if (row.pid === process.pid) continue;
        try { process.kill(row.pid, 0); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") queue.prepare("DELETE FROM browser_queue WHERE id=? AND pid=?").run(row.id, row.pid);
        }
      }
      const head = queue.prepare<[], { id: string }>("SELECT id FROM browser_queue ORDER BY priority DESC,requestedAt,id LIMIT 1").get();
      if (head?.id === ticket && !occupied() && browserMemoryAvailable()) {
        try { release = lockBrowser(profile); } catch {}
      }
      if (!release) {
        if (Date.now() >= until) throw new Error("Waiting for browser capacity or memory.");
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  } finally {
    waiting.delete(ticket);
    queue.prepare("DELETE FROM browser_queue WHERE id=? AND pid=?").run(ticket, process.pid);
    queue.close();
  }
  return release;
}
