import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import { chromium, webkit, type Page } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { agentDirectory, createConfiguredAgent, initializeAgent, setUnattended, stateFile } from "../local-config.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { saveResearchAllowance } from "../state/conversation-research.js";
import { JobStore } from "../state/jobs.js";
import { withFinance } from "../manual-finance.js";
import { pauseFleet } from "../state/fleet-state.js";

it("keeps worker response links focused while streaming and preserves saved conversations when source storage fails", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-conversation-recovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  const actualFetch = fetch;
  const encoder = new TextEncoder();
  const frame = (event: unknown) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
  const partial = "Read [fixture checklist](https://example.com/checklist) before reviewing.";
  const more = " Additional draft text.";
  const final = `${partial}${more} The completed response.`;
  let advance: (() => void) | undefined;
  let finish: (() => void) | undefined;
  let calls = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.href === "https://api.openai.com/v1/responses/input_tokens") return Response.json({ input_tokens: 40 });
    if (url.href !== "https://api.openai.com/v1/responses") throw new Error("Unexpected outbound request.");
    const call = ++calls;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(frame({ type: "response.output_text.delta", delta: partial }));
        advance = () => controller.enqueue(frame({ type: "response.output_text.delta", delta: more }));
        finish = () => {
          controller.enqueue(frame({ type: "response.completed", response: {
            id: `fixture-${call}`, model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 20 },
            output: [{ type: "message", content: [{ type: "output_text", text: final }] }],
          } }));
          controller.close();
          advance = undefined;
          finish = undefined;
        };
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  });
  let server: ReturnType<typeof createDashboardServer> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    for (const id of ["chief-of-staff", "alpha"]) {
      const directory = await initializeAgent(id, "Prepare short drafts.");
      const config = path.join(directory, "agent.json");
      fs.writeFileSync(config, JSON.stringify({
        ...JSON.parse(fs.readFileSync(config, "utf8")),
        providerChain: ["openai", "chatgpt"], unattended: false,
      }));
      setUnattended(directory, { monthlyLimitNanos: 100_000_000, maxRequestNanos: 2_000_000 });
    }
    privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
    saveResearchAllowance(false, 5);
    server = createDashboardServer();
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local server.");
    const origin = `http://127.0.0.1:${address.port}`;
    const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
    browser = await engine.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const chats: { url: string; answer: string; sourcesApplicable: boolean }[] = [];
    for (const width of [1268, 390]) {
      await page.setViewportSize({ width, height: 789 });
      await page.goto(`${origin}/agents?bot=alpha&new=1`);
      await page.getByLabel("Conversation work mode").selectOption(width === 1268 ? "files" : "text");
      await page.getByLabel("Message alpha", { exact: true }).fill(`Draft the ${width} checklist.`);
      await page.getByRole("button", { name: "Send message", exact: true }).click();
      const answer = page.locator(".worker-chat-turn .agents-job-answer");
      const source = answer.getByRole("link", { name: "fixture checklist" });
      await source.waitFor();
      expect(await page.getByText("Provisional response · No committed result", { exact: true }).isVisible()).toBe(true);
      await source.focus();
      // JobActivity persists draft updates at most once per 120 ms. The first
      // visible draft may have just been written when the next delta arrives.
      await delay(150);
      expect(advance).toBeTypeOf("function");
      advance!();
      await expect.poll(() => answer.textContent(), { timeout: 10000 }).toContain(more);
      expect(await source.evaluate(node => document.activeElement === node)).toBe(true);
      expect(await page.getByText("Provisional response · No committed result", { exact: true }).isVisible()).toBe(true);
      finish?.();
      await expect.poll(() => answer.textContent(), { timeout: 10000 }).toContain("The completed response.");
      expect(await source.evaluate(node => document.activeElement === node)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      chats.push({ url: page.url(), answer: ".worker-chat-turn .agents-job-answer", sourcesApplicable: width === 1268 });
    }
    await page.goto(`${origin}/chief?new=1`);
    await page.getByLabel("Conversation work mode").selectOption("text");
    await page.getByLabel("Message your Chief of Staff").fill("Review the historical checklist.");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    const answer = page.locator("#chief-history .chief-answer");
    await answer.getByRole("link", { name: "fixture checklist" }).waitFor();
    finish?.();
    await expect.poll(() => answer.textContent(), { timeout: 10000 }).toContain("The completed response.");
    chats.push({ url: page.url(), answer: "#chief-history .chief-answer", sourcesApplicable: false });
    expect(calls).toBe(3);
    fs.chmodSync(path.join(home, "research.db"), 0o644);
    for (const width of [1268, 390]) {
      await page.setViewportSize({ width, height: 789 });
      for (const chat of chats) {
        await page.goto(chat.url);
        await page.locator(chat.answer).getByText(/The completed response/).waitFor();
        const warning = page.getByText("Source records unavailable.", { exact: true });
        if (chat.sourcesApplicable) await warning.waitFor();
        else expect(await warning.count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
    }
    const fileChat = new URL(chats[0]!.url).searchParams.get("chat");
    const fileThread = await (await fetch(`${origin}/api/agents/alpha/conversations/${fileChat}`)).json();
    await page.goto(`${origin}/jobs/alpha/${fileThread.messages[0].jobId}`);
    await page.getByText("Source records unavailable.", { exact: true }).waitFor();
    await page.getByText(/The completed response/).first().waitFor();
    fs.chmodSync(path.join(home, "research.db"), 0o600);
    await expect.poll(() => page.getByText("Source records unavailable.", { exact: true }).count(), { timeout: 15000 }).toBe(0);
    await page.goto(chats[0]!.url);
    await page.locator(chats[0]!.answer).getByText(/The completed response/).waitFor();
    expect(await page.getByText("Source records unavailable.", { exact: true }).count()).toBe(0);
  } finally {
    finish?.();
    await browser?.close();
    if (server) await new Promise<void>(resolve => { server!.close(() => resolve()); server!.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 60000);

async function withRecoveryDashboard(test: (page: Page, origin: string, providers: (enabled: boolean) => void) => Promise<void>) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-submission-recovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const actualFetch = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(input instanceof Request ? input.url : String(input)).hostname !== "127.0.0.1") throw new Error("Unexpected outbound request.");
    return actualFetch(input, init);
  });
  const fixture = createServer(async (request, response) => {
    for await (const _chunk of request) {}
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      id: `fixture-${randomUUID()}`, model: OPENROUTER_MODEL, usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: "Saved fixture answer." } }],
    }));
  });
  let server: ReturnType<typeof createDashboardServer> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
    const fixtureAddress = fixture.address();
    if (!fixtureAddress || typeof fixtureAddress === "string") throw new Error("Expected a local fixture.");
    const providers = (enabled: boolean) => vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", enabled ? `http://127.0.0.1:${fixtureAddress.port}` : "");
    providers(true);
    for (const id of ["chief-of-staff", "alpha", "beta", "gamma"]) {
      await createConfiguredAgent({ id, name: id, instructions: "Prepare short drafts.", openRouterKey: "fixture" });
    }
    server = createDashboardServer();
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local server.");
    const origin = `http://127.0.0.1:${address.port}`;
    const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
    browser = await engine.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    page.setDefaultTimeout(12000);
    await test(page, origin, providers);
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    if (server) await new Promise<void>(resolve => { server!.close(() => resolve()); server!.closeAllConnections(); });
    await new Promise<void>(resolve => { fixture.close(() => resolve()); fixture.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function api(origin: string) {
  return {
    async post(route: string, data: unknown) {
      const response = await fetch(origin + route, {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(data),
      });
      expect(response.ok).toBe(true);
      return response.json();
    },
    async read(route: string) {
      const response = await fetch(origin + route);
      expect(response.ok).toBe(true);
      return response.json();
    },
  };
}

it("recovers lost acceptance in both routing modes without resending, even after inference disconnect", async () => {
  await withRecoveryDashboard(async (page, origin, providers) => {
    const { post, read } = api(origin);
    for (const agentId of ["chief-of-staff", "alpha"]) for (const automatic of [true, false]) {
      providers(true);
      const chief = agentId === "chief-of-staff";
      const base = chief ? "/api/chief/conversations" : `/api/agents/${agentId}/conversations`;
      const initial = randomUUID();
      await post(base, { id: initial });
      const pageRoute = chief ? "/chief?" : `/agents?bot=${agentId}&`;
      await page.goto(`${origin}${pageRoute}chat=${initial}${automatic ? "&auto=1" : ""}`);
      if (chief) {
        await page.evaluate(model => sessionStorage.setItem("archipelago.chief.model-selection.v1",
          JSON.stringify({ provider: "openrouter", model })), OPENROUTER_MODEL);
        await page.reload();
      }
      const text = `  ${automatic ? "Estimate orchid inventory" : "Write selected payroll draft"}\nFor ${agentId}.  `;
      const editor = page.getByRole("textbox", { name: chief ? "Message your Chief of Staff" : `Message ${agentId}`, exact: true });
      const retry = page.getByRole("button", { name: "Retry same message" });
      const postRoute = `${origin}${base}${automatic ? "" : `/${initial}`}/messages`;
      const receiptRoute = `${origin}${base}/messages/*`;
      const posts: unknown[] = [];
      let accepted: { id: string; conversationId: string } | undefined;
      await page.route(receiptRoute, route => route.abort());
      await page.route(postRoute, async route => {
        posts.push(route.request().postDataJSON());
        if (posts.length > 1) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(202);
        accepted = await response.json();
        await route.abort();
      });
      await page.getByLabel("Conversation work mode").selectOption(automatic ? "files" : "text");
      await editor.fill(text);
      await page.getByRole("button", { name: "Send message" }).click();
      await retry.waitFor();
      expect(accepted).toBeDefined();
      expect(await editor.inputValue()).toBe(text);
      expect(await editor.isEditable()).toBe(false);
      expect(posts[0]).toMatchObject({ id: accepted!.id, text, workMode: automatic ? "files" : "text",
        modelSelection: chief ? { provider: "openrouter", model: OPENROUTER_MODEL } : null });
      providers(false);
      if (chief && automatic) {
        await retry.click();
        await page.getByText(/The earlier submission is still unconfirmed/).waitFor();
        expect(posts[1]).toEqual(posts[0]);
        expect(await editor.inputValue()).toBe(text);
      }
      const expectedPosts = posts.length;
      await page.unroute(receiptRoute);
      const lookup = page.waitForResponse(response => response.url() === `${origin}${base}/messages/${accepted!.id}` && response.ok());
      if (automatic) await page.goto(`${origin}${chief ? "/chief" : `/agents?bot=${agentId}`}`);
      else await page.reload();
      await lookup;
      await page.waitForURL(url => url.searchParams.get("chat") === accepted!.conversationId).catch(async error => {
        throw new Error(`${agentId} automatic=${automatic}: wanted ${accepted!.conversationId}, got ${page.url()}, session ${await page.evaluate(agentId => sessionStorage.getItem(`archipelago.conversation:${agentId}:v1`), agentId)}`, { cause: error });
      });
      await page.locator(chief ? ".chief-bubble" : ".worker-chat-owner").waitFor();
      await retry.waitFor({ state: "hidden" });
      expect(await editor.inputValue()).toBe("");
      expect(await page.getByLabel("Conversation work mode").inputValue()).toBe(automatic ? "files" : "text");
      expect(posts).toHaveLength(expectedPosts);
      expect(new URL(page.url()).searchParams.get("auto")).toBe(automatic ? "1" : null);
      expect((await read(`${base}/${accepted!.conversationId}`)).messages).toMatchObject([{ id: accepted!.id, text }]);
      await page.unroute(postRoute);
    }
    providers(true);
    const base = "/api/chief/conversations";
    await page.goto(`${origin}/chief`);
    const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
    const retry = page.getByRole("button", { name: "Retry same message" });
    const attempts: { id: string; text: string }[] = [];
    await page.route(`${origin}${base}/messages`, async route => {
      attempts.push(route.request().postDataJSON());
      if (attempts.length === 1) await route.abort();
      else await route.continue();
    });
    await editor.fill("  Draft vessel inspection criteria.  ");
    await page.getByRole("button", { name: "Send message" }).click();
    await retry.waitFor();
    expect(await read(`${base}/messages/${attempts[0]!.id}`)).toEqual({ status: "absent" });
    const lookup = page.waitForResponse(response => response.url() === `${origin}${base}/messages/${attempts[0]!.id}` && response.ok());
    await page.reload();
    await lookup;
    await retry.waitFor();
    expect(attempts).toHaveLength(1);
    await retry.click();
    await expect.poll(async () => (await read(`${base}/messages/${attempts[0]!.id}`)).status).toBe("accepted");
    expect(attempts).toEqual([attempts[0], attempts[0]]);
    await retry.waitFor({ state: "hidden" });

    const legacyChat = randomUUID(), savedDraftChat = randomUUID();
    await post(base, { id: legacyChat });
    await post(base, { id: savedDraftChat });
    const legacy = { id: randomUUID(), chatId: legacyChat, text: "  Legacy Chief message.\nKeep this exactly.  ",
      workMode: "text", modelSelection: { provider: "openrouter", model: OPENROUTER_MODEL }, automatic: false, create: false };
    await page.evaluate(({ legacy, savedDraftChat }) => {
      sessionStorage.removeItem("archipelago.conversation:chief-of-staff:v1");
      sessionStorage.setItem("archipelago.chief.pending", JSON.stringify(legacy));
      sessionStorage.setItem("archipelago.chief.drafts", JSON.stringify([
        { id: legacy.chatId, text: legacy.text }, { id: savedDraftChat, text: "A different unsent Chief draft." },
      ]));
    }, { legacy, savedDraftChat });
    await page.goto(`${origin}/chief?chat=${legacyChat}`);
    await retry.waitFor();
    expect(await editor.inputValue()).toBe(legacy.text);
    await retry.click();
    await expect.poll(async () => (await read(`${base}/messages/${legacy.id}`)).status).toBe("accepted");
    expect(await read(`${base}/messages/${legacy.id}`)).toMatchObject({
      text: legacy.text, modelSelection: legacy.modelSelection, workMode: legacy.workMode,
    });
    await retry.waitFor({ state: "hidden" });
    await expect.poll(() => editor.inputValue()).toBe("");
    expect(await page.getByLabel("Conversation work mode").inputValue()).toBe("text");
    await page.goto(`${origin}/chief?chat=${savedDraftChat}`);
    await expect.poll(() => editor.inputValue()).toBe("A different unsent Chief draft.");
  });
}, 90000);

it("migrates multiple Worker requests, recovers them across chats, and refuses to send without durable storage", async () => {
  await withRecoveryDashboard(async (page, origin) => {
    const { post, read } = api(origin);
    const base = "/api/agents/gamma/conversations";
    const automaticContext = randomUUID(), selected = randomUUID(), unrelated = randomUUID();
    for (const id of [automaticContext, selected, unrelated]) await post(base, { id });
    const automatic = { id: randomUUID(), text: "  Estimate legacy orange harvest.  ", workMode: "files",
      contextConversationId: automaticContext };
    const pending = { id: randomUUID(), text: "  Selected legacy meeting notes.  ", workMode: "text", create: false };
    const accepted = await post(`${base}/messages`, automatic);
    const unrelatedUrl = `${origin}/agents?bot=gamma&chat=${unrelated}`;
    await page.goto(unrelatedUrl);
    await page.getByRole("textbox", { name: "Message gamma" }).waitFor();
    await page.evaluate(({ automatic, pending, selected, unrelated }) => {
      const prefix = "archipelago.worker-chat:gamma:";
      sessionStorage.setItem(`${prefix}pending:auto`, JSON.stringify(automatic));
      sessionStorage.setItem(`${prefix}pending:${selected}`, JSON.stringify(pending));
      sessionStorage.setItem(`${prefix}draft:${automatic.contextConversationId}`, JSON.stringify("A newer draft in the original chat."));
      sessionStorage.setItem(`${prefix}draft:${selected}`, JSON.stringify(pending.text));
      sessionStorage.setItem(`${prefix}draft:${unrelated}`, JSON.stringify("Unrelated draft."));
    }, { automatic, pending, selected, unrelated });
    const lookupRoute = `${origin}${base}/messages/*`;
    await page.route(lookupRoute, route => route.abort());
    await page.reload();
    const editor = page.getByRole("textbox", { name: "Message gamma" });
    const recoveryLink = page.getByRole("link", { name: "Open conversation awaiting confirmation" });
    const send = page.getByRole("button", { name: "Send message" });
    const retry = page.getByRole("button", { name: "Retry same message" });
    await page.getByText(/2 messages awaiting confirmation/).waitFor();
    expect(await editor.inputValue()).toBe("Unrelated draft.");
    await editor.fill("Updated unrelated draft.");
    expect(await send.isDisabled()).toBe(true);
    await page.unroute(lookupRoute);
    await page.reload();
    await expect.poll(() => recoveryLink.getAttribute("href")).toContain(selected);
    expect(page.url()).toBe(unrelatedUrl);
    expect(await editor.inputValue()).toBe("Updated unrelated draft.");
    expect((await read(`${base}/${accepted.conversationId}`)).messages).toMatchObject([{ id: automatic.id, text: automatic.text }]);
    await page.goto(`${origin}/agents?bot=beta&new=1`);
    await page.getByRole("textbox", { name: "Message beta" }).fill("Independent beta draft.");
    await send.click();
    await page.locator(".worker-chat-owner").getByText("Independent beta draft.", { exact: true }).waitFor();
    await page.goto(`${origin}/agents?bot=gamma&chat=${automaticContext}`);
    await expect.poll(() => editor.inputValue()).toBe("A newer draft in the original chat.");
    await recoveryLink.click();
    await page.waitForURL(`**/agents?bot=gamma&chat=${selected}`);
    await retry.waitFor();
    expect(await editor.inputValue()).toBe(pending.text);
    await retry.click();
    await expect.poll(async () => (await read(`${base}/messages/${pending.id}`)).status).toBe("accepted");
    await retry.waitFor({ state: "hidden" });
    expect(await page.getByLabel("Conversation work mode").inputValue()).toBe("text");
    expect((await read(`${base}/${selected}`)).messages).toMatchObject([{ id: pending.id, text: pending.text, workMode: "text" }]);

    await page.goto(unrelatedUrl);
    await expect.poll(() => editor.inputValue()).toBe("Updated unrelated draft.");
    const postRoute = `${origin}${base}/${unrelated}/messages`;
    let sends = 0;
    await page.route(postRoute, route => { sends++; return route.continue(); });
    await page.evaluate(() => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "archipelago.conversation:gamma:v1") throw new DOMException("Fixture quota exceeded", "QuotaExceededError");
        return save.call(this, key, value);
      };
    });
    const mode = page.getByLabel("Conversation work mode");
    await mode.selectOption("text");
    expect(await mode.inputValue()).toBe("text");
    await send.click();
    await page.getByRole("alert").getByText(/Couldn’t save conversation state/).waitFor();
    expect(sends).toBe(0);
    expect(await editor.inputValue()).toBe("Updated unrelated draft.");
    expect(await editor.isEditable()).toBe(true);
    await page.reload();
    await expect.poll(() => editor.inputValue()).toBe("Updated unrelated draft.");
    await page.evaluate(unrelated => {
      const key = "archipelago.conversation:gamma:v1";
      const state = JSON.parse(sessionStorage.getItem(key)!);
      state.drafts[unrelated] = "A draft from a newer page.";
      sessionStorage.setItem(key, JSON.stringify(state));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    }, unrelated);
    await expect.poll(() => editor.inputValue()).toBe("A draft from a newer page.");
    await send.click();
    await page.locator(".worker-chat-owner").getByText("A draft from a newer page.", { exact: true }).waitFor();
    expect(sends).toBe(1);
  });
}, 90000);

