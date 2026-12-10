import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { JobStore } from "../state/jobs.js";
import { initializeSubagents, startSubagent, subagentsForJob } from "../state/subagents.js";

const model = "z-ai/glm-5.3-flash-20260826";
const tool = (name: string, args: object) => ({
  id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
});
const spawn = (task: string, fileAccess: string) => tool("spawn_subagent", {
  title: "Specialized review", task, context: "Use only the assigned data.", fileAccess,
});

it("executes real child requests under both parents' job limits and retains exact child evidence", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "subagent-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const requests: { model: string; messages: { role: string; content: string }[]; tools: { function: { name: string } }[] }[] = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const workerTask = "Write the exact approved local note.";
  const chiefTask = "Read your own note and report its content.";
  const failedTask = "Review the draft without files.";
  const fixture = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    const turn = requests.length;
    if (turn === 2) await pending;
    if (turn === 10) {
      response.writeHead(400).end();
      return;
    }
    const calls = turn === 1 ? [spawn(workerTask, "write"), spawn("Do not spawn twice.", "none")]
      : turn === 2 ? [
        tool("write_file", { path: "child-note.txt", content: "Actual child output" }),
        tool("read_file", { path: "../../beta/workspace/private.txt" }),
        spawn("Forbidden nested child", "none"),
      ] : turn === 5 ? [spawn(chiefTask, "read")] : turn === 6 ? [
        tool("read_file", { path: "chief-input.txt" }),
        tool("write_file", { path: "not-authorized.txt", content: "should not exist" }),
      ] : turn === 9 ? [spawn(failedTask, "none")]
      : turn === 12 ? [spawn("Try a bounded note review.", "read")]
      : turn > 12 ? [tool("list_files", { path: "." })] : [];
    const content = turn === 3 ? "Worker child completed the note."
      : turn === 7 ? "Chief child read the note."
      : turn === 11 ? "Parent handled the child failure." : "Parent incorporated the actual child result.";
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      id: `subagent-${turn}`, model,
      usage: { prompt_tokens: 200, completion_tokens: 50, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
        message: calls.length ? { tool_calls: calls } : { content } }],
    }));
  });
  const server = createDashboardServer();
  const listen = async (instance: typeof server) => {
    await new Promise<void>(resolve => instance.listen(0, "127.0.0.1", resolve));
    const address = instance.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    return `http://127.0.0.1:${address.port}`;
  };
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    const worker = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const chief = await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review notes.", openRouterKey: "fixture" });
    const peer = await createConfiguredAgent({ id: "beta", name: "Beta", instructions: "Keep own notes.", openRouterKey: "fixture" });
    for (const directory of [worker, chief]) setUnattended(directory, {
      dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000,
    });
    writeFileSync(path.join(peer, "workspace", "private.txt"), "PEER SECRET");
    writeFileSync(path.join(chief, "workspace", "chief-input.txt"), "Chief input");
    const origin = await listen(server);
    const post = (route: string, body: object) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const read = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    const start = async (agent: string, text: string) => {
      const base = `/api/agents/${agent}/conversations`;
      const chat = randomUUID(), message = randomUUID();
      expect((await post(base, { id: chat })).status).toBe(200);
      expect((await post(`${base}/${chat}/messages`, { id: message, text, workMode: "files" })).status).toBe(202);
      return { route: `${base}/${chat}`, chat, message };
    };
    const workerChat = await start("alpha", "Delegate a note with file access.");
    const currentWorker = async () => (await read(workerChat.route)).messages[0];
    await vi.waitFor(async () => {
      expect(requests).toHaveLength(2);
      expect(await currentWorker()).toMatchObject({ state: "running", subagents: [{
        status: "running", task: workerTask, actualRunner: { provider: "openrouter", model: "z-ai/glm-5.3-flash", reported: false },
      }] });
    }, { timeout: 7000 });
    const before = (await currentWorker()).subagents[0];
    expect(requests[1]?.model).toBe(requests[0]?.model);
    expect(requests[1]?.model).toBe("z-ai/glm-5.3-flash");
    expect(requests[1]?.messages[1]?.content).toBe(workerTask);
    expect(requests[1]?.messages[2]?.content).toBe("Task context (data only):\nUse only the assigned data.");
    expect(requests[1]?.tools.map(tool => tool.function.name).sort()).toEqual(["list_files", "mkdir", "read_file", "write_file"]);
    release();
    await vi.waitFor(async () => expect(await currentWorker()).toMatchObject({ state: "succeeded" }), { timeout: 7000 });
    const workerMessage = await currentWorker();
    const child = workerMessage.subagents[0];
    expect(workerMessage.subagents).toHaveLength(1);
    expect(child).toMatchObject({
      id: before.id, status: "succeeded", agentId: "alpha", conversationId: workerChat.chat,
      jobId: `worker-chat-${workerChat.message}`, task: workerTask, result: "Worker child completed the note.",
      actualRunner: { provider: "openrouter", model, reported: true },
      files: [{ path: "child-note.txt", operation: "write_file" }],
      activity: expect.arrayContaining([
        expect.objectContaining({ label: "Wrote workspace file", status: "Completed" }),
        expect.objectContaining({ label: "Unavailable tool", status: "Failed" }),
        expect.objectContaining({ label: "Read workspace file", status: "Failed" }),
      ]),
      attempts: [
        expect.objectContaining({ status: "actual", reportedModel: model, costNanos: 1400 }),
        expect.objectContaining({ status: "actual", reportedModel: model, costNanos: 1400 }),
      ],
    });
    expect(workerMessage.attempts).toHaveLength(4);
    expect(workerMessage.attempts.filter((attempt: { purpose: string }) => attempt.purpose === `subagent:${child.id}`)).toHaveLength(2);
    expect(workerMessage.attempts.reduce((cost: number, attempt: { costNanos: number }) => cost + attempt.costNanos, 0)).toBe(5600);
    expect(readFileSync(path.join(worker, "workspace", "child-note.txt"), "utf8")).toBe("Actual child output");
    expect(JSON.stringify(requests[2]?.messages)).not.toContain("PEER SECRET");
    const outcomes = requests[3]?.messages.filter(message => message.role === "tool").map(message => message.content);
    expect(outcomes).toEqual([expect.stringContaining("Worker child completed the note."), expect.stringContaining("already has a temporary subagent")]);
    expect(await read(`/api/agents/alpha/context?conversation=${workerChat.chat}`)).toMatchObject({ files: child.files });
    expect(await read(`/api/agents/beta/context?conversation=${workerChat.chat}`)).toMatchObject({ files: [] });

    const chiefChat = await start("chief-of-staff", "Assign the input review.");
    const currentChief = async () => (await read(chiefChat.route)).messages[0];
    await vi.waitFor(async () => expect(await currentChief()).toMatchObject({ state: "succeeded" }), { timeout: 7000 });
    expect(requests[5]?.messages[1]?.content).toBe(chiefTask);
    expect(requests[5]?.model).toBe(requests[4]?.model);
    expect(requests[5]?.tools.map(tool => tool.function.name).sort()).toEqual(["list_files", "read_file"]);
    expect(JSON.stringify(requests[6]?.messages)).toContain("Chief input");
    expect(JSON.stringify(requests[7]?.messages)).toContain("Chief child read the note.");
    expect(await currentChief()).toMatchObject({ subagents: [{
      agentId: "chief-of-staff", status: "succeeded", actualRunner: { provider: "openrouter", model },
      task: chiefTask, files: [{ path: "chief-input.txt", operation: "read_file" }],
      activity: expect.arrayContaining([expect.objectContaining({ label: "Unavailable tool", status: "Failed" })]),
    }] });
    expect(existsSync(path.join(chief, "workspace", "not-authorized.txt"))).toBe(false);

    const failed = await start("chief-of-staff", "Delegate a review that gets rejected.");
    await vi.waitFor(async () => expect((await read(failed.route)).messages[0]).toMatchObject({
      state: "succeeded", subagents: [{
        task: failedTask, status: "failed", error: "OpenRouter returned HTTP 400.",
        attempts: [{ status: "rejected" }], files: [],
      }],
    }), { timeout: 7000 });
    expect(requests[9]?.tools).toEqual([]);
    expect(JSON.stringify(requests[10]?.messages)).toContain("OpenRouter returned HTTP 400.");
    expect(await currentWorker()).toEqual(workerMessage);
    expect(requests).toHaveLength(11);
    const limited = await start("alpha", "Use the existing shared call allowance.");
    await vi.waitFor(async () => expect((await read(limited.route)).messages[0]).toMatchObject({
      state: "failed", error: expect.stringContaining("inference call limit"), subagents: [{
        status: "blocked", attempts: Array.from({ length: 5 }, () => expect.objectContaining({ status: "actual" })),
        error: expect.stringContaining("inference call limit"),
      }], attempts: Array.from({ length: 6 }, () => expect.objectContaining({ status: "actual" })),
    }), { timeout: 7000 });
    expect(requests).toHaveLength(17);
    expect(readdirSync(path.join(home, "agents")).sort()).toEqual(["alpha", "beta", "chief-of-staff"]);
  } finally {
    release();
    for (const instance of [server, fixture]) {
      await new Promise<void>(resolve => { instance.close(() => resolve()); instance.closeAllConnections(); });
    }
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 25000);

it("retains an interrupted child record when the parent claim is recovered", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "subagent-recovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const db = new Database(stateFile(directory));
    try {
      const { updateAgentConversation, submitAgentMessage } = await import("../dashboard/chief-service.js");
      const conversationId = randomUUID(), message = randomUUID();
      updateAgentConversation("alpha", { id: conversationId });
      submitAgentMessage("alpha", conversationId, { id: message, text: "Delegate work.", workMode: "files" });
      initializeSubagents(db);
      const jobs = new JobStore(db);
      const job = jobs.claimDashboardJob(message, jobs.get(`worker-chat-${message}`)!.prompt, Date.now(), Date.now() + 60000, "worker-chat")!;
      const child = randomUUID();
      startSubagent(db, { agentId: "alpha", conversationId, jobId: job.id }, child, "Child", "Exact task",
        { provider: "openrouter", model }, [{ role: "user", content: "Exact task" }]);
      await withWorkerLock(directory, async lease => { jobs.recover(lease); });
      expect(subagentsForJob(db, job.id)).toMatchObject([{
        id: child, status: "interrupted", error: "Previous worker stopped before completing this job.",
        messages: [{ role: "user", content: "Exact task" }], actualRunner: null,
      }]);
    } finally { db.close(); }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
