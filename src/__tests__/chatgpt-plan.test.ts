import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chromium, webkit, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createDashboardServer, dashboardLaunchUrl } from "../dashboard/server.js";
import { createDatabase } from "../state/database.js";
import { work } from "../agent/worker.js";
import { setUnattended } from "../local-config.js";

describe.sequential("approved provider fallback and saved model selection", () => {
  type PlanAttempt = {
    provider?: string;
    requestedModel?: string;
    reportedModel?: string;
    status?: string;
    costNanos?: number | null;
    reservedCostNanos?: number;
    fallbackReason?: string;
    [key: string]: unknown;
  };
  type PlanJob = { id: string; output?: string; state?: string; attempts: PlanAttempt[] };
  type PlanDetail = { jobs: PlanJob[]; unattended: boolean };
  type PlanFixture = {
    page: Page;
    context: BrowserContext;
    origin: string;
    directory: string;
    sessionPath: string;
    finalPlan: string;
    actualFetch: typeof fetch;
    detail: () => Promise<PlanDetail>;
    waitForJob: (id: string, state: string) => Promise<PlanJob>;
    finishStream: () => void;
    planModels: string[];
    getPrimaryCalls: () => number;
    getCalls: () => number;
    setAlternateAvailable: (value: boolean) => void;
    removedModelCatalogRequested: () => boolean;
    releaseRemovedModelCatalog: () => void;
  };
  let fixture: PlanFixture | undefined;
  let renewed: PlanJob | undefined;
  let phaseOneSucceeded = false;
  let cleanup: (() => Promise<void>) | undefined;

  it("renders durable final plan without losing answer identity, focus, or scroll", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-chatgpt-"));
    vi.stubEnv("ARCHIPELAGO_HOME", home);
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
    vi.stubEnv("ARCHIPELAGO_OPEN_BROWSER", "1");
    const server = createDashboardServer();
    let browser: Browser | undefined;
    let finishInitial = () => {};
    let finishStream = () => {};
    let releaseRemovedModelCatalog = () => {};
    cleanup = async () => {
      finishInitial();
      finishStream();
      releaseRemovedModelCatalog();
      try {
        const closed = await Promise.allSettled([
          browser?.close(),
          new Promise<void>((resolve, reject) => {
            if (!server.listening) return resolve();
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
          }),
        ]);
        const failure = closed.find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        fs.rmSync(home, { recursive: true, force: true });
      }
    };
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const actualFetch = globalThis.fetch;
    let authorization: URL;
    let calls = 0;
    let primaryCalls = 0;
    let refreshes = 0;
    let accessToken = "fixture-access";
    let alternateAvailable = true;
    const removedModelCatalogGate = new Promise<void>(resolve => { releaseRemovedModelCatalog = resolve; });
    let removedModelCatalogRequested = false;
    const planModels: string[] = [];
    const streamGate = new Promise<void>(resolve => { finishStream = resolve; });
    const initialGate = new Promise<void>(resolve => { finishInitial = resolve; });
    const provisionalPlan = `${Array.from({ length: 12 }, (_, i) => `Draft section ${i + 1}.`).join("\n\n")}\n\n[Checklist source](https://example.com/checklist) ${"Review the recorded work and check the next task. ".repeat(48)}`;
    const finalPlan = `${provisionalPlan}The Luna fixture plan`;
    const clientId = "oaiapp_fixture";
    const scope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const idToken = () => {
      const head = encode({ alg: "RS256", kid: "test" });
      const body = encode({ iss: "https://auth.openai.com", aud: clientId, nonce: authorization.searchParams.get("nonce"),
        exp: Date.now() / 1000 + 600, sub: "fixture-account", email: "fixture@example.com" });
      return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
    };
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "127.0.0.1") return actualFetch(input, init);
      if (url.href === "https://auth.openai.com/api/accounts/oauth/token") {
        const params = new URLSearchParams(String(init?.body));
        expect(params.get("client_id")).toBe(clientId);
        if (params.get("grant_type") === "refresh_token") {
          expect(params.get("refresh_token")).toBe("fixture-refresh");
          refreshes++;
          accessToken = "fixture-renewed";
          return Response.json({ access_token: "fixture-renewed", refresh_token: "fixture-rotated",
            expires_in: 3600, scope, token_type: "Bearer" });
        }
        expect(createHash("sha256").update(params.get("code_verifier")!).digest("base64url")).toBe(authorization.searchParams.get("code_challenge"));
        expect(params.get("redirect_uri")).toBe(authorization.searchParams.get("redirect_uri"));
        accessToken = "fixture-access";
        return Response.json({ access_token: "fixture-access", refresh_token: "fixture-refresh", id_token: idToken(),
          expires_in: 3600, scope, token_type: "Bearer" });
      }
      if (url.href === "https://auth.openai.com/.well-known/openid-configuration") {
        return Response.json({ jwks_uri: "https://auth.openai.com/.well-known/jwks.json" });
      }
      if (url.href === "https://auth.openai.com/.well-known/jwks.json") {
        return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test" }] });
      }
      const headers = new Headers(init?.headers);
      if (headers.get("Authorization") === "Bearer fixture-api-key") {
        if (url.href === "https://api.openai.com/v1/models/gpt-6-luna") return Response.json({ id: "gpt-6-luna" });
        if (url.href === "https://api.openai.com/v1/responses/input_tokens") return Response.json({ input_tokens: 40 });
        if (url.href === "https://api.openai.com/v1/responses") {
          primaryCalls++;
          const payload = JSON.parse(String(init?.body));
          expect(payload).toMatchObject({ model: "gpt-6-luna", store: false, stream: true, max_output_tokens: 2048 });
          if (primaryCalls === 1) await initialGate;
          if (primaryCalls === 4) throw new Error("Connection interrupted after dispatch");
          const finished = `data: ${JSON.stringify({ type: "response.completed", response: {
            id: `resp-luna-${primaryCalls}`, model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
            output: [{ type: "message", content: [{ type: "output_text", text: primaryCalls === 3 ? finalPlan : "The Luna fixture plan" }] }],
          } })}\n\n`;
          if (primaryCalls === 3) {
            const encoder = new TextEncoder();
            return new Response(new ReadableStream({
              start(controller) {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: provisionalPlan })}\n\n`));
                void streamGate.then(() => { controller.enqueue(encoder.encode(finished)); controller.close(); });
              },
            }), { headers: { "Content-Type": "text/event-stream" } });
          }
          return new Response(finished, { headers: { "Content-Type": "text/event-stream" } });
        }
      }
      expect(headers.get("Authorization")).toBe(`Bearer ${accessToken}`);
      if (url.href === "https://api.openai.com/v1/models") {
        if (!alternateAvailable) {
          removedModelCatalogRequested = true;
          await removedModelCatalogGate;
        }
        return Response.json({ models: [
          { slug: "gpt-6.2-sol", visibility: "list" },
          ...(alternateAvailable ? [{ slug: "gpt-6-luna", visibility: "list" }] : []),
          { slug: "gpt-hidden-fixture", visibility: "hidden" },
        ] });
      }
      if (url.href === "https://api.openai.com/v1/responses") {
        calls++;
        const payload = JSON.parse(String(init?.body));
        expect(payload).toMatchObject({ model: calls <= 2 ? "gpt-6.2-sol" : "gpt-6-luna", store: false, stream: true });
        planModels.push(payload.model);
        expect(payload).not.toHaveProperty("max_output_tokens");
        expect(payload.input.some((item: { role: string }) => item.role === "developer")).toBe(true);
        expect(payload).not.toHaveProperty("tools");
        if (calls === 2 || calls === 4) return new Response("Rate limit", { status: 429 });
        return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
          id: `resp-fixture-${calls}`, model: payload.model, usage: { input_tokens: 40, output_tokens: 5 },
          output: [{ type: "message", content: [{ type: "output_text", text: "The plan fixture checklist" }] }],
        } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      throw new Error(`Unexpected outbound request to ${url.hostname}`);
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback listener.");
    const origin = `http://127.0.0.1:${address.port}`;
    const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
    browser = await engine.launch({ headless: true });
    const context = await browser.newContext({ reducedMotion: "reduce" });
    let page = await context.newPage();
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin === "https://auth.openai.com" && url.pathname === "/api/accounts/authorize") {
        authorization = url;
        expect(url.searchParams.get("client_id")).toBe("dynamic_agent_client");
        expect(url.searchParams.get("scope")).toBe(scope);
        const callback = new URL(url.searchParams.get("redirect_uri")!);
        callback.search = new URLSearchParams({ code: "fixture-code", state: url.searchParams.get("state")!, client_id: clientId }).toString();
        return route.fulfill({ status: 200, contentType: "text/html",
          body: `<!doctype html><script>addEventListener("load", () => setTimeout(() => location.replace(${JSON.stringify(callback.href)}), 0));</script>` });
      }
      return route.abort();
    });
    const launch = dashboardLaunchUrl(origin);
    expect(new URL(launch).origin).toBe("https://auth.openai.com");
    await page.goto(launch);
    await page.waitForURL(`${origin}/agents/new/chief-of-staff`);
    expect(dashboardLaunchUrl(origin)).toBe(origin);
    await page.getByRole("heading", { name: "Connect your AI" }).waitFor();
    await page.getByText("Connected as fixture@example.com · gpt-6.2-sol", { exact: false }).waitFor();
    await page.setViewportSize({ width: 390, height: 789 });
    await page.getByLabel("OpenAI API key").fill("fixture-api-key");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Check and save API key" }).click();
    await page.getByText("GPT-6 Luna access checked.", { exact: false }).waitFor();
    expect(await page.getByLabel("OpenAI API key").inputValue()).toBe("");
    expect(await page.evaluate(() => JSON.stringify(sessionStorage).includes("fixture-api-key"))).toBe(false);
    expect((await actualFetch(`${origin}/auth/callback?state=wrong&code=malformed`)).status).toBe(400);
    await page.getByRole("button", { name: "Continue to invest" }).click();
    expect(await page.getByLabel("Starting funds (AUD)").inputValue()).toBe("20.00");
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByRole("button", { name: "Continue with research only" }).click();
    await page.getByRole("button", { name: "Launch Mako" }).click();
    await page.waitForURL(`${origin}/chief?launch=1`);
    const initialReview = page.getByRole("region", { name: "Initial business review" });
    await expect.poll(() => initialReview.locator(".ws-run-label").textContent(), { timeout: 8_000 }).toMatch(/Working/);
    const directory = path.join(home, "agents/chief-of-staff");
    expect(fs.existsSync(path.join(directory, "credentials"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(directory, "agent.json"), "utf8"))).toMatchObject({
      providerChain: ["chatgpt", "openai"], monthlyLimitNanos: 10_000_000_000,
    });
    expect(fs.statSync(path.join(home, "openai-connection.json")).mode & 0o777).toBe(0o600);
    expect(await (await actualFetch(`${origin}/api/openai`)).json()).not.toHaveProperty("key");
    expect(fs.statSync(path.join(home, "chatgpt-session.json")).mode & 0o777).toBe(0o600);
    expect(await (await actualFetch(`${origin}/api/chatgpt`)).json()).not.toHaveProperty("accessToken");
    const detail = async (): Promise<PlanDetail> => (await actualFetch(`${origin}/api/agents/chief-of-staff`)).json();
    expect((await detail()).jobs).toEqual([expect.objectContaining({ id: "initial-review", state: "running" })]);
    const waitForJob = async (id: string, state: string): Promise<PlanJob> => {
      await expect.poll(async () => (await detail()).jobs.find((job: { id: string }) => job.id === id)?.state,
        { timeout: 8_000 }).toBe(state);
      const job = (await detail()).jobs.find(job => job.id === id);
      if (!job) throw new Error(`Job ${id} was not present after reaching ${state}.`);
      return job;
    };
    await expect.poll(() => primaryCalls, { timeout: 8_000 }).toBe(1);
    await page.close();
    finishInitial();
    const initial = await waitForJob("initial-review", "succeeded");
    expect(initial).toMatchObject({ output: "The Luna fixture plan", state: "succeeded" });
    expect(initial.attempts[0]).toMatchObject({ provider: "openai", inputTokens: 40, outputTokens: 5, costNanos: 7500, reservedCostNanos: 1_029_000 });
    expect((await detail()).unattended).toBe(true);
    page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(origin);
    await page.getByRole("heading", { name: "Home", level: 1 }).waitFor();
    await page.goto(`${origin}/chief?launch=1`);
    await page.getByRole("region", { name: "Initial business review" }).getByText("The Luna fixture plan").waitFor();
    expect(primaryCalls).toBe(1);
    const sendText = async (prompt: string) => {
      await page.goto(`${origin}/chief?new=1`);
      await page.getByLabel("Message your Chief of Staff").fill(prompt);
      await page.getByRole("button", { name: "Send message" }).click();
    };
    await sendText("Draft a checklist using the included plan.");
    await page.locator("#chief-history .chief-answer").getByText("The plan fixture checklist").waitFor();
    expect(await page.getByLabel("Conversation work mode").inputValue()).toBe("text");
    expect(await page.locator('#chief-work-mode option[value="files"]').isDisabled()).toBe(false);
    const initialChat = (await detail()).jobs.find(job => job.id.startsWith("chief-chat-"));
    if (!initialChat) throw new Error("The initial ChatGPT conversation job was not found.");
    expect(initialChat.attempts).toEqual([expect.objectContaining({ provider: "chatgpt", status: "actual", costNanos: null })]);
    expect(primaryCalls).toBe(1);
    expect(calls).toBe(1);
    await page.goto(`${origin}/chief?new=1`);
    const workMode = page.getByLabel("Conversation work mode");
    await expect.poll(() => workMode.inputValue()).toBe("text");
    await expect.poll(() => page.locator('#chief-work-mode option[value="files"]').isDisabled()).toBe(false);
    await workMode.selectOption("files");
    await page.getByLabel("Message your Chief of Staff").fill("Keep this authorized work draft.");
    await page.reload();
    await expect.poll(() => workMode.inputValue()).toBe("files");
    expect(await page.getByLabel("Message your Chief of Staff").inputValue()).toBe("Keep this authorized work draft.");
    expect(await page.locator("#chief-model-trigger").getAttribute("aria-label")).toContain("OpenAI API");
    await workMode.selectOption("text");
    const sessionPath = path.join(home, "chatgpt-session.json");
    const session = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
    fs.writeFileSync(sessionPath, JSON.stringify({ ...session, expiresAt: 0 }));
    await sendText("Draft another checklist when the plan rejects.");
    await page.locator("#chief-history .chief-answer").getByText("The Luna fixture plan").waitFor();
    const fallback = (await detail()).jobs.find(job => job.id.startsWith("chief-chat-") && job.attempts.length === 2);
    if (!fallback) throw new Error("The provider fallback conversation job was not found.");
    expect(fallback.attempts).toEqual([
      expect.objectContaining({ provider: "chatgpt", status: "rejected" }),
      expect.objectContaining({ provider: "openai", status: "actual", fallbackReason: "ChatGPT returned HTTP 429.", costNanos: 7500, reservedCostNanos: 1_029_000 }),
    ]);
    expect(refreshes).toBe(1);
    expect(primaryCalls).toBe(2);
    expect(calls).toBe(2);
    expect(JSON.parse(fs.readFileSync(sessionPath, "utf8")).refreshToken).toBe("fixture-rotated");
    setUnattended(directory, { monthlyLimitNanos: 1_029_000, maxRequestNanos: 1_029_000 });
    expect(await work("chief-of-staff", false, { requestId: "budget-check", prompt: "Draft another checklist." }))
      .toMatchObject({ state: "failed", error: "OpenAI API monthly spending limit reached." });
    expect(primaryCalls).toBe(2);
    expect(calls).toBe(2);
    const lastMonth = new Date();
    lastMonth.setUTCDate(1);
    lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
    const ledger = createDatabase(path.join(directory, "state.db"));
    try {
      ledger.raw.prepare("UPDATE provider_usage SET started_at = ? WHERE provider = 'openai' AND status = 'actual'")
        .run(lastMonth.toISOString());
    } finally {
      ledger.close();
    }
    await page.goto(`${origin}/chief?new=1`);
    await page.locator("#chief-model-trigger").click();
    await page.getByRole("radio", { name: "GPT-6 Luna · OpenAI API · None" }).click();
    await page.getByLabel("Message your Chief of Staff").fill("Draft next month's checklist.");

    fixture = {
      page, context, origin, directory, sessionPath, finalPlan,
      actualFetch, detail, waitForJob, finishStream, planModels,
      getPrimaryCalls: () => primaryCalls,
      getCalls: () => calls,
      setAlternateAvailable: (value: boolean) => { alternateAvailable = value; },
      removedModelCatalogRequested: () => removedModelCatalogRequested,
      releaseRemovedModelCatalog,
    };
    await page.getByRole("button", { name: "Send message" }).click();
    const answer = page.locator("#chief-history .chief-answer");
    const source = answer.getByRole("link", { name: "Checklist source" });
    await source.waitFor();
    expect(await page.locator("#chief-history .chief-provisional-label").isVisible()).toBe(true);
    expect(await page.locator("#chief-history .ws-run-label").textContent()).toContain("Answering");
    const answerNode = await answer.elementHandle();
    await source.evaluate(node => {
      node.scrollIntoView({ block: "start" });
      node.focus({ preventScroll: true });
    });
    await page.getByRole("button", { name: "Jump to latest" }).waitFor();
    const sourceTop = await source.evaluate(node => node.getBoundingClientRect().top);
    // Finish just after a provisional snapshot, leaving a full automatic
    // refresh cycle before the final answer can be observed.
    await page.waitForResponse(response => response.ok() &&
      /^\/api\/chief\/conversations\/[a-f0-9-]+$/.test(new URL(response.url()).pathname));
    finishStream();
    await expect.poll(() => answer.textContent()).toContain("The Luna fixture plan");
    expect(await page.locator(".chief-provisional-label").isVisible()).toBe(false);
    expect(await answerNode?.evaluate(node => node === document.querySelector("#chief-history .chief-answer"))).toBe(true);
    expect(await source.evaluate(node => document.activeElement === node)).toBe(true);
    expect(Math.abs(await source.evaluate(node => node.getBoundingClientRect().top) - sourceTop)).toBeLessThan(3);
    const completedPlan = (await detail()).jobs.find(job => job.output === finalPlan);
    if (!completedPlan) throw new Error("The completed Luna plan job was not found.");
    renewed = completedPlan;
    expect(completedPlan.attempts).toEqual([expect.objectContaining({ provider: "openai", status: "actual" })]);
    expect(primaryCalls).toBe(3);
    expect(calls).toBe(2);
    phaseOneSucceeded = true;
  }, 60_000);

  it("preserves saved model selection, replay, and unavailable-model behavior", async ({ skip }) => {
    if (!phaseOneSucceeded || !fixture || !renewed) {
      skip("Requires the successful final-plan fixture setup from the first sequential contract.");
      return;
    }
    const { page, detail, finalPlan, origin, sessionPath, directory, actualFetch, waitForJob,
      getPrimaryCalls, getCalls, planModels, setAlternateAvailable, removedModelCatalogRequested,
      releaseRemovedModelCatalog } = fixture;
    const completedPlan = renewed;
    // The disconnected composer uses the existing account sign-in and restores
    // the draft on return. The API and plan can offer the same model separately.
    fs.renameSync(sessionPath, `${sessionPath}.fixture-backup`);
    await page.goto(`${origin}/agents?bot=chief-of-staff&new=1`);
    const composer = page.getByLabel("Message your Chief of Staff");
    await composer.fill("Review the model selection.");
    const picker = page.locator("#chief-model-trigger");
    await picker.click();
    const pickerDialog = page.getByRole("dialog", { name: "Choose model" });
    await pickerDialog.getByRole("button", { name: "Use configured default" }).click();
    await expect.poll(() => picker.getAttribute("aria-label"), { timeout: 8000 }).toContain("OpenAI API · GPT-6 Luna");
    await picker.click();
    const returned = page.waitForEvent("framenavigated", {
      predicate: frame => frame === page.mainFrame() && new URL(frame.url()).pathname === "/agents",
    });
    await pickerDialog.getByRole("button", { name: "Connect ChatGPT" }).click();
    await returned;
    await pickerDialog.waitFor();
    await expect.poll(() => composer.inputValue(), { timeout: 8000 }).toBe("Review the model selection.");
    const alternate = pickerDialog.getByRole("radio", { name: "GPT-6 Luna · ChatGPT · Default" });
    await alternate.waitFor();
    expect(await pickerDialog.getByRole("radio", { name: "GPT-6.2 Sol · ChatGPT · Default" }).getAttribute("aria-checked")).toBe("true");
    expect(await pickerDialog.getByText(/hidden-fixture/).count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.id === "chief-model-trigger");
    await picker.click();
    await alternate.click();
    await expect.poll(() => picker.getAttribute("aria-label"), { timeout: 8000 }).toContain("ChatGPT · GPT-6 Luna");
    const openContext = page.getByRole("button", { name: "Open agent context" });
    if (await openContext.isVisible()) await openContext.click();
    await page.getByRole("tab", { name: "Sources", exact: true }).click();
    await page.getByRole("tab", { name: "Home", exact: true }).click();
    await expect.poll(() => composer.inputValue(), { timeout: 8000 }).toBe("Review the model selection.");
    await picker.click();
    expect(await alternate.getAttribute("aria-checked")).toBe("true");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect.poll(() => picker.getAttribute("aria-label"), { timeout: 8000 }).toContain("ChatGPT · GPT-6 Luna");
    await expect.poll(() => composer.inputValue(), { timeout: 8000 }).toBe("Review the model selection.");
    await page.getByRole("button", { name: "Send message" }).click();
    await page.locator("#chief-history .chief-answer").getByText("The plan fixture checklist").waitFor();
    const chosen = (await detail()).jobs.find(job => job.output === "The plan fixture checklist" &&
      job.attempts.some(attempt => attempt.requestedModel === "gpt-6-luna"));
    if (!chosen) throw new Error("The saved ChatGPT model job was not found.");
    expect(chosen.attempts).toEqual([expect.objectContaining({ provider: "chatgpt", requestedModel: "gpt-6-luna", reportedModel: "gpt-6-luna", costNanos: null })]);
    const retainedPlan = (await detail()).jobs.find(job => job.id === completedPlan.id);
    if (!retainedPlan) throw new Error("The completed Luna plan job disappeared before saved-model checks.");
    expect(retainedPlan.attempts).toEqual(completedPlan.attempts);
    expect(getPrimaryCalls()).toBe(3);
    expect(planModels).toEqual(["gpt-6.2-sol", "gpt-6.2-sol", "gpt-6-luna"]);
    const conversationId = new URL(page.url()).searchParams.get("chat");
    const send = (id: string, model: string) => actualFetch(`${origin}/api/chief/conversations/${conversationId}/messages`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id, text: "Review the model selection.", modelSelection: { provider: "chatgpt", model } }),
    });
    const messageId = chosen.id.replace(/^chief-chat-/, "");
    expect((await send(messageId, "gpt-6-luna")).status).toBe(202);
    expect((await send(messageId, "gpt-6.2-sol")).status).toBe(400);
    await composer.fill("Check exact selection after plan rejection.");
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByText("ChatGPT returned HTTP 429.", { exact: true }).waitFor();
    expect(getPrimaryCalls()).toBe(3);
    setAlternateAvailable(false);
    await composer.fill("Check that a removed model cannot run.");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect.poll(() => removedModelCatalogRequested(), { timeout: 8_000 }).toBe(true);
    releaseRemovedModelCatalog();
    await page.getByText("The selected ChatGPT model is no longer available.", { exact: true }).waitFor();
    await expect.poll(() => picker.getAttribute("data-unavailable")).toBe("true");
    expect(getCalls()).toBe(4);
    await composer.fill("Keep this draft.");
    expect(await page.getByRole("button", { name: "Send message" }).isDisabled()).toBe(true);
    await picker.click();
    await pickerDialog.getByText("Your saved selection is unavailable. Choose an available model.").waitFor();
    expect(await alternate.count()).toBe(0);
    await page.keyboard.press("Escape");
    expect((await send(messageId, "gpt-6-luna")).status).toBe(202);
    expect(getCalls()).toBe(4);
    setUnattended(directory, { monthlyLimitNanos: 10_000_000_000, maxRequestNanos: 20_000_000 });
    const uncertainResult = await work("chief-of-staff", false, { requestId: "ambiguous-api", prompt: "Draft a final checklist." });
    const uncertain = await waitForJob(uncertainResult.jobId!, "needs_review");
    expect(uncertain.attempts).toEqual([expect.objectContaining({ provider: "openai", status: "unresolved" })]);
    expect(getPrimaryCalls()).toBe(4);
    expect(getCalls()).toBe(4);
  }, 60_000);

  afterAll(async () => {
    await cleanup?.();
  });
});