it("restores an editable draft only after an explicit retry is rejected and its receipt is absent", async () => {
  await withRecoveryDashboard(async (page, origin, providers) => {
    const { post, read } = api(origin);
    for (const agentId of ["chief-of-staff", "alpha"]) {
      const chief = agentId === "chief-of-staff";
      const base = chief ? "/api/chief/conversations" : `/api/agents/${agentId}/conversations`;
      const id = randomUUID();
      if (chief) await post(base, { id });
      await page.goto(`${origin}${chief ? `/chief?chat=${id}` : `/agents?bot=${agentId}&new=1`}`);
      if (chief) {
        await page.evaluate(model => sessionStorage.setItem("archipelago.chief.model-selection.v1",
          JSON.stringify({ provider: "openrouter", model })), OPENROUTER_MODEL);
        await page.reload();
      }
      const editor = page.getByRole("textbox", { name: chief ? "Message your Chief of Staff" : `Message ${agentId}`, exact: true });
      const mode = page.getByLabel("Conversation work mode");
      const send = page.getByRole("button", { name: "Send message" });
      const retry = page.getByRole("button", { name: "Retry same message" });
      const postRoute = new RegExp(`^${origin}${base}/[a-f0-9-]{36}/messages$`);
      const lookupRoute = `${origin}${base}/messages/*`;
      const attempts: { id: string; text: string; workMode: string }[] = [];
      await page.route(postRoute, async route => {
        attempts.push(route.request().postDataJSON());
        if (attempts.length === 1) return route.abort();
        if (attempts.length === 2) {
          providers(false);
          const response = await route.fetch();
          providers(true);
          expect(response.status()).toBe(409);
          expect(await response.json()).toMatchObject({ rejection: true });
          if (!chief) await page.route(lookupRoute, route => route.abort());
          return route.fulfill({ response });
        }
        return route.continue();
      });
      const original = "  Keep my authorized work draft.\nExactly as entered.  ";
      await mode.selectOption("files");
      await editor.fill(original);
      await send.click();
      await retry.waitFor();
      expect(await editor.isEditable()).toBe(false);
      expect(await read(`${base}/messages/${attempts[0]!.id}`)).toEqual({ status: "absent" });
      await page.reload();
      await retry.waitFor();
      expect(attempts).toHaveLength(1);
      expect(await mode.inputValue()).toBe("files");
      await retry.click();
      if (!chief) {
        await page.getByText(/The earlier submission is still unconfirmed/).waitFor();
        expect(await editor.isEditable()).toBe(false);
        await page.reload();
        await page.getByText(/The earlier submission is still unconfirmed/).waitFor();
        await page.getByRole("button", { name: "Check submission" }).click();
        expect(attempts).toHaveLength(2);
        expect(await editor.isEditable()).toBe(false);
        await page.unroute(lookupRoute);
      }
      await expect.poll(() => editor.isEditable()).toBe(true);
      await page.getByText("Connect an inference provider before sending a message.", { exact: true }).waitFor();
      expect(await editor.inputValue()).toBe(original);
      expect(await mode.inputValue()).toBe("files");
      expect(await retry.isVisible()).toBe(false);
      expect(attempts).toEqual([attempts[0], attempts[0]]);
      expect(attempts[0]).toMatchObject({ modelSelection: chief ? { provider: "openrouter", model: OPENROUTER_MODEL } : null });
      expect(await read(`${base}/messages/${attempts[0]!.id}`)).toEqual({ status: "absent" });
      await page.reload();
      await expect.poll(() => editor.inputValue()).toBe(original);
      await expect.poll(() => editor.isEditable()).toBe(true);
      expect(await mode.inputValue()).toBe("files");
      expect(attempts).toHaveLength(2);
      await editor.fill("Corrected authorized work draft.");
      await send.click();
      await page.locator(chief ? ".chief-bubble" : ".worker-chat-owner").getByText("Corrected authorized work draft.", { exact: true }).waitFor();
      expect(attempts).toHaveLength(3);
      expect(attempts[2]!.id).not.toBe(attempts[0]!.id);
      if (chief) expect(attempts[2]).toMatchObject({ modelSelection: { provider: "openrouter", model: OPENROUTER_MODEL } });
      const acceptedId = new URL(page.url()).searchParams.get("chat");
      expect((await read(`${base}/${acceptedId}`)).messages).toMatchObject([{ id: attempts[2]!.id, text: "Corrected authorized work draft.", workMode: "files" }]);
      await page.locator(chief ? "#chief-history .chief-answer" : ".worker-chat-turn .agents-job-answer")
        .getByText("Saved fixture answer.", { exact: true }).waitFor();
      await page.unroute(postRoute);
    }
  });
}, 90000);

