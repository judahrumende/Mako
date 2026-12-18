import { createServer, get as httpGet } from "node:http";
import { randomUUID } from "node:crypto";
import { JobStore } from "../state/jobs.js";
import { createConfiguredAgent, loadAgent, setUnattended, stateFile } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { chromium, webkit } from "playwright";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { withFinance } from "../manual-finance.js";
import { fleetPaused, pauseFleet } from "../state/fleet-state.js";
import { parallelHostForTest } from "./fixtures/parallel-host.js";

describe("local agent dashboard server", () => {
  const servers: ReturnType<typeof createDashboardServer>[] = [];
  const originalHome = process.env.ARCHIPELAGO_HOME;
  const testHome = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-dashboard-"));
  process.env.ARCHIPELAGO_HOME = testHome;

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    })));
    fs.rmSync(path.join(testHome, "agents"), { recursive: true, force: true });
    fs.rmSync(path.join(testHome, "manual-finance.db"), { force: true });
    for (const file of ["operating-mandate.db", "health-chatgpt.json", "health-openai.json"]) {
      fs.rmSync(path.join(testHome, file), { force: true });
    }
  });

  async function startServer() {
    process.env.ARCHIPELAGO_HOME = testHome;
    const server = createDashboardServer();
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local TCP address");
    return `http://127.0.0.1:${address.port}`;
  }

  async function fixtureAgent(origin: string, payload: object) {
    const saved = process.env.ARCHIPELAGO_FIXTURE_URL;
    process.env.ARCHIPELAGO_FIXTURE_URL = "http://127.0.0.1:1";
    try {
      return await fetch(`${origin}/api/agents`, { method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    } finally {
      if (saved === undefined) delete process.env.ARCHIPELAGO_FIXTURE_URL;
      else process.env.ARCHIPELAGO_FIXTURE_URL = saved;
    }
  }

  function allowLoopbackFetchOnly() {
    const localFetch = fetch;
    vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const target = new URL(input instanceof Request ? input.url : input);
      if (target.hostname !== "127.0.0.1") throw new Error(`Unexpected outbound request: ${target.hostname}`);
      return localFetch(input, init);
    });
  }

  it("serves the real fleet Home, empty state, agent page, and localhost API", async () => {
    const origin = await startServer();
    const page = await fetch(origin);
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(html).toContain('aria-label="Main navigation"');
    expect(html).toContain("/workspace-pages.js");
    expect(html).not.toContain("Cloud office");

    const directory = await fetch(`${origin}/agents`, { redirect: "manual" });
    expect(directory.status).toBe(200);
    expect(await directory.text()).toContain('href="/agents" aria-current="page"');

    const setup = await fetch(`${origin}/agents/new/chief-of-staff`);
    expect(await setup.text()).toContain('name="openRouterKey"');
    const finance = await fetch(`${origin}/finance?tab=goals`);
    expect(await finance.text()).toContain('id="revenue-settings"');
    expect(await (await fetch(`${origin}/api/jobs`)).json()).toEqual({ jobs: [], partial: [], next: null });

    const agentPage = await fetch(`${origin}/agents?agent=fieldnotes`);
    expect(agentPage.status).toBe(200);
    expect(await agentPage.text()).toContain("/agent.js");

    const favicon = await fetch(`${origin}/favicon.svg`);
    expect(favicon.status).toBe(200);
    expect(favicon.headers.get("content-type")).toContain("image/svg+xml");

    const overviewResponse = await fetch(`${origin}/api/agents`);
    expect(overviewResponse.status).toBe(200);
    expect(await overviewResponse.json()).toEqual({
      agents: [],
      totals: { count: 0, running: 0, queued: 0, monthTokens: 0, todayTokens: 0, callsThisMonth: 0 },
      finances: { grossCents: 0, netCents: 0, spentCents: 0, paidCount: 0 },
    });
  });

  it("pauses and resumes fleet dispatch durably from the owner dashboard", async () => {
    const origin = await startServer();
    const route = `${origin}/api/fleet/pause`;
    const setPause = (body: unknown) => fetch(route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    pauseFleet(false);
    try {
      expect(await (await fetch(route)).json()).toEqual({ paused: false });
      expect((await setPause({ paused: "true" })).status).toBe(400);
      const first = await setPause({ paused: true });
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ paused: true });
      expect(fleetPaused()).toBe(true);
      expect(await (await setPause({ paused: true })).json()).toEqual({ paused: true });
      expect(await (await fetch(route)).json()).toEqual({ paused: true });
      pauseFleet(false);
      expect(await (await fetch(route)).json()).toEqual({ paused: false });
      pauseFleet(true);
      expect(await (await setPause({ paused: false })).json()).toEqual({ paused: false });
      expect(fleetPaused()).toBe(false);
    } finally {
      pauseFleet(false);
    }
  });

  it("keeps independent Business, agent and fleet pauses across dashboard restarts", async () => {
    let origin = await startServer();
    for (const id of ["alpha", "beta", "chief-of-staff"]) {
      await createConfiguredAgent({ id, name: id, instructions: "Check a report.", openRouterKey: "test-key" });
    }
    const change = (path: string, body: object) => fetch(`${origin}/api/${path}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    }).then(response => response.status);
    const detail = (id: string) => fetch(`${origin}/api/agents/${id}`).then(response => response.json());
    try {
      expect(await change("agents/alpha/pause", { scope: "business" })).toBe(200);
      expect(await detail("alpha")).toMatchObject({ state: "paused", pauses: { business: true, agent: false } });
      expect(await change("agents/chief-of-staff/pause", { scope: "business" })).toBe(400);
      expect(await change("agents/alpha/resume", { scope: "unknown" })).toBe(400);
      expect(await change("agents/alpha/pause", {})).toBe(200);
      expect(await change("fleet/pause", { paused: true })).toBe(200);
      await new Promise<void>(resolve => servers.pop()!.close(() => resolve()));
      origin = await startServer();
      expect(await detail("alpha")).toMatchObject({ pauses: { fleet: true, business: true, agent: true } });
      expect(await change("fleet/pause", { paused: false })).toBe(200);
      expect(await detail("beta")).toMatchObject({ state: "idle" });
      for (let i = 0; i < 2; i++) expect(await change("agents/alpha/resume", {})).toBe(200);
      expect(await detail("alpha")).toMatchObject({ state: "paused", pauses: { business: true, agent: false } });
      expect(await change("agents/alpha/resume", { scope: "business" })).toBe(200);
      expect(await detail("alpha")).toMatchObject({ state: "idle" });
      const db = new Database(path.join(testHome, "agents/alpha/state.db"));
      try {
        const jobs = new JobStore(db);
        jobs.pause("Paused by operator.");
        jobs.pause("Provider unavailable.");
      } finally { db.close(); }
      expect(await detail("alpha")).toMatchObject({ pauses: { agent: true, recovery: "Provider unavailable." } });
      for (let i = 0; i < 2; i++) expect(await change("agents/alpha/resume", {})).toBe(200);
      expect(await detail("alpha")).toMatchObject({ state: "paused", pauses: { agent: false, recovery: "Provider unavailable." } });
      expect(await change("agents/alpha/resume", { scope: "recovery" })).toBe(200);
      expect(await detail("alpha")).toMatchObject({ state: "idle" });
    } finally { pauseFleet(false); }
  });

  it("shows each active pause and keeps the other controls usable on agent details", async () => {
    const origin = await startServer();
    await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Check work.", openRouterKey: "test-key" });
    const browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
    try {
      const page = await browser.newPage({ viewport: { width: 320, height: 600 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(4000);
      await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      const control = (name: string) => page.getByRole("button", { name, exact: true });
      await page.goto(`${origin}/agents?agent=alpha`);
      await control("Pause Business").press("Enter");
      await control("Resume Business").waitFor();
      expect(await control("Resume Business").evaluate(node => document.activeElement === node)).toBe(true);
      page.once("dialog", dialog => dialog.accept());
      await control("Pause future jobs").press("Enter");
      await control("Resume jobs").waitFor();
      pauseFleet(true);
      await page.evaluate(() => localStorage.setItem("archipelago.theme", "light"));
      await page.reload();
      await page.getByText("Paused: fleet, agent, Business", { exact: true }).waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.setViewportSize({ width: 1440, height: 900 });
      await control("Resume Business").click();
      await page.getByText("Paused: fleet, agent", { exact: true }).waitFor();
      await page.route("**/api/agents/alpha/resume", route => route.abort());
      await control("Resume jobs").click();
      await page.getByText(/Pause change unconfirmed/).waitFor();
      expect(await control("Resume jobs").isVisible()).toBe(true);
    } finally {
      pauseFleet(false);
      await browser.close();
    }
  }, 30_000);

  it("requires both saved AI connections for a guided Autopilot launch", async () => {
    const origin = await startServer();
    const launch = (mandateRevision = 1) => fetch(`${origin}/api/agents`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "chief-of-staff", name: "Chief of Staff", instructions: "Review business opportunities.",
        provider: "openai", launchAutopilot: true, mandateRevision }),
    });
    pauseFleet(true);
    try {
      expect((await launch()).status).toBe(409);
      privateWrite("chatgpt-session.json", JSON.stringify({
        clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture",
        refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3_600_000, checkedAt: Date.now(),
        refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
      }));
      expect((await launch()).status).toBe(409);
      expect((await (await fetch(`${origin}/api/agents`)).json()).agents).toEqual([]);
      privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
      const unfunded = await launch();
      expect(unfunded.status).toBe(409);
      expect(await unfunded.json()).toMatchObject({ issue: "budget", rejection: true });
      expect((await fetch(`${origin}/api/payments`, {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "budget", seedCents: 0, reserveCents: 1000, reinvestPercent: 100, minimumReturnPercent: 200 }),
      })).status).toBe(200);
      const unmandated = await launch();
      expect(unmandated.status).toBe(409);
      expect(await unmandated.json()).toMatchObject({ issue: "mandate", rejection: true });
      const policy = await (await fetch(`${origin}/api/operating-mandate`)).json();
      const terms = Object.fromEntries(Object.entries(policy.fields).map(([key, field]) =>
        [key, (field as { options: unknown[] }).options[0]]));
      Object.assign(terms, { research: true, openAi: true, monthlyUsdCents: 1000 });
      const confirmation = await fetch(`${origin}/api/operating-mandate`, {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true, expectedRevision: 0, policyVersion: policy.policyVersion, terms }),
      });
      expect(confirmation.status).toBe(200);
      const noProof = await launch();
      expect(noProof.status).toBe(409);
      expect(await noProof.json()).toMatchObject({ issue: "connections", rejection: true });
      const { connectionEvidence } = await import("../connection-evidence.js");
      connectionEvidence("chatgpt", "fixture", "fixture", "fixture@example.com", "fixture", "fixture").record("verified");
      connectionEvidence("openai", "fixture").record("rejected");
      expect((await launch()).status).toBe(409);
      connectionEvidence("openai", "fixture").record("verified");
      const changed = await launch(2);
      expect(changed.status).toBe(409);
      expect(await changed.json()).toMatchObject({ issue: "mandate", rejection: true });
      const clock = vi.spyOn(Date, "now");
      const now = Date.now();
      try {
        clock.mockReturnValue(now + 16 * 60_000);
        const stale = await launch();
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({ issue: "connections", rejection: true });
      } finally { clock.mockRestore(); }
      expect((await launch()).status).toBe(201);
      expect((await launch()).status).toBe(409);
      const db = new Database(stateFile(path.join(testHome, "agents", "chief-of-staff")), { readonly: true });
      try {
        const jobs = new JobStore(db, false);
        expect(jobs.get("initial-review")?.state).toBe("queued");
      } finally {
        db.close();
      }
    } finally {
      pauseFleet(false);
      fs.rmSync(path.join(testHome, "chatgpt-session.json"), { force: true });
      fs.rmSync(path.join(testHome, "openai-connection.json"), { force: true });
    }
  });

  it("rejects cross-origin writes and unsupported methods", async () => {
    const origin = await startServer();
    for (const route of [
      "/api/agents", "/api/agents/alpha/run", "/api/chief/conversations", "/api/agents/alpha/conversations", "/api/fleet/pause",
      "/api/connectors", "/api/chatgpt/sign-in", "/api/chatgpt/models", "/api/openai",
      "/api/growth", "/api/sales", "/api/onlinepay", "/api/sandbox-checkout",
      "/api/usd-revenue-goals", "/api/revenue-goals", "/api/work", "/api/payments", "/api/payments/alpha",
    ]) {
      const crossOrigin = await fetch(origin + route, {
        method: "POST",
        headers: { Origin: "http://attacker.example", "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(crossOrigin.status, route).toBe(403);
    }
    for (const route of [
      "/api/chief/overview", "/api/agents/alpha/conversations", "/api/connectors", "/api/chatgpt", "/api/openai", "/api/fleet/pause",
      "/api/growth", "/api/sales", "/api/onlinepay", "/api/work", "/api/payments", "/api/jobs?title=report",
      "/api/workspace-sidebar/jobs", "/api/agents/alpha/context", "/api/agents/alpha/workspace",
      "/auth/callback", "/auth/gmail/callback",
    ]) {
      const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
        httpGet(origin + route, { headers: { Host: "example.com" } }, response => {
          response.resume();
          resolve(response.statusCode);
        }).on("error", reject);
      });
      expect(wrongHost, route).toBe(403);
    }

    const unsupported = await fetch(`${origin}/api/agents`, { method: "DELETE" });
    expect(unsupported.status).toBe(405);
    expect(unsupported.headers.get("allow")).toBe("GET, POST");

    const missing = await fetch(`${origin}/not-a-route`);
    expect(missing.status).toBe(404);
  });

  it("runs exactly one reviewed draft through the loopback fixture and keeps other jobs queued", async () => {
    const origin = await startServer();
    const post = (route: string, value: unknown, source = origin) => fetch(origin + route, {
      method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, body: JSON.stringify(value),
    });
    const pathPrefix = "/api/agents/draft-agent";
    expect((await fixtureAgent(origin, {
      id: "draft-agent", name: "Draft agent", instructions: "Use plain language.",
      openRouterKey: "fixture-openrouter",
    })).status).toBe(201);
    expect((await fetch(origin + "/run")).status).toBe(200);
    const payload = { requestId: randomUUID(), prompt: "Draft a short research brief." };
    expect((await post(pathPrefix + "/run", payload, "https://example.test")).status).toBe(403);
    const db = new Database(stateFile(path.join(testHome, "agents", "draft-agent")));
    const older = new JobStore(db).enqueue("An earlier queued job.", Date.now() - 1000);
    db.close();

    const calls: unknown[] = [];
    const fixture = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      calls.push(JSON.parse(raw));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        id: "fixture-draft", model: "z-ai/glm-5.3-flash-20260826",
        usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
        choices: [{ finish_reason: "stop", message: { content: "# A fixture research brief" } }],
      }));
    });
    await new Promise<void>(resolve => { fixture.listen(0, "127.0.0.1", resolve); });
    servers.push(fixture);
    const address = fixture.address();
    if (!address || typeof address === "string") throw new Error("No fixture address.");
    const prior = process.env.ARCHIPELAGO_FIXTURE_URL;
    const priorPaid = process.env.ARCHIPELAGO_ALLOW_PAID;
    process.env.ARCHIPELAGO_ALLOW_PAID = "1";
    process.env.ARCHIPELAGO_FIXTURE_URL = `http://127.0.0.1:${address.port}`;
    try {
      const result = await post(pathPrefix + "/run", payload);
      expect(result.status).toBe(200);
      const expected = { id: "dashboard-" + payload.requestId, state: "succeeded" };
      expect(await result.json()).toEqual(expected);
      expect(await (await post(pathPrefix + "/run", payload)).json()).toEqual(expected);
      expect((await post(pathPrefix + "/run", { ...payload, prompt: "Different task" })).status).toBe(409);
      expect(calls).toHaveLength(1);
      const exact = await (await fetch(`${origin}/api/jobs/draft-agent/${expected.id}`)).json();
      expect(exact).toMatchObject({ ...expected, output: "# A fixture research brief" });
      const all = await (await fetch(`${origin}/api/jobs?group=finished&agent=draft-agent`)).json();
      expect(all.jobs).toEqual([expect.objectContaining(expected)]);
      expect(all.jobs[0]).not.toHaveProperty("output");
      expect(all.jobs[0]).not.toHaveProperty("prompt");
      expect(calls[0]).toMatchObject({
        model: "z-ai/glm-5.3-flash", reasoning: { enabled: false },
        provider: { only: ["relace/fp4"], allow_fallbacks: false, max_price: { prompt: 0.0356, completion: 0.0815 } },
      });
      expect(calls[0]).not.toHaveProperty("tools");
      expect(JSON.stringify(calls[0])).toContain(payload.prompt);
      expect(JSON.stringify(calls[0])).not.toContain("An earlier queued job");
      const detail = await (await fetch(origin + pathPrefix)).json();
      expect(detail.jobs).toHaveLength(2);
      expect(detail.jobs).toEqual(expect.arrayContaining([
        expect.objectContaining({ ...expected, output: "# A fixture research brief" }),
        expect.objectContaining({ id: older, state: "queued" }),
      ]));
    } finally {
      if (prior === undefined) delete process.env.ARCHIPELAGO_FIXTURE_URL;
      else process.env.ARCHIPELAGO_FIXTURE_URL = prior;
      if (priorPaid === undefined) delete process.env.ARCHIPELAGO_ALLOW_PAID;
      else process.env.ARCHIPELAGO_ALLOW_PAID = priorPaid;
    }
  });

  it("reports provider readiness without contacting a model or starting a job", async () => {
    const origin = await startServer();
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", undefined);
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
    try {
      expect(await (await fetch(origin + "/api/run-readiness")).json()).toEqual({ enabled: false });
      const blocked = await fetch(origin + "/api/agents/fake/run", {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: randomUUID(), prompt: "Do not run." }),
      });
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toMatchObject({ issue: "providers-off" });
      vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
      expect(await (await fetch(origin + "/api/run-readiness")).json()).toEqual({ enabled: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("opens guided ChatGPT setup from each Classic creation entry point and existing proposals", async () => {
    const origin = await startServer();
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    allowLoopbackFetchOnly();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.setDefaultTimeout(5_000);
      await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      for (const selector of ["#add-agent", "#first-audit a", "#office-empty [data-action=setup]",
        "#directory-create", "#agent-sidebar [data-action=setup]"]) {
        await page.goto(`${origin}/classic`);
        await page.locator("#portfolio-content").waitFor();
        if (selector.startsWith("#agent-sidebar")) await page.locator("#open-sidebar").click();
        await page.locator(selector).click();
        await page.waitForURL("**/agents/new/chief-of-staff");
        await page.getByRole("heading", { name: "Set up your Chief of Staff" }).waitFor();
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${origin}/classic`);
      await page.locator("#portfolio-content").waitFor();
      await page.locator("#open-sidebar").click();
      await page.locator("#agent-sidebar [data-action=setup]").click();
      await page.waitForURL("**/agents/new/chief-of-staff");
      await page.getByRole("heading", { name: "Set up your Chief of Staff" }).waitFor();
      await page.setViewportSize({ width: 1440, height: 900 });
      expect((await (await fetch(`${origin}/api/agents`)).json()).agents).toEqual([]);
      const directory = await createConfiguredAgent({
        id: "chief-of-staff", name: "Legacy Chief", instructions: "Plan local work.", openRouterKey: "fixture-key",
      });
      const db = new Database(stateFile(directory));
      let proposal: string;
      try {
        proposal = new JobStore(db).enqueue("Propose a planner.");
        const output = `\`\`\`worker-proposal\n${JSON.stringify({ name: "Planner", instructions: "Draft plans." })}\n\`\`\``;
        db.prepare("UPDATE agent_jobs SET state='succeeded', output=? WHERE id=?").run(output, proposal);
      } finally { db.close(); }
      await page.goto(`${origin}/classic`);
      await page.locator("#agent-list").getByText("Legacy Chief", { exact: true }).waitFor();
      await page.locator("#add-agent").click();
      await page.getByRole("heading", { name: "What should your agent do?" }).waitFor();
      expect(new URL(page.url()).pathname).toBe("/agents/new");

      await page.goto(`${origin}/classic?workerProposal=${encodeURIComponent(proposal)}`);
      await page.waitForURL(`**/inbox/worker-proposals/${proposal}`);
      await page.getByRole("heading", { name: "Review suggested agent" }).waitFor();
      await page.getByRole("button", { name: "Use this plan" }).click();
      expect(await page.getByLabel("Agent name", { exact: true }).inputValue()).toBe("Planner");
      await page.getByRole("button", { name: "Continue to connection" }).click();
      await page.getByRole("heading", { name: "Connect ChatGPT" }).waitFor();
      expect(await page.getByLabel("OpenRouter API key").isVisible()).toBe(false);
    } finally {
      await browser.close();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("advertises the same authorized-work capability for Chief and legacy Workers", async () => {
    const origin = await startServer();
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
    vi.stubEnv("ARCHIPELAGO_SECRETS_DIR", undefined);
    vi.stubEnv("ARCHIPELAGO_KEY_CHIEF_OF_STAFF", undefined);
    vi.stubEnv("ARCHIPELAGO_KEY_ALPHA", undefined);
    allowLoopbackFetchOnly();
    const directories = await Promise.all(["chief-of-staff", "alpha"].map(id => createConfiguredAgent({
      id, name: id, instructions: "Draft local work.", openRouterKey: "fixture-key",
    })));
    async function expectCapability(authorized: boolean, modelAvailable: boolean) {
      const fleet = await (await fetch(`${origin}/api/agents`)).json();
      const chief = (await (await fetch(`${origin}/api/chief/overview`)).json()).composerModels;
      expect(chief).toMatchObject({ canAuthorizeWork: authorized, options: expect.arrayContaining([
        expect.objectContaining({ provider: "openrouter", state: modelAvailable ? "available" : "unavailable" }),
      ]) });
      expect(fleet.agents).toEqual(expect.arrayContaining(["chief-of-staff", "alpha"].map(id =>
        expect.objectContaining({ id, canAuthorizeWork: authorized }))));
    }
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      await expectCapability(false, true);
      browser = await chromium.launch();
      const page = await browser.newPage();
      await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      await page.goto(`${origin}/agents?bot=alpha`);
      const mode = page.getByLabel("Conversation work mode");
      await expect.poll(() => mode.inputValue()).toBe("text");
      expect(await mode.locator('option[value="files"]').isDisabled()).toBe(true);
      await browser.close();
      browser = undefined;
      for (const directory of directories) {
        fs.writeFileSync(path.join(directory, "agent.json"), JSON.stringify({ ...loadAgent(directory), unattended: undefined }));
      }
      await expectCapability(false, true);
      for (const directory of directories) {
        setUnattended(directory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
      }
      await expectCapability(true, true);
      vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
      await expectCapability(false, false);
      vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
      for (const directory of directories) fs.rmSync(path.join(directory, "credentials/openrouter.key"));
      await expectCapability(false, false);
      const secrets = path.join(testHome, "fixture-secrets");
      fs.mkdirSync(secrets, { mode: 0o700 });
      vi.stubEnv("ARCHIPELAGO_SECRETS_DIR", secrets);
      for (const directory of directories) {
        const key = path.join(secrets, loadAgent(directory).keyEnv);
        fs.writeFileSync(key, "fixture-key", { mode: 0o644 });
        fs.chmodSync(key, 0o644);
      }
      await expectCapability(false, false);
      for (const directory of directories) fs.chmodSync(path.join(secrets, loadAgent(directory).keyEnv), 0o600);
      await expectCapability(true, true);
      for (const directory of directories) setUnattended(directory, undefined);
      vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
      await expectCapability(true, true);
    } finally {
      await browser?.close();
      fs.rmSync(path.join(testHome, "fixture-secrets"), { recursive: true, force: true });
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("requires a connected capped API for authorized work, without changing text model selections", async () => {
    const origin = await startServer();
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    allowLoopbackFetchOnly();
    pauseFleet(true);
    privateWrite("chatgpt-session.json", JSON.stringify({
      clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture-plan",
      refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3_600_000, checkedAt: Date.now(),
      refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
    }));
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      const directories = await Promise.all(["chief-of-staff", "alpha"].map(id => createConfiguredAgent({
        id, name: id, instructions: "Draft local work.", provider: "openai",
      })));
      await createConfiguredAgent({ id: "plan", name: "Plan only", instructions: "Draft local work.", provider: "chatgpt" });
      const db = new Database(stateFile(directories[1]!));
      const historical = new JobStore(db).enqueueOnce("reviewed-job", "Draft local work", "Historical result");
      db.close();
      browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
      const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const caption = page.locator(".agents-job-action .agents-next-provider");
      async function expectCapability(authorized: boolean, apiAvailable: boolean, fallback = authorized) {
        const fleet = await (await fetch(`${origin}/api/agents`)).json();
        const chief = (await (await fetch(`${origin}/api/chief/overview`)).json()).composerModels;
        expect(chief).toMatchObject({
          defaultProvider: "chatgpt", defaultModel: "gpt-6.2-sol", canAuthorizeWork: authorized, fallbackAvailable: fallback,
          options: expect.arrayContaining([
            expect.objectContaining({ provider: "chatgpt", model: "gpt-6.2-sol", state: "available" }),
            expect.objectContaining({ provider: "openai", model: "gpt-6-luna", state: apiAvailable ? "available" : "unavailable" }),
          ]),
        });
        expect(fleet.agents).toEqual(expect.arrayContaining([
          ...["chief-of-staff", "alpha"].map(id => expect.objectContaining({ id, canAuthorizeWork: authorized })),
          expect.objectContaining({ id: "plan", canAuthorizeWork: false }),
        ]));
        const detail = await (await fetch(`${origin}/api/agents/alpha`)).json();
        expect(detail).toMatchObject({ nextProvider: "chatgpt", nextModel: "gpt-6.2-sol",
          nextJob: { provider: "openai", model: "gpt-6-luna", unavailableReason: apiAvailable ? null : expect.any(String) } });
      }
      await expectCapability(false, false);
      await page.goto(`${origin}/agents?bot=alpha&run=${historical}`);
      await page.locator(".agents-job-answer").getByText("Historical result", { exact: true }).waitFor();
      expect(await page.locator(".agents-job-action").count()).toBe(0);
      privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-api", checkedAt: Date.now() }));
      await expectCapability(true, true);
      expect(await page.locator(".agents-job-answer").textContent()).toBe("Historical result");
      await page.goto(`${origin}/agents?bot=alpha&new=1`);
      const mode = page.getByLabel("Conversation work mode");
      await caption.getByText("Text reply · gpt-6.2-sol · ChatGPT plan", { exact: true }).waitFor();
      await mode.selectOption("files");
      await caption.getByText("Authorized work · gpt-6-luna · OpenAI API", { exact: true }).waitFor();
      await page.setViewportSize({ width: 390, height: 789 });
      fs.rmSync(path.join(testHome, "openai-connection.json"), { force: true });
      await caption.getByText("Authorized work · gpt-6-luna · OpenAI API · Unavailable", { exact: true }).waitFor();
      expect(await caption.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-api", checkedAt: Date.now() }));
      await mode.selectOption("text");
      await caption.getByText("Text reply · gpt-6.2-sol · ChatGPT plan", { exact: true }).waitFor();
      vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
      expect((await (await fetch(`${origin}/api/chief/overview`)).json()).composerModels)
        .toMatchObject({ canAuthorizeWork: false, fallbackAvailable: false, options: expect.arrayContaining([
          expect.objectContaining({ provider: "chatgpt", state: "unavailable" }),
          expect.objectContaining({ provider: "openai", state: "unavailable" }),
        ]) });
      expect((await (await fetch(`${origin}/api/agents`)).json()).agents).toEqual(expect.arrayContaining(["chief-of-staff", "alpha", "plan"].map(id =>
        expect.objectContaining({ id, canAuthorizeWork: false }))));
      vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
      for (const directory of directories) setUnattended(directory, undefined);
      await expectCapability(false, true, false);
      const assignment = { method: 1, plan: 1, revision: "fixture", procedure: "Draft locally.", lessons: [], workerCapUsdCents: 0 };
      for (const directory of directories) {
        fs.writeFileSync(path.join(directory, "agent.json"), JSON.stringify({ ...loadAgent(directory),
          businessAssignment: assignment, unattended: { maxRequestNanos: 20_000_000 } }));
      }
      await expectCapability(false, false);
    } finally {
      await browser?.close();
      fs.rmSync(path.join(testHome, "chatgpt-session.json"), { force: true });
      fs.rmSync(path.join(testHome, "openai-connection.json"), { force: true });
      pauseFleet(false);
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("looks up exact owner admission receipts without inference access or peer identity", async () => {
    const origin = await startServer();
    const post = (route: string, value: unknown) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(value),
    });
    const read = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
    pauseFleet(true);
    try {
      for (const id of ["chief-of-staff", "alpha", "beta"]) {
        expect((await post("/api/agents", { id, name: id, instructions: "Draft locally.", openRouterKey: "fixture" })).status).toBe(201);
      }
      const chief = "/api/chief/conversations";
      const alpha = "/api/agents/alpha/conversations";
      const beta = "/api/agents/beta/conversations";
      const selected = randomUUID();
      expect((await post(alpha, { id: selected })).status).toBe(200);
      const request = { id: randomUUID(), text: "  Exact draft instructions.\nKeep whitespace.  ", workMode: "files" };
      const worker = { ...request, id: randomUUID() };
      const response = await post(`${chief}/messages`, request);
      expect(response.status).toBe(202);
      const accepted = await response.json();
      expect((await post(`${alpha}/${selected}/messages`, worker)).status).toBe(202);
      expect(await (await post(`${chief}/messages`, request)).json()).toEqual(accepted);
      expect((await post(`${alpha}/${selected}/messages`, { ...worker, text: "Different" })).status).toBe(400);

      vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
      expect(await read(`${chief}/messages/${request.id}`)).toEqual({
        status: "accepted", ...accepted, text: request.text, workMode: "files", modelSelection: null,
        route: { kind: "automatic", contextConversationId: null },
      });
      expect(await read(`${alpha}/messages/${worker.id}`)).toEqual({
        status: "accepted", id: worker.id, conversationId: selected, text: worker.text, workMode: "files",
        modelSelection: null, route: { kind: "selected", conversationId: selected },
      });
      for (const path of [`${beta}/messages/${worker.id}`, `${chief}/messages/${worker.id}`,
        `${alpha}/messages/${request.id}`, `${alpha}/messages/${randomUUID()}`]) {
        expect(await read(path)).toEqual({ status: "absent" });
      }
      expect((await fetch(`${origin}/api/agents/missing/conversations/messages/${request.id}`)).status).not.toBe(200);
      const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
        httpGet(origin + `${chief}/messages/${request.id}`, { headers: { Host: "example.com" } }, response => {
          response.resume();
          resolve(response.statusCode);
        }).on("error", reject);
      });
      expect(wrongHost).toBe(403);
      const blocked = await post(`${chief}/messages`, request);
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toMatchObject({ rejection: true });
      expect((await read(`${chief}/${accepted.conversationId}`)).messages).toMatchObject([{ id: request.id, state: "queued" }]);
      expect((await read(`${alpha}/${selected}`)).messages).toMatchObject([{ id: worker.id, state: "queued" }]);
    } finally {
      pauseFleet(false);
      vi.unstubAllEnvs();
    }
  });

  it("preserves the Chief and Worker conversation aliases' method and origin contracts", async () => {
    const origin = await startServer();
    const chief = "/api/chief/conversations";
    const worker = "/api/agents/chief-of-staff/conversations";
    const chat = randomUUID();
    const message = randomUUID();
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
    pauseFleet(true);
    try {
      expect((await fixtureAgent(origin, { id: "chief-of-staff", name: "Chief", instructions: "Draft locally.", openRouterKey: "fixture" })).status).toBe(201);
      const send = (route: string, method: string, body?: unknown, allowed = true) => fetch(origin + route, {
        method, headers: { Origin: allowed ? origin : "http://localhost:1", "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const [route, method, expected] of [
        [chief, "PUT", 404], [worker, "PUT", 405],
        [`${chief}/messages/${message}`, "POST", 404], [`${worker}/messages/${message}`, "POST", 405],
        [`${chief}/${chat}/messages`, "GET", 404], [`${worker}/${chat}/messages`, "GET", 405],
      ] as const) {
        expect((await send(route, method)).status, `${method} ${route}`).toBe(expected);
      }
      for (const alias of [chief, worker]) {
        expect((await send(alias, "POST", { id: chat }, false)).status).toBe(403);
        expect((await send(alias, "POST", { id: chat })).status).toBe(200);
        const bad = await send(`${alias}/${chat}/messages`, "POST", { id: "bad", text: "Draft." });
        expect(bad.status).toBe(400);
        expect(await bad.json()).toMatchObject({ rejection: true, error: "Invalid conversation or message ID." });
      }
      const chiefList = await (await fetch(origin + chief)).json();
      const workerList = await (await fetch(origin + worker)).json();
      expect(chiefList).not.toHaveProperty("canSend");
      expect(workerList).toMatchObject({ ...chiefList, canSend: true, paused: true });
      expect((await send(`${chief}/${chat}/messages`, "POST", { id: message, text: "Draft." })).status).toBe(202);
      expect(await (await fetch(`${origin}${chief}/messages/${message}`)).json())
        .toEqual(await (await fetch(`${origin}${worker}/messages/${message}`)).json());
    } finally {
      pauseFleet(false);
      vi.unstubAllEnvs();
    }
  });

  it("keeps Chief conversations and live work durable without repeating a provider request", async () => {
    const origin = await startServer();
    const post = (route: string, value: unknown) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(value),
    });
    expect((await fixtureAgent(origin, {
      id: "chief-of-staff", name: "Chief of Staff", instructions: "Use plain language.", openRouterKey: "fixture-chief",
    })).status).toBe(201);
    const home = await fetch(origin, { redirect: "manual" });
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("/workspace-pages.js");
    const conversationId = randomUUID();
    const messageId = randomUUID();
    const route = `/api/chief/conversations/${conversationId}`;
    const read = async () => (await fetch(origin + route)).json();
    expect((await post("/api/chief/conversations", { id: conversationId })).status).toBe(200);
    let release!: () => void;
    const deferred = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const fixture = createServer(async (request, response) => {
      for await (const _chunk of request) {}
      calls++;
      await deferred;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        id: "fixture-chief-conversation", model: "z-ai/glm-5.3-flash-20260826",
        usage: { prompt_tokens: 40, completion_tokens: 8, cost: 0.0000014 },
        choices: [{ finish_reason: "stop", message: { content: "A confirmed fixture response." } }],
      }));
    });
    await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
    servers.push(fixture);
    const address = fixture.address();
    if (!address || typeof address === "string") throw new Error("No fixture address.");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
    try {
      pauseFleet(true);
      const payload = { id: messageId, text: "What is happening today? ".padEnd(4000, "x") };
      expect((await post(route + "/messages", payload)).status).toBe(202);
      expect((await post(route + "/messages", payload)).status).toBe(202);
      expect((await post(route + "/messages", { ...payload, text: "Different owner request" })).status).toBe(400);
      expect((await read()).messages).toEqual([expect.objectContaining({ id: messageId, jobId: `chief-chat-${messageId}`, state: "queued" })]);
      pauseFleet(false);
      await vi.waitFor(async () => {
        expect((await read()).messages[0]).toMatchObject({
          state: "running", fresh: true, execution: "fresh",
          activity: expect.arrayContaining([expect.objectContaining({ label: "Waiting for response" })]),
        });
      }, { timeout: 6000 });
      const started = (await read()).messages[0];
      expect(started.startedAt).toEqual(expect.any(Number));
      expect(started.finishedAt).toBeNull();
      const runningOverview = await (await fetch(origin + "/api/chief/overview")).json();
      expect(runningOverview.summary).toMatchObject({ running: 1, unconfirmed: 0, review: 0 });
      expect(await (await fetch(origin + "/api/agents")).json()).toMatchObject({
        agents: [expect.objectContaining({ id: "chief-of-staff", unresolvedUsage: 1, usageReviewCount: 0 })],
      });
      expect(runningOverview.attention).toEqual([]);
      expect(runningOverview.active[0]).toMatchObject({
        id: started.jobId, execution: "fresh", lastEventAt: expect.any(Number),
      });
      await vi.waitFor(async () => {
        const observed = (await read()).messages[0];
        expect(observed.lastObservedAt).toBeGreaterThan(started.lastObservedAt);
        expect(observed.lastEventAt).toBe(started.lastEventAt);
      }, { timeout: 6500, interval: 150 });
      release();
      await vi.waitFor(async () => {
        expect((await read()).messages[0]).toMatchObject({ state: "succeeded", output: "A confirmed fixture response.",
          startedAt: started.startedAt, finishedAt: expect.any(Number), execution: "inactive", fresh: false });
      }, { timeout: 6000 });
      expect(await (await fetch(origin + "/api/chief/overview")).json()).toMatchObject({
        summary: { running: 0, completed: 1, failed: 0, historyComplete: true },
        recent: [expect.objectContaining({ id: started.jobId, finishedAt: expect.any(Number) })],
      });
      expect((await post(route + "/messages", payload)).status).toBe(202);
      expect(calls).toBe(1);
      expect((await post("/api/chief/profile", { name: "Alex", avatar: "sage", description: "Business priorities", preference: "Concise" })).status).toBe(200);
      expect(await (await fetch(origin + "/api/chief/overview")).json()).toMatchObject({
        profile: { name: "Alex", avatar: "sage" }, conversations: [expect.objectContaining({ id: conversationId })],
      });
      expect(await (await fetch(origin + "/api/agents/chief-of-staff")).json()).toMatchObject({ name: "Alex" });
      expect((await read()).messages).toHaveLength(1);
      expect((await fetch(`${origin}/api/jobs/chief-of-staff/chief-chat-${messageId}`).then(response => response.json())).prompt).toBe(payload.text);
      expect((await post("/api/chief/conversations", { id: conversationId, archive: true })).status).toBe(200);
      expect(await (await fetch(origin + "/api/chief/overview")).json()).toMatchObject({
        conversations: [], archivedConversations: [expect.objectContaining({ id: conversationId })],
      });
      expect((await post("/api/chief/conversations", { id: conversationId, archive: false })).status).toBe(200);
    } finally {
      pauseFleet(false);
      release();
      vi.unstubAllEnvs();
    }
  }, 15000);

  it("persists independent Worker chats, dispatches exact instructions, and resumes queued work after restart", async () => {
    let restoreHostCapacity: (() => void) | undefined;
    let origin = await startServer();
    const post = (route: string, value: unknown) => fetch(origin + route, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(value),
    });
    const read = async (route: string) => {
      const response = await fetch(origin + route);
      expect(response.status).toBe(200);
      return response.json();
    };
    for (const [id, name] of [["chief-of-staff", "Chief"], ["alpha", "Alpha"], ["beta", "Private Beta"]]) {
      expect((await fixtureAgent(origin, {
        id, name, instructions: `Draft for ${name}.`, openRouterKey: `fixture-${id}`,
      })).status).toBe(201);
    }
    const alpha = "/api/agents/alpha/conversations";
    const beta = "/api/agents/beta/conversations";
    const chat = randomUUID(), peerChat = randomUUID(), anotherChat = randomUUID();
    const first = { id: randomUUID(), text: "  Alpha private instruction.\nKeep the whitespace.  " };
    const second = { id: randomUUID(), text: "Follow up using the previous result." };
    const peer = { id: randomUUID(), text: "Beta sensitive instruction." };
    const failed = { id: randomUUID(), text: "Return a rejected fixture response." };
    const supervisory = { id: randomUUID(), text: "Inspect the Worker conversations." };
    const calls: string[] = [];
    let releaseFirst!: () => void;
    const firstResponse = new Promise<void>(resolve => { releaseFirst = resolve; });
    const fixture = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      calls.push(raw);
      const number = calls.length;
      if (raw.includes("Draft for Alpha.") && !raw.includes(second.text) && raw.includes("Alpha private instruction.")) await firstResponse;
      if (raw.includes(failed.text) && !raw.includes(supervisory.text)) {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: { message: "Fixture request rejected." } }));
        return;
      }
      const answer = raw.includes(peer.text) ? "Beta private result." : raw.includes(second.text)
        ? "Alpha follow-up result." : "Alpha first result.";
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        id: `fixture-worker-${number}`, model: "z-ai/glm-5.3-flash-20260826",
        usage: { prompt_tokens: 60, completion_tokens: 10, cost: 0.0000014 },
        choices: [{ finish_reason: "stop", message: { content: answer } }],
      }));
    });
    await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
    const address = fixture.address();
    if (!address || typeof address === "string") throw new Error("No fixture address.");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", `http://127.0.0.1:${address.port}`);
    try {
      const dashboard = servers.pop()!;
      pauseFleet(true);
      expect((await post(alpha, { id: chat })).status).toBe(200);
      expect((await post(beta, { id: peerChat })).status).toBe(200);
      expect((await post(alpha, { id: anotherChat })).status).toBe(200);
      expect((await post(`${alpha}/${chat}/messages`, first)).status).toBe(202);
      expect((await post(`${alpha}/${chat}/messages`, first)).status).toBe(202);
      expect((await post(`${alpha}/${chat}/messages`, { ...first, text: "Different request." })).status).toBe(400);
      expect((await post(`${beta}/${peerChat}/messages`, peer)).status).toBe(202);
      const firstJob = `worker-chat-${first.id}`;
      expect(await read(`/api/jobs/alpha/${firstJob}`)).toMatchObject({ id: firstJob, prompt: first.text, state: "queued" });
      expect(await read(`/api/agents/alpha/context?conversation=${chat}`)).toMatchObject({
        available: true, conversation: { id: chat }, jobIds: [firstJob],
      });
      expect((await fetch(`${origin}${beta}/${chat}`)).status).toBe(400);
      expect(await read(`/api/agents/beta/context?conversation=${chat}`)).toMatchObject({ available: false, jobIds: [] });
      await new Promise<void>(resolve => { dashboard.close(() => resolve()); dashboard.closeAllConnections(); });
      restoreHostCapacity = parallelHostForTest();
      pauseFleet(false);
      origin = await startServer();
      await vi.waitFor(async () => {
        expect(await read(`${alpha}/${chat}`)).toMatchObject({
          messages: [expect.objectContaining({ id: first.id, state: "running", fresh: true })],
        });
        expect(await read(`${beta}/${peerChat}`)).toMatchObject({
          messages: [expect.objectContaining({ id: peer.id, state: "succeeded", output: "Beta private result." })],
        });
      }, { timeout: 7000 });
      expect((await post(`${alpha}/${chat}/messages`, second)).status).toBe(400);
      releaseFirst();
      await vi.waitFor(async () => {
        expect(await read(`${alpha}/${chat}`)).toMatchObject({
          messages: [expect.objectContaining({ ...first, jobId: firstJob, state: "succeeded", output: "Alpha first result." })],
        });
        expect(await read(`${beta}/${peerChat}`)).toMatchObject({
          messages: [expect.objectContaining({ ...peer, state: "succeeded", output: "Beta private result." })],
        });
      }, { timeout: 7000 });
      expect(await read(alpha)).toMatchObject({ conversations: expect.arrayContaining([
        expect.objectContaining({ id: chat, title: "Alpha private instruction.", origin: "owner", updatedAt: expect.any(Number) }),
        expect.objectContaining({ id: anotherChat, title: "New chat" }),
      ]) });
      expect(await read(`${alpha}/${anotherChat}`)).toMatchObject({ messages: [] });
      expect((await post(`${alpha}/${chat}/messages`, first)).status).toBe(202);
      expect((await post(`${alpha}/${chat}/messages`, second)).status).toBe(202);
      await vi.waitFor(async () => {
        expect(await read(`${alpha}/${chat}`)).toMatchObject({ messages: [
          expect.objectContaining({ id: first.id, output: "Alpha first result." }),
          expect.objectContaining({ id: second.id, output: "Alpha follow-up result." }),
        ] });
      }, { timeout: 7000 });
      expect(calls).toHaveLength(3);
      const alphaRequests = calls.filter(call => call.includes("Draft for Alpha."));
      expect(alphaRequests).toHaveLength(2);
      for (const call of alphaRequests) {
        expect(call).not.toContain("Private Beta");
        expect(call).not.toContain("Beta sensitive instruction.");
        expect(call).not.toContain('"tools"');
      }
      const followUp = JSON.parse(alphaRequests.find(call => call.includes(second.text))!);
      expect(JSON.stringify(followUp.messages)).toContain("Alpha first result.");
      expect(followUp.messages.at(-1).content).toContain(second.text);
      expect(JSON.parse(alphaRequests.find(call => !call.includes(second.text))!).messages.at(-1).content).toContain(first.text);
      expect((await post(`${alpha}/${anotherChat}/messages`, failed)).status).toBe(202);
      const chiefChat = randomUUID();
      expect((await post("/api/chief/conversations", { id: chiefChat })).status).toBe(200);
      expect((await post(`/api/chief/conversations/${chiefChat}/messages`, supervisory)).status).toBe(202);
      await vi.waitFor(async () => {
        expect(await read(`${alpha}/${anotherChat}`)).toMatchObject({
          messages: [expect.objectContaining({ id: failed.id, state: "failed", error: expect.any(String) })],
        });
        expect(await read(`/api/chief/conversations/${chiefChat}`)).toMatchObject({
          messages: [expect.objectContaining({ id: supervisory.id, state: "succeeded" })],
        });
      }, { timeout: 7000 });
      const chiefRequest = calls.find(call => call.includes(supervisory.text));
      expect(chiefRequest).toContain("Alpha follow-up result.");
      expect(chiefRequest).toContain("Beta private result.");
      const newChatRequest = calls.find(call => call.includes(failed.text) && call.includes("Draft for Alpha."));
      expect(newChatRequest).not.toContain("Alpha first result.");
      expect(newChatRequest).not.toContain("Beta sensitive instruction.");
    } finally {
      pauseFleet(false);
      restoreHostCapacity?.();
      releaseFirst();
      fixture.closeAllConnections();
      await new Promise<void>(resolve => fixture.close(() => resolve()));
      vi.unstubAllEnvs();
    }
  }, 20_000);

  it("checks the exact office save in storage without applying it again", async () => {
    const origin = await startServer();
    const base = origin + "/api/agents";
    const headers = { Origin: origin, "Content-Type": "application/json" };
    expect((await fixtureAgent(origin, {
      id: "save-check", name: "Save check", instructions: "Wait.", openRouterKey: "test-key",
    })).status).toBe(201);
    const db = new Database(stateFile(path.join(testHome, "agents", "save-check")));
    try {
      const jobs = new JobStore(db);
      const id = jobs.enqueue("Confirm only this job.");
      db.prepare("UPDATE agent_jobs SET state = 'needs_review' WHERE id = ?").run(id);
      db.prepare(`INSERT INTO provider_usage (attempt_id, started_at, job_id, purpose, model, status)
        VALUES ('fixture-charge', '', ?, 'agent_turn', 'fixture', 'unresolved')`).run(id);
      async function check(action: string, target: string, expected: string) {
        const params = new URLSearchParams({ action, target, expected });
        return (await fetch(`${base}/save-check/office-save?${params}`)).json();
      }
      expect(await check("review", id, "succeeded")).toEqual({ status: "pending" });
      expect(await check("reconcile", "fixture-charge", "120")).toEqual({ status: "pending" });
      expect(jobs.get(id)?.state).toBe("needs_review");
      expect(db.prepare("SELECT count(*) FROM usage_reconciliations").pluck().get()).toBe(0);
      expect((await fetch(base + "/save-check/review", { method: "POST", headers,
        body: JSON.stringify({ jobId: id, state: "succeeded" }) })).status).toBe(200);
      expect((await fetch(base + "/save-check/reconcile", { method: "POST", headers,
        body: JSON.stringify({
          attemptId: "fixture-charge", statementLine: "fixture-statement-line", costNanos: 120,
        }) })).status).toBe(200);
      expect(await check("review", id, "succeeded")).toEqual({ status: "saved" });
      expect(await check("review", id, "failed")).toEqual({ status: "unknown" });
      expect(await check("reconcile", "fixture-charge", "120")).toEqual({ status: "saved" });
      expect(await check("reconcile", "fixture-charge", "999")).toEqual({ status: "unknown" });
      expect(db.prepare("SELECT count(*) FROM usage_reconciliations").pluck().get()).toBe(1);
    } finally {
      db.close();
    }
  });

  it("creates an idle agent with only a private OpenRouter key", async () => {
    const origin = await startServer();
    const retired = await fetch(`${origin}/api/agents`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "research", name: "Research", instructions: "Summarize source material.",
        openRouterKey: "test-openrouter",
      }),
    });
    expect(retired.status).toBe(400);
    expect((await retired.json()).error).toContain("New agents use ChatGPT");
    const response = await fixtureAgent(origin, {
      id: "research", name: "Research", instructions: "Summarize source material.", openRouterKey: "test-openrouter",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "research", name: "Research" });
    const detail = await fetch(`${origin}/api/agents/research`);
    expect(await detail.json()).toMatchObject({ providerChain: ["openrouter"], jobs: [], state: "idle" });
    const payment = (body: object, requestOrigin = origin) => fetch(`${origin}/api/payments/research`, {
      method: "POST",
      headers: { Origin: requestOrigin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const bank = { action: "bank", name: "Owner", bsb: "032-001", accountNumber: "123456" };
    expect((await payment(bank, "http://other.example")).status).toBe(403);
    expect((await payment({ ...bank, bsb: "invalid" })).status).toBe(400);
    expect((await payment(bank)).status).toBe(200);
    const directory = path.join(testHome, "agents", "research");
    const credential = path.join(directory, "credentials", "openrouter.key");
    expect(fs.readdirSync(path.dirname(credential))).toEqual(["openrouter.key"]);
    expect(fs.statSync(credential).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(credential, "utf8")).toBe("test-openrouter");
    expect(fs.readFileSync(path.join(directory, "agent.json"), "utf8")).not.toContain("test-openrouter");
    const overview = async () => (await fetch(`${origin}/api/agents`)).json();
    expect(await overview()).toMatchObject({ agents: [{ id: "research", earnings: "not-earning" }] });

    const offer = { action: "issue", id: "order-1", recipient: "Customer", amountAud: "2.50", prompt: "Draft a report", optedIn: true };
    expect((await payment(offer)).status).toBe(200);
    const deposit = { action: "confirm", id: offer.id, amount: "2.50", date: "2025-01-01", statementId: "statement-1" };
    expect((await payment(deposit)).status).toBe(400);
    expect((await payment({ ...deposit, confirmed: true })).status).toBe(200);
    expect((await payment({ ...deposit, confirmed: true })).status).toBe(200);
    expect(await overview()).toMatchObject({
      agents: [{ id: "research", earnings: "earning" }],
      finances: { grossCents: 250, netCents: 250, spentCents: 0, paidCount: 1 },
    });
    withFinance(finance => finance.propose({
      id: "research:fixture", agent: "research", merchant: "Data", checkout: "https://example.com",
      reason: "Needed for the report", amountCents: 100, expectedRevenueCents: 300,
    }));
    const date = Date.parse("2025-01-01T00:00:00Z");
    const [confirmed] = withFinance(finance => finance.receipts("research"));
    if (!confirmed) throw new Error("Fixture deposit missing.");
    const day = Math.floor(confirmed.receivedAt / 86_400_000);
    expect(withFinance(finance => finance.receiptTrend(day, day + 1))).toEqual([{ day, cents: 250, count: 1 }]);
    const trend = await (await fetch(`${origin}/api/finance-receipts-trend?days=7`)).json();
    expect(trend.points).toHaveLength(7);
    expect(trend.points.every((point: { cents: number }) => point.cents === 0)).toBe(true);
    expect((await fetch(`${origin}/api/finance-receipts-trend?days=200`)).status).toBe(400);
    const financeDays = await (await fetch(`${origin}/api/finance-calendar?start=${date - 86_400_000}&end=${date + 86_400_000}`)).json();
    expect(financeDays).toMatchObject({ records: [{ agent: "research", kind: "deposit", amountCents: 250 }], more: false });
    expect((await fetch(`${origin}/api/finance-calendar?start=0&end=1`)).status).toBe(400);
    const notifications = `${origin}/api/purchase-notifications`;
    expect(await (await fetch(notifications)).json()).toEqual({ pending: [{
      id: "research:fixture", agent: "research", merchant: "Data", amountCents: 100,
      createdAt: expect.any(Number), reason: "Needed for the report", currency: "AUD", href: "/agents?agent=research#money",
    }] });
    expect((await payment({ action: "approved", id: "research:fixture" })).status).toBe(400);
    expect((await payment({ action: "declined", id: "research:fixture" })).status).toBe(200);
    expect(await (await fetch(notifications)).json()).toEqual({ pending: [] });
  });

  it("keeps an existing agent visible and asks for OpenRouter without reusing its retired credential", async () => {
    const origin = await startServer();
    const response = await fixtureAgent(origin, { id: "existing", name: "Existing", instructions: "Wait.", openRouterKey: "retired-key" });
    expect(response.status).toBe(201);
    const directory = path.join(testHome, "agents", "existing");
    const file = path.join(directory, "agent.json");
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    delete config.unattended;
    config.providerChain = ["retired-provider"];
    const oldConfig = JSON.stringify(config);
    fs.writeFileSync(file, oldConfig);
    const credentials = path.join(directory, "credentials");
    fs.renameSync(path.join(credentials, "openrouter.key"), path.join(credentials, "retired-provider.key"));
    const db = new Database(stateFile(directory));
    const job = new JobStore(db).enqueue("Preserve this queued job.");
    db.close();

    vi.stubEnv(config.keyEnv, "retired-external-key");
    vi.stubEnv("ARCHIPELAGO_SECRETS_DIR", credentials);
    fs.writeFileSync(path.join(credentials, config.keyEnv), "retired-external-file", { mode: 0o600 });
    try {
      const detail = await (await fetch(`${origin}/api/agents/existing`)).json();
      expect(detail).toMatchObject({
        providerChain: ["openrouter"],
        missingPrimaryKey: "openrouter",
        credentials: [{ provider: "openrouter", source: "managed", configured: false }],
        jobs: [{ id: job, state: "queued" }],
      });
      expect(fs.readFileSync(file, "utf8")).toBe(oldConfig);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reports an uncertain model test without retrying or exposing provider details", async () => {
    const origin = await startServer();
    const headers = { Origin: origin, "Content-Type": "application/json" };
    const created = await fixtureAgent(origin, { id: "probe", name: "Probe", instructions: "Wait.", openRouterKey: "test-key" });
    expect(created.status).toBe(201);
    const localFetch = fetch;
    let providerCalls = 0;
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(origin + "/")) return localFetch(input, init);
      if (url === "https://openrouter.ai/api/v1/key") {
        return Response.json({ data: { limit: 1, limit_remaining: 1 } });
      }
      if (url !== "https://openrouter.ai/api/v1/chat/completions") {
        throw new Error("Unexpected endpoint.");
      }
      providerCalls++;
      return new Response("private provider detail", { status: 503 });
    });
    try {
      const result = await localFetch(`${origin}/api/agents/probe/test-model`, {
        method: "POST", headers, body: JSON.stringify({ provider: "openrouter", key: "" }),
      });
      expect(result.status).toBe(400);
      expect(await result.json()).toEqual({
        error: "The model test result could not be confirmed.", issue: "model-test-unconfirmed",
      });
      expect(providerCalls).toBe(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  afterAll(() => {
    if (originalHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = originalHome;
    fs.rmSync(testHome, { recursive: true, force: true });
  });
});
