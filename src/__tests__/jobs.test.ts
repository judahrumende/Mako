import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { withWorkerLock } from "../dispatch-lock.js";

let db: ReturnType<typeof createDatabase>;
let queue: JobStore;
beforeEach(() => {
  db = createDatabase(":memory:");
  queue = new JobStore(db.raw);
});
afterEach(() => db.close());

it("commits completion, inbox processing, and one follow-up atomically", () => {
  const id = queue.message("alpha", "Process a note.", 20);
  const job = queue.claim(100, 1000)!;
  expect(job.id).toBe(id);
  expect(queue.claim(100, 1000)).toBeUndefined();
  expect(() => queue.complete(job, "Done", { prompt: "", dueAt: 1000 })).toThrow("Job prompt");
  expect(queue.running()?.id).toBe(id);
  expect(db.raw.prepare("SELECT status FROM inbox_messages").pluck().get()).toBe("received");
  queue.complete(job, "Done", { prompt: "Follow up", dueAt: 1000 });
  expect(queue.running()).toBeUndefined();
  expect(queue.next()).toMatchObject({ state: "queued", trigger: "followup", dueAt: 1000 });
  expect(db.raw.prepare("SELECT status FROM inbox_messages").pluck().get()).toBe("processed");
  expect(() => queue.complete(job, "Again")).toThrow("Job claim lost.");
});

it("migrates existing jobs and carries their accounted usage through follow-ups", () => {
  const now = Date.now();
  const root = queue.enqueue("Existing job", now);
  for (const column of ["claim_started_at", "work_ms", "retry_count"]) {
    db.raw.exec(`ALTER TABLE agent_jobs DROP COLUMN ${column}`);
  }
  queue = new JobStore(db.raw);
  const job = queue.claim(now, now + 5_000)!;
  db.raw.prepare(`
    INSERT INTO provider_usage
      (attempt_id, started_at, job_id, purpose, model, status, input_tokens, output_tokens)
    VALUES ('attempt', '', ?, 'agent_turn', 'fixture', 'actual', 100, 20)
  `).run(root);
  db.raw.prepare("UPDATE agent_jobs SET work_ms = 3000, retry_count = 1 WHERE id = ?").run(root);
  queue.complete(job, "Done", { prompt: "Continue", dueAt: now + 10_000 });
  const next = queue.next()!;
  const earlierMessage = queue.message("alpha", "Earlier message.", now + 2000);
  expect(queue.usage(earlierMessage)).toEqual({ calls: 0, tokens: 0, workMs: 0, retries: 0 });
  const message = queue.claim(now + 2_000, now + 7_000)!;
  queue.complete(message, "Message handled");
  const nextClaim = queue.claim(now + 10_000, now + 15_000, true)!;
  expect(nextClaim.id).toBe(next.id);
  const usage = queue.usage(next.id);
  expect(usage).toMatchObject({ calls: 1, tokens: 120, retries: 1 });
  expect(nextClaim.leaseUntil).toBe(now + 15_000 - usage.workMs);
  expect(queue.interrupt(nextClaim, "Retry allowance exhausted", "retry", 1)).toBe("failed");
});

it("resumes from a settled turn checkpoint but quarantines later effects", () => {
  const now = Date.now();
  queue.enqueue("Follow the checkpoint", now);
  const job = queue.claim(now, now + 5000)!;
  db.raw.prepare(`
    INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, status, request_id)
    VALUES ('attempt', '', ?, 'agent_turn', 'fixture', 'actual', 'req')
  `).run(job.id);
  const messages = [{ role: "assistant" as const, content: "Done with the first step" }];
  queue.markEffect(job);
  queue.saveCheckpoint(job, "req", { messages });
  expect(queue.interrupt(job, "Key expired", "pause")).toBe("queued");
  expect(queue.checkpoint(job.id)?.messages).toEqual(messages);
  queue.resume();
  const resumed = queue.claim(now + 1000, now + 5000)!;
  queue.markEffect(resumed);
  expect(queue.interrupt(resumed, "Stopped mid-effect", "retry")).toBe("needs_review");
});