it.each([false, true])("retains authorized work after a text-only local answer (lost acknowledgement: %s)", async lost => {
  await withRecoveryDashboard(async (page, origin) => {
    vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_LOCAL", "1");
    setUnattended(agentDirectory("chief-of-staff"), {
      dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000,
    });
    withFinance(store => store.saveBudget({ seedCents: 20000, reserveCents: 5000, reinvestPercent: 25, minimumReturnPercent: 200 }));
    const { read } = api(origin);
    const posts: string[] = [];
    const legacy: string[] = [];
    let offline = lost;
    page.on("request", request => {
      if (request.method() === "POST" && request.url().endsWith("/messages")) legacy.push(request.url());
    });
    await page.route("**/api/chief/commands/*", route => offline ? route.abort() : route.continue());
    await page.route("**/api/chief/commands", async route => {
      posts.push(route.request().postDataJSON().requestId);
      const response = await route.fetch();
      return lost ? route.abort() : route.fulfill({ response });
    });
    await page.goto(origin + (lost ? "/chief?new=1&theme=dark" : "/chief?theme=light"));
    const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
    const mode = page.getByLabel("Conversation work mode");
    await mode.selectOption("files");
    await editor.fill("What are my operating funds?");
    await editor.press("Enter");
    if (lost) {
      await page.getByRole("button", { name: "Retry same message" }).waitFor();
      expect(await editor.isEditable()).toBe(false);
      expect(await mode.inputValue()).toBe("files");
      offline = false;
      await page.reload();
    }
    const answer = page.getByText(/Your operating funds are A\$200.*AWST/);
    await answer.waitFor();
    await expect.poll(() => editor.inputValue(), { timeout: 10000 }).toBe("");
    expect(posts).toHaveLength(1);
    const receipt = await read("/api/chief/commands/" + posts[0]);
    expect(receipt).toMatchObject({ status: "accepted", requestId: posts[0], workMode: "text", jobId: null });
    expect(new URL(page.url()).searchParams.get("chat")).toBe(receipt.conversationId);
    expect(await mode.inputValue()).toBe("files");
    await page.reload();
    await answer.waitFor();
    expect(await mode.inputValue()).toBe("files");
    expect((await read("/api/jobs")).jobs).toEqual([]);
    expect(legacy).toEqual([]);
  });
}, 45000);

