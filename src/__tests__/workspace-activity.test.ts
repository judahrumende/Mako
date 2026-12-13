import { mkdtempSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, initializeAgent, saveAgentProfile, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { workspaceActivity, workspaceJob, workspaceJobPreviews } from "../jobs/workspace-reads.js";
import { chiefOverview } from "../dashboard/chief-service.js";
import { liveFeed } from "../dashboard/live-feed.js";
import { submitAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { recordChiefActivity } from "../state/chief-activity.js";
import { pauseFleet } from "../state/fleet-state.js";
import { observeDispatcher } from "../state/dispatcher-observations.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { dispatchQueue } from "../supervisor.js";

it("refreshes Chief proposals and Live outcomes after Worker publication, loss and recovery", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "archipelago-worker-observation-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const chief = await initializeAgent("chief-of-staff", "Plan work.");
    const state = createDatabase(stateFile(chief));
    try {
      new JobStore(state.raw).enqueueOnce("proposal", "Propose drafts",
        '```worker-proposal\n{"name":"Writer","instructions":"Prepare drafts."}\n```');
    } finally { state.close(); }
    const proposal = expect.objectContaining({ href: "/inbox/worker-proposals/proposal" });
    expect(chiefOverview().attention).toContainEqual(proposal);
    const worker = await createConfiguredAgent({ id: "alpha", name: "Writer", instructions: "Prepare drafts.",
      openRouterKey: "fixture", proposalJobId: "proposal" });
    expect(chiefOverview().attention).not.toContainEqual(proposal);
    expect(liveFeed("alpha").events).toEqual([]);
    const db = createDatabase(stateFile(worker));
    try {
      new JobStore(db.raw).enqueueOnce("draft", "Draft", "Finished");
      expect(liveFeed("alpha").events).toMatchObject([{ label: "Writer · Job completed" }]);
      const profile = path.join(worker, "agent.json");
      renameSync(profile, `${profile}.saved`);
      expect(chiefOverview().partialAgents).toEqual(["alpha"]);
      expect(liveFeed("alpha")).toMatchObject({ events: [], unavailable: expect.arrayContaining(["Agents"]) });
      renameSync(`${profile}.saved`, profile);
      saveAgentProfile(worker, { name: "Editor", avatar: "" });
      expect(chiefOverview().attention).not.toContainEqual(proposal);
      expect(liveFeed("alpha").events).toMatchObject([{ label: "Editor · Job completed" }]);
    } finally { db.close(); }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("matches Job detail as the clock catches up to a pending attempt before a later event", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "archipelago-activity-clock-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const started = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(started);
  try {
    const directory = await initializeAgent("alpha", "Prepare drafts.");
    const db = createDatabase(stateFile(directory));
    try {
      const jobs = new JobStore(db.raw);
      const id = jobs.enqueue("Draft", started);
      expect(jobs.claim(started, started + 60_000)).toBeDefined();
      db.raw.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,provider,model,status)
        VALUES('request',?,?,'reply','openai','fixture','pending')`).run(new Date(started + 100).toISOString(), id);
      clock.mockReturnValue(started + 200);
      recordChiefActivity(db.raw, id, "writing");
      clock.mockReturnValue(started + 50);
      expect(workspaceActivity().active[0]).toMatchObject({ id, activity: "Claim acquired", lastEventAt: started + 200 });
      clock.mockReturnValue(started + 100);
      expect(workspaceJob("alpha", id)).toMatchObject({ activity: "Waiting for response" });
      expect(workspaceActivity().active[0]).toMatchObject({ id, activity: "Waiting for response" });
    } finally { db.close(); }
  } finally {
    clock.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("keeps mixed fleet totals current through writes, lease expiry, lost profiles and recovery", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "archipelago-activity-refresh-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const now = Date.now();
  try {
    const alpha = await initializeAgent("alpha", "Prepare drafts.");
    const beta = await initializeAgent("beta", "Check drafts.");
    const first = createDatabase(stateFile(alpha));
    const second = createDatabase(stateFile(beta));
    try {
      const drafts = new JobStore(first.raw);
      const checks = new JobStore(second.raw);
      drafts.enqueue("Draft", now);
      expect(drafts.claim(now, now + 100)).toBeDefined();
      checks.enqueue("Check", now + 50);
      expect(workspaceActivity(now).summary).toMatchObject({ running: 1, scheduled: 1, queued: 0 });
      checks.enqueue("Another check", now);
      expect(workspaceActivity(now).summary).toMatchObject({ running: 1, scheduled: 1, queued: 1 });
      saveAgentProfile(alpha, { name: "Writer", avatar: "" });
      expect(workspaceActivity(now + 1).working).toMatchObject([{ agentName: "Writer", checkedAt: now + 1 }]);
      expect(workspaceActivity(now + 50).summary).toMatchObject({ running: 1, scheduled: 0, queued: 2 });
      const profile = path.join(beta, "agent.json");
      renameSync(profile, `${profile}.saved`);
      expect(workspaceActivity(now + 100)).toMatchObject({
        partial: ["beta"], working: [], summary: { running: 0, unconfirmed: 1, queued: 0, complete: false },
      });
      renameSync(`${profile}.saved`, profile);
      expect(workspaceActivity(now + 101).summary).toMatchObject({ running: 0, unconfirmed: 1, queued: 2, complete: true });
      expect(workspaceActivity(now).summary).toMatchObject({ running: 1, scheduled: 1, queued: 1 });
    } finally {
      first.close();
      second.close();
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("finds due work after an idle scan without admitting paused, manual or unreadable agents", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "archipelago-dispatch-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const directory = await initializeAgent("alpha", "Prepare drafts.");
    const db = createDatabase(stateFile(directory));
    try {
      const jobs = new JobStore(db.raw);
      const ids = ["alpha", "missing"];
      expect(await dispatchQueue(ids, "supervisor")).toMatchObject({ ids: [], unavailable: ["missing"] });
      jobs.enqueue("Prepare later", now + 500);
      expect(await dispatchQueue(ids, "supervisor")).toMatchObject({ ids: [], delayMs: 500 });
      const timer = vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(1).mockReturnValue(15);
      try {
        setImmediate(() => clock.mockReturnValue(now + 500));
        expect(await dispatchQueue(ids, "supervisor")).toMatchObject({ ids: ["alpha"] });
      } finally { timer.mockRestore(); }
      expect(await dispatchQueue(ids, "dashboard")).toMatchObject({ ids: [], chatIds: [] });
      const conversation = "55783b6a-69ac-4acd-b171-52dd577155ff";
      updateAgentConversation("alpha", { id: conversation });
      submitAgentMessage("alpha", conversation, { id: "846a192e-d2e8-4505-bc38-9c70920742cf", text: "Review" });
      expect(await dispatchQueue(ids, "dashboard")).toMatchObject({ ids: [], chatIds: ["alpha"] });
      jobs.pause("Owner paused");
      expect(await dispatchQueue(ids, "dashboard")).toMatchObject({ ids: [], chatIds: [] });
      expect(await dispatchQueue(ids, "supervisor")).toMatchObject({ ids: [] });
      expect(workspaceActivity().summary).toMatchObject({ running: 0, queued: 2, complete: true });
    } finally { db.close(); }
  } finally {
    clock.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("counts work independently of the list limit and separates historical, fresh and unavailable observations", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "archipelago-activity-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const clock = vi.spyOn(Date, "now");
  const now = Date.parse("2026-12-06T10:00:00Z");
  clock.mockReturnValue(now);
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare drafts.", openRouterKey: "fixture" });
    const db = createDatabase(stateFile(directory));
    try {
      const jobs = new JobStore(db.raw);
      const completed = jobs.enqueue("Complete one job", now - 10_000);
      const completeClaim = jobs.claim(now - 10_000, now + 300_000)!;
      jobs.complete(completeClaim, "Done");
      const failed = jobs.enqueue("A failed job", now - 9000);
      const failClaim = jobs.claim(now - 9000, now + 300_000)!;
      jobs.interrupt(failClaim, "Could not complete", "fail");
      expect(jobs.get(completed)?.finishedAt).toBe(now);
      expect(jobs.get(failed)?.finishedAt).toBe(now);
      const reviewId = jobs.enqueue("Check an interrupted effect", now - 8000);
      const reviewClaim = jobs.claim(now - 8000, now + 300_000)!;
      jobs.markEffect(reviewClaim);
      expect(jobs.interrupt(reviewClaim, "Interrupted", "retry")).toBe("needs_review");
      const activeId = jobs.enqueue("Current request", now);
      const active = jobs.claim(now, now + 300_000)!;
      for (let i = 0; i < 35; i++) jobs.enqueue(`Queued ${i}`, now);
      jobs.enqueue("Future job", now + 20_000);
      jobs.schedule("daily", "Future recurring report", 300_000, now + 10_000);
      observeDispatcher("dashboard", false, false);
      let snapshot = workspaceActivity();
      expect(snapshot.summary).toMatchObject({ running: 1, unconfirmed: 0, queued: 35, scheduled: 2,
        completed: 1, failed: 1, review: 1, complete: true, historyComplete: true, undated: 0 });
      expect(snapshot.summary.daily).toHaveLength(7);
      expect(snapshot.summary.daily?.[6]).toEqual({ day: "2026-12-06", completed: 1, failed: 1 });
      expect(snapshot.summary.daily?.[0]).toEqual({ day: "2026-11-30", completed: 0, failed: 0 });
      expect(snapshot.active).toHaveLength(30);
      expect(snapshot.working).toMatchObject([{ agentId: "alpha", id: activeId, expiresAt: now + 20_000 }]);
      expect(snapshot.active[0]).toMatchObject({ id: activeId, execution: "fresh", startedAt: now, finishedAt: null });
      expect(workspaceJobPreviews([{ agentId: "alpha", id: activeId }]).jobs[0])
        .toMatchObject({ id: activeId, execution: "fresh", fresh: true });
      expect(snapshot.dispatcher).toMatchObject({ state: "manual", agents: [{ agentId: "alpha", state: "manual" }] });
      expect(snapshot.next).toMatchObject({ kind: "job", dueAt: now, agentName: "Alpha" });
      expect(snapshot.nextScheduledAt).toBe(now + 10_000);
      expect(snapshot.reviews[0]?.id).toBe(reviewId);

      // A successful read does not refresh a worker claim.
      snapshot = workspaceActivity(now + 21_000);
      expect(snapshot.working).toEqual([]);
      expect(snapshot.summary).toMatchObject({ running: 0, unconfirmed: 1, queued: 36 });
      expect(snapshot.active[0]).toMatchObject({ id: activeId, execution: "unconfirmed", fresh: false, lastObservedAt: now });
      jobs.observe(active, now + 22_000);
      expect(workspaceActivity(now + 22_000).active[0]).toMatchObject({ execution: "fresh", lastObservedAt: now + 22_000, lastEventAt: now });

      pauseFleet(true);
      expect(workspaceActivity().dispatcher).toMatchObject({ state: "paused", agents: [{ pauseScope: "fleet" }] });
      pauseFleet(false);
      jobs.pause("Owner paused");
      clock.mockReturnValue(now + 22_000);
      expect(workspaceActivity()).toMatchObject({ working: [], nextScheduledAt: null });
      expect(workspaceActivity().dispatcher).toMatchObject({ state: "paused", agents: [{ pauseScope: "agent", pauseReason: "Owner paused" }] });
      jobs.resume();
      expect(workspaceActivity().working).toMatchObject([{ agentId: "alpha" }]);

      clock.mockReturnValue(now + 30_000);
      await withWorkerLock(directory, async lease => { jobs.recover(lease); });
      expect(jobs.get(activeId)).toMatchObject({ state: "queued", startedAt: now, finishedAt: null, lastEventAt: now + 30_000 });
      const transitions = db.raw.prepare("SELECT kind,state,at,claim FROM job_transitions WHERE job_id=? ORDER BY sequence").all(activeId);
      expect(transitions).toEqual([
        expect.objectContaining({ kind: "claim", state: "running", at: now, claim: active.claim }),
        expect.objectContaining({ kind: "recovery", state: "queued", at: now + 30_000, claim: active.claim }),
      ]);
      jobs.review(reviewId, "succeeded");
      expect(jobs.get(reviewId)).toMatchObject({ state: "succeeded", finishedAt: now + 30_000 });

      const old = jobs.enqueue("Legacy completion");
      db.raw.prepare("UPDATE agent_jobs SET state='succeeded',finished_at=NULL WHERE id=?").run(old);
      snapshot = workspaceActivity();
      expect(snapshot.summary).toMatchObject({ completed: 2, failed: 1, historyComplete: false, daily: null, undated: 1 });
      mkdirSync(path.join(home, "agents", "unreadable"));
      snapshot = workspaceActivity();
      expect(snapshot.partial).toEqual(["unreadable"]);
      expect(snapshot.summary).toMatchObject({ complete: false, completed: 2, daily: null });
    } finally {
      db.close();
    }
  } finally {
    clock.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("reports Chief-only durable presence and actual outputs even when the fleet recent list is full", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "archipelago-chief-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const now = Date.parse("2026-12-06T10:00:00Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Avery", instructions: "Prepare drafts.", openRouterKey: "fixture" });
    const workerDir = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare drafts.", openRouterKey: "fixture" });
    const db = createDatabase(stateFile(directory));
    const workerDb = createDatabase(stateFile(workerDir));
    try {
      const jobs = new JobStore(db.raw);
      const workerJobs = new JobStore(workerDb.raw);
      expect(chiefOverview()).toMatchObject({
        chiefPresence: { state: "idle", partial: false, lastActivityAt: null, lastCompletedAt: null },
        chiefOutputs: [], chiefOutputsPartial: false,
      });
      const conversationId = "55783b6a-69ac-4acd-b171-52dd577155ff";
      const messageId = "846a192e-d2e8-4505-bc38-9c70920742cf";
      updateAgentConversation("chief-of-staff", { id: conversationId });
      submitAgentMessage("chief-of-staff", conversationId, { id: messageId, text: "Review operations" });
      expect(chiefOverview().chiefPresence.state).toBe("queued");
      const chatId = `chief-chat-${messageId}`;
      const chat = jobs.claim(now, now + 300_000, true, chatId)!;
      clock.mockReturnValue(now + 1);
      recordChiefActivity(db.raw, chatId, "prepare");
      expect(chiefOverview().working).toMatchObject([{ agentId: "chief-of-staff", activity: "Preparing response" }]);
      expect(chiefOverview().chiefPresence).toMatchObject({
        state: "running", activity: "Preparing response", lastActivityAt: now + 1, lastCompletedAt: null,
      });
      clock.mockReturnValue(now + 21_000);
      expect(chiefOverview().chiefPresence).toMatchObject({
        state: "unconfirmed", lastActivityAt: now + 1, lastCompletedAt: null,
      });
      jobs.observe(chat, now + 22_000);
      clock.mockReturnValue(now + 22_000);
      expect(chiefOverview().chiefPresence).toMatchObject({ state: "running", lastActivityAt: now + 22_000 });
      jobs.complete(chat, "Operations draft");
      expect(chiefOverview().working).toEqual([]);
      const completedAt = now + 22_000;
      clock.mockReturnValue(now + 23_000);
      jobs.enqueueOnce("result-2", "Research summary", "Research result");
      clock.mockReturnValue(now + 24_000);
      jobs.enqueueOnce("result-3", "Supplier review", "Supplier result");
      clock.mockReturnValue(now + 25_000);
      const failedId = jobs.enqueue("Failed attempt");
      jobs.interrupt(jobs.claim(now + 25_000, now + 300_000)!, "Could not complete", "fail");
      expect(jobs.get(failedId)?.state).toBe("failed");
      const noResult = jobs.enqueue("Owner marked succeeded");
      db.raw.prepare("UPDATE agent_jobs SET state='succeeded',finished_at=? WHERE id=?").run(now + 25_000, noResult);
      const futureId = jobs.enqueue("Future scheduled work", now + 300_000);
      expect(jobs.get(futureId)?.dueAt).toBe(now + 300_000);
      clock.mockReturnValue(now + 26_000);
      for (let i = 0; i < 10; i++) workerJobs.enqueueOnce(`worker-${i}`, `Worker result ${i}`, "Done");
      workerJobs.enqueue("Worker currently executing");
      workerJobs.claim(now + 26_000, now + 300_000);
      const snapshot = chiefOverview();
      expect(snapshot.recent.every(row => row.agentId === "alpha")).toBe(true);
      expect(snapshot.chiefPresence).toMatchObject({
        state: "idle", lastActivityAt: now + 25_000, lastCompletedAt: now + 25_000, partial: false,
      });
      expect(snapshot.chiefOutputs).toEqual([
        { id: "result-3", title: "Supplier review", finishedAt: now + 24_000, agentId: "chief-of-staff", agentName: "Avery", conversationId: undefined },
        { id: "result-2", title: "Research summary", finishedAt: now + 23_000, agentId: "chief-of-staff", agentName: "Avery", conversationId: undefined },
        { id: chatId, title: "Review operations", finishedAt: completedAt, agentId: "chief-of-staff", agentName: "Avery", conversationId },
      ]);
      expect(snapshot.chiefOutputsPartial).toBe(false);
      pauseFleet(true);
      expect(chiefOverview().chiefPresence.state).toBe("paused");
      pauseFleet(false);
      jobs.pause("Owner paused");
      expect(chiefOverview().chiefPresence.state).toBe("paused");
      jobs.resume();
      mkdirSync(path.join(home, "agents", "unreadable"));
      expect(chiefOverview()).toMatchObject({
        partial: true, chiefOutputsPartial: false, chiefPresence: { state: "idle", partial: false },
      });
      db.raw.prepare("UPDATE agent_jobs SET finished_at=NULL,transition_at=NULL WHERE id=?").run(chatId);
      const incomplete = chiefOverview();
      expect(incomplete.chiefPresence.partial).toBe(true);
      expect(incomplete.chiefOutputsPartial).toBe(true);
      expect(incomplete.chiefOutputs[2]).toMatchObject({ id: chatId, finishedAt: null });
      jobs.enqueueOnce("result-4", "New verified output", "A saved result");
      expect(chiefOverview().chiefOutputs.map(output => output.id)).toEqual(["result-4", "result-3", "result-2"]);
      db.raw.pragma("foreign_keys = OFF");
      db.raw.exec("DROP TABLE agent_jobs");
      expect(chiefOverview()).toMatchObject({
        chiefPresence: { state: "unavailable", partial: true, lastActivityAt: null, lastCompletedAt: null },
        chiefOutputs: [], chiefOutputsPartial: true,
      });
    } finally {
      db.close();
      workerDb.close();
    }
  } finally {
    clock.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
