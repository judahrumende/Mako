import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { chromium } from "playwright";
import { createDashboardServer } from "../dashboard/server.js";
import { agentDirectory, createConfiguredAgent, stateFile, setUnattended } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { work } from "../agent/worker.js";
import { parallelHost } from "./fixtures/parallel-host.js";

parallelHost();

async function listen(server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No server address.");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

it("runs independent dashboard jobs at the same time and refuses a second manual start for one agent", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-parallel-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let active = 0;
  let requests = 0;
  const fixture = createServer(async (request, response) => {
    for await (const _chunk of request) { /* Consume the request. */ }
    active++;
    const number = ++requests;
    await wait;
    active--;
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      id: `fixture-${number}`, model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: "Confirmed draft." } }],
    }));
  });
  const server = createDashboardServer();
  const runs: Promise<Response>[] = [];
  try {
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", await listen(fixture));
    const origin = await listen(server);
    const start = (id: string, requestId: string) => fetch(`${origin}/api/agents/${id}/run`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, prompt: "Write a short research brief." }),
    });
    for (const id of ["alpha", "beta", "gamma", "delta", "epsilon"]) {
      await createConfiguredAgent({ id, name: id, instructions: "Draft only.", openRouterKey: "fixture" });
    }
    const first = randomUUID();
    const second = randomUUID();
    runs.push(start("alpha", first), start("beta", second));
    await vi.waitFor(() => expect(active).toBe(2), { timeout: 5000 });
    const snapshot = await (await fetch(`${origin}/api/jobs?group=active`)).json();
    expect(snapshot.jobs).toEqual(expect.arrayContaining([
      expect.objectContaining({ agentId: "alpha", id: `dashboard-${first}`, state: "running", fresh: true }),
      expect.objectContaining({ agentId: "beta", id: `dashboard-${second}`, state: "running", fresh: true }),
    ]));
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      await page.goto(`${origin}/jobs?group=active`);
      await page.getByRole("heading", { name: "Running", exact: true }).waitFor();
      for (const [agent, id] of [["alpha", first], ["beta", second]]) {
        const row = page.locator(`a[href="/jobs/${agent}/dashboard-${id}"]:has(.ws-status[data-tone=active])`);
        await row.waitFor();
        expect(await row.textContent()).toContain(agent);
      }
    } finally { await browser.close(); }
    expect((await start("alpha", randomUUID())).status).toBe(409);
    expect(requests).toBe(2);
    runs.push(start("gamma", randomUUID()), start("delta", randomUUID()));
    await vi.waitFor(() => expect(active).toBe(4), { timeout: 5000 });
    expect((await start("epsilon", randomUUID())).status).toBe(409);
    expect(requests).toBe(4);
    release();
    expect((await Promise.all(runs)).map(response => response.status)).toEqual([200, 200, 200, 200]);
    expect(await (await start("alpha", first)).json()).toEqual({ id: `dashboard-${first}`, state: "succeeded" });
    expect(requests).toBe(4);
  } finally {
    release();
    await Promise.allSettled(runs);
    await close(server);
    await close(fixture);
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("automatically dispatches independent opted-in workers with separate paid reservations", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-parallel-paid-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const actualFetch = globalThis.fetch;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let entered = 0;
  let active = 0;
  let fallbackCalls = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.href === "https://api.openai.com/v1/responses/input_tokens") return Response.json({ input_tokens: 40 });
    if (url.href !== "https://api.openai.com/v1/responses") throw new Error("Unexpected fixture operation.");
    if (new Headers(init?.headers).get("Authorization") === "Bearer fixture") {
      fallbackCalls++;
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
        id: `fallback-${fallbackCalls}`, model: "gpt-6.2-sol", usage: { input_tokens: 40, output_tokens: 5 },
        output: [{ type: "message", content: [{ type: "output_text", text: "Confirmed fallback work." }] }],
      } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    }
    active++;
    const number = ++entered;
    await wait;
    active--;
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: `response-${number}`, model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Confirmed work." }] }],
    } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  });
  const server = createDashboardServer();
  try {
    privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-key", checkedAt: Date.now() }));
    privateWrite("chatgpt-session.json", JSON.stringify({
      clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture",
      refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3600_000, checkedAt: Date.now(),
      refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
    }));
    const directories = await Promise.all(["alpha", "beta"].map(id =>
      createConfiguredAgent({ id, name: id, instructions: "Draft only.", provider: "openai" })));
    for (const directory of directories) {
      setUnattended(directory, { monthlyLimitNanos: 1_029_000, maxRequestNanos: 1_029_000 });
      const db = createDatabase(stateFile(directory));
      try {
        new JobStore(db.raw).enqueue("Another task.", Date.now() + 1_000);
      } finally { db.close(); }
    }
    const origin = await listen(server);
    await vi.waitFor(() => expect(active).toBe(2), { timeout: 6000 });
    for (const directory of directories) {
      const db = createDatabase(stateFile(directory));
      try {
        const jobs = new JobStore(db.raw);
        expect(jobs.running()?.id).toBe("initial-review");
        expect(jobs.next()?.prompt).toBe("Another task.");
        expect(db.raw.prepare("SELECT job_id, status, reserved_cost_nanos FROM provider_usage").all()).toEqual([
          { job_id: "initial-review", status: "pending", reserved_cost_nanos: 1_029_000 },
        ]);
      } finally { db.close(); }
    }
    const response = await actualFetch(`${origin}/api/agents`);
    expect(await response.json()).toMatchObject({ totals: { running: 2 } });
    expect((await actualFetch(`${origin}/api/chatgpt/models`, {
      method: "POST", headers: { Origin: origin },
    })).status).toBe(409);
    expect((await actualFetch(`${origin}/api/agents/alpha/pause`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })).status).toBe(200);
    const setBusiness = (action: "pause" | "resume") => actualFetch(`${origin}/api/agents/alpha/${action}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ scope: "business" }),
    });
    expect((await setBusiness("pause")).status).toBe(200);
    expect(await (await actualFetch(`${origin}/api/agents/alpha`)).json()).toMatchObject({
      state: "running", pauses: { agent: true, business: true },
    });
    release();
    await vi.waitFor(async () => {
      const alpha = await (await actualFetch(`${origin}/api/agents/alpha`)).json();
      const beta = await (await actualFetch(`${origin}/api/agents/beta`)).json();
      expect(alpha.jobs).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "initial-review", state: "needs_review" }),
        expect.objectContaining({ prompt: "Another task.", state: "queued" }),
      ]));
      expect(beta.jobs).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "initial-review", state: "succeeded" }),
        expect.objectContaining({ prompt: "Another task.", state: "queued", error: "OpenAI API monthly spending limit reached." }),
      ]));
    }, { timeout: 6000 });
    expect((await setBusiness("resume")).status).toBe(200);
    expect((await actualFetch(`${origin}/api/agents/alpha/resume`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
    })).status).toBe(200);
    expect(await (await actualFetch(`${origin}/api/agents/alpha`)).json()).toMatchObject({
      state: "paused", reviews: [{ id: "initial-review", state: "needs_review" }],
      pauses: { agent: false, business: false },
    });
    expect(entered).toBe(2);
    expect(fallbackCalls).toBe(0);
    for (const directory of directories) {
      const db = createDatabase(stateFile(directory));
      try {
        expect(db.raw.prepare("SELECT job_id, status, cost_nanos FROM provider_usage WHERE provider='openai'").all()).toEqual([
          { job_id: "initial-review", status: "actual", cost_nanos: 7500 },
        ]);
        const fallback = db.raw.prepare("SELECT fallback_reason, cost_nanos FROM provider_usage WHERE provider='chatgpt'").all();
        expect(fallback).toEqual([]);
      } finally { db.close(); }
    }
  } finally {
    release();
    await close(server);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("serializes shared ChatGPT refresh without serializing the resulting model requests", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-parallel-refresh-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const actualFetch = globalThis.fetch;
  let releaseRefresh!: () => void;
  let releaseResponses!: () => void;
  const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });
  const responseGate = new Promise<void>(resolve => { releaseResponses = resolve; });
  let refreshes = 0;
  let responses = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.href === "https://auth.openai.com/api/accounts/oauth/token") {
      refreshes++;
      expect(new URLSearchParams(String(init?.body)).get("refresh_token")).toBe("old-fixture");
      await refreshGate;
      return Response.json({ access_token: "new-fixture", refresh_token: "rotated-fixture",
        expires_in: 3600, token_type: "Bearer", scope: "resource.invoke chatgpt.tokens.use.direct" });
    }
    if (url.href !== "https://api.openai.com/v1/responses") throw new Error("Unexpected fixture operation.");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer new-fixture");
    const id = ++responses;
    await responseGate;
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: `response-${id}`, model: "gpt-6.2-sol", usage: { input_tokens: 40, output_tokens: 5 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Confirmed draft." }] }],
    } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  });
  const server = createDashboardServer();
  const runs: Promise<Response>[] = [];
  try {
    privateWrite("chatgpt-session.json", JSON.stringify({
      clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture",
      refreshToken: "old-fixture", idToken: "fixture", expiresAt: 0, checkedAt: Date.now(),
      refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
    }));
    const origin = await listen(server);
    for (const id of ["alpha", "beta"]) {
      await createConfiguredAgent({ id, name: id, instructions: "Draft only.", provider: "chatgpt" });
      runs.push(actualFetch(`${origin}/api/agents/${id}/run`, {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: randomUUID(), prompt: "Write a short research brief." }),
      }));
    }
    await vi.waitFor(async () => {
      expect(await (await actualFetch(`${origin}/api/agents`)).json()).toMatchObject({ totals: { running: 2 } });
      expect(refreshes).toBe(1);
      expect(responses).toBe(0);
    }, { timeout: 5000 });
    releaseRefresh();
    await vi.waitFor(() => expect(responses).toBe(2), { timeout: 5000 });
    expect(refreshes).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(home, "chatgpt-session.json"), "utf8")).refreshToken).toBe("rotated-fixture");
    releaseResponses();
    expect(await Promise.all(runs.map(async run => (await run).json()))).toEqual([
      expect.objectContaining({ state: "succeeded" }), expect.objectContaining({ state: "succeeded" }),
    ]);
  } finally {
    releaseRefresh();
    releaseResponses();
    await Promise.allSettled(runs);
    await close(server);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it("excludes concurrent use of one capped OpenRouter key without blocking another key", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-parallel-keys-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
  const actualFetch = globalThis.fetch;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const keys: (string | null)[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.href === "https://openrouter.ai/api/v1/key") return Response.json({ data: { limit: 1, limit_remaining: 1 } });
    if (url.href !== "https://openrouter.ai/api/v1/chat/completions") throw new Error("Unexpected fixture operation.");
    keys.push(new Headers(init?.headers).get("Authorization"));
    const number = keys.length;
    await gate;
    return Response.json({
      id: `fixture-${number}`, model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: "Confirmed draft." } }],
    });
  });
  const server = createDashboardServer();
  const runs: Promise<Response>[] = [];
  try {
    const origin = await listen(server);
    const post = (id: string, route: string, value: unknown) => actualFetch(`${origin}/api/agents/${id}/${route}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(value),
    });
    const start = (id: string, requestId = randomUUID()) => post(id, "run", { requestId, prompt: "Write a short research brief." });
    for (const id of ["alpha", "beta", "gamma"]) {
      await createConfiguredAgent({ id, name: id, instructions: "Draft only.", openRouterKey: id === "gamma" ? "other-fixture" : "shared-fixture" });
    }
    const betaDirectory = agentDirectory("beta");
    setUnattended(betaDirectory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    const betaDb = createDatabase(stateFile(betaDirectory));
    const betaJobs = new JobStore(betaDb.raw);
    const queued = betaJobs.enqueue("Prepare a report.");
    betaDb.close();
    const betaRun = randomUUID();
    runs.push(post("alpha", "test-model", { provider: "openrouter", key: "shared-fixture" }));
    await vi.waitFor(() => expect(keys).toEqual(["Bearer shared-fixture"]), { timeout: 5000 });
    const busy = await start("beta", betaRun);
    expect(busy.status).toBe(409);
    expect(await busy.json()).toEqual({ error: "Provider key is in use. No new job started." });
    expect(await work("beta", true)).toMatchObject({ state: "busy" });
    const waiting = createDatabase(stateFile(betaDirectory));
    try {
      const jobs = new JobStore(waiting.raw);
      expect(jobs.recent()).toEqual([expect.objectContaining({ id: queued, state: "queued", attempts: 0 })]);
      expect(jobs.pauseReason()).toBeUndefined();
      expect(waiting.raw.prepare("SELECT * FROM provider_usage").all()).toEqual([]);
    } finally { waiting.close(); }
    runs.push(start("gamma"));
    await vi.waitFor(() => expect(keys).toEqual(["Bearer shared-fixture", "Bearer other-fixture"]), { timeout: 5000 });
    release();
    expect((await Promise.all(runs)).map(response => response.status)).toEqual([200, 200]);
    expect(await (await start("beta", betaRun)).json()).toEqual({ id: `dashboard-${betaRun}`, state: "succeeded" });
    expect(await work("beta", true)).toMatchObject({ jobId: queued, state: "succeeded" });
    const completed = createDatabase(stateFile(betaDirectory));
    try {
      expect(completed.raw.prepare("SELECT job_id, status, reserved_cost_nanos, cost_nanos FROM provider_usage ORDER BY rowid").all()).toEqual([
        { job_id: `dashboard-${betaRun}`, status: "actual", reserved_cost_nanos: null, cost_nanos: 1400 },
        { job_id: queued, status: "actual", reserved_cost_nanos: 1_000_000, cost_nanos: 1400 },
      ]);
    } finally { completed.close(); }
    expect(await (await start("alpha")).json()).toMatchObject({ state: "failed" });
    const alphaDirectory = agentDirectory("alpha");
    setUnattended(alphaDirectory, { dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
    const alphaDb = createDatabase(stateFile(alphaDirectory));
    try {
      const jobs = new JobStore(alphaDb.raw);
      const id = jobs.enqueue("Prepare a report.");
      expect(await work("alpha", true)).toMatchObject({ jobId: id, state: "queued" });
      expect(jobs.pauseReason()).toBe("Provider key could not be assigned to this agent.");
      expect(alphaDb.raw.prepare("SELECT job_id FROM provider_usage").all()).toEqual([{ job_id: null }]);
    } finally { alphaDb.close(); }
    expect(keys).toEqual(["Bearer shared-fixture", "Bearer other-fixture", "Bearer shared-fixture", "Bearer shared-fixture"]);
  } finally {
    release();
    await Promise.allSettled(runs);
    await close(server);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