it("keeps authorized work selected on the accepted conversation but defaults unrelated new chats to text", async () => {
  await withRecoveryDashboard(async (page, origin, providers) => {
    providers(false);
    const localFetch = fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.href === "https://api.openai.com/v1/responses/input_tokens") return Promise.resolve(Response.json({ input_tokens: 40 }));
      if (url.href !== "https://api.openai.com/v1/responses") return localFetch(input, init);
      return Promise.resolve(new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
        id: randomUUID(), model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 20 },
        output: [{ type: "message", content: [{ type: "output_text", text: "Authorized fixture answer." }] }],
      } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } }));
    });
    privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
    for (const agentId of ["chief-of-staff", "alpha"]) {
      const directory = agentDirectory(agentId);
      const config = path.join(directory, "agent.json");
      fs.writeFileSync(config, JSON.stringify({
        ...JSON.parse(fs.readFileSync(config, "utf8")), providerChain: ["chatgpt", "openai"], unattended: false,
      }));
      setUnattended(directory, { monthlyLimitNanos: 100_000_000, maxRequestNanos: 2_000_000 });
    }
    const { read } = api(origin);
    const earlierChats = new Map<string, string>();
    for (const agentId of ["chief-of-staff", "alpha"]) for (const automatic of [true, false]) {
      const chief = agentId === "chief-of-staff";
      const base = chief ? "/api/chief/conversations" : `/api/agents/${agentId}/conversations`;
      const route = chief ? "/chief?" : `/agents?bot=${agentId}&`;
      await page.goto(`${origin}${route}${automatic ? "" : "new=1"}`);
      const editor = page.getByRole("textbox", { name: chief ? "Message your Chief of Staff" : `Message ${agentId}`, exact: true });
      const mode = page.getByLabel("Conversation work mode");
      const send = page.getByRole("button", { name: "Send message" });
      const answer = page.locator(chief ? "#chief-history .chief-answer" : ".worker-chat-turn .agents-job-answer");
      await expect.poll(() => mode.inputValue(), { timeout: 10000 }).toBe("text");
      await mode.selectOption("files");
      const original = automatic ? "Draft a venue inventory." : "Draft the travel agenda.";
      await editor.fill(original);
      const postRoute = `${origin}${base}/messages`;
      let lostAcceptance: string | undefined;
      if (chief && automatic) {
        await page.route(postRoute, async route => {
          lostAcceptance = route.request().postDataJSON().id;
          await page.evaluate(() => {
            const save = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
              if (key === "archipelago.conversation:chief-of-staff:v1") throw new DOMException("Fixture quota exceeded", "QuotaExceededError");
              return save.call(this, key, value);
            };
          });
          return route.continue();
        });
      }
      await send.click();
      if (chief && automatic) {
        await page.getByText(/Couldn’t save conversation state/).waitFor();
        expect(await editor.inputValue()).toBe(original);
        expect(await editor.isEditable()).toBe(false);
        expect(await mode.inputValue()).toBe("files");
        expect(await read(`${base}/messages/${lostAcceptance}`)).toMatchObject({ status: "accepted", workMode: "files" });
        await page.unroute(postRoute);
        await page.reload();
      }
      await answer.getByText("Authorized fixture answer.", { exact: true }).waitFor();
      const acceptedUrl = page.url();
      const acceptedId = new URL(acceptedUrl).searchParams.get("chat");
      expect(acceptedId).toBeTruthy();
      expect(await mode.inputValue()).toBe("files");
      await page.reload();
      await answer.getByText("Authorized fixture answer.", { exact: true }).waitFor();
      expect(await mode.inputValue()).toBe("files");
      await editor.fill("Continue");
      await send.click();
      await expect.poll(() => answer.count(), { timeout: 10000 }).toBe(2);
      await answer.last().getByText("Authorized fixture answer.", { exact: true }).waitFor();
      expect(new URL(page.url()).searchParams.get("chat")).toBe(acceptedId);
      expect((await read(`${base}/${acceptedId}`)).messages.map((message: { workMode: string }) => message.workMode)).toEqual(["files", "files"]);
      await page.goto(`${origin}${route}new=1`);
      await expect.poll(() => mode.inputValue(), { timeout: 10000 }).toBe("text");
      expect(await editor.inputValue()).toBe("");
      await page.goto(acceptedUrl);
      await answer.last().getByText("Authorized fixture answer.", { exact: true }).waitFor();
      expect(await mode.inputValue()).toBe("files");
      if (automatic) earlierChats.set(agentId, acceptedId!);
      else {
        const earlierId = earlierChats.get(agentId)!;
        const earlierUrl = `${origin}${route}chat=${earlierId}`;
        const originUrl = `${origin}${route}chat=${acceptedId}&auto=1`;
        for (const draft of ["", "Unrelated unsent text draft."]) {
          await page.goto(earlierUrl);
          await answer.last().getByText("Authorized fixture answer.", { exact: true }).waitFor();
          await mode.selectOption("text");
          if (draft) await editor.fill(draft);
          await page.goto(originUrl);
          await answer.last().getByText("Authorized fixture answer.", { exact: true }).waitFor();
          await mode.selectOption("files");
          await editor.fill("Draft a venue inventory.");
          await send.click();
          await expect.poll(() => new URL(page.url()).searchParams.get("chat"), { timeout: 10000 }).toBe(earlierId);
          await expect.poll(async () => (await read(`${base}/${earlierId}`)).messages.at(-1)?.hasCommittedOutput, { timeout: 10000 }).toBe(true);
          await expect.poll(() => mode.inputValue(), { timeout: 10000 }).toBe(draft ? "text" : "files");
          expect(await editor.inputValue()).toBe(draft);
          await page.reload();
          await answer.last().getByText("Authorized fixture answer.", { exact: true }).waitFor();
          expect(await mode.inputValue()).toBe(draft ? "text" : "files");
          expect(await editor.inputValue()).toBe(draft);
        }
      }
    }
  });
}, 90000);

