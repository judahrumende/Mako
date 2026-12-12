import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { privateWrite } from "../inference/chatgpt-session.js";

it.each(["committed", "blocked"])("shows the existing initial review during launch and after reload (%s)", async outcome => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-chief-launch-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  const actualFetch = globalThis.fetch;
  let providerCalls = 0;
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fixture-api-key");
    if (url.href === "https://api.openai.com/v1/models/gpt-6-luna") return Response.json({ id: "gpt-6-luna" });
    if (url.href === "https://api.openai.com/v1/responses/input_tokens") return Response.json({ input_tokens: 40 });
    if (url.href !== "https://api.openai.com/v1/responses") throw new Error(`Unexpected outbound request ${url.hostname}`);
    const call = ++providerCalls;
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: "gpt-6-luna", store: false });
    if (call > 1) await pending;
    const output = call === 1 ? [
      { type: "reasoning", content: [{ text: "PRIVATE_FIXTURE_TEXT" }] },
      { type: "function_call", call_id: "fixture-finance", namespace: "workspace", name: "growth_status", arguments: "{}" },
    ] : [{ type: "message", content: [{ type: "output_text", text: "Initial review: confirm the next funded action." }] }];
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
      id: `fixture-${call}`, model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 }, output,
    } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  });
  const server = createDashboardServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    privateWrite("chatgpt-session.json", JSON.stringify({
      clientId: "fixture", subject: "fixture", email: "fixture@example.com", accessToken: "fixture",
      refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3600_000, checkedAt: Date.now(),
      refreshedAt: Date.now(), model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"],
    }));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local dashboard address.");
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (url: string, body: object) => actualFetch(`${origin}${url}`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const detail = async () => (await actualFetch(`${origin}/api/agents/chief-of-staff`)).json();
    expect((await post("/api/agents", { id: "chief-of-staff", name: "Chief of Staff", instructions: "Review existing work.", provider: "openai" })).status).toBe(201);
    const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
    browser = await engine.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1268, height: 789 } });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await page.goto(`${origin}/chief?launch=1`);
    const review = page.getByRole("region", { name: "Initial business review" });
    const draft = page.getByLabel("Message your Chief of Staff");
    const status = review.locator(".ws-run-label");
    const result = review.locator(".chief-answer");
    const spinner = review.locator(".ac-status .ac-spinner");
    await expect.poll(() => status.textContent()).toBe("Queued · Waiting to start");
    await review.getByText("Connect the OpenAI API backup in Settings.").waitFor();
    expect(await spinner.isVisible()).toBe(false);
    expect((await detail()).jobs).toEqual([expect.objectContaining({ id: "initial-review", state: "queued", attempts: [] })]);
    expect(providerCalls).toBe(0);
    await draft.fill("Keep this unsent launch draft.");
    await page.reload();
    await expect.poll(() => status.textContent()).toBe("Queued · Waiting to start");
    expect(await draft.inputValue()).toBe("Keep this unsent launch draft.");
    expect(new URL(page.url()).searchParams.get("launch")).toBe("1");
    expect((await post("/api/openai", { key: "fixture-api-key" })).status).toBe(200);
    await expect.poll(() => providerCalls, { timeout: 8000 }).toBe(2);
    await review.getByText("Checking business finances", { exact: true }).waitFor();
    await expect.poll(() => status.textContent()).toBe("Working · Waiting for response");
    expect(await review.getByText("PRIVATE_FIXTURE_TEXT").count()).toBe(0);
    expect(await result.isVisible()).toBe(false);
    expect(await spinner.isVisible()).toBe(true);
    if (outcome === "committed") {
      const exactRead = `${origin}/api/jobs/chief-of-staff/initial-review`;
      await page.route(exactRead, route => route.fulfill({ status: 503, json: { error: "Fixture read interruption" } }));
      await expect.poll(() => status.textContent(), { timeout: 5000 }).toBe("Status unconfirmed");
      await review.getByText("Couldn’t refresh this review.", { exact: false }).waitFor();
      expect(await spinner.isVisible()).toBe(false);
      await review.getByText("Checking business finances", { exact: true }).waitFor();
      await page.unroute(exactRead);
      await expect.poll(() => status.textContent(), { timeout: 5000 }).toBe("Working · Waiting for response");
    }
    const disclosure = review.locator(".ws-run-disclosure");
    const summary = disclosure.locator("summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    expect(await disclosure.evaluate(node => (node instanceof HTMLDetailsElement) && node.open)).toBe(false);
    await page.reload();
    await expect.poll(() => status.textContent()).toBe("Working · Waiting for response");
    expect(await disclosure.evaluate(node => (node instanceof HTMLDetailsElement) && node.open)).toBe(false);
    expect(await draft.inputValue()).toBe("Keep this unsent launch draft.");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 600 });
    await summary.focus();
    await page.keyboard.press("Enter");
    await review.getByText("Checking business finances", { exact: true }).waitFor();
    expect(await spinner.evaluate(node => getComputedStyle(node).animationName)).toBe("none");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const answerNode = await result.elementHandle();
    const reviewNode = await review.elementHandle();
    if (outcome === "blocked") {
      expect((await post("/api/agents/chief-of-staff/pause", {})).status).toBe(200);
    }
    await draft.focus();
    release();
    const expected = outcome === "blocked" ? "Needs review" : "Completed";
    await expect.poll(() => status.textContent(), { timeout: 15000 }).toBe(expected);
    expect(await spinner.isVisible()).toBe(false);
    expect(await review.evaluate((node, earlier) => node === earlier, reviewNode)).toBe(true);
    expect(await result.evaluate((node, earlier) => node === earlier, answerNode)).toBe(true);
    expect(await draft.evaluate(node => node === document.activeElement)).toBe(true);
    if (outcome === "blocked") {
      expect(await result.isVisible()).toBe(false);
      await review.getByText("Worker stopped or agent paused.", { exact: true }).waitFor();
      expect(await review.getByRole("link", { name: "Review this job" }).getAttribute("href")).toBe("/agents/chief-of-staff?tab=jobs#reviews");
    } else {
      await review.getByText("Committed result", { exact: true }).waitFor();
      await result.getByText("Initial review: confirm the next funded action.").waitFor();
    }
    await page.evaluate(() => localStorage.setItem("archipelago.theme", "light"));
    await page.reload();
    await expect.poll(() => status.textContent()).toBe(expected);
    expect(await page.locator("html").getAttribute("data-theme")).toBe("light");
    expect(await draft.inputValue()).toBe("Keep this unsent launch draft.");
    expect(await review.getByRole("link", { name: "View job record" }).getAttribute("href")).toBe("/jobs/chief-of-staff/initial-review");
    expect((await detail()).jobs).toEqual([expect.objectContaining({
      id: "initial-review", state: outcome === "blocked" ? "needs_review" : "succeeded", attempts: expect.arrayContaining([
        expect.objectContaining({ provider: "openai" }),
      ]),
    })]);
    expect((await detail()).jobs[0].attempts).toHaveLength(2);
    expect(providerCalls).toBe(2);
    const destination = outcome === "blocked" ? "/agents/chief-of-staff?tab=jobs#reviews" : "/jobs/chief-of-staff/initial-review";
    await review.getByRole("link", { name: outcome === "blocked" ? "Review this job" : "View job record" }).click();
    await page.waitForURL(`${origin}${destination}`);
    await page.goBack();
    await expect.poll(() => status.textContent()).toBe(expected);
    expect(await draft.inputValue()).toBe("Keep this unsent launch draft.");
    await page.goto(`${origin}/chief?new=1`);
    await page.getByRole("heading", { name: "What can I help with?", exact: true }).waitFor();
    expect(await review.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    release();
    await browser?.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 45000);
