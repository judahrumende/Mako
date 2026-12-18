import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";

import { parallelHost } from "./fixtures/parallel-host.js";

// Alpha waits for Beta to finish. A single-slot host would intentionally queue Beta.
parallelHost();

it("shares an owner-approved research allowance and shows scoped, live search evidence", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "conversation-research-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const actualFetch = globalThis.fetch;
  const searches: string[] = [];
  const toolResults: string[] = [];
  let release!: () => void;
  const deferred = new Promise<void>(resolve => { release = resolve; });
  let releaseAnswer!: () => void;
  const answer = new Promise<void>(resolve => { releaseAnswer = resolve; });
  let fail = false;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    expect(url.hostname).toBe("api.search.brave.com");
    expect(new Headers(init?.headers).get("X-Subscription-Token")).toBe("private-brave-key");
    expect(url.searchParams.get("safesearch")).toBe("strict");
    const query = url.searchParams.get("q") ?? "";
    if (query === "Public search connection check") return Response.json({ type: "search" });
    searches.push(query);
    if (fail) return new Response("private-brave-key", { status: 429 });
    if (query === "alpha wholesale office supplies") await deferred;
    return Response.json({ web: { results: [
      { title: `${query} catalogue`, url: "https://example.com/catalogue", description: "Public catalogue excerpt" },
      { title: "Unsafe result", url: "javascript:alert(1)", description: "Do not render as a link" },
    ] } });
  });
  const fixture = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    const last = input.messages.at(-1);
    const query = input.messages.find((message: { role: string }) => message.role === "user").content.split("Current owner message:").at(-1).trim();
    const calls = last.role === "tool" ? [] : [{
      id: randomUUID(), type: "function",
      function: { name: "web_search", arguments: JSON.stringify({ query }) },
    }];
    if (last.role === "tool") {
      toolResults.push(last.content);
      if (query === "alpha wholesale office supplies") await answer;
    }
    if (query.includes("wholesale") && last.role !== "tool") {
      expect(input.tools.map((tool: { function: { name: string } }) => tool.function.name)).toContain("web_search");
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      id: randomUUID(), model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
        message: calls.length ? { tool_calls: calls } : { content: "Research turn finished." } }],
    }));
  });
  const server = createDashboardServer();
  const listen = async (instance: typeof server) => {
    await new Promise<void>(resolve => instance.listen(0, "127.0.0.1", resolve));
    const address = instance.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    return `http://127.0.0.1:${address.port}`;
  };
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    for (const id of ["alpha", "beta", "gamma"]) {
      const directory = await createConfiguredAgent({ id, name: id, instructions: "Research public business information.", openRouterKey: "fixture" });
      setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    }
    const origin = await listen(server);
    const post = (route: string, body: object, source = origin) => actualFetch(origin + route, {
      method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const read = async (route: string) => {
      const response = await actualFetch(origin + route);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain("private-brave-key");
      return JSON.parse(text);
    };
    const submit = async (agent: string, query: string) => {
      const chat = randomUUID(), id = randomUUID();
      const base = `/api/agents/${agent}/conversations`;
      expect((await post(base, { id: chat })).status).toBe(200);
      expect((await post(`${base}/${chat}/messages`, { id, text: query, workMode: "files" })).status).toBe(202);
      return { chat, job: `worker-chat-${id}`, messages: `${base}/${chat}`, context: `/api/agents/${agent}/context?conversation=${chat}` };
    };
    const waitFinished = async (run: Awaited<ReturnType<typeof submit>>) => vi.waitFor(async () => {
      expect((await read(run.messages)).messages[0].state).toBe("succeeded");
    }, { timeout: 8000 });
    expect((await read("/api/connectors")).brave.permissions.ordinaryResearch).toBe(false);
    const denied = await submit("gamma", "Public office furniture");
    await waitFinished(denied);
    expect(searches).toHaveLength(0);
    expect((await read(denied.context)).research).toMatchObject([{ status: "blocked", query: "Public office furniture" }]);
    expect((await post("/api/connectors", { action: "save-research", enabled: true, dailyLimit: 2 }, "https://example.com")).status).toBe(403);
    expect((await post("/api/connectors", { action: "save-research", enabled: true, dailyLimit: 0 })).status).toBe(400);
    expect((await post("/api/connectors", { action: "save-research", enabled: true, dailyLimit: 2 })).status).toBe(200);
    const disconnected = await submit("gamma", "Public paper products");
    await waitFinished(disconnected);
    expect((await read(disconnected.context)).research).toMatchObject([{ status: "blocked", detail: expect.stringContaining("disconnected") }]);
    expect(searches).toHaveLength(0);
    expect((await post("/api/connectors", { action: "save-research", enabled: false, dailyLimit: 5 })).status).toBe(200);
    expect((await post("/api/connectors", { action: "connect-brave", key: "private-brave-key", approved: true })).status).toBe(200);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(`${origin}/work?view=sales#brave-connection`);
    await page.getByLabel("Enable ordinary research for the fleet").check();
    expect(await page.getByLabel("Daily research request limit").inputValue()).toBe("5");
    await page.getByLabel("Daily research request limit").fill("2");
    await page.getByRole("button", { name: "Save research allowance" }).click();
    await page.getByText("Research allowance saved.", { exact: true }).waitFor();
    const alpha = await submit("alpha", "alpha wholesale office supplies");
    await vi.waitFor(() => expect(searches).toHaveLength(1), { timeout: 8000 });
    expect((await read(alpha.context)).research).toMatchObject([{ status: "reserved", agentId: "alpha", jobId: alpha.job, conversationId: alpha.chat }]);
    const beta = await submit("beta", "beta wholesale paper");
    await waitFinished(beta);
    expect(searches).toHaveLength(2);
    expect((await read(beta.context)).research).toMatchObject([{
      status: "succeeded", agentId: "beta", jobId: beta.job, conversationId: beta.chat, query: "beta wholesale paper",
      sources: [{ title: "beta wholesale paper catalogue", url: "https://example.com/catalogue", snippet: "Public catalogue excerpt" }],
    }]);
    expect((await read("/api/connectors")).brave).toMatchObject({
      permissions: { ordinaryResearch: true, salesDiscovery: false },
      ordinaryResearch: { dailyLimit: 2, reservedToday: 2, available: 0 },
      salesDiscovery: { claimedToday: 0 },
    });
    const gamma = await submit("gamma", "gamma wholesale stationery");
    await waitFinished(gamma);
    expect((await read(gamma.context)).research).toMatchObject([{ status: "blocked", query: "gamma wholesale stationery" }]);
    expect(searches).toHaveLength(2);
    expect((await read(`/api/agents/beta/context?job=${beta.job}`)).research).toEqual((await read(beta.context)).research);
    expect((await read(`/api/agents/beta/context?conversation=${alpha.chat}`)).research).toEqual([]);
    await page.goto(`${origin}/agents?bot=alpha&chat=${alpha.chat}`);
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("tab", { name: "Sources" }).click();
    await page.getByText("No sources linked to this work.", { exact: true }).waitFor();
    release();
    await page.getByRole("button", { name: /alpha wholesale office supplies catalogue/ }).waitFor();
    expect((await read(alpha.messages)).messages[0].state).toBe("running");
    releaseAnswer();
    await waitFinished(alpha);
    expect(toolResults.join("\n")).toContain("Public catalogue excerpt");
    await page.goto(`${origin}/agents?bot=beta&chat=${beta.chat}`);
    await page.getByRole("tab", { name: "Sources" }).click();
    const source = page.getByRole("button", { name: /beta wholesale paper catalogue/ });
    await source.focus();
    await source.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Source details" });
    await dialog.getByText("Public catalogue excerpt").waitFor();
    await dialog.getByText(/No verified page read/).waitFor();
    await dialog.getByText(/Brave Search.*beta wholesale paper/).waitFor();
    expect(await dialog.getByRole("link", { name: "Open website" }).getAttribute("href")).toBe("https://example.com/catalogue");
    expect(await dialog.getByRole("link", { name: "View originating job" }).getAttribute("href")).toContain(`run=${beta.job}`);
    await dialog.getByRole("button", { name: "Close" }).click();
    expect(await source.evaluate(node => document.activeElement === node)).toBe(true);
    await page.getByRole("tab", { name: "Connectors" }).click();
    await page.getByText(/0 of 2 local research requests available today/).waitFor();
    await page.getByRole("tabpanel", { name: "Connectors" }).getByText("beta wholesale paper", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open agent context" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    fail = true;
    expect((await post("/api/connectors", { action: "save-research", enabled: true, dailyLimit: 3 })).status).toBe(200);
    const failed = await submit("beta", "beta wholesale packaging");
    await waitFinished(failed);
    expect((await read(failed.context)).research).toMatchObject([{ status: "failed", sources: [] }]);
    expect((await read("/api/connectors")).brave.ordinaryResearch).toMatchObject({ reservedToday: 3, available: 0 });
    await page.getByRole("tabpanel", { name: "Connectors" }).getByText("beta wholesale paper", { exact: true }).waitFor();
    expect(await page.getByRole("tabpanel", { name: "Connectors" }).getByText("beta wholesale packaging", { exact: true }).count()).toBe(0);
    await page.getByRole("combobox", { name: /scope|context/i }).selectOption("agent");
    await page.getByRole("tabpanel", { name: "Connectors" }).getByText("beta wholesale packaging", { exact: true }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    release();
    releaseAnswer();
    await browser?.close();
    for (const instance of [server, fixture]) {
      await new Promise<void>(resolve => { instance.close(() => resolve()); instance.closeAllConnections(); });
    }
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);
