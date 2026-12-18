import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { initializeChiefActivity, JobActivity, responseDraft } from "../state/chief-activity.js";

it("publishes the final buffered text of a paused stream before completion", () => {
  vi.useFakeTimers();
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE agent_jobs (id TEXT PRIMARY KEY); INSERT INTO agent_jobs VALUES ('job')");
    initializeChiefActivity(db);
    const activity = new JobActivity(db, "job");
    const write = activity.textStream(true)!;
    write("First");
    write(" second");
    vi.advanceTimersByTime(120);
    expect(responseDraft(db, "job")).toBe("First second");
    activity.finish(() => false);
  } finally {
    db.close();
    vi.useRealTimers();
  }
});