it("[AQ-09] lets a late matching receipt win over a rejected retry and keeps a mismatched receipt unresolved", async () => {
  await withRecoveryDashboard(async (page, origin, providers) => {
    const { post, read } = api(origin);
    for (const agentId of ["chief-of-staff", "alpha"]) {
      const chief = agentId === "chief-of-staff";
      const base = chief ? "/api/chief/conversations" : `/api/agents/${agentId}/conversations`;
      for (const matching of [true, false]) {
        const id = randomUUID();
        await post(base, { id });
        await page.goto(`${origin}${chief ? "/chief?" : `/agents?bot=${agentId}&`}chat=${id}`);
        const editor = page.getByRole("textbox", { name: chief ? "Message your Chief of Staff" : `Message ${agentId}`, exact: true });
        const mode = page.getByLabel("Conversation work mode");
        const send = page.getByRole("button", { name: "Send message" });
        const retry = page.getByRole("button", { name: "Retry same message" });
        const postRoute = `${base}/${id}/messages`;
        const attempts: { id: string; text: string; workMode: string }[] = [];
        await page.route(origin + postRoute, async route => {
          attempts.push(route.request().postDataJSON());
          if (attempts.length === 1) return route.abort();
          if (attempts.length === 2) {
            await post(postRoute, { ...attempts[0], text: matching ? attempts[0]!.text : "Different recorded request." });
            providers(false);
            const response = await route.fetch();
            providers(true);
            expect(response.status()).toBe(409);
            expect(await response.json()).toMatchObject({ rejection: true });
            return route.fulfill({ response });
          }
          return route.continue();
        });
        const text = "My original draft.";
        await mode.selectOption("text");
        await editor.fill(text);
        await send.click();
        await retry.waitFor();
        await page.getByText("No saved message found yet. Retry uses the same message ID.", { exact: true }).waitFor();
        await retry.click();
        if (matching) {
          await retry.waitFor({ state: "hidden" });
          await page.locator(chief ? ".chief-bubble" : ".worker-chat-owner").getByText(text, { exact: true }).waitFor();
          await expect.poll(() => editor.inputValue()).toBe("");
          expect(await mode.inputValue()).toBe("text");
        } else {
          await page.getByText("The saved message does not match this request. No new message has been sent.", { exact: true }).waitFor();
          const check = page.getByRole("button", { name: "Check submission" });
          await check.waitFor();
          expect(await editor.inputValue()).toBe(text);
          expect(await editor.isEditable()).toBe(false);
          expect(await send.isDisabled()).toBe(true);
          const lookup = page.waitForResponse(response => response.url() === `${origin}${base}/messages/${attempts[0]!.id}` && response.ok());
          await check.click();
          await lookup;
          await check.waitFor();
          expect(await send.isDisabled()).toBe(true);
        }
        expect(attempts).toEqual([attempts[0], attempts[0]]);
        expect((await read(`${base}/${id}`)).messages).toMatchObject([{ id: attempts[0]!.id, text: matching ? text : "Different recorded request." }]);
        await page.unroute(origin + postRoute);
      }
    }
  });
}, 90000);

