import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDatabase } from "../state/database.js";
import { JobStore, jobResolvedByOwner } from "../state/jobs.js";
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

it("rejects a stale claimant completion after durable restart and recovery", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "archipelago-stale-claim-restart-"));
  const statePath = path.join(directory, "state.db");
  let state = createDatabase(statePath);
  try {
    const originalQueue = new JobStore(state.raw);
    const now = Date.now();
    const id = originalQueue.enqueue("Verify the fixture report.", now);
    const staleClaim = originalQueue.claim(now, now + 1_000)!;
    state.close();

    state = createDatabase(statePath);
    const restartedQueue = new JobStore(state.raw);
    await withWorkerLock(directory, async lease => restartedQueue.recover(lease));
    const currentClaim = restartedQueue.claim(Date.now() + 10_000, Date.now() + 20_000)!;
    expect(currentClaim).toMatchObject({ id, state: "running", attempts: 2 });
    expect(currentClaim.claim).not.toBe(staleClaim.claim);

    expect(() => restartedQueue.complete(staleClaim, "stale unverified report text")).toThrow("Job claim lost.");
    expect(restartedQueue.get(id)).toMatchObject({ state: "running", output: null, claim: currentClaim.claim });
    restartedQueue.complete(currentClaim, "current verified fixture artifact");
    expect(restartedQueue.get(id)).toMatchObject({ state: "succeeded", output: "current verified fixture artifact" });
  } finally {
    state.close();
    rmSync(directory, { recursive: true, force: true });
  }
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
    INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, status, request_id, answered)
    VALUES ('attempt', '', ?, 'agent_turn', 'fixture', 'actual', 'req', 1)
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

