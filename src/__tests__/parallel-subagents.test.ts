import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { agentConversation } from "../conversations/history.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { submitAgentMessage, updateAgentConversation } from "../conversations/conversation-admission.js";
import { createConfiguredAgent, initializeAgent, setUnattended, stateFile } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { parallelHost } from "./fixtures/parallel-host.js";

parallelHost();

const tool = (name: string, args: object) => ({
  id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
});
const spawn = (task: string) => tool("spawn_subagent", { title: task, task, fileAccess: "write" });
const tasks = ["Prepare the supplier note.", "Prepare the invoice note.", "Review the customer note."];
const model = "z-ai/glm-5.3-flash-20260826";

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

it.each(["overlap", "unknown", "rejected", "daily", "lifetime", "turns"])(
  "uses actual parallel OpenRouter child work under shared limits (%s)", async scenario => {
    const home = mkdtempSync(path.join(process.cwd(), ".scratch", "parallel-children-"));
    vi.stubEnv("ARCHIPELAGO_HOME", home);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:12345");
    const first = gate(), second = gate();
    const arrived: string[] = [];
    const received: string[] = [];
    let run: Promise<boolean> | undefined;
    vi.stubGlobal("fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body));
      expect(String(_url)).toBe("http://127.0.0.1:12345/api/v1/chat/completions");
      const messages: { role: string; content: string }[] = payload.messages;
      const child = tasks.find(task => messages[1]?.content === task);
      const initial = !messages.some(message => message.role === "tool");
      if (!child && initial) return answer([spawn(tasks[0]!), spawn(tasks[1]!), spawn(tasks[2]!)]);
      if (!child) {
        received.push(...messages.filter(message => message.role === "tool").map(message => message.content));
        return answer([], "Reviewed the independent notes.");
      }
      if (initial) {
        arrived.push(child);
        await (child === tasks[0] ? first.promise : second.promise);
        if (scenario === "unknown" && child === tasks[0]) return new Response(null, { status: 500 });
        if (scenario === "rejected" && child === tasks[0]) return new Response(null, { status: 400 });
        if (scenario === "overlap") return answer([
          tool("write_file", { path: "shared.txt", content: child }),
          tool("write_file", { path: child === tasks[0] ? "supplier.txt" : "invoice.txt", content: child }),
        ]);
      }
      return answer([], `Completed: ${child}`);
    });
    function answer(calls: ReturnType<typeof tool>[], content = "") {
      return Response.json({ id: randomUUID(), model,
        usage: { prompt_tokens: 200, completion_tokens: 50, cost: 0.0000014 },
        choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
          message: calls.length ? { tool_calls: calls } : { content } }],
      });
    }
    try {
      const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review business notes.", openRouterKey: "fixture" });
      setUnattended(directory, {
        dailyLimitNanos: scenario === "daily" ? 1_005_000 : 10_000_000,
        lifetimeLimitNanos: 10_000_000,
        maxRequestNanos: 1_000_000,
      });
      if (scenario === "lifetime") {
        const db = new Database(stateFile(directory));
        try {
          db.prepare(`INSERT INTO provider_usage (attempt_id,started_at,purpose,model,status,cost_nanos)
            VALUES (?,'2020-01-01T00:00:00Z','agent_turn',?,'actual',8995000)`).run(randomUUID(), model);
        } finally { db.close(); }
      }
      if (scenario === "turns") {
        const config = path.join(directory, "agent.json");
        writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), maxTurns: 2 }));
      }
      const chat = randomUUID();
      updateAgentConversation("alpha", { id: chat });
      submitAgentMessage("alpha", chat, { id: randomUUID(), text: "Prepare independent business notes.", workMode: "files" });
      const message = () => agentConversation("alpha", chat).messages[0]!;
      run = dispatchAgentMessage("alpha");
      const overlapping = ["overlap", "unknown", "rejected"].includes(scenario);
      await vi.waitFor(() => {
        expect(arrived).toEqual(overlapping ? tasks.slice(0, 2) : tasks.slice(0, 1));
        expect(message().subagents.filter(child => child.status === "running")).toHaveLength(overlapping ? 2 : 1);
        expect(message().subagents.some(child => child.status === "blocked")).toBe(true);
      }, { timeout: 4000 });
      expect(await dispatchAgentMessage("alpha")).toBe(false);
      first.release();
      await vi.waitFor(() => expect(message().subagents.find(child => child.task === tasks[0])?.status)
        .toBe(scenario === "unknown" ? "blocked" : scenario === "rejected" ? "failed" : "succeeded"), { timeout: 4000 });
      if (overlapping) {
        expect(message().state).toBe("running");
        expect(message().subagents.find(child => child.task === tasks[1])?.status).toBe("running");
        expect(await dispatchAgentMessage("alpha")).toBe(false);
      }
      second.release();
      await run;
      const final = message();
      expect(final.subagents).toHaveLength(3);
      expect(final.subagents.find(child => child.task === tasks[2])?.status).toBe("blocked");
      if (scenario === "overlap") {
        expect(final.state).toBe("succeeded");
        expect(final.attempts).toHaveLength(6);
        expect(received).toEqual([
          expect.stringContaining(`Completed: ${tasks[0]}`),
          expect.stringContaining(`Completed: ${tasks[1]}`),
          expect.stringContaining("capacity"),
        ]);
        expect(final.subagents.find(child => child.task === tasks[0])?.files.map(file => file.path).sort()).toEqual(["shared.txt", "supplier.txt"]);
        expect(final.subagents.find(child => child.task === tasks[1])?.files.map(file => file.path)).toEqual(["invoice.txt"]);
        expect(readFileSync(path.join(directory, "workspace", "shared.txt"), "utf8")).toBe(tasks[0]);
        expect(readFileSync(path.join(directory, "workspace", "invoice.txt"), "utf8")).toBe(tasks[1]);
      } else if (scenario === "unknown") {
        expect(final.state).toBe("needs_review");
        expect(final.attempts).toHaveLength(3);
        expect(final.attempts.some(attempt => attempt.status === "unresolved")).toBe(true);
        expect(final.subagents.find(child => child.task === tasks[1])).toMatchObject({ status: "succeeded", result: `Completed: ${tasks[1]}` });
      } else if (scenario === "rejected") {
        expect(final.state).toBe("succeeded");
        expect(final.attempts).toHaveLength(4);
        expect(received).toEqual([
          expect.stringContaining("OpenRouter returned HTTP 400"),
          expect.stringContaining(`Completed: ${tasks[1]}`),
          expect.stringContaining("capacity"),
        ]);
      } else {
        expect(final.attempts).toHaveLength(2);
        expect(final.subagents.filter(child => child.status === "blocked")).toHaveLength(2);
      }
    } finally {
      first.release(); second.release();
      await run;
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 15000,
);