it("retains loaded row order through transcript gaps and ignores obsolete earlier pages", async () => {
  await withRecoveryDashboard(async (page, origin, providers) => {
    providers(false);
    const { post } = api(origin);
    const append = (agentId: string, conversationId: string, texts: string[]) => {
      const db = new Database(stateFile(agentDirectory(agentId)));
      try {
        const insert = db.prepare("INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,dispatchError) VALUES (?,?,?,?,?,?)");
        db.transaction(() => {
          for (const [index, text] of texts.entries()) {
            insert.run(randomUUID(), conversationId, text, text, 100 - Math.floor(index / 2), "Historical recorded failure.");
          }
        })();
      } finally { db.close(); }
    };
    for (const agentId of ["chief-of-staff", "alpha"]) {
      const chief = agentId === "chief-of-staff";
      const base = chief ? "/api/chief/conversations" : `/api/agents/${agentId}/conversations`;
      const id = randomUUID();
      await post(base, { id });
      const previous = Array.from({ length: 120 }, (_, index) => `Original row ${index}`);
      const later = Array.from({ length: 110 }, (_, index) => `New row ${index}`);
      append(agentId, id, previous);
      await page.goto(`${origin}${chief ? "/chief?" : `/agents?bot=${agentId}&`}chat=${id}`);
      const owner = page.locator(chief ? ".chief-bubble" : ".worker-chat-owner");
      const earlier = page.getByRole("button", { name: "Load earlier messages" });
      await owner.last().waitFor();
      expect(await owner.allTextContents()).toEqual(previous.slice(-50));
      await earlier.click();
      await expect.poll(() => owner.count()).toBe(100);
      expect(await owner.allTextContents()).toEqual(previous.slice(-100));
      append(agentId, id, later);
      await expect.poll(() => owner.count(), { timeout: 20000 }).toBe(210);
      expect(await owner.allTextContents()).toEqual([...previous.slice(-100), ...later]);
      await earlier.click();
      await expect.poll(() => owner.count()).toBe(230);
      expect(await owner.allTextContents()).toEqual([...previous, ...later]);
      expect(await earlier.count()).toBe(0);
    }

    const base = "/api/agents/alpha/conversations";
    const first = randomUUID(), second = randomUUID();
    await post(base, { id: first });
    await post(base, { id: second });
    append("alpha", first, Array.from({ length: 51 }, (_, index) => `Previous selection ${index}`));
    append("alpha", second, ["Current selection"]);
    await page.goto(`${origin}/workspace`);
    await page.evaluate(`(async () => {
      const { createConversation } = await import("/workspace-conversation.js");
      const controller = createConversation({ agentId: "alpha", base: ${JSON.stringify(base)},
        initialSelection: { id: ${JSON.stringify(first)}, automatic: false }, changed: () => {} });
      Object.defineProperty(window, "testConversation", { value: controller });
      await controller.refresh();
    })()`);
    let started!: () => void, release!: () => void;
    const inFlight = new Promise<void>(resolve => { started = resolve; });
    const blocked = new Promise<void>(resolve => { release = resolve; });
    await page.route(`${origin}${base}/${first}?before=*`, async route => {
      started();
      await blocked;
      await route.continue();
    });
    const obsolete = page.evaluate(async () => { await window.testConversation.loadEarlier(); });
    await inFlight;
    try {
      const current = await page.evaluate(async second => {
        const controller = window.testConversation;
        controller.select({ id: second, automatic: false });
        await controller.refresh();
        return controller.state.conversation.messages.map(message => message.text);
      }, second);
      expect(current).toEqual(["Current selection"]);
    } finally {
      release();
    }
    await obsolete;
    const after = await page.evaluate(() => {
      const { selection, conversation, cursor } = window.testConversation.state;
      return { selection, texts: conversation.messages.map(message => message.text), cursor };
    });
    expect(after).toEqual({ selection: { id: second, automatic: false }, texts: ["Current selection"], cursor: null });
  });
}, 90000);


