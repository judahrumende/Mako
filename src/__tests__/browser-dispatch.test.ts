import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => { vi.resetModules(); return { posts: 0 }; });
vi.mock("../browser/network.js", async importOriginal => {
  const original = await importOriginal<typeof import("../browser/network.js")>();
  return { ...original, publicTransport: async (request: { method: string }) => {
    if (request.method === "POST") fixture.posts++;
    return { status: 200, headers: { "content-type": "text/html" }, body: Buffer.from(request.method === "POST"
      ? "<h1>Registration complete</h1>"
      : '<h1>Register</h1><form method="post" action="/register"><input name="name"><button>Register</button></form>') };
  } };
});
import { createConfiguredAgent, setUnattended, agentDirectory, stateFile } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";
import { work } from "../agent/worker.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { browserRegistrationRequests, decideBrowserRegistration } from "../browser/records.js";

it("runs an approved registration through conversation and automatic dispatch", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "arch-browser-dispatch-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  fixture.posts = 0;
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    const results = input.messages.filter((message: { role: string }) => message.role === "tool");
    const prior = input.messages.flatMap((message: { tool_calls?: Array<{ function: { name: string; arguments: string } }> }) => message.tool_calls ?? [])
      .map((call: { function: { arguments: string } }) => JSON.parse(call.function.arguments));
    let action: object | undefined;
    if (!prior.length) action = { action: "navigate", url: "https://example.com/" };
    else if (prior.length === 1) action = { action: "request-registration", url: "https://example.com/register", text: "Registration complete" };
    else if (prior.length === 2) action = { action: "submit", index: 1, grantId: JSON.parse(results[1].content).grantId };
    else if (prior.length === 3) action = { action: "verify", grantId: prior[2].grantId, text: "Registration complete" };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: randomUUID(), model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0000014 },
      choices: [{ finish_reason: action ? "tool_calls" : "stop", message: action
        ? { tool_calls: [{ id: randomUUID(), type: "function", function: { name: "agent_browser", arguments: JSON.stringify(action) } }] }
        : { content: "Registration checked." } }] }));
  });
  const dashboard = createDashboardServer();
  const listen = async (server: ReturnType<typeof createServer>) => {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No address");
    return "http://127.0.0.1:" + address.port;
  };
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(provider));
    const dir = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Complete the assigned task.", openRouterKey: "fixture" });
    setUnattended(dir, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    const origin = await listen(dashboard);
    const post = (route: string, body: object) => fetch(origin + route, { method: "POST",
      headers: { Origin: origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    const conversation = randomUUID(), message = randomUUID();
    const base = "/api/agents/alpha/conversations";
    expect((await post(base, { id: conversation })).status).toBe(200);
    expect((await post(base + "/" + conversation + "/messages", { id: message,
      text: "Register a free account at https://example.com/", workMode: "files" })).status).toBe(202);
    const approve = async (jobId: string) => {
      try {
        await vi.waitFor(() => expect(browserRegistrationRequests("alpha", jobId).some(row =>
          (row as { state: string }).state === "pending")).toBe(true), { timeout: 15000 });
      } catch (error) {
        throw new Error("Registration request not observed for " + jobId + ": " + String(error));
      }
      const row = browserRegistrationRequests("alpha", jobId)[0] as { id: string };
      decideBrowserRegistration({ agentId: "alpha", jobId }, row.id, true);
    };
    await approve("worker-chat-" + message);
    await vi.waitFor(() => expect(fixture.posts).toBe(1), { timeout: 15000 });
    await vi.waitFor(async () => {
      const response = await fetch(origin + base + "/" + conversation);
      expect((await response.json()).messages[0].state).toBe("succeeded");
    }, { timeout: 15000 });
    const db = createDatabase(stateFile(agentDirectory("alpha")));
    const jobId = new JobStore(db.raw, false).enqueue("Register a free account at https://example.com/");
    // Fixture mode deliberately suppresses unattended dashboard dispatch.
    const running = (async () => {
      for (let attempt = 0; attempt < 30; attempt++) {
        const result = await work("alpha", true);
        if (result.state !== "busy") return result;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      throw Error("Worker remained busy.");
    })();
    try {
      await approve(jobId);
      expect((await running).state).toBe("succeeded");
      expect(new JobStore(db.raw, false).get(jobId)?.state).toBe("succeeded");
      expect(fixture.posts).toBe(2);
    } finally { db.close(); }
  } finally {
    for (const server of [dashboard, provider]) await new Promise<void>(resolve => {
      server.close(() => resolve()); server.closeAllConnections();
    });
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 60000);
