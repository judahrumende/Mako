import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, renameSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { withFinance } from "../manual-finance.js";
import { fileWorkEvidence } from "../state/conversation-files.js";
import { mailEvidence } from "../state/conversation-mail.js";
import { researchEvidence } from "../state/conversation-research.js";
import { readUsage, spendingTotals } from "../state/provider-usage.js";
import { chiefCommandReceipt, submitChiefCommand } from "../conversations/command-records.js";
import { agentConversation } from "../conversations/history.js";
import { agentSchemaVersion, createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { readAgentSnapshot, upgradeExistingAgents } from "../state/agent-snapshot.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";

const chief = "chief-of-staff";
const question = "What are my operating funds?";
let home: string, file: string, origin: string;
let server: ReturnType<typeof createDashboardServer> | undefined;
const outgoing: string[] = [];

async function start() {
  const dashboard = server = createDashboardServer();
  await new Promise<void>(resolve => dashboard.listen(0, "127.0.0.1", resolve));
  const address = dashboard.address();
  if (!address || typeof address === "string") throw new Error("Missing dashboard address.");
  origin = `http://127.0.0.1:${address.port}`;
}

async function stop() {
  const running = server;
  if (running) await new Promise<void>(resolve => running.close(() => resolve()));
  server = undefined;
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mako-command-history-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
  outgoing.length = 0;
  const original = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1" || url.pathname.startsWith("/unexpected")) {
      outgoing.push(url.hostname);
      throw new Error("External request blocked.");
    }
    return original(input, { ...init, redirect: "error" });
  });
  file = stateFile(await createConfiguredAgent({ id: chief, name: "Coral", instructions: "Fixture", openRouterKey: "fixture" }));
});
afterEach(async () => {
  await stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
  expect(outgoing).toEqual([]);
});