it("keeps separate Jobs rows across repeated polls, reordering and status changes", async () => {
  await withRecoveryDashboard(async (page, origin) => {
    const now = Date.now();
    const conversationId = randomUUID();
    const job = (id: string, title: string, agentId = "alpha", finishedAt: number | null = now) => ({ id, title, agentId, agentName: agentId,
      conversationId, state: "succeeded", dueAt: now - 10000, finishedAt, hasCommittedOutput: true });
    const first = job("first", "First message"), second = job("second", "Second message");
    const other = job("first", "Other agent message", "beta");
    const moving = { ...job("moving", "Moving job"), state: "queued", finishedAt: null, hasCommittedOutput: false };
    let records = [first, second, other, moving];
    let partial: string[] = [];
    let reads = 0;
    await page.route(`${origin}/api/jobs?group=all`, route => {
      reads++;
      return route.fulfill({ json: { jobs: records, partial, next: null } });
    });
    await page.goto(`${origin}/jobs`);
    const list = page.locator("#workspace-view .ws-list li");
    const secondLink = list.filter({ hasText: "Second message" }).locator("a");
    await secondLink.waitFor();
    const saved = await secondLink.elementHandle();
    if (!saved) throw new Error("Expected a visible second row");
    const movingLink = list.filter({ hasText: "Moving job" }).locator("a");
    const movingNode = await movingLink.elementHandle();
    if (!movingNode) throw new Error("Expected a visible moving row");
    await secondLink.focus();
    async function poll() {
      const response = page.waitForResponse(response => response.url() === `${origin}/api/jobs?group=all`);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await response;
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    }
    for (let i = 0; i < 4; i++) {
      await poll();
      expect(await list.count()).toBe(4);
      expect(await secondLink.getAttribute("href")).toBe(`/agents?bot=alpha&chat=${conversationId}`);
      expect(await list.filter({ hasText: "First message" }).locator("a").getAttribute("href")).toBe(await secondLink.getAttribute("href"));
      expect(await saved.evaluate(node => node.isConnected && document.activeElement === node)).toBe(true);
    }
    records = [{ ...moving, state: "succeeded", finishedAt: now + 2000, hasCommittedOutput: true }, second, other];
    await movingLink.focus();
    await poll();
    expect(await list.locator("strong").allTextContents()).toEqual(["Moving job", "Second message", "Other agent message"]);
    expect(await saved.evaluate(node => node.isConnected)).toBe(true);
    expect(await movingNode.evaluate(node => node.isConnected && document.activeElement === node)).toBe(true);
    expect(reads).toBeGreaterThanOrEqual(6);

    partial = ["alpha"];
    records = [];
    for (let i = 0; i < 2; i++) {
      await poll();
      expect(await list.locator("strong").allTextContents()).toEqual(["Moving job", "Second message"]);
      expect(await list.filter({ hasText: "Last confirmed" }).count()).toBe(2);
      expect(await movingNode.evaluate(node => node.isConnected && document.activeElement === node)).toBe(true);
    }
    partial = [];
    records = [second];
    await poll();
    expect(await list.locator("strong").allTextContents()).toEqual(["Second message"]);
    expect(await list.filter({ hasText: "Last confirmed" }).count()).toBe(0);

    const db = new Database(stateFile(agentDirectory("alpha")));
    try {
      const jobs = new JobStore(db);
      jobs.enqueueOnce("record-one", "Recorded first", "Actual first result");
      jobs.enqueueOnce("record-two", "Recorded second");
      jobs.failBeforeStart("record-two", "Fixture failure");
    } finally { db.close(); }
    let redundantReads = 0;
    await page.route(`${origin}/api/jobs?agent=alpha`, route => {
      redundantReads++;
      return route.fulfill({ json: { jobs: [{ ...first, id: "record-two" }, { ...moving, id: "record-one" }], partial: [] } });
    });
    await page.goto(`${origin}/agents/alpha?tab=jobs`);
    const recent = page.locator("#job-list .job-entry");
    await recent.filter({ hasText: "Recorded first" }).waitFor();
    const one = recent.filter({ hasText: "Recorded first" });
    const two = recent.filter({ hasText: "Recorded second" });
    expect(await one.locator(".ws-status").textContent()).toBe("Completed");
    expect(await two.locator(".ws-status").textContent()).toBe("Failed");
    await one.getByText("View result", { exact: true }).click();
    expect(await one.locator(".job-draft").textContent()).toBe("Actual first result");
    await expect.poll(() => page.locator("#agent-overview").textContent()).toContain("Recent outputs");
    expect(redundantReads).toBe(0);
    expect(await one.getByRole("link", { name: "Open job" }).getAttribute("href")).toBe("/jobs/alpha/record-one");
    const resultNode = await one.elementHandle();
    if (!resultNode) throw new Error("Expected a recorded result row");
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Pause future jobs" }).click();
    await page.getByRole("button", { name: "Resume jobs" }).waitFor();
    expect(await resultNode.evaluate(node => node.isConnected && node.querySelector("details")?.open)).toBe(true);
    expect(await one.locator(".job-draft").textContent()).toBe("Actual first result");
  });
}, 30000);

