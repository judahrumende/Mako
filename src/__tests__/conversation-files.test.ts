import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";

it("records actual conversation file operations and exposes their provenance before work finishes", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "conversation-files-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const requests: unknown[] = [];
  let release!: () => void;
  const deferred = new Promise<void>(resolve => { release = resolve; });
  const tool = (name: string, args: object) => ({
    id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
  });
  const fixture = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    const turn = requests.length;
    const calls = turn === 1 ? [
      tool("mkdir", { path: "reports" }),
      tool("mkdir", { path: "reports/2026" }),
      tool("write_file", { path: "reports/2026/summary.md", content: "First version" }),
      tool("read_file", { path: "missing.txt" }),
      tool("list_files", { path: "reports" }),
      tool("request_purchase", { amountCents: 100 }),
      tool("read_file", { path: "../state.db" }),
    ] : turn === 2 ? [
      tool("write_file", { path: "reports/2026/summary.md", content: "Verified update" }),
      tool("read_file", { path: "reports/2026/summary.md" }),
      tool("read_file", { path: "input.csv" }),
    ] : turn > 3 ? [tool("list_files", { path: "." })] : [];
    if (turn === 2) await deferred;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      id: `file-fixture-${turn}`, model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
        message: calls.length ? { tool_calls: calls } : { content: "Created summary.md. Mention only: imaginary.txt." } }],
    }));
  });
  const server = createDashboardServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const listen = async (instance: typeof server) => {
    await new Promise<void>(resolve => instance.listen(0, "127.0.0.1", resolve));
    const address = instance.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    return `http://127.0.0.1:${address.port}`;
  };
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare reports.", openRouterKey: "fixture" });
    setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    await createConfiguredAgent({ id: "beta", name: "Beta", instructions: "Own workspace only.", openRouterKey: "fixture" });
    writeFileSync(path.join(directory, "workspace", "legacy.txt"), "Unknown provenance");
    writeFileSync(path.join(directory, "workspace", "input.csv"), "item,quantity\nboxes,12");
    const origin = await listen(server);
    const chat = randomUUID(), message = randomUUID(), job = `worker-chat-${message}`;
    const base = "/api/agents/alpha/conversations";
    const post = (route: string, body: object) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const read = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    expect((await post(base, { id: chat })).status).toBe(200);
    const payload = { id: message, text: "Make a nested report.", workMode: "files" };
    expect((await post(`${base}/${chat}/messages`, payload)).status).toBe(202);
    expect((await post(`${base}/${chat}/messages`, { ...payload, workMode: "text" })).status).toBe(400);
    await vi.waitFor(async () => {
      expect(requests.length).toBe(2);
      expect(await read(`${base}/${chat}`)).toMatchObject({
        messages: [expect.objectContaining({ state: "running", activity: expect.arrayContaining([
          expect.objectContaining({ label: "Wrote workspace file", detail: expect.stringContaining("reports/2026/summary.md") }),
          expect.objectContaining({ label: "Read workspace file", status: "Failed" }),
        ]) })],
      });
    }, { timeout: 7000 });
    const names = (requests[0] as { tools: { function: { name: string } }[] }).tools.map(tool => tool.function.name);
    expect(names.sort()).toEqual(["collect_subagent", "list_files", "mkdir", "read_file", "spawn_subagent", "write_file"]);
    const scoped = await read(`/api/agents/alpha/context?conversation=${chat}`);
    expect(scoped.files).toEqual(expect.arrayContaining([expect.objectContaining({
      path: "reports/2026/summary.md", agentId: "alpha", conversationId: chat, jobId: job, operation: "write_file",
    })]));
    expect(scoped.files.map((file: { path: string }) => file.path)).not.toContain("legacy.txt");
    expect(scoped.files.map((file: { path: string }) => file.path)).not.toContain("missing.txt");
    expect(await read(`/api/agents/alpha/context?job=${job}`)).toMatchObject({ files: scoped.files });
    expect(await read(`/api/agents/beta/context?conversation=${chat}`)).toMatchObject({ files: [] });
    const file = "reports/2026/summary.md";
    expect(await read(`/api/agents/alpha/workspace?path=${file}&preview=1`)).toMatchObject({ text: "First version" });
    release();
    await vi.waitFor(async () => {
      expect(await read(`${base}/${chat}`)).toMatchObject({ messages: [expect.objectContaining({ state: "succeeded" })] });
    }, { timeout: 7000 });
    expect(readFileSync(path.join(directory, "workspace", file), "utf8")).toBe("Verified update");
    expect(await (await fetch(`${origin}/api/agents/alpha/workspace?path=${file}&download=1`)).text()).toBe("Verified update");
    expect(await read(`/api/jobs/alpha/${job}`)).toMatchObject({
      attempts: Array.from({ length: 3 }, () => expect.objectContaining({ reservedCostNanos: 1_000_000 })),
    });
    expect(JSON.stringify((await read(`${base}/${chat}`)).messages[0].activity)).not.toContain("../state.db");
    const completed = await read(`/api/agents/alpha/context?job=${job}`);
    expect(completed.files.map((file: { path: string }) => file.path)).not.toContain("imaginary.txt");
    expect(completed.files).toEqual(expect.arrayContaining([expect.objectContaining({
      path: "input.csv", agentId: "alpha", conversationId: chat, jobId: job, operation: "read_file",
    })]));
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
    const page = await browser.newPage({ reducedMotion: "reduce" });
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    for (const width of [1268, 390]) {
      await page.setViewportSize({ width, height: 789 });
      await page.goto(`${origin}/agents?bot=alpha&chat=${chat}`);
      if (width < 1200) await page.getByRole("button", { name: "Open agent context" }).click();
      await page.getByRole("tab", { name: "Sources" }).click();
      const inputs = page.locator('details[data-agents-key="File inputs read"]');
      const input = inputs.getByRole("link", { name: /input.csv/ });
      await input.waitFor();
      expect(await inputs.getByRole("link").count()).toBe(2);
      expect(await inputs.innerText()).not.toMatch(/legacy.txt|missing.txt|imaginary.txt/);
      const destination = new URL((await input.getAttribute("href"))!, origin);
      expect(Object.fromEntries(destination.searchParams)).toEqual({ bot: "alpha", run: job, file: "input.csv" });
      await input.click();
      await page.getByLabel("Read-only file preview").getByText("item,quantity\nboxes,12", { exact: true }).waitFor();
      expect(await page.getByLabel("Selected file").getByText("Read in").count()).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await browser.close();
    browser = undefined;
    expect((await post(`${base}/${chat}/messages`, payload)).status).toBe(202);
    expect(requests).toHaveLength(3);
    setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1 });
    const blocked = randomUUID();
    expect((await post(`${base}/${chat}/messages`, { id: blocked, text: "Write another note.", workMode: "files" })).status).toBe(202);
    await vi.waitFor(async () => {
      expect((await read(`${base}/${chat}`)).messages[1]).toMatchObject({
        id: blocked, state: "failed", attempts: [], error: expect.stringContaining("spending ceiling"),
      });
    }, { timeout: 7000 });
    expect(requests).toHaveLength(3);
    setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    const looping = randomUUID();
    expect((await post(`${base}/${chat}/messages`, { id: looping, text: "Continue listing.", workMode: "files" })).status).toBe(202);
    await vi.waitFor(async () => {
      expect((await read(`${base}/${chat}`)).messages[2]).toMatchObject({
        id: looping, state: "failed", attempts: Array.from({ length: 6 }, () => expect.objectContaining({ status: "actual" })),
        error: expect.stringContaining("inference call limit"),
      });
    }, { timeout: 7000 });
    expect(requests).toHaveLength(9);
  } finally {
    release();
    await browser?.close();
    for (const instance of [server, fixture]) {
      await new Promise<void>(resolve => { instance.close(() => resolve()); instance.closeAllConnections(); });
    }
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 45000);

