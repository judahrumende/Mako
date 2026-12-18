import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { openBrowserRecords } from "../browser/records.js";
import { browserQueueTools } from "../agent/browser-queue-tools.js";
import { toolActivity } from "../state/chief-activity.js";

it("lets a current Chief prioritise an existing Worker queue ticket without extending a stale turn", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "queue-priority-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const db = new Database(":memory:");
  const queue = openBrowserRecords();
  try {
    await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review", openRouterKey: "fixture" });
    db.exec("CREATE TABLE chief_messages(id TEXT, teamRevision INTEGER); INSERT INTO chief_messages VALUES ('turn', 1)");
    queue.prepare("INSERT INTO browser_queue VALUES (?,?,?,?,?,?)").run("ticket", "alpha", "work", process.pid, 0, Date.now());
    const guard = vi.fn();
    expect(browserQueueTools(db, "alpha", "worker-chat-turn", guard)).toHaveLength(0);
    const [list, update] = browserQueueTools(db, "chief-of-staff", "chief-chat-turn", guard);
    expect(JSON.parse(await list.run("{}"))).toEqual([{ agentId: "alpha", jobId: "work", priority: 0 }]);
    const change = JSON.stringify({ agentId: "alpha", jobId: "work", priority: 9 });
    expect(JSON.parse(await update.run(change))).toEqual({ updated: true });
    db.exec("UPDATE chief_messages SET teamRevision=-1");
    expect(JSON.parse(await list.run("{}"))).toEqual([]);
    expect(() => update.run(change)).toThrow();
    expect(guard).toHaveBeenCalledOnce();
    expect(toolActivity("agent_browser")).toBe("browser");
  } finally {
    db.close(); queue.close(); vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
