import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, initializeAgent, setUnattended, stateFile } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { agentOperation } from "../dashboard/agent-operations.js";
import { agentConversation } from "../conversations/history.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { submitAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { JobStore } from "../state/jobs.js";
import { remainingMonthlyAllowance } from "../state/provider-usage.js";
import { jobExecutionEvidence } from "../jobs/job-execution-evidence.js";
import { finishSubagent, initializeSubagents, startSubagent, subagentPurpose } from "../state/subagents.js";
import { citeSource, finishResearch, finishSourceRead, reserveResearch, reserveSourceRead, researchEvidence, saveResearchAllowance, sourceEvidence } from "../state/conversation-research.js";
import { beginMailOperation, finishMailOperation, initializeConversationMail, mailEvidence } from "../state/conversation-mail.js";
import { beginOrdinarySend, finishOrdinaryAttempt, ordinarySendEvidence } from "../state/ordinary-mail.js";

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
    if (turn === 19) {
      response.writeHead(404).end();
      return;
    }
    const calls = turn === 1 ? [spawn(workerTask, "write")]
      : turn === 2 ? [
        tool("write_file", { path: "child-note.txt", content: "Actual child output" }),
        tool("read_file", { path: "../../beta/workspace/private.txt" }),
        spawn("Forbidden nested child", "none"),
      ] : turn === 5 ? [spawn(chiefTask, "read")] : turn === 6 ? [
        tool("read_file", { path: "chief-input.txt" }),
        tool("write_file", { path: "not-authorized.txt", content: "should not exist" }),
      ] : turn === 9 ? [spawn(failedTask, "none")]
      : turn === 12 ? [spawn("Try a bounded note review.", "read")]
      : turn > 12 && turn <= 17 ? [tool("list_files", { path: "." })]
      : turn === 18 ? [spawn("Review supplier names.", "none")] : [];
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
    expect(before.selection).toMatchObject({
      status: "selected", requiredCapabilities: ["text", "workspace-tools"],
      candidate: {
        provider: "openrouter", model: "z-ai/glm-5.3-flash",
        priceNanosPerToken: { input: 35.6, output: 81.5 },
        requestCeilingNanos: 1_000_000, remainingAllowanceNanos: 99_998_600,
      },
      reason: expect.stringContaining("only authorized"),
    });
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
    expect(outcomes).toEqual([expect.stringContaining("Worker child completed the note.")]);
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
      selection: { status: "selected", requiredCapabilities: ["text", "workspace-tools"] },
      task: chiefTask, files: [{ path: "chief-input.txt", operation: "read_file" }],
      activity: expect.arrayContaining([expect.objectContaining({ label: "Unavailable tool", status: "Failed" })]),
    }] });
    expect(existsSync(path.join(chief, "workspace", "not-authorized.txt"))).toBe(false);

    const failed = await start("chief-of-staff", "Delegate a review that gets rejected.");
    await vi.waitFor(async () => expect((await read(failed.route)).messages[0]).toMatchObject({
      state: "succeeded", subagents: [{
        task: failedTask, status: "failed", error: "OpenRouter returned HTTP 400.",
        selection: { status: "selected", requiredCapabilities: ["text"] },
        attempts: [{ status: "rejected" }], files: [],
      }],
    }), { timeout: 7000 });
    expect(requests[9]?.tools).toEqual([]);
    expect(JSON.stringify(requests[10]?.messages)).toContain("OpenRouter returned HTTP 400.");
    const reloadedWorker = await currentWorker();
    expect(reloadedWorker).toEqual({ ...workerMessage, checkedAt: expect.any(Number) });
    expect(reloadedWorker.checkedAt).toBeGreaterThanOrEqual(workerMessage.checkedAt);
    expect(requests).toHaveLength(11);
    const limited = await start("alpha", "Use the existing shared call allowance.");
    await vi.waitFor(async () => expect((await read(limited.route)).messages[0]).toMatchObject({
      state: "failed", error: expect.stringContaining("inference call limit"), subagents: [{
        status: "blocked", attempts: Array.from({ length: 5 }, () => expect.objectContaining({ status: "actual" })),
        error: expect.stringContaining("inference call limit"),
      }], attempts: Array.from({ length: 6 }, () => expect.objectContaining({ status: "actual" })),
    }), { timeout: 7000 });
    expect(requests).toHaveLength(17);
    const unavailable = await start("chief-of-staff", "Delegate a review when the provider no longer serves the model.");
    await vi.waitFor(async () => expect((await read(unavailable.route)).messages[0]).toMatchObject({
      state: "succeeded", subagents: [{
        task: "Review supplier names.", status: "blocked", error: "OpenRouter returned HTTP 404.",
        selection: { status: "selected", candidate: { available: true } },
        actualRunner: { provider: "openrouter", model: "z-ai/glm-5.3-flash", reported: false },
        attempts: [{ status: "rejected", costNanos: null }],
      }],
    }), { timeout: 7000 });
    expect(requests).toHaveLength(20);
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