function budget(seedCents: number) {
  withFinance(store => store.saveBudget({ seedCents, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
}
function command(conversationId: string | null = null) {
  return { requestId: randomUUID(), conversationId, text: question, scope: { kind: "portfolio" }, modelSelection: null };
}
async function api(path: string, body?: unknown, status = 200) {
  const response = await fetch(`${origin}/api/chief/${path}`, body === undefined ? {} : {
    method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(status);
  return result;
}

function expectNoDispatch() {
  expect(dispatchAgentMessage(chief)).toBeUndefined();
  const db = new Database(file, { readonly: true });
  try {
    // Neither a provider attempt nor a reservation is observable from an empty transcript.
    expect(readUsage(db).attempts).toBe(0);
    expect(spendingTotals(db, 1).lifetime).toBe(0);
    expect(fileWorkEvidence(db, chief)).toEqual([]);
    expect(mailEvidence(db, chief)).toEqual([]);
    expect(researchEvidence(chief)).toEqual([]);
  } finally { db.close(); }
}

function expectUpgradedOnReopen() {
  const observer = new Database(file, { readonly: true });
  try {
    const before = observer.pragma("data_version", { simple: true });
    expect(readAgentSnapshot(chief, agentSchemaVersion)).toBe(SCHEMA_VERSION);
    expect(observer.prepare("SELECT version FROM schema_version WHERE version >= 14 ORDER BY version").pluck().all())
      .toEqual(Array.from({ length: SCHEMA_VERSION - 13 }, (_, i) => i + 14));
    expect(observer.prepare("SELECT name FROM sqlite_master").pluck().all()).toEqual(expect.arrayContaining([
      "conversation_attachments", "conversation_attachment_position", "conversation_attachment_stage",
      "conversation_file_versions", "chief_stop_requests", "cc_turns", "cc_turn_history", "cc_operations", "cc_events",
    ]));
    expect(observer.pragma("foreign_key_check")).toEqual([]);
    createDatabase(file).close();
    expect(upgradeExistingAgents([chief])).toEqual([]);
    expect(observer.pragma("data_version", { simple: true })).toBe(before);
  } finally { observer.close(); }
}

it("recovers one dated answer by its original identity after restart and rollback without dispatch", async () => {
  expectUpgradedOnReopen();
  budget(20000);
  await start();
  const input = command();
  const wallet = () => fetch(origin + "/api/pay-wallet").then(response => response.json());
  const jobs = () => fetch(origin + "/api/jobs").then(response => response.json());
  const before = await wallet();
  expect(before).toMatchObject({ seedCents: 20000, entries: [] });
  expect(await jobs()).toMatchObject({ jobs: [], partial: [] });
  expect(await api("commands/" + input.requestId)).toEqual({ status: "absent" });
  const answer = await api("commands", input);
  expect(answer).toMatchObject({ status: "accepted", rows: [{ recorded: 20000 }], currency: "AUD", jobId: null, approvalId: null });
  expectNoDispatch();
  expect(await wallet()).toEqual(before);
  expect(await jobs()).toMatchObject({ jobs: [], partial: [] });
  budget(30000);
  expect(await api("commands", input)).toEqual(answer);
  await api("commands", { ...input, text: "Another question" }, 409);
  await api("commands", { ...input, scope: { kind: "business", businessId: "other" } }, 409);
  await api("commands", { ...input, conversationId: answer.conversationId }, 409);
  await api("commands", { ...input, modelSelection: { provider: "openai", model: "example" } }, 409);
  await api("commands", { ...input, attachments: ["changed"] }, 409);
  expectNoDispatch();
  await stop();
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "0");
  await start();
  expect(await api("commands/" + input.requestId)).toEqual(answer);
  expect(await api("commands", input)).toEqual(answer);
  await api("commands", command(), 403);
  const chat = await api("conversations/" + answer.conversationId);
  expect(chat.messages).toMatchObject([{ id: input.requestId, command: answer, jobId: null, output: answer.output }]);
  expect(chat.workSession.active).toBe(false);
  expect((await api("overview")).active).toEqual([]);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", origin + "/unexpected");
  await api("conversations/messages", { id: input.requestId, text: "Changed" }, 400);
  await api("conversations/messages", { id: randomUUID(), text: question }, 400);
  expect(await jobs()).toMatchObject({ jobs: [], partial: [] });
  expect(await wallet()).toMatchObject({ seedCents: 30000, entries: [] });
  expectNoDispatch();
});

async function raceUpgrades() {
  const clients = [1, 2].map(() => fork("src/__tests__/fixtures/command-upgrade.ts", [], {
    execArgv: ["--import", "tsx"], env: { ...process.env, ARCHIPELAGO_HOME: home, ARCHIPELAGO_ALLOW_PAID: "0" },
  }));
  try {
    // Neither process can begin upgrading until both have observed the colliding version.
    const ready = await Promise.all(clients.map(client => once(client, "message")));
    expect(ready.map(([version]) => version)).toEqual([14, 14]);
    const results = clients.map(client => once(client, "message"));
    const exits = clients.map(client => once(client, "exit"));
    clients.forEach(client => client.send("upgrade"));
    for (const [result] of await Promise.all(results)) expect(result).toEqual({ unavailable: [], version: SCHEMA_VERSION });
    expect(await Promise.all(exits)).toEqual([[0, null], [0, null]]);
  } finally {
    for (const client of clients) if (client.exitCode === null) client.kill();
  }
}

it.each([
  { version: 14, mode: "dashboard" },
  { version: 14, mode: "concurrent processes" },
  { version: 16, mode: "command replay" },
])("repairs the command-only v14 collision at v$version via $mode without dispatch", async ({ version, mode }) => {
  budget(20000);
  await start();
  const request = command();
  const answer = await api("commands", request);
  const chat = agentConversation(chief, answer.conversationId);
  await stop();

  const db = new Database(file);
  try {
    // A command-only v14 may have subsequently gained the independent v15 and v16 tables.
    db.exec("DROP TABLE conversation_attachments");
    if (version === 14) db.exec("DROP TABLE chief_stop_requests; DROP TABLE conversation_file_versions");
    db.prepare("DELETE FROM schema_version WHERE version > ?").run(version);
    const before = db.pragma("data_version", { simple: true });
    expect(chiefCommandReceipt(request.requestId)).toEqual(answer);
    expect(agentConversation(chief, answer.conversationId)).toEqual(chat);
    expect(db.pragma("data_version", { simple: true })).toBe(before);
    expect(agentSchemaVersion(db)).toBe(version);
    if (mode === "concurrent processes") await raceUpgrades();
    if (mode === "command replay") expect(submitChiefCommand(request)).toEqual(answer);
    if (mode === "dashboard") await start();
    expectUpgradedOnReopen();
    if (!server) await start();
    expect(db.prepare("SELECT * FROM conversation_attachments").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM conversation_file_versions").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM chief_stop_requests").all()).toEqual([]);
    expect(await api("commands", request)).toEqual(answer);
    expect(db.prepare("SELECT operationId,sequence FROM cc_events").all()).toEqual([{ operationId: answer.operationId, sequence: 1 }]);
    expectNoDispatch();
  } finally { db.close(); }
});

it.each([14, 15, 16])("preserves Mako v%i records through interrupted startup and retry", async version => {
  const chat = randomUUID(), message = randomUUID(), job = "chief-chat-" + message;
  const request = command(chat);
  const db = new Database(file);
  try {
    db.exec("DROP TABLE cc_events; DROP TABLE cc_operations; DROP TABLE cc_turns;");
    if (version < 16) db.exec("DROP TABLE chief_stop_requests");
    if (version < 15) db.exec("DROP TABLE conversation_file_versions");
    db.prepare("DELETE FROM schema_version WHERE version > ?").run(version);
    db.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,'Saved chat',42)").run(chat);
    db.prepare("INSERT INTO work_sessions(id,conversationId,grouping) VALUES (?,?,'historical')").run(randomUUID(), chat);
    db.prepare("INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt) VALUES (?,?,'Old question','Old prompt',42)")
      .run(message, chat);
    new JobStore(db, false).enqueueOnce(job, "Old prompt", "Saved result");
    db.prepare(`INSERT INTO conversation_attachments(id,name,mime,bytes,digest,content,stagedAt,messageId,position)
      VALUES ('attachment','old.txt','text/plain',4,'original','note',40,?,0)`).run(message);
    if (version >= 15) {
      db.prepare("INSERT INTO conversation_file_work(jobId,agentId,conversationId) VALUES (?,?,?)").run(job, chief, chat);
      db.prepare(`INSERT INTO conversation_file_operations(id,jobId,operation,path,at,status,detail)
        VALUES (1,?,'write_file','old.txt',43,'succeeded','Saved')`).run(job);
      db.exec("INSERT INTO conversation_file_versions(operationId,digest,bytes,content) VALUES (1,'revision',5,'draft')");
    }
    if (version >= 16) db.prepare("INSERT INTO chief_stop_requests(jobId,messageId,requestedAt) VALUES (?,?,44)").run(job, message);
    db.exec(`CREATE TRIGGER interrupt_upgrade BEFORE INSERT ON schema_version WHEN NEW.version=17
      BEGIN SELECT RAISE(ABORT,'Interrupted upgrade'); END`);
    const before = db.pragma("data_version", { simple: true });
    expect(upgradeExistingAgents([chief])).toEqual([chief]);
    expect(agentSchemaVersion(db)).toBe(version);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'cc_*'").all()).toEqual([]);
    expect(chiefCommandReceipt(request.requestId)).toEqual({ status: "absent" });
    expect(agentConversation(chief, chat).messages).toMatchObject([{ id: message, output: "Saved result" }]);
    expect(db.pragma("data_version", { simple: true })).toBe(before);

    db.exec("DROP TRIGGER interrupt_upgrade");
    await start();
    expectUpgradedOnReopen();
    const answer = await api("commands", request);
    expect((await api("conversations/" + chat)).messages).toMatchObject([
      { id: message, output: "Saved result" }, { command: answer, jobId: null },
    ]);
    expect(db.prepare("SELECT messageId,position,content FROM conversation_attachments").all())
      .toEqual([{ messageId: message, position: 0, content: "note" }]);
    expect(db.prepare("SELECT * FROM conversation_file_versions").all())
      .toEqual(version >= 15 ? [{ operationId: 1, digest: "revision", bytes: 5, content: "draft" }] : []);
    expect(db.prepare("SELECT * FROM chief_stop_requests").all())
      .toEqual(version >= 16 ? [{ jobId: job, messageId: message, requestedAt: 44 }] : []);
    expect(db.prepare("SELECT id FROM agent_jobs").pluck().all()).toEqual([job]);
  } finally { db.close(); }
});

it("keeps missing funds distinct from explicitly recorded zero, including after a read failure", async () => {
  await start();
  const unknown = await api("commands", command());
  expect(unknown.rows).toMatchObject([{ recorded: null, reason: "budget_not_configured" }]);
  expect(unknown.output).not.toContain("A$0");
  expect(unknown.coverage).toEqual({ assessed: 0, missing: 1, total: 1 });
  budget(0);
  const zero = await api("commands", command());
  expect(zero.output).toContain("A$0");
  expect(zero.rows).toMatchObject([{ recorded: 0 }]);
  expect(zero.conversationId).toEqual(unknown.conversationId);
  expect((await api("conversations/" + zero.conversationId)).messages.map((m: { output: string }) => m.output))
    .toEqual([unknown.output, zero.output]);
  const ledger = join(home, "manual-finance.db");
  renameSync(ledger, ledger + ".offline");
  mkdirSync(ledger);
  const failed = await api("commands", command());
  expect(failed.rows).toMatchObject([{ recorded: null, reason: "budget_unavailable" }]);
  expect(failed.output).not.toContain("A$0");
  expectNoDispatch();
});

it("upgrades v13 and pages mixed history once across ties, archive and late imports", async () => {
  const id = randomUUID();
  const legacy = Array.from({ length: 53 }, () => randomUUID());
  function importMessages(ids: string[]) {
    const db = new Database(file);
    try {
      const insert = db.prepare(`INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,dispatchError)
        VALUES (?,?,?,'Private prompt',42,'Recorded block')`);
      db.transaction(() => ids.forEach((message, i) => insert.run(message, id, "Earlier question " + i)))();
    } finally { db.close(); }
  }
  const db = new Database(file);
  try {
    db.exec(`DROP TABLE cc_events; DROP TABLE cc_operations; DROP TABLE cc_turns;
      DROP TABLE chief_stop_requests; DROP TABLE conversation_file_versions; DROP TABLE conversation_attachments;
      DELETE FROM schema_version WHERE version > 13;`);
    db.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,'Earlier chat',42)").run(id);
    db.prepare("INSERT INTO work_sessions(id,conversationId,grouping) VALUES (?,?,'historical')").run(randomUUID(), id);
  } finally { db.close(); }
  importMessages(legacy);
  expect(chiefCommandReceipt(legacy[0]!)).toEqual({ status: "absent" });
  expect(agentConversation(chief, id).messages).toHaveLength(50);
  expect(readAgentSnapshot(chief, agentSchemaVersion)).toBe(13);
  budget(20000);
  await start();
  expectUpgradedOnReopen();
  await api("commands", { ...command(id), requestId: legacy[0] }, 409);
  const first = await api("commands", command(id));
  const second = await api("commands", command(id));
  const path = "conversations/" + id;
  const latest = await api(path);
  expect(latest.messages).toHaveLength(50);
  importMessages([randomUUID()]);
  const older = await api(path + "?before=" + encodeURIComponent(latest.next));
  expect(older.next).toBeNull();
  expect([...older.messages, ...latest.messages].map(message => message.id)).toEqual([...legacy, first.id, second.id]);
  const legacyPage = await api(path + "?before=" + legacy[2]);
  expect(legacyPage.messages.map((m: { id: string }) => m.id)).toEqual(legacy.slice(0, 2));
  await api("conversations", { id, archive: true });
  expect((await api("conversations")).archivedConversations).toMatchObject([{ id, workSession: { active: false } }]);
  expect((await api(path)).messages.at(-1).command).toEqual(second);
  for (const query of ["Earlier question", "operating FUNDS", "A$200"]) {
    expect(await api("conversations/search", { query, archived: true })).toMatchObject({ rows: [{ id }], next: null });
  }
  expect((await api("conversations/search", { query: "Private prompt", archived: true })).rows).toEqual([]);
  expect((await api("conversations/search", { query: "A$200", archived: false })).rows).toEqual([]);
  await api("commands", command(id), 400);
  expectNoDispatch();
});

it("rechecks selected evidence without widening a stale request or changing the original answer", async () => {
  budget(20000);
  await start();
  const query = "context?kind=budget&id=operating";
  const { scope, contextRevision } = await api(query);
  expect(scope).toEqual({ kind: "record", businessId: "workspace", recordType: "budget", recordId: "operating" });
  await api("context?kind=job&id=missing&agentId=another", undefined, 404);
  await api("context?kind=business&id=workspace&id=other", undefined, 404);
  await api("context?kind=business&id=business-" + "0".repeat(24), undefined, 404);
  await api("context", { kind: "business", id: "workspace" }, 405);
  const input = { ...command(), scope, contextRevision };
  await api("commands", { ...input, scope: { ...scope, businessId: "other" } }, 404);
  await api("commands", { ...input, contextRevision: undefined }, 404);
  await api("commands", { ...input, text: "Send a message to the buyer." }, 422);
  expect(await api("commands/" + input.requestId)).toEqual({ status: "absent" });

  const original = await api("commands", input);
  expect(original).toMatchObject({ status: "accepted", scope, contextRevision, jobId: null, approvalId: null });
  expect(original.output).toContain("200.00");
  budget(30000);
  await api(query + "&revision=" + contextRevision, undefined, 409);
  await api("commands", { ...input, requestId: randomUUID() }, 409);
  const current = await api(query);
  await api("commands", { ...input, contextRevision: current.contextRevision }, 409);
  expect(await api("commands", input)).toEqual(original);
  const next = await api("commands", command(original.conversationId));
  expect(next.rows).toMatchObject([{ recorded: 30000 }]);
  await stop();
  await start();
  const chat = await api("conversations/" + original.conversationId);
  expect(chat.messages.map((m: { command: unknown }) => m.command)).toEqual([original, next]);
  expectNoDispatch();
});

it("keeps a changed subject in the current automatic chat while it is still active", async () => {
  budget(20000);
  await start();
  const { scope, contextRevision } = await api("context?kind=business&id=workspace");
  const first = await api("commands", { ...command(), scope, contextRevision, text: "What is the status?" });
  const followup = await api("commands", { ...command(), contextConversationId: first.conversationId });
  expect(followup.conversationId).toBe(first.conversationId);
  expect((await api("conversations/" + first.conversationId)).messages).toHaveLength(2);
  expectNoDispatch();
});

it("keeps deterministic and incomplete local requests out of both legacy message routes, even after rollback", async () => {
  budget(20000);
  await start();
  const chat = (await api("commands", command())).conversationId;
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", origin + "/unexpected");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "0");
  for (const text of [
    "What would happen if I gave you A$500 more?", "What would happen if I gave you A$500.001 more?",
    "What would happen if I gave you USD 500 more?", "What would happen if I gave you more?",
    "What if the budget went up to A$500?", "What are my operating funds?",
    "What are my operating funds and send the report?", "Yes, do it", "Compare A$200 and A$500",
    "Which Businesses qualify?", "Which Businesses are operating, declining or eligible for growth?",
    "What have I earned, what can I spend and what have I actually received?", "What have I earned this month?",
    "Show earnings and allocate A$500", "Show earnings and sources", "Allocate it", "Please allocate 500",
  ]) {
    for (const path of ["conversations/messages", "conversations/" + chat + "/messages"]) {
      const result = await api(path, { id: randomUUID(), text }, 400);
      expect(result.rejection, text).toBe(true);
    }
  }
  expect((await api("conversations/" + chat)).messages).toHaveLength(1);
  expectNoDispatch();
});

it("rejects an absent or archived automatic context before opening a new local conversation", async () => {
  await start();
  const existing = await api("commands", command());
  await api("conversations", { id: existing.conversationId, archive: true });
  for (const contextConversationId of [existing.conversationId, randomUUID()]) {
    const request = { ...command(), contextConversationId };
    await api("commands", request, 400);
    expect(await api("commands/" + request.requestId)).toEqual({ status: "absent" });
  }
  expect((await api("conversations")).conversations).toEqual([]);
  expect(await api("commands/" + existing.id)).toEqual(existing);
  expectNoDispatch();
});