it.each(["overlap", "monthly", "turns", "tokens", "late-count", "cooldown"])("reserves Luna requests after concurrent token counts (%s)", async scenario => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "parallel-luna-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const tokenCounts = gate(), lateCount = gate(), firstResponse = gate(), secondResponse = gate();
  let counted = 0;
  const dispatched: string[] = [];
  let run: Promise<boolean> | undefined;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body));
    const child = tasks.find(task => payload.input.some((message: { content?: string }) => message.content === task));
    if (String(input) === "https://api.openai.com/v1/responses/input_tokens") {
      if (child) {
        counted++;
        await (["late-count", "cooldown"].includes(scenario) && child === tasks[1] ? lateCount.promise : tokenCounts.promise);
      }
      return Response.json({ input_tokens: 40 });
    }
    expect(String(input)).toBe("https://api.openai.com/v1/responses");
    if (child) {
      dispatched.push(child);
      await (child === tasks[0] ? firstResponse.promise : secondResponse.promise);
      if (scenario === "late-count") return new Response(null, { status: 500 });
      if (scenario === "cooldown") return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
    }
    const initial = !child && !payload.input.some((message: { type?: string }) => message.type === "function_call_output");
    const output = initial ? tasks.slice(0, 2).map(task => ({
      type: "function_call", call_id: randomUUID(), namespace: "workspace", name: "spawn_subagent",
      arguments: JSON.stringify({ title: task, task, fileAccess: "none" }),
    })) : [{ type: "message", content: [{ type: "output_text", text: child ? `Completed: ${child}` : "Reviewed the notes." }] }];
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: randomUUID(), model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 }, output,
    } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  });
  try {
    privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
    const directory = await initializeAgent("alpha", "Review business notes.");
    const config = path.join(directory, "agent.json");
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")),
      providerChain: ["openai", "chatgpt"], ...(scenario === "turns" ? { maxTurns: 2 } : {}),
      ...(scenario === "tokens" ? { maxJobTokens: 2150 } : {}),
    }));
    setUnattended(directory, { monthlyLimitNanos: (scenario === "monthly" ? 2 : 4) * 1_029_000,
      maxRequestNanos: 1_029_000 });
    const chat = randomUUID();
    updateAgentConversation("alpha", { id: chat });
    submitAgentMessage("alpha", chat, { id: randomUUID(), text: "Prepare independent notes.", workMode: "files" });
    const message = () => agentConversation("alpha", chat).messages[0]!;
    run = dispatchAgentMessage("alpha");
    await vi.waitFor(() => expect(counted).toBe(2), { timeout: 4000 });
    tokenCounts.release();
    await vi.waitFor(() => {
      expect(dispatched).toHaveLength(scenario === "overlap" ? 2 : 1);
      expect(message().subagents.filter(child => child.status === "running")).toHaveLength(
        ["overlap", "late-count", "cooldown"].includes(scenario) ? 2 : 1);
    }, { timeout: 4000 });
    const db = new Database(stateFile(directory), { readonly: true });
    try {
      expect(db.prepare("SELECT SUM(reserved_cost_nanos) FROM provider_usage WHERE status='pending'").pluck().get())
        .toBe(scenario === "overlap" ? 2_058_000 : 1_029_000);
    } finally { db.close(); }
    firstResponse.release();
    if (scenario === "late-count" || scenario === "cooldown") {
      await vi.waitFor(() => expect(message().subagents[0]?.status).toBe("blocked"), { timeout: 4000 });
      expect(message().state).toBe("running");
      lateCount.release();
    }
    secondResponse.release();
    await run;
    if (scenario === "cooldown") {
      expect(dispatched).toEqual([tasks[0]]);
      expect(message().subagents[1]).toMatchObject({ status: "blocked", attempts: [], error: expect.stringMatching(/rate limit/) });
      return;
    }
    expect(message().state).toBe(scenario === "monthly" || scenario === "late-count" ? "needs_review" : scenario === "turns" ? "failed" : "succeeded");
    expect(message().attempts).toHaveLength(scenario === "overlap" ? 4 : scenario === "tokens" ? 3 : 2);
    if (scenario === "late-count") {
      expect(dispatched).toEqual([tasks[0]]);
      expect(message().subagents[1]).toMatchObject({ status: "blocked", attempts: [], error: "Model work for this agent is paused. Match the uncertain charge to its USD statement line in Finance before continuing." });
    }
  } finally {
    tokenCounts.release(); lateCount.release(); firstResponse.release(); secondResponse.release();
    await run;
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 15000);