it("blocks paid legacy conversation file work without a configured monetary request ceiling", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "conversation-file-cap-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
  const localFetch = globalThis.fetch;
  const network = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    if (new URL(input instanceof Request ? input.url : String(input)).hostname !== "127.0.0.1") {
      throw new Error("Fixture forbids external access.");
    }
    return localFetch(input, init);
  });
  const server = createDashboardServer();
  try {
    await createConfiguredAgent({ id: "legacy", name: "Legacy", instructions: "Draft reports.", openRouterKey: "not-a-live-key" });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected local address.");
    const origin = `http://127.0.0.1:${address.port}`;
    const base = "/api/agents/legacy/conversations";
    const chat = randomUUID(), message = randomUUID();
    const post = (route: string, body: object) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await post(base, { id: chat })).status).toBe(200);
    expect((await post(`${base}/${chat}/messages`, { id: message, text: "Write a note.", workMode: "files" })).status).toBe(202);
    await vi.waitFor(async () => {
      const result = await fetch(`${origin}${base}/${chat}`).then(response => response.json());
      expect(result.messages).toMatchObject([{ state: "failed", error: expect.stringContaining("request spending ceiling"), attempts: [] }]);
    }, { timeout: 7000 });
    expect(network.mock.calls.every(([input]) => new URL(input instanceof Request ? input.url : String(input)).hostname === "127.0.0.1")).toBe(true);
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    network.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 15000);