it.each(["available", "unavailable", "authorization", "exhausted", "reservation-too-high", "ambiguous"])(
  "uses the authorized bounded Luna model, not subscription fallback, when the child is %s",
  async scenario => {
    const home = mkdtempSync(path.join(process.cwd(), ".scratch", "subagent-luna-"));
    vi.stubEnv("ARCHIPELAGO_HOME", home);
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    const requests: { model: string; input: { role?: string; content?: string }[]; max_output_tokens: number }[] = [];
    const estimates: string[] = [];
    const unexpected: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.openai.com/v1/responses/input_tokens") {
        estimates.push(JSON.parse(String(init?.body)).model);
        return Response.json({ input_tokens: 40 });
      }
      if (url !== "https://api.openai.com/v1/responses" ||
          new Headers(init?.headers).get("Authorization") !== "Bearer fixture-api") {
        unexpected.push(url);
        throw new Error("Unexpected outbound request.");
      }
      requests.push(JSON.parse(String(init?.body)));
      const turn = requests.length;
      if (turn === 2 && scenario === "unavailable") return new Response(null, { status: 404 });
      if (turn === 2 && scenario === "authorization") return new Response(null, { status: 401 });
      if (turn === 2 && scenario === "ambiguous") return new Response(null, { status: 500 });
      const output = turn === 1 ? [{
        type: "function_call", call_id: "child", namespace: "workspace", name: "spawn_subagent",
        arguments: JSON.stringify({ title: "Extract totals", task: "Extract exact totals from the supplied text.",
          context: "Two items total $15.", fileAccess: "none" }),
      }] : [{
        type: "message", content: [{ type: "output_text", text: turn === 2 ? "The total is $15." : "Reviewed child outcome." }],
      }];
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
        id: `luna-${turn}`, model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 }, output,
      } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    });
    try {
      privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-api", checkedAt: Date.now() }));
      privateWrite("chatgpt-session.json", JSON.stringify({
        clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture-plan",
        refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3600_000, checkedAt: Date.now(),
        refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
      }));
      const directory = await initializeAgent("alpha", "Review ordinary business notes.");
      const config = path.join(directory, "agent.json");
      writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), providerChain: ["openai", "chatgpt"] }));
      const { outputLimit, ...budget } = scenario === "exhausted"
        ? { monthlyLimitNanos: 13_000, maxRequestNanos: 13_000, outputLimit: 16 }
        : scenario === "reservation-too-high"
          // The remaining 10,000 covers selection (8,125), but not the counted request (13,000 minimum).
          ? { monthlyLimitNanos: 1_030_000, maxRequestNanos: 1_020_000, outputLimit: 2030 }
          : { monthlyLimitNanos: 4_000_000, maxRequestNanos: 1_029_000, outputLimit: 2048 };
      setUnattended(directory, budget);
      const chat = randomUUID();
      updateAgentConversation("alpha", { id: chat });
      submitAgentMessage("alpha", chat, { id: randomUUID(), text: "Delegate the total extraction.", workMode: "files" });
      expect(await dispatchAgentMessage("alpha")).toBe(true);
      const message = agentConversation("alpha", chat).messages[0]!;
      const child = message.subagents[0]!;
      const parentHold = 40 * 125 + outputLimit * 500;
      expect(requests[0]?.max_output_tokens).toBe(outputLimit);
      expect(message.attempts[0]).toMatchObject({
        status: "actual", inputTokens: 40, outputTokens: 5, costNanos: 7_500, reservedCostNanos: parentHold,
      });
      expect(child.selection).toMatchObject({
        requiredCapabilities: ["text"],
        candidate: {
          provider: "openai", model: "gpt-6-luna", available: true,
          priceNanosPerToken: { input: 125, output: 500 },
          remainingAllowanceNanos: budget.monthlyLimitNanos - parentHold,
          reservation: "token-count",
        },
        excludedProviders: [{ provider: "chatgpt", reason: expect.stringContaining("cannot be reserved") }],
      });
      expect(unexpected).toEqual([]);
      expect(requests.every(request => request.model === "gpt-6-luna")).toBe(true);
      expect(estimates).toEqual(Array.from({ length: requests.length + (scenario === "reservation-too-high" ? 1 : 0) }, () => "gpt-6-luna"));
      if (scenario === "exhausted") {
        expect(message.state).toBe("needs_review");
        expect(child).toMatchObject({
          status: "blocked", selection: { status: "blocked", kind: "budget" },
          selectedRunner: null, actualRunner: null, attempts: [],
        });
        expect(requests).toHaveLength(1);
        const db = new Database(stateFile(directory), { readonly: true });
        try {
          expect(remainingMonthlyAllowance(db, budget)).toBe(0);
          await agentOperation("alpha", "reconcile", {
            attemptId: message.attempts[0]?.id, statementLine: "parent-bill", currency: "USD", costNanos: 8_000,
          });
          expect(remainingMonthlyAllowance(db, budget)).toBe(5_000);
        } finally { db.close(); }
      } else if (scenario === "reservation-too-high") {
        expect(message.state).toBe("needs_review");
        expect(child).toMatchObject({
          status: "blocked", selection: { status: "selected" },
          selectedRunner: { provider: "openai", model: "gpt-6-luna" },
          actualRunner: null, attempts: [], error: "OpenAI API monthly spending limit reached.",
        });
        expect(requests).toHaveLength(1);
      } else {
        expect(requests[1]?.input).toEqual(expect.arrayContaining([
          { role: "user", content: "Extract exact totals from the supplied text." },
        ]));
        expect(child.selection?.status).toBe("selected");
        expect(child.actualRunner).toMatchObject({ provider: "openai", model: "gpt-6-luna" });
        if (scenario === "available") {
          expect(message.state).toBe("succeeded");
          expect(child).toMatchObject({
            status: "succeeded", result: "The total is $15.", actualRunner: { reported: true },
            attempts: [{ status: "actual", requestedModel: "gpt-6-luna", reportedModel: "gpt-6-luna", costNanos: 7500 }],
          });
          expect(message.attempts).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ costNanos: 7500, reservedCostNanos: 1_029_000 })));
        } else if (scenario === "ambiguous") {
          expect(message.state).toBe("needs_review");
          expect(child).toMatchObject({
            status: "blocked", actualRunner: { reported: false }, attempts: [{ status: "unresolved", costNanos: null }],
          });
          expect(requests).toHaveLength(2);
        } else {
          expect(message.state).toBe("succeeded");
          expect(child).toMatchObject({
            status: "blocked", actualRunner: { reported: false }, attempts: [{ status: "rejected", costNanos: null }],
          });
          expect(requests).toHaveLength(3);
        }
      }
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it("retains an interrupted child record when the parent claim is recovered", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "subagent-recovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  try {
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture" });
    const db = new Database(stateFile(directory));
    try {
      const conversationId = randomUUID(), message = randomUUID();
      updateAgentConversation("alpha", { id: conversationId });
      submitAgentMessage("alpha", conversationId, { id: message, text: "Delegate work.", workMode: "files" });
      initializeSubagents(db);
      const jobs = new JobStore(db);
      const receipt = jobs.claimDashboardJob(message, jobs.get(`worker-chat-${message}`)!.prompt, Date.now(), Date.now() + 60000, "worker-chat");
      if (receipt.kind !== "fresh") throw new Error("Expected a fresh claim.");
      const job = receipt.job;
      const scope = { agentId: "alpha", conversationId, jobId: job.id };
      const completed = randomUUID(), child = randomUUID();
      startSubagent(db, scope, completed, "Completed sibling", "Review note",
        { provider: "openrouter", model }, [{ role: "user", content: "Review note" }]);
      startSubagent(db, scope, child, "Child", "Exact task",
        { provider: "openrouter", model }, [{ role: "user", content: "Exact task" }]);
      finishSubagent(db, completed, { status: "succeeded", result: "Reviewed note." });
      db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,job_id,purpose,model,status,reserved_cost_nanos)
        VALUES (?,?,?,?,?,'pending',1000000)`).run(randomUUID(), new Date().toISOString(), job.id, subagentPurpose(child), model);
      db.exec("ALTER TABLE conversation_subagents DROP COLUMN selection");
      expect(jobExecutionEvidence(db, "alpha").detail(jobs.get(job.id)!).subagents).toMatchObject([{ id: completed, selection: null }, { id: child, selection: null }]);
      initializeSubagents(db);

      saveResearchAllowance(true, 5);
      const search = reserveResearch(scope, "Legacy catalogue");
      const url = "https://catalogue.example.com/products";
      finishResearch(search.id, { status: "succeeded", sources: [{ title: "Catalogue", url, snippet: "Search excerpt" }] });
      const sourceId = researchEvidence("alpha", [job.id])[0]!.sources[0]!.sourceId;
      const read = reserveSourceRead(scope, sourceId);
      if (read.status !== "pending") throw new Error(read.detail);
      finishSourceRead(read.id, { status: "read", accessedUrl: url, excerpt: "Twelve boxes." });
      expect(citeSource(scope, sourceId, read.id, "Twelve boxes.").status).toBe("cited");
      const mailbox = "fixture@example.net";
      const mail = { operation: "gmail_read_thread", mailbox, query: null, threadId: "legacy-thread" } as const;
      initializeConversationMail(db);
      const readMail = beginMailOperation(db, job.id, mail);
      finishMailOperation(db, readMail, { status: "succeeded", mailbox, detail: "Legacy thread read.", references: ["legacy-message"] });
      const send = beginOrdinarySend(scope, mailbox, null);
      finishOrdinaryAttempt(send, "blocked", "Legacy send blocked.", null);

      const researchDb = new Database(path.join(home, "research.db"));
      const mailDb = new Database(path.join(home, "ordinary-mail.db"));
      try {
        researchDb.exec("ALTER TABLE research_searches DROP COLUMN subagentId; ALTER TABLE research_source_attempts DROP COLUMN subagentId;");
        mailDb.exec("ALTER TABLE ordinary_send_attempts DROP COLUMN subagentId;");
        db.exec("ALTER TABLE conversation_mail_operations DROP COLUMN subagentId;");
      } finally {
        researchDb.close();
        mailDb.close();
      }
      const reader = new Database(stateFile(directory), { readonly: true });
      try {
        expect(mailEvidence(reader, "alpha", [job.id])).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: Number(readMail), references: ["legacy-message"], subagentId: null }),
          expect.objectContaining({ id: `send-${send}`, status: "blocked", subagentId: null }),
        ]));
      } finally { reader.close(); }
      expect(sourceEvidence("alpha", [job.id]).sources[0]!.attempts).toMatchObject([
        { status: "read", excerpt: "Twelve boxes.", subagentId: null },
        { status: "cited", readId: read.id, subagentId: null },
      ]);

      reserveResearch(scope, "Pending catalogue", undefined, child);
      const pendingRead = reserveSourceRead(scope, sourceId, child);
      if (pendingRead.status !== "pending") throw new Error(pendingRead.detail);
      expect(citeSource(scope, sourceId, pendingRead.id, "Unconfirmed read.", child).status).toBe("blocked");
      expect(citeSource(scope, sourceId, read.id, "Twelve boxes.", child).status).toBe("cited");
      initializeConversationMail(db);
      beginMailOperation(db, job.id, { ...mail, threadId: "child-thread" }, child);
      beginMailOperation(db, job.id, { ...mail, operation: "gmail_prepare_draft", threadId: null }, child);
      beginOrdinarySend(scope, mailbox, null, child);
      const pendingActivity = jobExecutionEvidence(db, "alpha").detail(jobs.get(job.id)!).subagents[1]!.activity;
      expect(pendingActivity.map(({ label, status }) => [label, status])).toEqual(expect.arrayContaining([
        ["Searched public web", "Outcome unconfirmed"],
        ["Access public page", "Outcome unconfirmed"],
        ["Reference source", "Blocked"], ["Reference source", "Explicit reference"],
        ["Read Gmail thread", "Outcome unconfirmed"], ["Prepare local email draft", "Outcome unconfirmed"],
        ["Send ordinary email", "Outcome unconfirmed"],
      ]));
      expect(pendingActivity).toHaveLength(7);
      expect(jobExecutionEvidence(db, "alpha").detail(jobs.get(job.id)!).subagents[0]!.activity).toEqual([]);
      await withWorkerLock(directory, async lease => { jobs.recover(lease); });
      expect(jobExecutionEvidence(db, "alpha").detail(jobs.get(job.id)!).subagents).toMatchObject([{
        id: completed, status: "succeeded", result: "Reviewed note.", activity: [],
      }, {
        id: child, status: "interrupted", error: "Previous worker stopped before completing this job.",
        messages: [{ role: "user", content: "Exact task" }], selection: null, attempts: [{ status: "pending" }],
        activity: pendingActivity,
      }]);
      expect(ordinarySendEvidence("alpha", [job.id])).toMatchObject([
        { status: "pending", subagentId: child }, { status: "blocked", subagentId: null },
      ]);
      expect(jobs.get(job.id)?.state).toBe("needs_review");
      expect(jobs.pauseReason()).toBe("Provider usage needs operator reconciliation.");
      expect(dispatchAgentMessage("alpha")).toBeUndefined();
    } finally { db.close(); }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
