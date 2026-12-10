import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { agentConversation, dispatchAgentMessage, submitAgentMessage, updateAgentConversation } from "../dashboard/chief-service.js";
import { createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { JobStore } from "../state/jobs.js";

const tasks = ["Prepare the invoice note.", "Prepare the supplier note.", "Review a third note."];
const model = "z-ai/glm-5.3-flash-20260826";
const tool = (name: string, args: object) => ({
  id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
});
const spawn = (task: string) => tool("spawn_subagent", { title: task, task, fileAccess: "write", background: true });
const collect = (subagentId?: string) => tool("collect_subagent", subagentId ? { subagentId } : {});
const write = (file: string, content: string) => tool("write_file", { path: file, content });

function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

it.each(["overlap", "premature final", "ambiguous charge", "parent error", "pause", "deadline", "turn limit", "spending limit"])(
  "collects bounded background work without abandoning outstanding requests (%s)", async scenario => {
    const home = mkdtempSync(path.join(process.cwd(), ".scratch", "background-children-"));
    vi.stubEnv("ARCHIPELAGO_HOME", home);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:12345");
    const first = gate(), second = gate();
    const arrived: string[] = [];
    const signals: AbortSignal[] = [];
    const accepted: string[] = [];
    const received: { subagentId: string; status: string; result?: string }[] = [];
    let parentCalls = 0;
    let run: Promise<boolean> | undefined;
    function answer(calls: ReturnType<typeof tool>[], content = "") {
      return Response.json({ id: randomUUID(), model,
        usage: { prompt_tokens: 200, completion_tokens: 50, cost: 0.0000014 },
        choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
          message: calls.length ? { tool_calls: calls } : { content } }],
      });
    }
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe("http://127.0.0.1:12345/api/v1/chat/completions");
      const payload = JSON.parse(String(init?.body));
      const messages: { role: string; content: string }[] = payload.messages;
      const child = tasks.find(task => messages[1]?.content === task);
      const results = messages.filter(message => message.role === "tool").map(message => message.content);
      if (child) {
        expect(payload.tools.map((entry: { function: { name: string } }) => entry.function.name))
          .not.toContain("collect_subagent");
        if (!results.length) {
          arrived.push(child);
          if (init?.signal) signals.push(init.signal);
          await (child === tasks[0] ? first.promise : second.promise);
          if (scenario === "deadline" && init?.signal?.aborted) throw new DOMException("Aborted request", "AbortError");
          if (child === tasks[0] && scenario === "ambiguous charge") return new Response(null, { status: 500 });
          if (scenario === "overlap" && child === tasks[1]) return answer([
            write("parent.txt", "Must not overwrite parent"), write("supplier.txt", "Independent supplier note"),
            collect("another-job"),
          ]);
        } else if (scenario === "overlap") {
          expect(results).toEqual(["Another actor owns this output path. Choose a separate workspace path.", "Saved supplier.txt",
            "Tool is not authorized for conversation file work."]);
        }
        return answer([], `Completed: ${child}`);
      }
      parentCalls++;
      if (parentCalls === 1) return answer(tasks.map(spawn));
      if (parentCalls === 2) {
        const outcomes = results.map(result => JSON.parse(result));
        expect(outcomes.map(result => result.status)).toEqual(["accepted", "accepted", "blocked"]);
        accepted.push(...outcomes.slice(0, 2).map(result => result.subagentId));
        expect(outcomes.slice(0, 2).every(result => !("result" in result))).toBe(true);
        if (scenario === "premature final") return answer([], "Unverified final claim.");
        if (scenario === "parent error") return new Response(null, { status: 400 });
        if (scenario === "overlap") return answer([write("parent.txt", "Parent's own note"), collect()]);
        return answer([collect(accepted[0])]);
      }
      const outcome = JSON.parse(results.at(-1)!);
      received.push(outcome);
      if (parentCalls === 3) {
        expect(outcome).toMatchObject({ subagentId: accepted[1], status: "succeeded", result: `Completed: ${tasks[1]}` });
        return answer([write("supplier.txt", "Must not overwrite helper"), write("synthesis.txt", "Parent uses the first actual result"),
          collect(accepted[1]), collect("another-job"), collect(accepted[0])]);
      }
      expect(results.at(-5)).toBe("Another actor owns this output path. Choose a separate workspace path.");
      expect(results.slice(-3, -1)).toEqual(Array(2).fill("No uncollected background helper with that ID in this job."));
      expect(outcome).toMatchObject({ subagentId: accepted[0], status: "succeeded", result: `Completed: ${tasks[0]}` });
      return answer([], "Reviewed both actual notes.");
    });
    try {
      const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review ordinary business notes.", openRouterKey: "fixture" });
      const config = path.join(directory, "agent.json");
      writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")),
        maxTurns: scenario === "turn limit" ? 3 : 12, ...(scenario === "deadline" ? { maxJobMs: 2000 } : {}) }));
      setUnattended(directory, { dailyLimitNanos: scenario === "spending limit" ? 2_010_000 : 20_000_000,
        lifetimeLimitNanos: 20_000_000, maxRequestNanos: 1_000_000 });
      const chat = randomUUID();
      updateAgentConversation("alpha", { id: chat });
      submitAgentMessage("alpha", chat, { id: randomUUID(), text: "Prepare independent ordinary business notes.", workMode: "files" });
      const message = () => agentConversation("alpha", chat).messages[0]!;
      const parentLimited = scenario === "turn limit" || scenario === "spending limit";
      run = dispatchAgentMessage("alpha");
      await vi.waitFor(() => {
        expect(arrived).toEqual(tasks.slice(0, 2));
        if (!parentLimited) expect(accepted).toEqual(message().subagents.slice(0, 2).map(child => child.id));
        expect(message().subagents.map(child => child.status)).toEqual(["running", "running", "blocked"]);
        if (scenario === "overlap") expect(readFileSync(path.join(directory, "workspace", "parent.txt"), "utf8")).toBe("Parent's own note");
      }, { timeout: 4000 });
      if (scenario === "pause") {
        const db = new Database(stateFile(directory));
        try { new JobStore(db).pause("Owner paused"); } finally { db.close(); }
      }
      if (scenario === "deadline") await vi.waitFor(() => {
        expect(signals).toHaveLength(2);
        expect(signals.every(signal => signal.aborted)).toBe(true);
      }, { timeout: 4000 });
      const finishedFirst = scenario === "overlap" ? 1 : 0;
      (finishedFirst ? second : first).release();
      await vi.waitFor(() => {
        expect(message().subagents[finishedFirst]?.status).toBe(scenario === "deadline" ? "interrupted" : scenario === "ambiguous charge" ? "blocked" : "succeeded");
        expect(message().subagents[1 - finishedFirst]?.status).toBe("running");
        if (scenario === "overlap") {
          expect(received).toHaveLength(1);
          expect(readFileSync(path.join(directory, "workspace", "synthesis.txt"), "utf8")).toBe("Parent uses the first actual result");
        }
      }, { timeout: 4000 });
      expect(message().state).toBe("running");
      expect(await dispatchAgentMessage("alpha")).toBe(false);
      (finishedFirst ? first : second).release();
      await run;
      const final = message();
      expect(final.subagents[1 - finishedFirst]).toMatchObject(scenario === "deadline" ? { status: "interrupted" }
        : { status: "succeeded", result: `Completed: ${tasks[1 - finishedFirst]}` });
      expect(final.state).toBe(scenario === "overlap" ? "succeeded" : "needs_review");
      if (scenario === "overlap") {
        expect(received.map(result => result.result)).toEqual([tasks[1], tasks[0]].map(task => `Completed: ${task}`));
        expect(readFileSync(path.join(directory, "workspace", "parent.txt"), "utf8")).toBe("Parent's own note");
        expect(readFileSync(path.join(directory, "workspace", "supplier.txt"), "utf8")).toBe("Independent supplier note");
        expect(final.subagents[1]?.files.map(file => file.path)).toEqual(["supplier.txt"]);
      } else {
        expect(received).toEqual([]);
        expect(parentCalls).toBe(parentLimited ? 1 : 2);
        expect(existsSync(path.join(directory, "workspace", "synthesis.txt"))).toBe(false);
        if (scenario === "ambiguous charge") expect(final.attempts.some(attempt => attempt.status === "unresolved")).toBe(true);
        if (scenario === "deadline") expect(final.attempts.filter(attempt => attempt.status === "unresolved")).toHaveLength(2);
        expect(await dispatchAgentMessage("alpha")).toBeUndefined();
        expect(message().attempts).toEqual(final.attempts);
      }
    } finally {
      first.release(); second.release();
      await run;
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 15000,
);
