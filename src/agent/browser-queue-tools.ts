import type Database from "better-sqlite3";
import { openBrowserRecords, prioritiseBrowserJob, type BrowserScope } from "../browser/records.js";
import { isAgentId } from "../fleet-paths.js";
import { isChief, requireManager } from "../team-ownership.js";
import type { ConversationTool } from "./conversation-tools.js";

export function browserQueueTools(db: Database.Database, manager: string, turn: string, beforeEffect: () => void): ConversationTool[] {
  if (!isChief(manager)) return [];
  function authorize(id: string) {
    if (id !== manager) requireManager(db, manager, turn, id);
  }
  return [{
    definition: { type: "function", function: {
      name: "browser_queue", description: "List waiting browser Jobs for your current Team without launching a browser.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    } },
    advertised: true,
    run() {
      const queue = openBrowserRecords();
      try {
        const rows = queue.prepare<[], BrowserScope & { priority: number }>(
          "SELECT agentId,jobId,priority FROM browser_queue ORDER BY priority DESC,requestedAt,id"
        ).all();
        return JSON.stringify(rows.filter(row => {
          try { authorize(row.agentId); return true; } catch { return false; }
        }));
      } finally { queue.close(); }
    },
  }, {
    definition: { type: "function", function: {
      name: "prioritise_browser_job",
      description: "Change the priority of an already waiting Team browser Job from 0 to 10. Larger numbers run first. This cannot interrupt the current Job or approve actions.",
      parameters: { type: "object", properties: { agentId: { type: "string" }, jobId: { type: "string" },
        priority: { type: "integer", minimum: 0, maximum: 10 } }, required: ["agentId","jobId","priority"], additionalProperties: false },
    } },
    advertised: true,
    run(raw) {
      if (raw.length > 1000) throw Error("Invalid queue request.");
      const { agentId, jobId, priority } = JSON.parse(raw);
      if (typeof agentId !== "string" || !isAgentId(agentId) || typeof jobId !== "string" || !jobId ||
          !Number.isInteger(priority) || priority < 0 || priority > 10) throw Error("Invalid queue request.");
      authorize(agentId);
      beforeEffect();
      return JSON.stringify({ updated: prioritiseBrowserJob({ agentId, jobId }, priority) });
    },
  }];
}