it("shares Chief overview requests, retains the confirmed record after failure and resumes on visibility", async () => {
  await withRecoveryDashboard(async (page, origin) => {
    const { post, read } = api(origin);
    const id = randomUUID();
    await post("/api/chief/conversations", { id, title: "Retained fixture conversation" });
    const initial = await read("/api/chief/overview");
    const now = Date.now();
    const snapshot = { ...initial, active: [{ id: "fixture-active", agentId: "chief-of-staff", agentName: "Chief of Staff", title: "Recorded work", state: "running", fresh: true, activity: "Preparing response", dueAt: now, startedAt: now, lastObservedAt: now }] };
    for (const routePath of ["/chief", "/agents?bot=chief-of-staff"]) {
      let active = 0, maximum = 0, requests = 0;
      let release!: () => void;
      const first = new Promise<void>(resolve => { release = resolve; });
      let fail = false;
      const overviewRoute = `${origin}/api/chief/overview`;
      await page.route(overviewRoute, async route => {
        requests++; active++; maximum = Math.max(active, maximum);
        try {
          if (requests === 1) await first;
          if (fail) { fail = false; await route.abort(); }
          else await route.fulfill({ json: { ...snapshot, checkedAt: Date.now() } });
        } finally { active--; }
      });
      await page.goto(`${origin}${routePath}`, { waitUntil: "domcontentloaded" });
      await expect.poll(() => requests).toBeGreaterThan(0);
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      release();
      await expect.poll(() => page.locator("#chief-status").textContent()).toContain("Running");
      const status = routePath === "/chief" ? page.locator(".ws-chief-status") : page.locator(".agents-bot-row[aria-current=true]");
      expect(await status.textContent()).toMatch(/Running|working/i);
      const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
      await editor.fill("Preserve this unsent draft.");
      // Hold the failed observation until the next visibility event, not the active polling clock.
      await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, value: true }));
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect.poll(() => active).toBe(0);
      fail = true;
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, value: false });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect.poll(() => page.locator("#chief-status").textContent()).toBe("Status unavailable");
      await expect.poll(() => status.textContent()).toContain("Status unavailable");
      expect(await editor.inputValue()).toBe("Preserve this unsent draft.");
      expect(await page.getByRole("link", { name: "Retained fixture conversation", exact: true }).count()).toBeGreaterThan(0);
      await expect.poll(() => page.locator("#chief-status").textContent(), { timeout: 10000 }).toContain("Running");
      expect(maximum).toBe(1);
      await page.unroute(overviewRoute);
    }
  });
}, 30000);

it("keeps the intentional Chief and Worker pause policies for new and recovered messages", async () => {
  await withRecoveryDashboard(async (page, origin) => {
    pauseFleet(true);
    for (const { agentId, canSend } of [{ agentId: "chief-of-staff", canSend: false }, { agentId: "alpha", canSend: true }]) {
      const chief = agentId === "chief-of-staff";
      const base = chief ? "/api/chief/conversations" : `/api/agents/${agentId}/conversations`;
      const route = chief ? "/chief" : `/agents?bot=${agentId}`;
      await page.goto(`${origin}${route}`);
      const editor = page.getByRole("textbox", { name: chief ? "Message your Chief of Staff" : `Message ${agentId}` });
      const send = page.getByRole("button", { name: "Send message" });
      const retry = page.getByRole("button", { name: "Retry same message" });
      await page.getByText(chief ? "Work is paused." : "Agent paused or needs review. Messages will wait for dispatch.", { exact: true }).waitFor();
      await page.getByLabel("Conversation work mode").selectOption("text");
      const text = `  A paused ${agentId} message.  `;
      await editor.fill(text);
      await expect.poll(() => send.isEnabled()).toBe(canSend);
      expect(await editor.isEditable()).toBe(true);
      let payload: unknown;
      await page.route(`${origin}${base}/messages`, async intercepted => {
        payload = intercepted.request().postDataJSON();
        await intercepted.abort();
      });
      if (canSend) {
        await send.click();
        await retry.waitFor();
        expect(await retry.isEnabled()).toBe(true);
        expect(payload).toMatchObject({ text, workMode: "text", modelSelection: null });
        expect(await editor.isEditable()).toBe(false);
      } else {
        expect(payload).toBeUndefined();
        pauseFleet(false);
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await expect.poll(() => send.isEnabled()).toBe(true);
        await send.click();
        await retry.waitFor();
        pauseFleet(true);
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await expect.poll(() => retry.isDisabled()).toBe(true);
        expect(payload).toMatchObject({ text, workMode: "text", modelSelection: null });
      }
      await page.unroute(`${origin}${base}/messages`);
    }
  });
}, 30000);

it("refreshes Chief pause state after a visibility event overlaps a stale overview read", async () => {
  await withRecoveryDashboard(async (page, origin) => {
    pauseFleet(false);
    await page.goto(`${origin}/chief`);
    const editor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
    const send = page.getByRole("button", { name: "Send message" });
    const retry = page.getByRole("button", { name: "Retry same message" });
    await expect.poll(() => page.locator("#chief-status").textContent()).not.toContain("paused");

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let requests = 0, active = 0, maximum = 0;
    const overviewRoute = `${origin}/api/chief/overview`;
    await page.route(overviewRoute, async route => {
      requests++; active++; maximum = Math.max(maximum, active);
      try {
        const response = await route.fetch();
        if (requests === 1) await held;
        await route.fulfill({ response });
      } finally { active--; }
    });
    let sends = 0, submitted: unknown;
    await page.route(`${origin}/api/chief/conversations/messages`, route => {
      sends++; submitted = route.request().postDataJSON();
      return route.abort();
    });
    await editor.fill("Keep this failed message for the same-message retry.");
    await send.click();
    await retry.waitFor();
    await expect.poll(() => requests).toBe(1);
    expect(await retry.isEnabled()).toBe(true);
    expect(sends).toBe(1);
    expect(submitted).toMatchObject({ text: "Keep this failed message for the same-message retry.", id: expect.any(String) });
    await page.evaluate(() => {
      const native = window.setTimeout.bind(window);
      window.setTimeout = ((handler: TimerHandler, timeout = 0, ...args: unknown[]) =>
        timeout >= 900 ? 0 : native(handler, timeout, ...args)) as typeof window.setTimeout;
    });

    pauseFleet(true);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    release();
    await expect.poll(() => requests).toBe(2);
    await expect.poll(() => page.locator("#chief-status").textContent()).toContain("paused");
    await expect.poll(() => retry.isDisabled()).toBe(true);
    expect(maximum).toBe(1);
    expect(sends).toBe(1);
    await page.unroute(overviewRoute);
  });
}, 30000);


it("serves the real workspace and practice modules but not the retired demo entry point", async () => {
  await withRecoveryDashboard(async (_page, origin) => {
    for (const route of ["/classic", "/chief", "/agents", "/jobs", "/jobs/walkthrough", "/work?view=sample", "/finance",
      "/workspace-chief-panels.js", "/workspace-job-pages.js", "/workspace-pages.js", "/workspace-finance.js", "/home.js"]) {
      expect((await fetch(origin + route)).status, route).toBe(200);
    }
    for (const path of ["/index.html", "/dashboard.js", "/chat.js", "/finance.js", "/demo-workspaces.js"]) {
      expect((await fetch(origin + path)).status, path).toBe(404);
    }
  });
}, 30000);
