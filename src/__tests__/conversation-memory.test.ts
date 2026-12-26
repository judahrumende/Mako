import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";

it("recalls earlier work in a later conversation without sharing another Business's memory", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "conversation-memory-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const requests: { messages: { role: string; content: string }[] }[] = [];
  const initial = "Reconcile Orchid invoices. Use USD as the denominator.";
  const later = "  Resume Orchid reconciliation, including prior decisions, blockers and files.\nKeep the exact instructions.  ".padEnd(4000, " ");
  const earlierOutput = "Decision: USD denominator; checksum MANGO-442.\n" +
    "Archived invoice detail. ".repeat(420) + "\nOrchid reconciliation blocked: missing invoice scan.";
  const supervisory = "Review Orchid reconciliation across the fleet.";
  const fixture = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const current = body.messages.findLast((message: { role: string }) => message.role === "user").content;
    const call = current.endsWith(initial) && !body.messages.some((message: { role: string }) => message.role === "tool");
    const answer = current.endsWith(later)
      ? current.includes("MANGO-442") && current.includes("ledger.csv") ? "Recovered MANGO-442 from previous work." : "No recalled decision."
      : current.endsWith(supervisory) ? "Supervisory review."
      : current.endsWith("Orchid private supplier figures.") ? "PEER-PRIVATE-193"
      : current.endsWith("Bakery menu.") ? "UNRELATED-PASTRY"
      : current.endsWith("Travel itinerary.") ? "UNRELATED-TRAVEL"
      : current.endsWith("Orchid oversight decision.") ? "CHIEF-PRIVATE-DECISION"
      : earlierOutput;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      id: `memory-fixture-${requests.length}`, model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0000014 },
      choices: [{ finish_reason: call ? "tool_calls" : "stop", message: call ? { tool_calls: [
        { id: randomUUID(), type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "ledger.csv", content: "invoice,currency\n101,USD" }) } },
        { id: randomUUID(), type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "stale.csv", content: "Old version" }) } },
        { id: randomUUID(), type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "missing.csv" }) } },
      ] } : { content: answer } }],
    }));
  });
  const dashboard = createDashboardServer();
  const listen = async (server: typeof dashboard) => {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    return `http://127.0.0.1:${address.port}`;
  };
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Own Business only.", openRouterKey: "fixture" });
    setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    await createConfiguredAgent({ id: "private-beta", name: "Private Beta", instructions: "Own Business only.", openRouterKey: "fixture" });
    await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Supervise the fleet.", openRouterKey: "fixture" });
    const origin = await listen(dashboard);
    const post = (route: string, body: object) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const read = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    const send = async (agentId: string, text: string, workMode = "text") => {
      const base = `/api/agents/${agentId}/conversations`;
      const chat = randomUUID(), id = randomUUID();
      expect((await post(base, { id: chat })).status).toBe(200);
      const route = `${base}/${chat}`;
      expect((await post(`${route}/messages`, { id, text, workMode })).status).toBe(202);
      await vi.waitFor(async () => {
        expect((await read(route)).messages[0]).toMatchObject({ id, text, state: "succeeded" });
      }, { timeout: 7000 });
      return route;
    };
    const [earlier] = await Promise.all([
      send("alpha", initial, "files"),
      send("private-beta", "Orchid private supplier figures."),
      send("chief-of-staff", "Orchid oversight decision."),
    ]);
    expect((await read(earlier)).messages[0].output).toContain("MANGO-442");
    rmSync(path.join(directory, "workspace", "stale.csv"));
    await send("alpha", "Bakery menu.");
    await send("alpha", "Travel itinerary.");
    const resumed = await send("alpha", later);
    const request = requests.find(({ messages }) => messages.at(-1)?.content.endsWith(later));
    expect(request).toBeDefined();
    const prompt = request?.messages.at(-1)?.content ?? "";
    expect(prompt).toContain(initial);
    expect(prompt).toContain("MANGO-442");
    expect(prompt).toContain("missing invoice scan");
    expect(prompt).toContain("ledger.csv");
    expect(prompt).not.toContain("missing.csv");
    expect(prompt).not.toContain("stale.csv");
    expect(prompt).not.toContain("UNRELATED-PASTRY");
    expect(prompt).not.toContain("UNRELATED-TRAVEL");
    expect(prompt).not.toContain("PEER-PRIVATE-193");
    expect(prompt).not.toContain("private-beta");
    expect(prompt).not.toContain("CHIEF-PRIVATE-DECISION");
    expect(prompt.endsWith(later)).toBe(true);
    expect(prompt.length).toBeLessThanOrEqual(12_100);
    expect((await read(resumed)).messages[0].output).toBe("Recovered MANGO-442 from previous work.");
    expect((await read(earlier)).messages[0]).toMatchObject({ text: initial, output: earlierOutput });
    await send("chief-of-staff", supervisory);
    const chief = requests.find(({ messages }) => messages.at(-1)?.content.endsWith(supervisory));
    const chiefPrompt = chief?.messages.at(-1)?.content ?? "";
    expect(chiefPrompt).not.toContain("MANGO-442");
    expect(chiefPrompt).not.toContain("PEER-PRIVATE-193");
    expect(chiefPrompt).toContain("alpha");
    expect(chiefPrompt).not.toContain("CHIEF-PRIVATE-DECISION");
    expect(chiefPrompt).not.toContain("UNRELATED-PASTRY");
    expect(chiefPrompt).not.toContain("UNRELATED-TRAVEL");
    expect(requests).toHaveLength(8);

    const earlierId = (await read(earlier)).id;
    const actualNow = Date.now;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => actualNow() + 151 * 60_000);
    try {
      const followup = "Continue this work.";
      const id = randomUUID();
      const automatic = await post("/api/agents/alpha/conversations/messages", { id, text: followup, contextConversationId: earlierId });
      expect(automatic.status).toBe(202);
      const { conversationId } = await automatic.json();
      expect(conversationId).not.toBe(earlierId);
      const route = `/api/agents/alpha/conversations/${conversationId}`;
      await vi.waitFor(async () => {
        expect(await read(route)).toMatchObject({
          workSession: { relatedConversationId: earlierId },
          messages: [expect.objectContaining({ id, text: followup, state: "succeeded" })],
        });
      }, { timeout: 7000 });
      const linkedPrompt = requests.find(({ messages }) => messages.at(-1)?.content.endsWith(followup))?.messages.at(-1)?.content ?? "";
      expect(linkedPrompt).toContain("MANGO-442");
      expect(linkedPrompt).toContain("ledger.csv");
      expect(linkedPrompt).not.toContain("UNRELATED-TRAVEL");
      expect(linkedPrompt).not.toContain("PEER-PRIVATE-193");
      expect(requests).toHaveLength(9);
    } finally { clock.mockRestore(); }
  } finally {
    for (const instance of [dashboard, fixture]) {
      await new Promise<void>(resolve => { instance.close(() => resolve()); instance.closeAllConnections(); });
    }
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);
