import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { upgradeExistingAgents } from "../state/agent-snapshot.js";
import { initializeConversations, initializeWorkSessions } from "../state/conversation-schema.js";
import { ensureAgentSchema } from "../state/database.js";
import { CREATE_TABLES } from "../state/schema.js";

const activeId = "00000000-0000-0000-0000-000000000001";
const archivedId = "00000000-0000-0000-0000-000000000002";
const originalId = "00000000-0000-0000-0001-000000000001";
const archivedMessageId = "00000000-0000-0000-0001-000000000002";
const chiefId = "chief-of-staff";

it.each([
  { agentId: chiefId, savedSessions: false, incompleteActivity: false },
  { agentId: chiefId, savedSessions: true, incompleteActivity: false },
  { agentId: chiefId, savedSessions: true, incompleteActivity: true },
  { agentId: "alpha", savedSessions: true, incompleteActivity: false },
])("reads legacy history for $agentId (sessions: $savedSessions, incomplete activity: $incompleteActivity)", async ({ agentId, savedSessions, incompleteActivity }) => {
  const home = mkdtempSync(join(tmpdir(), "legacy-conversations-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  let server: ReturnType<typeof createDashboardServer> | undefined;
  try {
    const directory = await createConfiguredAgent({ id: agentId, name: agentId, instructions: "Fixture", openRouterKey: "fixture" });
    const chief = agentId === chiefId;
    const jobPrefix = chief ? "chief-chat-" : "worker-chat-";
    const file = stateFile(directory);
    rmSync(file);
    const db = new Database(file);
    try {
      db.transaction(() => {
        db.exec(CREATE_TABLES);
        db.exec(readFileSync(new URL("./fixtures/legacy-conversations.sql", import.meta.url), "utf8"));
        if (incompleteActivity) db.exec("CREATE TABLE chief_activity (sequence INTEGER PRIMARY KEY, job_id TEXT NOT NULL, kind TEXT NOT NULL)");
        if (!chief) {
          initializeConversations(db);
          db.prepare("UPDATE agent_jobs SET id=?||substr(id,?)").run(jobPrefix, "chief-chat-".length + 1);
          db.prepare("UPDATE chief_messages SET sender='Chief of Staff' WHERE id=?").run(originalId);
        }
        db.exec(`CREATE TRIGGER reject_schema_publish BEFORE INSERT ON schema_version WHEN NEW.version > 11
          BEGIN SELECT RAISE(ABORT,'Fixture blocks schema publication'); END`);
        const append = db.prepare(`INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,dispatchError) VALUES (?,?,?,?,?,?)`);
        for (let i = 3; i <= 53; i++) {
          append.run(`00000000-0000-0000-0001-${String(i).padStart(12, "0")}`, activeId, `Message ${i}`, "Prompt", 10 + i, "Recorded dispatch block");
        }
        const conversation = db.prepare(`INSERT INTO chief_conversations(id,title,updatedAt,archived) VALUES (?,?,?,?)`);
        for (let i = 3; i <= 103; i++) {
          const suffix = String(i).padStart(12, "0");
          conversation.run(`00000000-0000-0000-0002-${suffix}`, `Active ${i}`, i + 1000, 0);
          conversation.run(`00000000-0000-0000-0003-${suffix}`, `Archived ${i}`, i, 1);
        }
        if (savedSessions) {
          initializeWorkSessions(db);
          db.prepare(`UPDATE work_sessions SET relatedSessionId=(SELECT id FROM work_sessions WHERE conversationId=?) WHERE conversationId=?`)
            .run(archivedId, activeId);
        }
      })();
      const schema = db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master ORDER BY name");
      const before = schema.all();
      expect(() => ensureAgentSchema(db)).toThrow("Fixture blocks schema publication");
      expect(upgradeExistingAgents()).toEqual([agentId]);
      server = createDashboardServer();
      const dashboard = server;
      await new Promise<void>(resolve => dashboard.listen(0, "127.0.0.1", resolve));
      const address = dashboard.address();
      if (!address || typeof address === "string") throw new Error("Missing test dashboard port.");
      const origin = `http://127.0.0.1:${address.port}`;
      const root = `${origin}/api/${chief ? "chief" : `agents/${agentId}`}`;
      async function get(url: string) {
        const response = await fetch(url);
        const body = await response.json();
        expect(response.status, JSON.stringify(body)).toBe(200);
        return body;
      }

      const list = await get(`${root}/conversations`);
      const sessions = savedSessions ? "available" : "unavailable";
      const provenance = { origin: chief ? null : "delegation", evidenceAvailability: { origin: chief ? "unavailable" : "available", workSession: sessions } };
      expect(list.conversations).toHaveLength(100);
      expect(list.archivedConversations).toHaveLength(100);
      const listed = list.conversations[0];
      expect(listed).toMatchObject({ ...provenance, id: activeId, title: "Saved active chat", updatedAt: 5000, archived: 0 });
      expect(listed.evidenceAvailability.workSessionActivity).toBe("unavailable");
      if (savedSessions) expect(listed.workSession).toMatchObject({ relatedConversationId: archivedId, active: chief ? null : false });
      const remainder = await get(`${root}/conversations?before=${encodeURIComponent(list.conversationsNext)}&archivedBefore=${encodeURIComponent(list.archivedConversationsNext)}`);
      expect(remainder.conversations).toHaveLength(2);
      expect(remainder.archivedConversations.map((row: { title: string }) => row.title)).toEqual(["Archived 4", "Archived 3"]);
      expect(remainder).toMatchObject({ conversationsNext: null, archivedConversationsNext: null });
      if (chief) expect((await get(`${root}/overview`)).conversationsUnavailable).toBe(false);

      const detail = await get(`${root}/conversations/${activeId}`);
      expect(detail).toMatchObject({ ...provenance, archived: false, olderConversationId: list.conversations[1].id, newerConversationId: null });
      expect(detail.workSession).toEqual(listed.workSession);
      expect(detail.messages).toHaveLength(50);
      expect(detail.messages[0]).toMatchObject({
        text: "Message 4", state: "failed", error: "Recorded dispatch block", jobExists: false, sender: chief ? null : "You",
      });
      const older = await get(`${root}/conversations/${activeId}?before=${encodeURIComponent(detail.next)}`);
      expect(older.next).toBeNull();
      expect(older.messages).toHaveLength(2);
      expect(older.messages[0]).toMatchObject({
        id: originalId, text: "Original question", sender: chief ? null : "Chief of Staff", jobId: `${jobPrefix}${originalId}`, jobExists: true,
        state: "succeeded", output: "Exact saved answer", hasCommittedOutput: true, workMode: "unavailable",
        evidenceAvailability: {
          activity: "unavailable", transitions: "unavailable", attempts: "unavailable", files: "unavailable",
          sources: "unavailable", executionTiming: "unavailable", ...(chief && { delegations: "unavailable" }),
        },
      });
      const archived = await get(`${root}/conversations/${archivedId}`);
      expect(archived).toMatchObject({ archived: true, messages: [{
        id: archivedMessageId, text: "Archived question", state: "failed", jobExists: true, error: "Exact saved failure",
      }] });
      expect(await get(`${origin}/api/jobs/${agentId}/${older.messages[0].jobId}`)).toMatchObject({
        conversationId: activeId, state: "succeeded", output: "Exact saved answer",
      });
      expect((await fetch(`${root}/conversations/${activeId}?before=${archivedMessageId}`)).status).toBe(400);

      const write = await fetch(root + "/conversations", {
        method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ id: activeId, title: "Not saved" }),
      });
      expect(write.status).toBe(400);
      expect((await get(`${root}/conversations/${activeId}`)).title).toBe("Saved active chat");
      expect(schema.all()).toEqual(before);
      expect(db.prepare("SELECT MAX(version) AS version FROM schema_version").get()).toEqual({ version: 11 });

      db.exec("ALTER TABLE chief_messages RENAME COLUMN text TO broken_text");
      expect((await fetch(root + "/conversations")).status).toBe(400);
      expect((await fetch(root + `/conversations/${activeId}`)).status).toBe(400);
    } finally { db.close(); }
  } finally {
    if (server) await new Promise<void>(resolve => { server!.close(() => resolve()); server!.closeAllConnections(); });
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 20_000);