it("recovers a clean claim and refuses to repeat a claim with an effect", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "archipelago-worker-lock-"));
  try {
    const expiredLease = await withWorkerLock(directory, async lease => {
      const now = Date.now();
      const firstId = queue.enqueue("Retryable claim", now);
      queue.claim(now, now + 1000);
      queue.recover(lease);
      expect(queue.next()).toMatchObject({ id: firstId, state: "queued", attempts: 1 });
      expect(queue.next()?.dueAt).toBeGreaterThan(now);
      const secondId = queue.enqueue("Claim with effect", now);
      const second = queue.claim(now, now + 1000)!;
      expect(second.id).toBe(secondId);
      queue.markEffect(second);
      queue.recover(lease);
      expect(queue.recent().find(job => job.id === secondId)?.state).toBe("needs_review");
      expect(queue.next()?.id).toBe(firstId);
      return lease;
    });
    expect(() => queue.recover(expiredLease!)).toThrow("Worker lock is no longer held.");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("only allows recovery under the lease for the job's agent database", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "archipelago-agent-lease-"));
  const agent = path.join(root, "alpha");
  await withWorkerLock(agent, async () => true);
  const state = createDatabase(path.join(agent, "state.db"));
  try {
    const jobs = new JobStore(state.raw);
    const now = Date.now();
    const id = jobs.enqueue("Recover only this agent's claim.", now);
    jobs.claim(now, now + 1000);
    await withWorkerLock(path.join(root, "beta"), async lease => {
      expect(() => jobs.recover(lease)).toThrow("different agent");
    });
    expect(jobs.get(id)?.state).toBe("running");
    await withWorkerLock(agent, async lease => jobs.recover(lease));
    expect(jobs.get(id)?.state).toBe("queued");
  } finally {
    state.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("does not dispatch a queued occurrence after its schedule is stopped", () => {
  const now = Date.now();
  queue.schedule("daily", "Write the report.", 300_000, now);
  queue.schedule("later", "Write another report.", 300_000, now);
  const running = queue.claim(now, now + 5_000)!;
  expect(running.state).toBe("running");
  const runningSchedule = queue.scheduleFor(running.id)!;
  const stoppedSchedule = runningSchedule === "daily" ? "later" : "daily";
  queue.stopSchedule(stoppedSchedule);
  queue.complete(queue.running()!, "Done");
  expect(queue.claim(now + 1, now + 5_001)).toBeUndefined();
  const stoppedJob = queue.recent().find(job => queue.scheduleFor(job.id) === stoppedSchedule);
  expect(stoppedJob).toMatchObject({
    state: "failed",
    error: "Schedule stopped before dispatch.",
  });
});

it("allows an operator to retry only a safely rejected throttled job", () => {
  const now = Date.now();
  const id = queue.enqueue("Write the report.", now);
  const job = queue.claim(now, now + 5_000)!;
  db.raw.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, status)
    VALUES ('throttle', '', ?, 'agent_turn', 'fixture', 'rejected')`).run(id);
  expect(queue.interrupt(job, "OpenRouter returned HTTP 429.", "fail")).toBe("failed");
  expect(queue.retryThrottled(id)).toBe(true);
  expect(queue.get(id)).toMatchObject({ state: "queued", error: null });
});


it("does not requeue an interrupted dashboard draft", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "arch-draft-recovery-"));
  try {
    const now = Date.now();
    const existing = queue.enqueue("Other queued work", now - 100);
    const dashboard = queue.claimDashboardJob("fixture", "Draft this once", now, now + 5000);
    expect(dashboard).toMatchObject({ state: "running", prompt: "Draft this once" });
    await withWorkerLock(dir, async lease => queue.recover(lease));
    expect(queue.get(dashboard!.id)).toMatchObject({ state: "failed" });
    expect(queue.next()?.id).toBe(existing);
    expect(queue.claimDashboardJob("fixture", "Draft this once", now, now + 5000)?.state).toBe("failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("leaves queued conversations for draft-only dispatch and does not repeat an interrupted turn", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "arch-worker-chat-recovery-"));
  try {
    const now = Date.now();
    const id = queue.enqueueOnce("worker-chat-recovery", "Conversation context and owner request.");
    const ordinary = queue.enqueue("Ordinary scheduled work.", now);
    const regularClaim = queue.claim(now + 1, now + 5000)!;
    expect(regularClaim.id).toBe(ordinary);
    queue.complete(regularClaim, "Ordinary result.");
    expect(queue.claim(now + 1, now + 5000)).toBeUndefined();
    const chat = queue.claimDashboardJob("recovery", "Conversation context and owner request.", now + 1, now + 5000, "worker-chat");
    expect(chat).toMatchObject({ id, state: "running" });
    await withWorkerLock(dir, async lease => queue.recover(lease));
    expect(queue.get(id)).toMatchObject({ state: "failed" });
    expect(queue.claimDashboardJob("recovery", "Conversation context and owner request.", now + 1, now + 5000, "worker-chat")?.state).toBe("failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