it("uses a structured throttle reason independently of display text and refuses uncertain effects", () => {
  const now = Date.now();
  const first = queue.enqueue("Prepare the report.", now);
  const job = queue.claim(now, now + 5000)!;
  db.raw.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, status)
    VALUES ('throttle', '', ?, 'agent_turn', 'fixture', 'rejected')`).run(first);
  expect(queue.interrupt(job, { description: "Too many requests.", kind: "definitive-throttle" }, "fail")).toBe("failed");
  expect(queue.retryThrottled(first)).toBe(true);
  const retried = queue.claim(Date.now(), Date.now() + 5000)!;
  expect(queue.interrupt(retried, { description: "OpenRouter returned HTTP 429.", kind: "transport" }, "fail")).toBe("failed");
  expect(queue.retryThrottled(first)).toBe(false);

  const second = queue.enqueue("Prepare the next report.", now);
  const uncertain = queue.claim(now, now + 5000)!;
  queue.markEffect(uncertain);
  expect(queue.interrupt(uncertain, { description: "Definite rejection after effect.", kind: "definitive-throttle" }, "fail")).toBe("needs_review");
  queue.review(second, "failed");
  db.raw.prepare("UPDATE agent_jobs SET error = 'Changed owner resolution wording.' WHERE id = ?").run(second);
  expect(jobResolvedByOwner(queue.get(second)!)).toBe(true);
  expect(queue.retryThrottled(second)).toBe(false);
  expect(jobResolvedByOwner({ state: "succeeded", error: "Resolved by operator." })).toBe(true);
  expect(jobResolvedByOwner({ state: "failed", error: "Resolved by operator.", failureKind: "transport" })).toBe(false);
});

it("distinguishes fresh claims, queued direct-run replays, conversation acquisition and busy/pause", () => {
  const now = Date.now();
  const deadline = now + 5000;
  const initial = queue.claimDashboardJob("direct", "Original task.", now, deadline);
  expect(initial).toMatchObject({ kind: "fresh", job: { state: "running", attempts: 1 } });
  if (initial.kind !== "fresh") throw new Error("Expected a fresh claim.");
  expect(queue.claimDashboardJob("direct", "Other task.", now, deadline)).toEqual({ kind: "blocked" });
  const workerPolicy = { kind: "worker", fleetPaused: false } as const;
  expect(() => queue.claimDashboardJob("direct", "Other task.", now, deadline, "dashboard", workerPolicy)).toThrow("different task");
  expect(queue.claimDashboardJob("direct", "Original task.", now, deadline, "dashboard", workerPolicy))
    .toMatchObject({ kind: "replay", job: { id: initial.job.id, attempts: 1, state: "running" } });
  expect(queue.claimDashboardJob("other", "Other task.", now, deadline, "dashboard", workerPolicy)).toEqual({ kind: "blocked" });
  expect(queue.get("dashboard-other")).toBeUndefined();
  queue.complete(initial.job, "Done.");
  queue.enqueueOnce("dashboard-queued", "Direct draft.");
  queue.enqueueOnce("worker-chat-queued", "Conversation draft.");
  expect(queue.claimDashboardJob("queued", "Direct draft.", Date.now(), deadline))
    .toMatchObject({ kind: "replay", job: { state: "queued", attempts: 0 } });
  queue.pause("Owner paused.");
  expect(queue.claimDashboardJob("direct", "Wrong task.", now, deadline, "dashboard", workerPolicy)).toEqual({ kind: "blocked", reason: "owner-review" });
  expect(queue.claimDashboardJob("direct", "Wrong task.", now, deadline, "dashboard")).toEqual({ kind: "blocked" });
  expect(queue.claimQueued(now, deadline)).toEqual({ kind: "blocked" });
  queue.resume();
  expect(queue.claimDashboardJob("queued", "Conversation draft.", Date.now(), deadline, "worker-chat"))
    .toMatchObject({ kind: "fresh", job: { state: "running", attempts: 1 } });
});

it("checkpoints the latest answered and accounted helper without clearing later unresolved effects", () => {
  const now = Date.now();
  const id = queue.enqueue("Prepare the notes.", now);
  const job = queue.claim(now, now + 5000)!;
  const record = db.raw.prepare(`INSERT INTO provider_usage
    (attempt_id, started_at, job_id, purpose, model, status, request_id, answered)
    VALUES (?, '', ?, ?, 'fixture', ?, ?, ?)`);
  record.run("parent", id, "agent_turn", "actual", "parent-req", 1);
  record.run("child", id, "subagent:one", "actual", "child-req", 1);
  record.run("partial", id, "subagent:two", "actual", "partial-req", 0);
  record.run("other", "different-job", "subagent:one", "actual", "other-req", 1);
  queue.markEffect(job);
  queue.saveCheckpoint(job, "parent-req", { messages: [] }, "collected-helpers");
  expect(db.raw.prepare(`SELECT request_id FROM provider_usage JOIN job_checkpoints
    ON provider_usage.rowid=job_checkpoints.usage_row WHERE job_checkpoints.job_id=?`).pluck().get(id)).toBe("child-req");
  expect(queue.get(id)?.effectStarted).toBe(0);
  expect(queue.interrupt(job, { description: "Worker stopped after a partial result.", kind: "usage" }, "fail")).toBe("needs_review");
});

it("requires every exact Business helper response to be actual and answered before checkpointing", () => {
  for (const [status, answered] of [["pending", 0], ["unresolved", 0], ["actual", 0]] as const) {
    const id = queue.enqueue("Run the accepted Business helper.");
    const job = queue.claim(Date.now(), Date.now() + 5000)!;
    const insert = db.raw.prepare(`INSERT INTO provider_usage
      (attempt_id, started_at, job_id, purpose, model, status, request_id, answered)
      VALUES (?, '', ?, ?, 'fixture', ?, ?, ?)`);
    insert.run(`parent-${id}`, id, "business-unit:merge:1:0", "actual", `parent-${id}`, 1);
    insert.run(`helper-${id}`, id, "business-helper-business-helper-a1b2:0", status, `helper-${id}`, answered);
    expect(() => queue.saveCheckpoint(job, `parent-${id}`, { messages: [] }, {
      kind: "collected-business-helpers", helperIds: ["business-helper-a1b2"],
    })).toThrow("Business helper checkpoint requires every listed helper response to be accounted.");
    queue.complete(job, "Held for review.");
  }
});


it("does not requeue an interrupted dashboard draft", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "arch-draft-recovery-"));
  try {
    const now = Date.now();
    const existing = queue.enqueue("Other queued work", now - 100);
    const dashboard = queue.claimDashboardJob("fixture", "Draft this once", now, now + 5000);
    expect(dashboard).toMatchObject({ kind: "fresh", job: { state: "running", prompt: "Draft this once" } });
    if (dashboard.kind !== "fresh") throw new Error("Expected a fresh claim.");
    await withWorkerLock(dir, async lease => queue.recover(lease));
    expect(queue.get(dashboard.job.id)).toMatchObject({ state: "failed" });
    expect(queue.next()?.id).toBe(existing);
    expect(queue.claimDashboardJob("fixture", "Draft this once", now, now + 5000)).toMatchObject({ kind: "replay", job: { state: "failed" } });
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
    expect(chat).toMatchObject({ kind: "fresh", job: { id, state: "running" } });
    await withWorkerLock(dir, async lease => queue.recover(lease));
    expect(queue.get(id)).toMatchObject({ state: "failed" });
    expect(queue.claimDashboardJob("recovery", "Conversation context and owner request.", now + 1, now + 5000, "worker-chat")).toMatchObject({ kind: "replay", job: { state: "failed" } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
