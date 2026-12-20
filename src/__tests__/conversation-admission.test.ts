import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentDirectory, createConfiguredAgent, stateFile } from "../local-config.js";
import { enqueueDelegatedMessage, submitAgentMessage, submitAutomaticAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { countOutstandingTurns, countUndispatchedConversationMessages, messageForJob, ownerMessageReceipt, unlinkedConversationMessages, withConversationAgent } from "../conversations/conversation-records.js";
import { conversationTurnRelation, dispatchableTurn, projectTurn, type TurnRow } from "../conversations/conversation-turns.js";
import { agentConversation } from "../conversations/history.js";
import { sessionInactivityMs, workSessionEvidence } from "../conversations/work-sessions.js";
import { fileWorkScope } from "../state/conversation-files.js";
import { JobStore } from "../state/jobs.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";

const agentId = "alpha";
const start = Date.parse("2026-12-06T10:00:00Z");
let home: string;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "archipelago-admission-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  await createConfiguredAgent({ id: agentId, name: "Alpha", instructions: "Prepare local drafts.", openRouterKey: "fixture" });
  vi.spyOn(Date, "now").mockReturnValue(start);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("admits the exact request once and retains its original Work session on retry", () => {
  const request = { id: randomUUID(), text: "  Research Orchid invoices.  ", workMode: "files" };
  const accepted = submitAutomaticAgentMessage(agentId, request);
  expect(ownerMessageReceipt(agentId, randomUUID())).toEqual({ status: "absent" });
  expect(ownerMessageReceipt(agentId, accepted.id)).toEqual({
    status: "accepted", ...accepted, text: request.text, workMode: "files", modelSelection: null,
    route: { kind: "automatic", contextConversationId: null },
  });
  const jobId = `worker-chat-${request.id}`;
  expect(submitAutomaticAgentMessage(agentId, request)).toEqual(accepted);
  expect(() => submitAutomaticAgentMessage(agentId, { ...request, text: "Different invoices." })).toThrow("This message ID belongs to another request.");
  expect(() => submitAutomaticAgentMessage(agentId, { ...request, workMode: "text" })).toThrow("This message ID belongs to another request.");
  expect(() => submitAgentMessage(agentId, accepted.conversationId, request)).toThrow("This message ID belongs to another request.");
  expect(() => submitAutomaticAgentMessage(agentId, { id: randomUUID(), text: "Summarize Orchid invoices." }))
    .toThrow("Wait for the current response");

  withConversationAgent(agentId, db => {
    const jobs = new JobStore(db, false);
    expect(messageForJob(db, jobId)).toEqual({ conversationId: accepted.conversationId, text: request.text });
    expect(fileWorkScope(db, jobId)).toEqual({ agentId, conversationId: accepted.conversationId, jobId });
    expect(jobs.get(jobId)).toMatchObject({ id: jobId, state: "queued" });
    expect(jobs.get(jobId)?.prompt.endsWith(request.text)).toBe(true);
    const claimed = jobs.claim(start, start + 60_000, true, jobId);
    if (!claimed) throw new Error("Expected the admitted job to be claimable.");
    jobs.complete(claimed, "Confirmed invoice draft.");
  });

  vi.mocked(Date.now).mockReturnValue(start + sessionInactivityMs);
  const later = submitAutomaticAgentMessage(agentId, { id: randomUUID(), text: "Summarize Orchid invoices." });
  expect(later.conversationId).not.toBe(accepted.conversationId);
  expect(submitAutomaticAgentMessage(agentId, request)).toEqual(accepted);
  withConversationAgent(agentId, db => {
    expect(workSessionEvidence(db, "worker-chat-", later.conversationId).get(later.conversationId))
      .toMatchObject({ grouping: "inactivity", relatedConversationId: accepted.conversationId });
    expect(db.prepare("SELECT COUNT(*) FROM chief_messages").pluck().get()).toBe(2);
    expect(db.prepare("SELECT COUNT(*) FROM agent_jobs").pluck().get()).toBe(2);
  });
});

it("rolls back every admission record when the final file authority write fails", () => {
  const request = { id: randomUUID(), text: "Prepare the supplier list.", workMode: "files" };
  withConversationAgent(agentId, db => db.exec(`
    CREATE TRIGGER reject_file_scope BEFORE INSERT ON conversation_file_work
    BEGIN SELECT RAISE(ABORT, 'File scope unavailable'); END;
  `));
  expect(() => submitAutomaticAgentMessage(agentId, request)).toThrow("File scope unavailable");
  withConversationAgent(agentId, db => {
    for (const table of ["chief_conversations", "work_sessions", "chief_messages", "agent_jobs", "conversation_file_work"]) {
      expect(db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(0);
    }
    db.exec("DROP TRIGGER reject_file_scope");
  });
  const accepted = submitAutomaticAgentMessage(agentId, request);
  withConversationAgent(agentId, db => {
    expect(messageForJob(db, `worker-chat-${request.id}`)?.conversationId).toBe(accepted.conversationId);
    expect(fileWorkScope(db, `worker-chat-${request.id}`)?.conversationId).toBe(accepted.conversationId);
  });
});

it("retains the accepted Chief model selection even when that model becomes unavailable", async () => {
  const chief = "chief-of-staff";
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  await createConfiguredAgent({ id: chief, name: "Chief", instructions: "Coordinate local work.", openRouterKey: "fixture" });
  const request = {
    id: randomUUID(), text: "Review the office budget.",
    modelSelection: { provider: "openrouter", model: OPENROUTER_MODEL },
  };
  const accepted = submitAutomaticAgentMessage(chief, request);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  expect(ownerMessageReceipt(chief, request.id)).toEqual({
    status: "accepted", ...accepted, text: request.text, modelSelection: request.modelSelection, workMode: "text",
    route: { kind: "automatic", contextConversationId: null },
  });
  expect(submitAutomaticAgentMessage(chief, request)).toEqual(accepted);
  expect(() => submitAutomaticAgentMessage(chief, { ...request, modelSelection: undefined })).toThrow("This message ID belongs to another request.");
  expect(() => submitAutomaticAgentMessage(chief, { ...request, id: randomUUID() })).toThrow("Choose an available model.");
  withConversationAgent(chief, db => {
    expect(db.prepare("SELECT modelSelection FROM chief_messages WHERE id=?").pluck().get(request.id))
      .toBe(JSON.stringify(request.modelSelection));
    expect(new JobStore(db, false).get(`chief-chat-${request.id}`)?.state).toBe("queued");
    expect(db.prepare("SELECT COUNT(*) FROM chief_messages").pluck().get()).toBe(1);
  });
});

it("rejects new work at the queue limit without losing accepted requests or creating an empty session", () => {
  const accepted = Array.from({ length: 20 }, (_, index) => {
    const conversationId = randomUUID();
    const request = { id: randomUUID(), text: `Draft report ${index}.` };
    updateAgentConversation(agentId, { id: conversationId });
    return { request, result: submitAgentMessage(agentId, conversationId, request) };
  });
  const next = { id: randomUUID(), text: "Prepare an unrelated checklist." };
  expect(() => submitAutomaticAgentMessage(agentId, next)).toThrow("Your agent has too many queued messages.");
  const first = accepted[0]!;
  expect(submitAgentMessage(agentId, first.result.conversationId, first.request)).toEqual(first.result);
  withConversationAgent(agentId, db => {
    expect(db.prepare("SELECT COUNT(*) FROM chief_conversations").pluck().get()).toBe(20);
    expect(db.prepare("SELECT COUNT(*) FROM work_sessions").pluck().get()).toBe(20);
    expect(db.prepare("SELECT COUNT(*) FROM chief_messages").pluck().get()).toBe(20);
    new JobStore(db, false).failBeforeStart(`worker-chat-${first.request.id}`, "No longer needed.");
  });
  const result = submitAutomaticAgentMessage(agentId, next);
  expect(result.id).toBe(next.id);
  expect(result.conversationId).not.toBe(first.result.conversationId);
});

it("retains legacy pending messages and separately records blocked delegated instructions", () => {
  const legacy = { conversationId: randomUUID(), id: randomUUID(), text: "Historic bookkeeping instructions." };
  const db = new Database(stateFile(agentDirectory(agentId)));
  try {
    db.exec(`DELETE FROM schema_version WHERE version>=12;
    DROP TABLE chief_messages;
    DROP TABLE chief_conversations;
    CREATE TABLE chief_conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, updatedAt INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE chief_messages (
      id TEXT PRIMARY KEY, conversationId TEXT NOT NULL, text TEXT NOT NULL, prompt TEXT NOT NULL, createdAt INTEGER NOT NULL,
      dispatchError TEXT
    );`);
    db.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,?,?)").run(legacy.conversationId, "Old report", start);
    db.prepare("INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt) VALUES (?,?,?,?,?)")
      .run(legacy.id, legacy.conversationId, legacy.text, "Original saved prompt", start);
    const schema = db.prepare("SELECT sql FROM sqlite_master ORDER BY name").all();
    expect(ownerMessageReceipt(agentId, legacy.id)).toEqual({
      status: "accepted", ...legacy, modelSelection: null, workMode: "text",
      route: { kind: "selected", conversationId: legacy.conversationId },
    });
    expect(db.prepare("SELECT sql FROM sqlite_master ORDER BY name").all()).toEqual(schema);
  } finally {
    db.close();
  }
  expect(submitAgentMessage(agentId, legacy.conversationId, { id: legacy.id, text: legacy.text }))
    .toEqual({ id: legacy.id, conversationId: legacy.conversationId });
  const delegated = {
    id: randomUUID(), parentId: randomUUID(), originConversationId: randomUUID(), originJobId: `chief-chat-${randomUUID()}`,
    workerId: agentId, workerMessageId: randomUUID(), task: "Revise the supplier checklist.", workIdentity: randomUUID(),
  };
  const blocked = enqueueDelegatedMessage(delegated, () => "Revision blocked by owner review.");
  expect(ownerMessageReceipt(agentId, delegated.workerMessageId)).toEqual({ status: "absent" });
  expect(enqueueDelegatedMessage(delegated, () => undefined)).toEqual(blocked);
  expect(() => submitAgentMessage(agentId, blocked.conversationId, { id: delegated.workerMessageId, text: delegated.task, workMode: "files" }))
    .toThrow("This message ID belongs to another request.");
  withConversationAgent(agentId, records => {
    expect(workSessionEvidence(records, "worker-chat-", legacy.conversationId).get(legacy.conversationId))
      .toMatchObject({ grouping: "historical", active: true });
    expect(countUndispatchedConversationMessages(records, agentId)).toBe(1);
    expect(unlinkedConversationMessages(records, agentId).map(message => message.id)).toEqual([legacy.id]);
    expect(unlinkedConversationMessages(records, agentId, { conversationId: blocked.conversationId, includeBlocked: true }))
      .toEqual([expect.objectContaining({ id: delegated.workerMessageId, dispatchError: "Revision blocked by owner review." })]);
    expect(new JobStore(records, false).get(`worker-chat-${delegated.workerMessageId}`)).toBeUndefined();
    expect(fileWorkScope(records, `worker-chat-${delegated.workerMessageId}`)).toBeUndefined();
  });
});

it("distinguishes queue capacity, active Work sessions and due dispatch for every saved turn", () => {
  const cases = [
    { kind: "undispatched", state: null, view: "queued", outstanding: true, active: true, due: true },
    { kind: "blocked", state: null, view: "failed", outstanding: false, active: false, due: false },
    { kind: "linked", state: "queued", view: "queued", outstanding: true, active: true, due: true },
    { kind: "linked", state: "queued", view: "queued", outstanding: true, active: true, due: false },
    { kind: "linked", state: "running", view: "running", outstanding: true, active: true, due: true },
    { kind: "linked", state: "needs_review", view: "needs_review", outstanding: false, active: true, due: false },
    { kind: "linked", state: "succeeded", view: "succeeded", outstanding: false, active: false, due: false },
    { kind: "linked", state: "failed", view: "failed", outstanding: false, active: false, due: false },
  ].map(test => ({ ...test, id: randomUUID(), conversationId: randomUUID() }));
  for (const test of cases) updateAgentConversation(agentId, { id: test.conversationId });
  withConversationAgent(agentId, db => {
    const jobs = new JobStore(db, false);
    for (const test of cases) {
      db.prepare("INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,dispatchError) VALUES (?,?,?,?,?,?)")
        .run(test.id, test.conversationId, "Saved instruction.", "Saved prompt.", start, test.kind === "blocked" ? "Blocked" : null);
      if (test.state) {
        const jobId = `worker-chat-${test.id}`;
        jobs.enqueueOnce(jobId, "Saved prompt.");
        if (test.state === "running") {
          expect(jobs.claim(start, start + 60_000, true, jobId)).toBeDefined();
        } else {
          db.prepare("UPDATE agent_jobs SET state=?,due_at=? WHERE id=?")
            .run(test.state, test.state === "queued" && !test.due ? start + 60_000 : start, jobId);
        }
      }
    }
    const relation = conversationTurnRelation(db, "worker-chat-");
    const due = db.prepare<[number], { id: string }>(`SELECT id FROM ${relation} WHERE ${dispatchableTurn}`).all(start);
    expect(due.map(row => row.id).sort()).toEqual(cases.filter(test => test.due).map(test => test.id).sort());
    expect(countUndispatchedConversationMessages(db, agentId)).toBe(1);
    expect(countOutstandingTurns(db, agentId)).toBe(cases.filter(test => test.outstanding).length);
    const sessions = workSessionEvidence(db, "worker-chat-");
    for (const test of cases) {
      const row = db.prepare<[string], TurnRow>(`SELECT * FROM ${relation} WHERE id=?`).get(test.id)!;
      expect(projectTurn(row).kind).toBe(test.kind);
      expect(countOutstandingTurns(db, agentId, test.conversationId)).toBe(Number(test.outstanding));
      expect(sessions.get(test.conversationId)?.active).toBe(test.active);
    }
  });
  for (const test of cases) {
    expect(agentConversation(agentId, test.conversationId).messages).toMatchObject([
      { id: test.id, state: test.view, jobExists: test.kind === "linked" },
    ]);
  }
});
