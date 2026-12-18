import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { chromium } from "playwright";
import Database from "better-sqlite3";
import { agentDirectory, createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";

async function listen(server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local address.");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
}

it("revises a recorded result, routes owner intervention once after restart, and records a blocked revision in both chats", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "delegation-follow-ups-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const task = "Outline our stocktake checklist.";
  const revision = "Add the missing count verification step.";
  const initialResult = "Completed: count stock. Remaining: verify counts.";
  const revisionResult = "Revised checklist now includes verifying counts.";
  const intervention = "Owner correction: use weekly counts, not daily counts.";
  const ownerResult = "Used weekly counts. Blocker: no confirmed schedule.";
  const blockedTask = "Add a provisional weekly schedule.";
  const requests: string[] = [];
  let origin: string;
  let assignmentId: string;
  let revisionId: string;
  let ownerDelegation: string;
  let ownerReviews = 0;
  let releaseInitial!: () => void;
  const heldInitial = new Promise<void>(resolve => { releaseInitial = resolve; });
  let releaseRevision!: () => void;
  const heldRevision = new Promise<void>(resolve => { releaseRevision = resolve; });
  const ownerId = randomUUID();
  const fixture = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    requests.push(raw);
    const payload = JSON.parse(raw);
    const chief = payload.messages[0].content.includes("You are Chief of Staff.");
    const afterTools = payload.messages.some((message: { role: string }) => message.role === "tool");
    const current = payload.messages[1].content;
    const call = (name: string, args: object) => ({
      id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
    });
    let calls: object[] = [];
    let content = "Assignment queued.";
    if (chief) {
      if (afterTools) {
        const replies = payload.messages.filter((message: { role: string }) => message.role === "tool");
        const first = replies[0].content.startsWith("{") ? JSON.parse(replies[0].content) : {};
        if (!assignmentId) assignmentId = first.id;
        else if (!revisionId && current.includes(initialResult)) revisionId = first.id;
        content = current.includes(ownerResult) ? "The requested improvement is blocked; owner attention is needed." : "Reviewed work.";
      } else if (current.includes(ownerResult)) {
        ownerDelegation = /Delegation ID: ([a-f0-9-]+)/.exec(current)?.[1] ?? "";
        if (++ownerReviews === 1) await fetch(`${origin}/api/agents/alpha/pause`, {
          method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
        });
        calls = [call("revise_delegated_work", { delegationId: ownerDelegation, task: blockedTask })];
      } else if (current.includes(revisionResult)) {
        content = "Reviewed the revised checklist.";
      } else if (current.includes(initialResult)) {
        calls = [
          call("revise_delegated_work", { delegationId: assignmentId, task: revision }),
          call("revise_delegated_work", { delegationId: assignmentId, task: revision }),
          call("revise_delegated_work", { delegationId: assignmentId, task: "Unrelated work should not be accepted." }),
          call("delegate_work", { workerId: "beta", task: "Attempt unrelated assignment." }),
        ];
      } else calls = [call("delegate_work", { workerId: "alpha", task })];
    } else {
      content = current.endsWith(intervention) ? ownerResult : current.endsWith(revision) ? revisionResult : initialResult;
      if (content === revisionResult) await heldRevision;
      if (content === initialResult) await heldInitial;
    }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      id: `follow-up-fixture-${requests.length}`, model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop", message: calls.length ? { tool_calls: calls } : { content } }],
    }));
  });
  let server = createDashboardServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    for (const id of ["chief-of-staff", "alpha", "beta"]) {
      await createConfiguredAgent({ id, name: id === "chief-of-staff" ? "Chief of Staff" : id === "alpha" ? "Alpha" : "Beta",
        instructions: `Private ${id} role.`, openRouterKey: "fixture" });
      setUnattended(agentDirectory(id), { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    }
    origin = await listen(server);
    const post = (route: string, body: object) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const read = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    const chat = randomUUID();
    const chiefPath = `/api/chief/conversations/${chat}`;
    expect((await post("/api/chief/conversations", { id: chat })).status).toBe(200);
    expect((await post(`${chiefPath}/messages`, { id: randomUUID(), text: "Ask Alpha to prepare a stocktake checklist.", workMode: "files" })).status).toBe(202);
    await vi.waitFor(async () => {
      expect((await read(chiefPath)).messages[0]).toMatchObject({ state: "succeeded", delegations: [
        expect.objectContaining({ id: assignmentId, state: "running" }),
      ] });
    }, { timeout: 12000 });
    await close(server);
    // Reopen a fleet containing the original ticket 08 delegation schema and its recorded assignment.
    const legacy = new Database(stateFile(agentDirectory("chief-of-staff")));
    legacy.exec(`CREATE TABLE legacy_delegations (
      id TEXT PRIMARY KEY,
      originConversationId TEXT NOT NULL REFERENCES chief_conversations(id),
      originJobId TEXT NOT NULL REFERENCES agent_jobs(id),
      originSessionId TEXT NOT NULL REFERENCES work_sessions(id),
      workerId TEXT NOT NULL, workerName TEXT NOT NULL, task TEXT NOT NULL, workIdentity TEXT NOT NULL,
      workerMessageId TEXT NOT NULL UNIQUE, workerJobId TEXT NOT NULL UNIQUE,
      workerConversationId TEXT, workerSessionId TEXT,
      resultMessageId TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('pending','queued','running','waiting','succeeded','failed','blocked')),
      error TEXT, output TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
      UNIQUE(originJobId,workerId,task)
    );
    INSERT INTO legacy_delegations SELECT id,originConversationId,originJobId,originSessionId,workerId,workerName,task,workIdentity,
      workerMessageId,workerJobId,workerConversationId,workerSessionId,resultMessageId,state,error,output,createdAt,updatedAt FROM chief_delegations;
    DROP TABLE chief_delegations;
     ALTER TABLE legacy_delegations RENAME TO chief_delegations;
     DELETE FROM schema_version WHERE version>=12;`);
    legacy.close();
    releaseInitial();
    server = createDashboardServer();
    origin = await listen(server);
    await vi.waitFor(async () => {
      expect((await read(chiefPath)).messages[1]?.delegations[0]).toMatchObject({ id: revisionId, state: "running" });
    }, { timeout: 15000 });
    await close(server);
    const interrupted = new Database(stateFile(agentDirectory("chief-of-staff")));
    interrupted.prepare("UPDATE chief_delegations SET state='pending',workerConversationId=NULL,workerSessionId=NULL WHERE id=?").run(revisionId);
    interrupted.close();
    releaseRevision();
    server = createDashboardServer();
    origin = await listen(server);
    await vi.waitFor(async () => {
      const snapshot = await read(chiefPath);
      expect(snapshot.messages).toMatchObject([
        expect.objectContaining({ delegations: [expect.objectContaining({ id: assignmentId, state: "succeeded", output: initialResult })] }),
        expect.objectContaining({ delegations: [expect.objectContaining({ id: revisionId, parentId: assignmentId, requestedBy: "chief", task: revision, state: "succeeded", output: revisionResult })] }),
        expect.objectContaining({ state: "succeeded", output: "Reviewed the revised checklist." }),
      ]);
    }, { timeout: 18000 });
    const snapshot = await read(chiefPath);
    const first = snapshot.messages[0].delegations[0];
    const second = snapshot.messages[1].delegations[0];
    expect(second.workerConversationId).toBe(first.workerConversationId);
    expect(second.workIdentity).toBe(first.workIdentity);
    expect(second.workerSessionId).toBe(first.workerSessionId);
    const workerPath = `/api/agents/alpha/conversations/${first.workerConversationId}`;
    expect((await read(workerPath)).messages).toMatchObject([
      { sender: "Chief of Staff", text: task, output: initialResult },
      { sender: "Chief of Staff", text: revision, output: revisionResult, delegation: { id: revisionId, parentId: assignmentId } },
    ]);
    expect(requests.filter(raw => raw.includes("You are Alpha.")).length).toBe(2);
    expect(requests.some(raw => raw.includes("You are Beta."))).toBe(false);
    expect(requests.filter(raw => raw.includes("You are Alpha.")).every(raw => !raw.includes("Private beta role."))).toBe(true);
    const reviewRequest = requests.map(raw => JSON.parse(raw)).find(payload =>
      payload.messages[0].content.includes("You are Chief of Staff.") && payload.messages[1].content.includes(initialResult) &&
      payload.messages.some((message: { role: string }) => message.role === "tool"));
    const reviewReplies = reviewRequest.messages.filter((message: { role: string }) => message.role === "tool");
    expect(JSON.parse(reviewReplies[0].content).id).toBe(revisionId);
    expect(JSON.parse(reviewReplies[1].content).id).toBe(revisionId);
    expect(JSON.parse(reviewReplies[2].content).error).toContain("already has a revision");
    expect(reviewReplies[3].content).toContain("not authorized");

    const request = { id: ownerId, text: intervention, workMode: "files" };
    expect((await post(`${workerPath}/messages`, request)).status).toBe(202);
    await close(server);
    server = createDashboardServer();
    origin = await listen(server);
    expect((await post(`${workerPath}/messages`, request)).status).toBe(202);
    await vi.waitFor(async () => {
      const messages = (await read(chiefPath)).messages;
      expect(messages).toHaveLength(4);
      expect(messages[1].delegations).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: ownerDelegation, parentId: revisionId, requestedBy: "owner", task: intervention, state: "succeeded", output: ownerResult }),
      ]));
      expect(messages[3]).toMatchObject({ state: "succeeded", delegations: [
        expect.objectContaining({ task: blockedTask, parentId: ownerDelegation, requestedBy: "chief", state: "blocked", error: expect.stringContaining("paused") }),
      ] });
      expect(messages[3].text).toContain(intervention);
      expect(messages[3].text).toContain(ownerResult);
      expect((await read(workerPath)).messages).toMatchObject([
        { text: task },
        { text: revision },
        { sender: "You", text: intervention, output: ownerResult, delegation: { id: ownerDelegation, parentId: revisionId } },
        { sender: "Chief of Staff", text: blockedTask, state: "failed", error: expect.stringContaining("paused") },
      ]);
    }, { timeout: 15000 });
    expect(requests.filter(raw => raw.includes("You are Alpha.")).length).toBe(3);
    expect(requests.filter(raw => raw.includes("You are Chief of Staff.") && raw.includes(ownerResult) && !raw.includes('"role":"tool"'))).toHaveLength(1);
    expect(await read(`/api/jobs/alpha/worker-chat-${ownerId}`)).toMatchObject({ attempts: [expect.objectContaining({ status: "actual" })] });
    const db = new Database(stateFile(agentDirectory("chief-of-staff")));
    expect(db.prepare("SELECT COUNT(*) FROM chief_delegations WHERE parentId=?").pluck().get(assignmentId)).toBe(1);
    db.close();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 720 }, reducedMotion: "reduce" });
    await page.goto(`${origin}/chief?chat=${chat}`);
    await page.getByText("Alpha · Revision blocked", { exact: true }).waitFor();
    await page.getByText("Alpha · Owner instruction completed", { exact: true }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("link", { name: "View Alpha conversation" }).last().click();
    await page.locator(".worker-chat-turn").getByText(intervention, { exact: true }).waitFor();
    await page.locator(".worker-chat-turn").getByText(blockedTask, { exact: true }).waitFor();
    await page.getByRole("link", { name: "View originating Chief conversation" }).last().click();
    await page.getByText("Alpha · Revision blocked", { exact: true }).waitFor();
    expect((await post("/api/agents/alpha/resume", {})).status).toBe(200);
    const repeated = { ...request, id: randomUUID() };
    expect((await post(`${workerPath}/messages`, repeated)).status).toBe(202);
    await vi.waitFor(async () => {
      const messages = (await read(chiefPath)).messages;
      expect(messages).toHaveLength(5);
      expect(messages[4]).toMatchObject({ state: "succeeded", delegations: [
        expect.objectContaining({ state: "blocked", error: expect.stringContaining("Automatic revision limit reached") }),
      ] });
      const turns = (await read(workerPath)).messages;
      expect(turns.filter((turn: { text: string }) => turn.text === intervention)).toHaveLength(2);
      expect(turns.at(-1)).toMatchObject({ text: blockedTask, state: "failed", error: expect.stringContaining("Automatic revision limit reached"), jobExists: false });
    }, { timeout: 11000 });
    expect(requests.filter(raw => raw.includes("You are Alpha."))).toHaveLength(4);
  } finally {
    releaseInitial();
    releaseRevision();
    await browser?.close();
    await close(server);
    await close(fixture);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 60000);
