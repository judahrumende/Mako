import { createServer, request as localRequest } from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { createDashboardServer } from "../dashboard/server.js";

it("records scoped page access and explicit references through authorized conversation work", async () => {
  const home = mkdtempSync(path.join(process.cwd(), ".scratch", "conversation-sources-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const fetch = globalThis.fetch;
  const pageRequests: string[] = [];
  let sourceId = "";
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const publicHost = "catalogue.example.com";
  const url = (pathname: string) => `https://${publicHost}/${pathname}`;
  const fixture = createServer(async (request, response) => {
    if (request.method === "GET") {
      pageRequests.push(request.url!);
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers.cookie).toBeUndefined();
      if (request.url === "/catalogue") {
        const count = pageRequests.filter(item => item === "/catalogue").length;
        if (count === 1) {
          await delayed;
          response.writeHead(200, { "Content-Type": "text/html" });
          response.end("<html><head><title>Catalogue</title><script>not visible</script></head><body><p>Actual catalogue: 12 boxes.</p></body></html>");
        } else if (count === 2) {
          response.writeHead(200, { "Content-Type": "text/html" });
          response.end("<p>Updated catalogue: 24 boxes.</p>");
        } else {
          response.writeHead(302, { Location: "https://unreturned.example.com/other" });
          response.end();
        }
      } else if (request.url === "/redirect") {
        response.writeHead(302, { Location: "https://unreturned.example.com/other" });
        response.end();
      } else {
        response.writeHead(503);
        response.end();
      }
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    const tools = input.messages.filter((message: { role: string }) => message.role === "tool");
    const second = input.messages.find((message: { role: string }) => message.role === "user").content.includes("Second conversation");
    const third = input.messages.find((message: { role: string }) => message.role === "user").content.includes("Third conversation");
    const call = (name: string, args: object) => ({
      id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
    });
    let calls = [];
    if (second) {
      if (!tools.length) calls = [call("web_read", { sourceId })];
    } else if (third) {
      if (!tools.length) calls = [call("web_search", { query: "Public office supplies catalogue" })];
    } else if (!tools.length) {
      calls = [call("web_search", { query: "Public office supplies catalogue" })];
    } else if (tools.length === 1) {
      calls = [call("web_search", { query: "Public office supplies details" })];
    } else if (tools.length === 2) {
      const results = JSON.parse(tools[0].content).discovered;
      sourceId = results[0].sourceId;
      expect(JSON.parse(tools[1].content).discovered[0].sourceId).toBe(sourceId);
      calls = [
        call("web_read", { sourceId }),
        call("web_read", { sourceId: results[1].sourceId }),
        call("web_read", { sourceId: results[2].sourceId }),
        call("web_read", { sourceId: results[4].sourceId }),
        call("web_read", { sourceId: url("unreturned") }),
        call("web_read", { sourceId }),
        call("web_read", { sourceId }),
      ];
    } else if (tools.length === 9) {
      const results = JSON.parse(tools[0].content).discovered;
      const firstRead = JSON.parse(tools[2].content).readId;
      const secondRead = JSON.parse(tools[7].content).readId;
      calls = [
        call("cite_source", { sourceId, readId: firstRead, reference: "Actual catalogue: 12 boxes." }),
        call("cite_source", { sourceId, readId: secondRead, reference: "The updated catalogue lists 24 boxes." }),
        call("cite_source", { sourceId, reference: "Missing read identity." }),
        call("cite_source", { sourceId, readId: JSON.parse(tools[8].content).readId, reference: "Blocked read." }),
        call("cite_source", { sourceId: results[1].sourceId, readId: JSON.parse(tools[3].content).readId, reference: "Failed read." }),
        call("cite_source", { sourceId: results[3].sourceId, readId: firstRead, reference: "Mismatched source." }),
      ];
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      id: randomUUID(), model: "z-ai/glm-5.3-flash-20260826",
      usage: { prompt_tokens: 200, completion_tokens: 100, cost: 0.0000014 },
      choices: [{ finish_reason: calls.length ? "tool_calls" : "stop", message: calls.length ? { tool_calls: calls }
        : { content: `Catalogue checked. [[source:${sourceId}]]` } }],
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
    const fixtureOrigin = await listen(fixture);
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", fixtureOrigin);
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const requested = new URL(input instanceof Request ? input.url : String(input));
      if (requested.hostname === "127.0.0.1") return fetch(input, init);
      expect(requested.hostname).toBe("api.search.brave.com");
      if (requested.searchParams.get("q") === "Public search connection check") return Response.json({ type: "search" });
      return Response.json({ web: { results: [
        { title: "Actual catalogue", url: url("catalogue"), description: "Search excerpt only" },
        { title: "Failed page", url: url("failed") },
        { title: "Redirected page", url: url("redirect") },
        { title: "Unread page", url: url("unread") },
        { title: "Unavailable destination", url: "https://restricted.example.com/catalogue" },
      ] } });
    });
    vi.spyOn(dns, "lookup").mockImplementation(async hostname => [{
      address: hostname === publicHost ? "93.184.216.34" : "127.0.0.1", family: 4,
    }]);
    vi.spyOn(https, "request").mockImplementation((destination, options, callback) => {
      expect(new URL(String(destination)).hostname).toBe(publicHost);
      expect(options.method).toBe("GET");
      expect(options.agent).toBe(false);
      options.lookup(publicHost, {}, (error, address) => {
        expect(error).toBeNull();
        expect(address).toBe("93.184.216.34");
      });
      return localRequest(fixtureOrigin + new URL(String(destination)).pathname, { method: "GET", headers: options.headers }, callback);
    });
    const directory = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Research public business catalogues.", openRouterKey: "fixture" });
    setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    const origin = await listen(server);
    const read = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    const post = (route: string, body: object) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const submit = async (text: string) => {
      const chat = randomUUID(), id = randomUUID();
      const base = "/api/agents/alpha/conversations";
      expect((await post(base, { id: chat })).status).toBe(200);
      expect((await post(`${base}/${chat}/messages`, { id, text, workMode: "files" })).status).toBe(202);
      return { chat, job: `worker-chat-${id}`, messages: `${base}/${chat}`, context: `/api/agents/alpha/context?conversation=${chat}` };
    };
    expect((await post("/api/connectors", { action: "connect-brave", key: "fixture-brave-key", approved: true })).status).toBe(200);
    expect((await post("/api/connectors", { action: "save-research", enabled: true, dailyLimit: 5 })).status).toBe(200);
    const first = await submit("Read public office supplies catalogues.");
    await vi.waitFor(() => expect(pageRequests).toEqual(["/catalogue"]), { timeout: 8000 });
    const pending = (await read(first.context)).sourceEvidence;
    expect(pending.sources[0]).toMatchObject({ sourceId, agentId: "alpha", conversationId: first.chat, jobId: first.job, attempts: [{ status: "pending" }] });
    browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1199, height: 789 }, reducedMotion: "reduce" });
    let loseContext = false;
    await page.context().route("**/*", route => {
      const target = new URL(route.request().url());
      if (target.href === url("catalogue")) return route.fulfill({ contentType: "text/plain", body: "Public catalogue fixture" });
      if (target.origin !== origin || (loseContext && target.pathname.endsWith("/context"))) return route.abort();
      return route.continue();
    });
    await page.goto(`${origin}/agents?bot=alpha&chat=${first.chat}`);
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("tab", { name: "Sources" }).click();
    const panel = page.getByRole("tabpanel", { name: "Sources" });
    await panel.getByRole("button", { name: /Actual catalogue.*Access outcome unconfirmed/ }).waitFor();
    release();
    await vi.waitFor(async () => expect((await read(first.messages)).messages[0].state).toBe("succeeded"), { timeout: 8000 });
    const evidence = (await read(first.context)).sourceEvidence;
    expect(evidence.sources).toHaveLength(5);
    expect(evidence.sources[0].discoveries).toHaveLength(2);
    expect(evidence.sources.map(source => source.attempts.map(attempt => attempt.status))).toEqual([
      ["read", "read", "blocked", "cited", "cited", "blocked", "blocked"], ["failed", "blocked"], ["blocked"], ["blocked"], ["blocked"],
    ]);
    expect(evidence.sources[0].attempts[0].excerpt).toContain("Actual catalogue: 12 boxes.");
    expect(evidence.sources[0].attempts[0].excerpt).not.toContain("not visible");
    expect(evidence.sources[0].attempts[1].excerpt).toContain("Updated catalogue: 24 boxes.");
    expect(evidence.sources[0].attempts[3].readId).toBe(evidence.sources[0].attempts[0].id);
    expect(evidence.sources[0].attempts[4].readId).toBe(evidence.sources[0].attempts[1].id);
    expect(evidence.unassociated).toMatchObject([{ sourceId: null, status: "blocked" }]);
    expect(pageRequests).toEqual(["/catalogue", "/failed", "/redirect", "/catalogue", "/catalogue"]);
    const sourceButton = panel.getByRole("button", { name: /Actual catalogue.*Verified read.*Blocked.*2 references/ });
    await sourceButton.waitFor();
    expect(await sourceButton.count()).toBe(1);
    await sourceButton.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Source details" });
    await dialog.getByText("Actual catalogue: 12 boxes.", { exact: true }).first().waitFor();
    await dialog.getByText("The updated catalogue lists 24 boxes.", { exact: true }).waitFor();
    for (const attempt of evidence.sources[0].attempts.filter(attempt => attempt.status === "cited")) {
      await dialog.getByText(`Agent reference to page read #${attempt.readId}; claim not independently verified.`, { exact: true }).waitFor();
    }
    await dialog.getByText("Link from an earlier verified read. Latest access was blocked.", { exact: true }).waitFor();
    expect(await dialog.getByRole("link", { name: "Open website" }).count()).toBe(1);
    expect(await dialog.getByRole("link", { name: "Open website" }).getAttribute("href")).toBe(url("catalogue"));
    const [popup] = await Promise.all([page.waitForEvent("popup"), dialog.getByRole("link", { name: "Open website" }).click()]);
    await popup.waitForLoadState();
    expect(popup.url()).toBe(url("catalogue"));
    await popup.close();
    expect(await dialog.getByRole("link", { name: "View originating job" }).getAttribute("href")).toContain(`run=${first.job}`);
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Open agent context" }).click();
    await panel.getByRole("button", { name: /Redirected page.*Blocked/ }).click();
    expect(await dialog.getByRole("link", { name: "Open website" }).count()).toBe(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.keyboard.press("Escape");
    const inline = page.getByRole("button", { name: "Source: Actual catalogue", exact: true });
    await inline.click();
    await dialog.getByRole("heading", { name: "Actual catalogue" }).waitFor();
    await dialog.getByRole("button", { name: "Close" }).click();
    loseContext = true;
    await page.getByRole("button", { name: "Open agent context" }).click();
    await panel.getByText(/Current status unconfirmed/).waitFor();
    expect(await sourceButton.isVisible()).toBe(true);
    loseContext = false;
    const second = await submit("Second conversation");
    await vi.waitFor(async () => expect((await read(second.messages)).messages[0].state).toBe("succeeded"), { timeout: 8000 });
    expect((await read(second.context)).sourceEvidence).toMatchObject({ sources: [], unassociated: [{ sourceId: null, status: "blocked" }] });
    expect((await read(first.context)).sourceEvidence).toEqual(evidence);
    const third = await submit("Third conversation");
    await vi.waitFor(async () => expect((await read(third.messages)).messages[0].state).toBe("succeeded"), { timeout: 8000 });
    const otherScope = (await read(third.context)).sourceEvidence;
    expect(otherScope.sources[0].url).toBe(evidence.sources[0].url);
    expect(otherScope.sources[0].sourceId).not.toBe(sourceId);
    expect(otherScope.sources[0].attempts).toEqual([]);
    expect(pageRequests).toHaveLength(5);
    await page.goto(`${origin}/agents?bot=alpha&chat=${second.chat}`);
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("tab", { name: "Sources" }).click();
    await panel.getByText("No sources linked to this work.", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Source: Actual catalogue", exact: true }).count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open agent context" }).click();
    await page.getByRole("combobox", { name: "Work context" }).selectOption("agent");
    await sourceButton.waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1268, height: 789 });
    await page.goto(`${origin}/jobs/alpha/${first.job}`);
    await page.getByRole("link", { name: "Source: Actual catalogue", exact: true }).click();
    await dialog.getByRole("heading", { name: "Actual catalogue" }).waitFor();
    expect(await dialog.getByRole("link", { name: "Open website" }).getAttribute("href")).toBe(url("catalogue"));
  } finally {
    release();
    await browser?.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const instance of [server, fixture]) {
      await new Promise<void>(resolve => { instance.close(() => resolve()); instance.closeAllConnections(); });
    }
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);
