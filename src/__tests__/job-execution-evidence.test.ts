import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { submitAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { agentConversation } from "../conversations/history.js";
import { getAgentDetail } from "../dashboard/agent-service.js";
import { workspaceActivity, workspaceAgentWork, workspaceJob, workspaceJobPreviews, workspaceJobs } from "../jobs/workspace-reads.js";
import { JobStore } from "../state/jobs.js";
import { recordChiefActivity, saveResponseDraft } from "../state/chief-activity.js";
import * as researchStore from "../state/conversation-research.js";
import { finishResearch, finishSourceRead, reserveResearch, reserveSourceRead, saveResearchAllowance, citeSource, identifySource } from "../state/conversation-research.js";
import { finishSubagent, initializeSubagents, startSubagent, subagentPurpose } from "../state/subagents.js";
import { beginFileOperation, finishFileOperation, registerFileWork } from "../state/conversation-files.js";
import { initializeDelegations } from "../state/conversation-schema.js";
import { createDashboardServer } from "../dashboard/server.js";

it("projects the same durable execution evidence through Conversations, exact Jobs, lists and inspector", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "job-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const started = Date.parse("2026-12-10T15:00:00Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(started);
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const conversationId = randomUUID(), messageId = randomUUID();
    updateAgentConversation("alpha", { id: conversationId });
    submitAgentMessage("alpha", conversationId, { id: messageId, text: "Review catalogue", workMode: "files" });
    expect(workspaceJob("alpha", `worker-chat-${messageId}`)).toMatchObject({
      state: "queued", subagents: [], evidenceAvailability: { subagents: "available" },
    });
    const db = new Database(stateFile(directory));
    try {
      const jobs = new JobStore(db);
      const id = `worker-chat-${messageId}`;
      const job = jobs.claim(started, started + 60_000, true, id)!;
      const scope = { agentId: "alpha", conversationId, jobId: id };
      const ordinary = jobs.enqueueOnce("ordinary", "Saved ordinary result", "Committed report.");
      initializeSubagents(db);
      const child = randomUUID();
      startSubagent(db, scope, child, "Catalogue helper", "Review public catalogue", { provider: "openai", model: "fixture-requested" }, []);
      clock.mockReturnValue(started + 100);
      recordChiefActivity(db, id, "writing");
      saveResponseDraft(db, id, "Uncommitted parent draft");
      clock.mockReturnValue(started + 200);
      const attemptId = randomUUID();
      db.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,provider,model,requested_model,status)
        VALUES(?,?,?,?,?,?,?,'pending')`).run(attemptId, new Date(started + 200).toISOString(), id, subagentPurpose(child),
        "openai", "fixture-requested", "fixture-requested");
      saveResearchAllowance(true, 5);
      const search = reserveResearch(scope, "Catalogue fixture", undefined, child);
      const discovered = { title: "Catalogue", url: "https://example.com/catalogue", snippet: "Discovery" };
      finishResearch(search.id, { status: "succeeded", sources: [discovered] });
      const source = identifySource(scope, discovered);
      const read = reserveSourceRead(scope, source.sourceId, child);
      if (read.status !== "pending") throw new Error("Expected admitted page read.");
      finishSourceRead(read.id, { status: "read", excerpt: "Verified fixture text", accessedUrl: discovered.url });
      citeSource(scope, source.sourceId, read.id, "Verified fixture text", child);
      reserveSourceRead(scope, null, child);
      const write = beginFileOperation(db, id, "write_file", "note.md", child);
      finishFileOperation(db, write, "succeeded", "Saved note.");
      const peer = reserveResearch({ ...scope, agentId: "beta" }, "Peer secret");
      finishResearch(peer.id, { status: "succeeded", sources: [{ ...discovered, title: "Peer secret" }] });

      const exact = workspaceJob("alpha", id)!;
      const message = agentConversation("alpha", conversationId).messages[0]!;
      expect(exact).toMatchObject({
        state: "running", execution: "fresh", fresh: true, ownerResolved: false, hasCommittedOutput: false,
        lastObservedAt: started, lastEventAt: started + 200, checkedAt: started + 200,
        activity: "Waiting for subagent response", partialOutput: "Uncommitted parent draft",
        evidenceAvailability: { activity: "available", attempts: "available", files: "available",
          sources: "available", research: "available", mail: "available", subagents: "available" },
        sources: [{ sourceId: source.sourceId, attempts: [{ status: "read", subagentId: child }, { status: "cited", readId: read.id, subagentId: child }] }],
        unassociatedSources: [{ sourceId: null, status: "blocked", subagentId: child }],
        subagents: [{ id: child, agentId: "alpha", jobId: id, status: "running",
          actualRunner: { provider: "openai", model: "fixture-requested", reported: false },
          files: [{ path: "note.md", jobId: id }],
          attempts: [{ id: attemptId, status: "pending", reportedModel: null }],
          activity: expect.arrayContaining([expect.objectContaining({ label: "Wrote workspace file", at: started + 200, subagentId: child,
            kind: "file", status: "Completed", detail: "note.md · Saved note." }),
          expect.objectContaining({ label: "Reference source", status: "Explicit reference", subagentId: child })]) }],
      });
      expect(JSON.stringify(exact)).not.toContain("Peer secret");
      expect(message).toMatchObject({ activity: exact.events, currentActivity: exact.activity, attempts: exact.attempts,
        sources: exact.sources, unassociatedSources: exact.unassociatedSources, subagents: exact.subagents,
        lastEventAt: exact.lastEventAt, lastObservedAt: exact.lastObservedAt, checkedAt: exact.checkedAt,
        evidenceAvailability: exact.evidenceAvailability, partialOutput: exact.partialOutput });
      expect(workspaceJobPreviews([{ agentId: "alpha", id }]).jobs[0]).toMatchObject({
        activity: "Waiting for subagent response", ownerResolved: false, hasCommittedOutput: false,
      });
      expect(workspaceAgentWork("alpha", { kind: "conversation", id: conversationId })).toMatchObject({
        available: true, jobIds: [id], sourceEvidence: { sources: exact.sources, unassociated: exact.unassociatedSources },
      });

      clock.mockReturnValue(started + 21_000);
      const stale = workspaceJob("alpha", id)!;
      expect(stale).toMatchObject({ state: "running", execution: "unconfirmed", fresh: false,
        lastObservedAt: started, lastEventAt: started + 200 });
      expect(stale.events).toContainEqual(expect.objectContaining({
        label: "OpenAI API request started", subagentId: child, detail: "Request outcome unconfirmed", at: started + 200,
      }));
      expect(workspaceActivity().active[0]).toMatchObject({ id, execution: "unconfirmed", lastEventAt: started + 200 });
      jobs.markEffect(job);
      expect(jobs.interrupt(job, "Interrupted", "fail")).toBe("needs_review");
      jobs.review(id, "succeeded");
      const resolved = workspaceJob("alpha", id)!;
      expect(resolved).toMatchObject({ state: "succeeded", ownerResolved: true, hasCommittedOutput: false,
        execution: "inactive", output: null, partialOutput: "Uncommitted parent draft" });
      expect(resolved.events.at(-1)?.label).toBe("Review resolved by owner");
      expect(workspaceJobs("finished", "alpha").jobs.find(row => row.id === id)).toMatchObject({
        state: "succeeded", ownerResolved: true, hasCommittedOutput: false,
      });
      expect(agentConversation("alpha", conversationId).messages[0]).toMatchObject({ ownerResolved: true, hasCommittedOutput: false });
      expect((await getAgentDetail("alpha"))?.jobs.find(row => row.id === id)).toMatchObject({ ownerResolved: true, hasCommittedOutput: false });
      expect(workspaceAgentWork("alpha", { kind: "job", id }).results.count).toBe(0);

      chmodSync(path.join(home, "research.db"), 0o644);
      expect(workspaceJob("alpha", ordinary)).toMatchObject({ hasCommittedOutput: true, sourcesUnavailable: false,
        evidenceAvailability: { sources: "not-applicable", research: "not-applicable", mail: "not-applicable", subagents: "not-applicable" } });
      expect(workspaceJob("alpha", id)).toMatchObject({ ownerResolved: true, sourcesUnavailable: true, partialOutput: "Uncommitted parent draft",
        evidenceAvailability: { sources: "unavailable", research: "unavailable", mail: "available" },
        partialEvidence: expect.arrayContaining(["sources", "research"]),
        subagents: [{ id: child, connectorEvidenceUnavailable: expect.arrayContaining(["Source records", "Research searches"]),
          files: [{ path: "note.md" }] }],
      });
      expect(agentConversation("alpha", conversationId).messages[0]).toMatchObject({ sourcesUnavailable: true, ownerResolved: true });
      expect(workspaceAgentWork("alpha", { kind: "job", id })).toMatchObject({ available: true, jobIds: [id],
        sourcesUnavailable: true, sourceEvidence: { sources: [], unassociated: [] } });
      expect(workspaceAgentWork("alpha", { kind: "job", id: ordinary })).toMatchObject({ available: true,
        sourcesUnavailable: false, evidenceAvailability: { sources: "not-applicable" } });
      expect(workspaceJob("alpha", "missing")).toBeNull();
    } finally { db.close(); }
  } finally {
    clock.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("retains legacy Job records with no optional evidence stores or execution timestamps", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "legacy-job-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const db = new Database(stateFile(directory));
    let jobId: string, retryId: string;
    try {
      const jobs = new JobStore(db);
      jobId = jobs.enqueueOnce("old-finished", "Historical completed job", "Actual saved result");
      retryId = jobs.enqueue("Previously attempted job");
      expect(jobs.interrupt(jobs.claim(Date.now(), Date.now() + 60_000, true, retryId)!, "Retry later", "retry")).toBe("queued");
      db.pragma("foreign_keys = OFF");
      db.exec(`DROP TABLE IF EXISTS provider_usage; DROP TABLE IF EXISTS job_transitions;
        DROP TABLE IF EXISTS chief_activity; DROP TABLE IF EXISTS chief_response_draft;
        DROP TABLE IF EXISTS recurring_jobs;
        ALTER TABLE agent_jobs DROP COLUMN started_at;
        ALTER TABLE agent_jobs DROP COLUMN finished_at;
        ALTER TABLE agent_jobs DROP COLUMN transition_at;
        ALTER TABLE agent_jobs DROP COLUMN observed_at;
        ALTER TABLE agent_jobs DROP COLUMN schedule_id;`);
    } finally { db.close(); }
    expect(workspaceJob("alpha", jobId)).toMatchObject({ id: jobId, output: "Actual saved result",
      hasCommittedOutput: true, ownerResolved: false, execution: "inactive", lastEventAt: null,
      startedAt: null, finishedAt: null, lastObservedAt: null, events: [], attempts: [],
      evidenceAvailability: { activity: "unavailable", transitions: "unavailable", attempts: "unavailable", sources: "not-applicable" },
      partialEvidence: expect.arrayContaining(["activity", "transitions", "attempts"]) });
    expect(workspaceJobPreviews([{ agentId: "alpha", id: jobId }]).jobs[0]).toMatchObject({ id: jobId, lastEventAt: null });
    expect(workspaceJob("alpha", retryId)).toMatchObject({
      state: "queued", evidenceAvailability: { activity: "unavailable", transitions: "unavailable" },
    });
    expect(workspaceAgentWork("alpha", { kind: "job", id: jobId })).toMatchObject({
      available: true, jobIds: [jobId], historicalPartial: true, schedules: [],
      evidenceAvailability: { schedules: "not-applicable", chargeReviews: "not-applicable", delegatedOutputs: "not-applicable" },
    });
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("retains the readable local execution category when either activity store is missing or unreadable", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "independent-activity-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const started = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(started);
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const conversationId = randomUUID(), messageId = randomUUID();
    updateAgentConversation("alpha", { id: conversationId });
    submitAgentMessage("alpha", conversationId, { id: messageId, text: "Review catalogue", workMode: "files" });
    const id = `worker-chat-${messageId}`;
    const db = new Database(stateFile(directory));
    try {
      const jobs = new JobStore(db);
      const claim = jobs.claim(started, started + 60_000, true, id)!;
      const queued = jobs.enqueue("Not started yet");
      clock.mockReturnValue(started + 100);
      recordChiefActivity(db, id, "writing");
      clock.mockReturnValue(started + 200);
      jobs.observe(claim, started + 200);
      for (const { table, column, lost, readable, label } of [
        { table: "chief_activity", column: "kind", lost: "activity", readable: "transitions", label: "Claim acquired" },
        { table: "job_transitions", column: "kind", lost: "transitions", readable: "activity", label: "Writing response" },
      ]) for (const missing of [false, true]) {
        const breakStore = missing ? `ALTER TABLE ${table} RENAME TO unavailable_store`
          : `ALTER TABLE ${table} RENAME COLUMN ${column} TO broken_column`;
        const restoreStore = missing ? `ALTER TABLE unavailable_store RENAME TO ${table}`
          : `ALTER TABLE ${table} RENAME COLUMN broken_column TO ${column}`;
        db.exec(breakStore);
        try {
          const detail = workspaceJob("alpha", id)!;
          expect(detail).toMatchObject({
            activity: "Current activity unavailable",
            evidenceAvailability: { [lost]: "unavailable", [readable]: "available" },
            partialEvidence: expect.arrayContaining([lost]),
            events: expect.arrayContaining([expect.objectContaining({ label, evidenceCategory: readable })]),
          });
          expect(detail.events.some(event => event.evidenceCategory === lost)).toBe(false);
          expect(workspaceJobPreviews([{ agentId: "alpha", id }]).jobs[0]).toMatchObject({
            activity: detail.activity, evidenceAvailability: { [lost]: "unavailable", [readable]: "available" },
          });
          expect(workspaceJob("alpha", queued)).toMatchObject({
            state: "queued", events: [], evidenceAvailability: {
              [lost]: missing ? "not-applicable" : "unavailable", [readable]: "available",
            },
          });
          if (!missing) expect(agentConversation("alpha", conversationId).messages[0]).toMatchObject({
            activity: detail.events, evidenceAvailability: detail.evidenceAvailability,
          });
        } finally { db.exec(restoreStore); }
      }
    } finally { db.close(); }
  } finally {
    clock.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("reports the same scoped successful file operations for a child and the Job inspector", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "child-file-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const conversationId = randomUUID(), messageId = randomUUID();
    updateAgentConversation("alpha", { id: conversationId });
    submitAgentMessage("alpha", conversationId, { id: messageId, text: "Review catalogue", workMode: "files" });
    const jobId = `worker-chat-${messageId}`, childId = randomUUID();
    const scope = { agentId: "alpha", conversationId, jobId };
    const db = new Database(stateFile(directory));
    try {
      initializeSubagents(db);
      startSubagent(db, scope, childId, "Catalogue helper", "Prepare notes", { provider: "openai", model: "fixture-selected" }, []);
      const operations = [
        ["mkdir", "reports", "succeeded"],
        ["write_file", "reports/summary.md", "succeeded"],
        ["read_file", "input.csv", "succeeded"],
        ["write_file", "reports/summary.md", "succeeded"],
        ["list_files", "reports", "succeeded"],
        ["write_file", "failed.md", "failed"],
        ["read_file", "pending.csv", "pending"],
        ["mkdir", ".", "succeeded"],
        ["read_file", "", "succeeded"],
        ["read_file", null, "succeeded"],
        ["unavailable", "unavailable.md", "failed"],
      ] as const;
      for (const [index, [operation, filename, status]] of operations.entries()) {
        clock.mockReturnValue(now + (index === 3 ? 0 : index));
        const record = beginFileOperation(db, jobId, operation, filename, childId);
        if (status !== "pending") finishFileOperation(db, record, status, "Fixture operation");
      }
      const parent = beginFileOperation(db, jobId, "read_file", "parent.csv");
      finishFileOperation(db, parent, "succeeded", "Parent input");
      const expected = [
        { ...scope, path: "reports/summary.md", operation: "write_file", at: now + 1 },
        { ...scope, path: "input.csv", operation: "read_file", at: now + 2 },
        { ...scope, path: "reports", operation: "mkdir", at: now },
      ];
      expect(workspaceJob("alpha", jobId)?.subagents[0]?.files).toEqual(expected);
      expect(workspaceAgentWork("alpha", { kind: "job", id: jobId }).files).toEqual([
        { ...scope, path: "parent.csv", operation: "read_file", at: now + 10 }, ...expected,
      ]);
    } finally { db.close(); }
  } finally {
    clock.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("isolates optional inspector read failures while keeping scoped jobs, files, schedules and charge reviews", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "context-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const conversationId = randomUUID(), messageId = randomUUID();
    updateAgentConversation("chief-of-staff", { id: conversationId });
    submitAgentMessage("chief-of-staff", conversationId, { id: messageId, text: "Review files", workMode: "files" });
    const id = `chief-chat-${messageId}`;
    const db = new Database(stateFile(directory));
    try {
      initializeDelegations(db);
      const jobs = new JobStore(db);
      jobs.schedule("daily", "Daily summary", 300_000, Date.now() + 600_000);
      const write = beginFileOperation(db, id, "write_file", "notes.md");
      finishFileOperation(db, write, "succeeded", "Saved");
      db.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,provider,model,requested_model,status)
        VALUES(?,?,?,?,?,?,?,'unresolved')`).run(randomUUID(), new Date().toISOString(), id, "chat", "openrouter", "fixture", "fixture");
      const read = () => workspaceAgentWork("chief-of-staff", { kind: "agent" });
      const current = read();
      expect(current).toMatchObject({ available: true, files: [{ jobId: id, path: "notes.md" }], schedules: [{ id: "daily" }], chargeReviewCount: 1 });
      for (const [table, column, category] of [
        ["conversation_file_operations", "status", "files"],
        ["conversation_file_work", "agentId", "files"],
        ["chief_delegations", "originJobId", "delegatedOutputs"],
        ["recurring_jobs", "interval_ms", "schedules"],
        ["provider_usage", "status", "chargeReviews"],
      ]) {
        db.exec(`ALTER TABLE ${table} RENAME COLUMN ${column} TO broken_column`);
        try {
          const partial = read();
          expect(partial.available).toBe(true);
          expect(partial.groups).toHaveLength(4);
          expect(partial.evidenceAvailability).toMatchObject({ [category]: "unavailable" });
          expect(partial.partialEvidence).toContain(category);
          if (table === "conversation_file_work") {
            expect(partial.evidenceAvailability).toMatchObject({ research: "unavailable", mail: "unavailable", sources: "unavailable" });
            expect(workspaceJob("chief-of-staff", id)).toMatchObject({ id, workMode: "unavailable",
              evidenceAvailability: { files: "unavailable", sources: "unavailable", subagents: "unavailable" } });
          }
          if (category !== "files") expect(partial.files).toEqual(current.files);
          if (category !== "schedules") expect(partial.schedules).toEqual(current.schedules);
          if (category !== "chargeReviews") expect(partial.chargeReviewCount).toBe(1);
        } finally { db.exec(`ALTER TABLE ${table} RENAME COLUMN broken_column TO ${column}`); }
      }
      expect(workspaceAgentWork("chief-of-staff", { kind: "conversation", id: conversationId })).toMatchObject({
        evidenceAvailability: { schedules: "not-applicable", files: "available", chargeReviews: "available" },
        jobIds: [id], files: [{ jobId: id, path: "notes.md" }], schedules: [], chargeReviewCount: 1,
      });
    } finally { db.close(); }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("uses the same local execution observation in summaries and detail while retaining newer Connector events", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "connector-observation-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const started = Date.parse("2026-12-10T15:00:00Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(started);
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const conversationId = randomUUID(), messageId = randomUUID();
    updateAgentConversation("alpha", { id: conversationId });
    submitAgentMessage("alpha", conversationId, { id: messageId, text: "Review catalogue", workMode: "files" });
    const id = `worker-chat-${messageId}`;
    const db = new Database(stateFile(directory));
    try {
      expect(new JobStore(db).claim(started, started + 60_000, true, id)).toBeDefined();
      clock.mockReturnValue(started + 100);
      recordChiefActivity(db, id, "writing");
      clock.mockReturnValue(started + 200);
      saveResearchAllowance(true, 5);
      const search = reserveResearch({ agentId: "alpha", conversationId, jobId: id }, "Newer Connector observation");
      finishResearch(search.id, { status: "succeeded", sources: [] });
      const summary = workspaceJobPreviews([{ agentId: "alpha", id }]).jobs[0]!;
      const detail = workspaceJob("alpha", id)!;
      expect(summary).toMatchObject({ activity: "Writing response", lastEventAt: started + 100 });
      expect(detail).toMatchObject({ activity: summary.activity, lastEventAt: summary.lastEventAt,
        events: expect.arrayContaining([expect.objectContaining({ label: "Searched public web", at: started + 200 })]) });
      expect(agentConversation("alpha", conversationId).messages[0]).toMatchObject({
        currentActivity: summary.activity, lastEventAt: summary.lastEventAt, activity: detail.events,
      });
    } finally { db.close(); }
  } finally {
    clock.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("keeps last confirmed scoped activity, attempts and files visible through partial refresh and shows the newer child outcome", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "partial-execution-browser-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  const actualFetch = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(input instanceof Request ? input.url : String(input)).hostname !== "127.0.0.1")
      throw new Error("Unexpected outbound request.");
    return actualFetch(input, init);
  });
  let server: ReturnType<typeof createDashboardServer> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const conversationId = randomUUID(), messageId = randomUUID();
    updateAgentConversation("alpha", { id: conversationId });
    submitAgentMessage("alpha", conversationId, { id: messageId, text: "Review catalogue", workMode: "files" });
    const id = `worker-chat-${messageId}`, childId = randomUUID();
    const db = new Database(stateFile(directory));
    try {
      const jobs = new JobStore(db);
      const started = Date.now();
      const claim = jobs.claim(started, started + 120_000, true, id)!;
      const scope = { agentId: "alpha", conversationId, jobId: id };
      initializeSubagents(db);
      startSubagent(db, scope, childId, "Catalogue helper", "Prepare notes", { provider: "openai", model: "fixture-selected" }, []);
      recordChiefActivity(db, id, "writing");
      db.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,provider,model,requested_model,reported_model,status)
        VALUES(?,?,?,?,?,?,?,?,'actual')`).run(randomUUID(), new Date().toISOString(), id, subagentPurpose(childId),
        "openai", "fixture-selected", "fixture-selected", "fixture-reported");
      db.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,provider,model,requested_model,status)
        VALUES(?,?,?,?,?,?,?,'pending')`).run(randomUUID(), new Date().toISOString(), id, subagentPurpose(childId),
        "openai", "fixture-selected", "fixture-selected");
      jobs.schedule("daily", "Daily catalogue report", 300_000, Date.now() + 600_000);
      const write = beginFileOperation(db, id, "write_file", "note.md", childId);
      finishFileOperation(db, write, "succeeded", "Saved note.");
      writeFileSync(path.join(directory, "workspace", "note.md"), "Recorded note");
      const input = beginFileOperation(db, id, "read_file", "note.md");
      finishFileOperation(db, input, "succeeded", "Read note.");
      saveResearchAllowance(true, 5);
      const search = reserveResearch(scope, "Catalogue fixture", undefined, childId);
      finishResearch(search.id, { status: "succeeded", sources: [{ title: "Catalogue", url: "https://example.com/catalogue", snippet: "Discovery" }] });

      server = createDashboardServer();
      await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected local server.");
      const origin = `http://127.0.0.1:${address.port}`;
      browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const page = await context.newPage();
      await page.goto(`${origin}/jobs/alpha/${id}`);
      const runActivity = page.locator(".ws-run-disclosure");
      await runActivity.locator("summary").click();
      await runActivity.getByText("Waiting for subagent response", { exact: true }).last().waitFor();
      const card = page.locator(`[data-subagent-id="${childId}"]`);
      await card.locator("summary").click();
      await card.getByText("note.md · write_file").waitFor();
      await card.getByText(/Searched public web.*Catalogue fixture/).waitFor();
      await card.getByText(/fixture-reported.*actual/).waitFor();
      const chat = await context.newPage();
      await chat.goto(`${origin}/agents?bot=alpha&chat=${conversationId}`);
      const chatCard = chat.locator(`[data-subagent-id="${childId}"]`);
      await chatCard.locator("summary").click();
      await chatCard.getByText("note.md · write_file").waitFor();
      await chat.getByRole("button", { name: "Open agent context" }).click();
      await chat.getByRole("tab", { name: "Sources" }).click();
      const fileInput = chat.getByRole("link", { name: /note.md.*Read in recorded job/ });
      await fileInput.waitFor();

      chmodSync(path.join(home, "research.db"), 0o644);
      db.exec(`ALTER TABLE conversation_file_operations RENAME COLUMN status TO broken_status;
        ALTER TABLE provider_usage RENAME COLUMN model TO broken_model;`);
      finishSubagent(db, childId, { status: "succeeded", result: "Result retained independently" });
      recordChiefActivity(db, id, "result");
      jobs.observe(claim, Date.now());
      await page.getByRole("button", { name: "Check status" }).click();
      await page.getByText("File records unavailable. Showing last confirmed records.", { exact: true }).first().waitFor({ timeout: 5_000 });
      await runActivity.getByText("Step completed", { exact: true }).waitFor();
      await runActivity.getByText("Wrote workspace file", { exact: true }).waitFor();
      expect(await runActivity.getByText("Waiting for subagent response", { exact: true }).count()).toBe(0);
      await runActivity.getByText("Request outcome unconfirmed", { exact: true }).waitFor();
      await card.getByText("Result retained independently").waitFor();
      await card.getByText("note.md · write_file", { exact: true }).waitFor();
      await card.getByText(/Searched public web.*Catalogue fixture/).waitFor();
      await card.getByText(/fixture-reported.*actual/).waitFor();
      expect(await card.locator(".ws-subagent-status").getAttribute("data-state")).toBe("done");
      expect(await card.getByText(/Last confirmed/).count()).toBeGreaterThan(0);
      await chatCard.getByText("Result retained independently").waitFor();
      await chatCard.getByText("note.md · write_file", { exact: true }).waitFor();
      await chat.getByText("File records unavailable. Showing last confirmed records.", { exact: true }).first().waitFor();
      await fileInput.waitFor();
      expect(await chatCard.locator(".ac-spinner").count()).toBe(0);

      db.exec(`ALTER TABLE conversation_file_operations RENAME COLUMN broken_status TO status;
        ALTER TABLE provider_usage RENAME COLUMN broken_model TO model;
        UPDATE provider_usage SET status='actual',cost_nanos=123 WHERE status='pending';`);
      chmodSync(path.join(home, "research.db"), 0o600);
      await page.getByRole("button", { name: "Check status" }).click();
      await expect.poll(async () => page.getByText("File records unavailable. Showing last confirmed records.", { exact: true }).count()).toBe(0);
      const freshRead = beginFileOperation(db, id, "read_file", "newer.md");
      finishFileOperation(db, freshRead, "succeeded", "Newer file evidence");
      db.exec("ALTER TABLE chief_activity RENAME COLUMN kind TO broken_kind");
      jobs.observe(claim, Date.now());
      await page.getByRole("button", { name: "Check status" }).click();
      await page.getByText("Activity records unavailable. Showing last confirmed records.", { exact: true }).waitFor();
      await runActivity.getByText("Step completed", { exact: true }).waitFor();
      await runActivity.getByText(/newer.md.*Newer file evidence/).waitFor();
      expect(await runActivity.getByText("Step completed", { exact: true }).count()).toBe(1);
      await runActivity.getByText("Claim acquired", { exact: true }).waitFor();
      db.exec(`ALTER TABLE chief_activity RENAME COLUMN broken_kind TO kind;
        ALTER TABLE job_transitions RENAME COLUMN kind TO broken_kind;`);
      recordChiefActivity(db, id, "writing");
      await page.getByRole("button", { name: "Check status" }).click();
      await page.getByText("Job transition records unavailable. Showing last confirmed records.", { exact: true }).waitFor();
      await runActivity.getByText("Claim acquired", { exact: true }).waitFor();
      expect(await runActivity.getByText("Execution started", { exact: true }).count()).toBe(0);
      expect(await runActivity.getByText("Writing response", { exact: true }).count()).toBe(2);
      db.exec("ALTER TABLE job_transitions RENAME COLUMN broken_kind TO kind");

      await chat.getByLabel("Work context").selectOption("agent");
      const inspector = chat.locator(".agents-inspector");
      await inspector.getByRole("tab", { name: "Home" }).click();
      await inspector.getByText("Daily catalogue report", { exact: true }).waitFor();
      await inspector.getByText(/Review 2 model charges/).waitFor();
      db.exec(`ALTER TABLE recurring_jobs RENAME COLUMN interval_ms TO broken_interval;
        ALTER TABLE provider_usage RENAME COLUMN status TO broken_status;`);
      await inspector.getByText("Schedule records unavailable. Showing last confirmed records.", { exact: true }).waitFor();
      await inspector.getByText("Model charge review records unavailable. Showing last confirmed records.", { exact: true }).waitFor();
      await inspector.getByText("Daily catalogue report", { exact: true }).waitFor();
      await inspector.getByText(/Review 2 model charges/).waitFor();
    } finally { db.close(); }
  } finally {
    await browser?.close();
    if (server) await new Promise<void>(resolve => { server!.close(() => resolve()); server!.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

it("batches only matching file-work Sources and preserves older transcript cursors at both page sizes", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "job-evidence-pages-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const readSources = vi.spyOn(researchStore, "researchAndSourceEvidence");
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const conversationId = randomUUID();
    updateAgentConversation("alpha", { id: conversationId });
    const messageIds = Array.from({ length: 52 }, () => randomUUID());
    const jobId = (id: string) => `worker-chat-${id}`;
    const fileMessageIds = messageIds.slice(-2);
    const db = new Database(stateFile(directory));
    try {
      const jobs = new JobStore(db);
      const insert = db.prepare("INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt) VALUES (?,?,?,?,?)");
      messageIds.forEach((id, index) => {
        const text = `Message ${index}`;
        insert.run(id, conversationId, text, text, Date.now());
        jobs.enqueueOnce(jobId(id), text, `Result ${index}`);
      });
      for (const id of fileMessageIds) registerFileWork(db, { agentId: "alpha", conversationId, jobId: jobId(id) });
      saveResearchAllowance(true, 5);
      for (const id of fileMessageIds) {
        const scope = { agentId: "alpha", conversationId, jobId: jobId(id) };
        const search = reserveResearch(scope, `Query ${id}`);
        finishResearch(search.id, { status: "succeeded", sources: [{ title: id, url: "https://example.com", snippet: "Fixture" }] });
      }
    } finally { db.close(); }
    readSources.mockClear();
    const page = agentConversation("alpha", conversationId);
    expect(page.messages.map(row => row.id)).toEqual(messageIds.slice(2));
    expect(page.next).toBe(messageIds[2]);
    expect(new Set(page.messages.map(row => row.checkedAt)).size).toBe(1);
    expect(readSources).toHaveBeenCalledTimes(1);
    expect(readSources).toHaveBeenCalledWith("alpha", [...fileMessageIds].reverse().map(jobId));
    for (const row of page.messages) {
      expect(row.sources.map(source => source.title)).toEqual(fileMessageIds.includes(row.id) ? [row.id] : []);
    }
    const earlier = agentConversation("alpha", conversationId, page.next!);
    expect(earlier.messages.map(row => row.id)).toEqual(messageIds.slice(0, 2));
    expect(earlier.next).toBeNull();
    expect(readSources).toHaveBeenCalledTimes(1);
    const chiefRead = agentConversation("alpha", conversationId, undefined, 3);
    expect(chiefRead.messages.map(row => row.id)).toEqual(messageIds.slice(-3));
    expect(chiefRead.next).toBe(messageIds.at(-3));
    expect(agentConversation("alpha", conversationId, chiefRead.next!, 3).messages.map(row => row.id)).toEqual(messageIds.slice(-6, -3));
  } finally {
    readSources.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
