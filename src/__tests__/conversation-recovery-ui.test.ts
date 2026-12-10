import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { initializeAgent, setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { saveResearchAllowance } from "../state/conversation-research.js";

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
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const chats: { url: string; answer: string }[] = [];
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
      advance?.();
      await expect.poll(() => answer.textContent(), { timeout: 10000 }).toContain(more);
      expect(await source.evaluate(node => document.activeElement === node)).toBe(true);
      expect(await page.getByText("Provisional response · No committed result", { exact: true }).isVisible()).toBe(true);
      finish?.();
      await expect.poll(() => answer.textContent(), { timeout: 10000 }).toContain("The completed response.");
      expect(await source.evaluate(node => document.activeElement === node)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      chats.push({ url: page.url(), answer: ".worker-chat-turn .agents-job-answer" });
    }
    await page.goto(`${origin}/chief?new=1`);
    await page.getByLabel("Conversation work mode").selectOption("text");
    await page.getByLabel("Message your Chief of Staff").fill("Review the historical checklist.");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    const answer = page.locator("#chief-history .chief-answer");
    await answer.getByRole("link", { name: "fixture checklist" }).waitFor();
    finish?.();
    await expect.poll(() => answer.textContent()).toContain("The completed response.");
    chats.push({ url: page.url(), answer: "#chief-history .chief-answer" });
    expect(calls).toBe(3);
    fs.chmodSync(path.join(home, "research.db"), 0o644);
    for (const width of [1268, 390]) {
      await page.setViewportSize({ width, height: 789 });
      for (const chat of chats) {
        await page.goto(chat.url);
        await page.getByText("Source records unavailable.", { exact: true }).waitFor();
        expect(await page.locator(chat.answer).textContent()).toContain("The completed response.");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
    }
    fs.chmodSync(path.join(home, "research.db"), 0o600);
    await page.reload();
    await page.locator("#chief-history .chief-answer").getByText(/The completed response/).waitFor();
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
