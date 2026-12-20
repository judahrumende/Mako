import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { work } from "../agent/worker.js";
import { createDashboardServer } from "../dashboard/server.js";
import { workspaceJob } from "../jobs/workspace-reads.js";
import { initializeAgent } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";

it("keeps recorded run activity and interrupted provisional text while only exporting committed results", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-run-detail-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  const actualFetch = fetch;
  let providerCalls = 0;
  const encoder = new TextEncoder();
  const frame = (event: unknown) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
  const completed = "The committed draft";
  let finish: (() => void) | undefined;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.href === "https://api.openai.com/v1/responses/input_tokens") return Response.json({ input_tokens: 40 });
    if (url.href !== "https://api.openai.com/v1/responses") throw new Error("Unexpected outbound request.");
    const call = ++providerCalls;
    if (call === 2 || call === 3) {
      const output = call === 2
        ? [{ type: "function_call", call_id: "fixture-read", namespace: "workspace", name: "read_file",
          arguments: JSON.stringify({ path: "private-tool-argument.txt" }) }]
        : [{ type: "message", content: [{ type: "output_text", text: "Tool fixture done" }] }];
      return new Response(frame({ type: "response.completed", response: {
        id: `fixture-tool-${call}`, model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 }, output,
      } }), { headers: { "Content-Type": "text/event-stream" } });
    }
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(frame({ type: "response.output_text.delta", delta: "Visible draft" }));
        controller.enqueue(frame({ type: "response.reasoning_summary_text.delta", delta: "Unrequested summary" }));
        controller.enqueue(frame({ type: "response.function_call_arguments.delta", delta: "Private arguments" }));
        finish = () => {
          if (call === 1) {
            controller.enqueue(frame({ type: "response.completed", response: {
              id: "fixture-result", model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
              output: [{ type: "message", content: [{ type: "output_text", text: completed }] }],
            } }));
          } else {
            controller.enqueue(frame({ type: "response.output_text.delta", delta: " interrupted" }));
          }
          controller.close();
          finish = undefined;
        };
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  });
  let server: ReturnType<typeof createDashboardServer> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let run: ReturnType<typeof work> | undefined;
  try {
    const directory = await initializeAgent("alpha", "Prepare drafts only.");
    const config = path.join(directory, "agent.json");
    fs.writeFileSync(config, JSON.stringify({
      ...JSON.parse(fs.readFileSync(config, "utf8")),
      providerChain: ["openai", "chatgpt"], unattended: false,
    }));
    privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
    server = createDashboardServer();
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local server.");
    const origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5_000);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const instructions = "Draft a brief report with a literal instruction.";
    const runId = "dashboard-first";
    run = work("alpha", false, { requestId: "first", prompt: instructions });
    await expect.poll(() => workspaceJob("alpha", runId)?.partialOutput, { timeout: 5000 }).toBe("Visible draft");
    await page.goto(`${origin}/jobs/alpha/${runId}`);
    const activity = page.locator(".ws-run-disclosure");
    const summary = activity.locator("summary");
    await page.getByRole("heading", { name: "Provisional response" }).waitFor().catch(async error => {
      throw new Error(`${String(error)}\n${await page.locator("body").innerText()}`);
    });
    expect(await page.locator(".job-draft").textContent()).toBe("Visible draft");
    expect(await page.getByRole("button", { name: "Copy result" }).isVisible()).toBe(false);
    const stage = await browser.newPage({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
    try {
      await stage.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await stage.goto(`${origin}/agents?bot=alpha&run=${runId}`);
      await stage.locator(".agents-job-answer").getByText("Visible draft", { exact: true }).waitFor();
      expect(await stage.locator(".agents-stage .ws-run-activity").getAttribute("data-state")).toBe("streaming");
      expect(await stage.locator(".agents-stage").getByText("Provisional response · No committed result", { exact: true }).isVisible()).toBe(true);
    } finally { await stage.close(); }
    await summary.click();
    expect(await activity.getByText("Writing response", { exact: true }).count()).toBeGreaterThan(0);
    const task = page.getByText("Task instructions", { exact: true });
    await task.click();
    expect(await page.locator("pre.ws-instructions").textContent()).toBe(instructions);
    await page.route(`${origin}/api/jobs/alpha/${runId}`, route => route.abort(), { times: 1 });
    await page.getByRole("button", { name: "Check status" }).click();
    await page.getByText("Status unconfirmed", { exact: true }).waitFor();
    expect(await page.locator(".job-draft").textContent()).toBe("Visible draft");
    expect(await activity.evaluate(node => (node as HTMLDetailsElement).open)).toBe(true);
    finish?.();
    expect(await run).toMatchObject({ state: "succeeded", jobId: runId });
    run = undefined;
    await page.locator("[data-job-stale]").getByRole("button", { name: "Check status" }).click();
    await page.getByRole("heading", { name: "Result", exact: true }).waitFor();
    expect(await page.locator(".job-draft").textContent()).toBe(completed);
    expect(await activity.evaluate(node => (node as HTMLDetailsElement).open)).toBe(true);
    expect(await task.getAttribute("aria-expanded")).toBe("true");
    expect(await page.locator("pre.ws-instructions").isVisible()).toBe(true);
    expect(await summary.evaluate(node => document.activeElement === node)).toBe(true);
    expect(await page.getByRole("button", { name: "Copy result" }).isVisible()).toBe(true);
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download result" }).click();
    const report = await downloading;
    expect(report.suggestedFilename()).toBe("archipelago-result.md");
    expect(fs.readFileSync((await report.path())!, "utf8")).toBe(completed);
    const record = workspaceJob("alpha", runId);
    expect(record).toMatchObject({ state: "succeeded", output: completed, partialOutput: undefined });
    expect(record?.events.map(event => event.label)).toEqual(expect.arrayContaining([
      "Claim acquired", "Preparing response", "OpenAI API request started", "Writing response", "Response received", "Result committed",
    ]));
    const timestamps = record?.events.map(event => event.at) ?? [];
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
    expect(JSON.stringify(record?.events)).not.toMatch(/Private arguments|Unrequested summary/);
    await page.evaluate(() => {
      localStorage.setItem("archipelago.theme", "system");
    });
    await page.reload();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, colorScheme);
      for (const width of [1440, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 600 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });

    fs.writeFileSync(path.join(directory, "workspace", "private-tool-argument.txt"), "Private tool result fixture");
    const db = createDatabase(path.join(directory, "state.db"));
    let toolRunId: string;
    try { toolRunId = new JobStore(db.raw).enqueue("Inspect a local file."); }
    finally { db.close(); }
    expect(await work("alpha")).toMatchObject({ state: "succeeded", jobId: toolRunId });
    const toolRun = workspaceJob("alpha", toolRunId);
    expect(toolRun?.events.map(event => event.label)).toEqual(expect.arrayContaining([
      "Checking workspace files", "Step completed", "Result committed",
    ]));
    expect(JSON.stringify(toolRun?.events)).not.toMatch(/private-tool-argument|Private tool result fixture/);

    const interruptedId = "dashboard-second";
    run = work("alpha", false, { requestId: "second", prompt: instructions });
    await expect.poll(() => workspaceJob("alpha", interruptedId)?.partialOutput, { timeout: 5000 }).toBe("Visible draft");
    finish?.();
    expect(await run).toMatchObject({ state: "needs_review", jobId: interruptedId });
    run = undefined;
    expect(workspaceJob("alpha", interruptedId)).toMatchObject({
      state: "needs_review", output: null, partialOutput: "Visible draft interrupted",
    });
    await page.goto(`${origin}/jobs/alpha/${interruptedId}`);
    await page.getByRole("heading", { name: "Provisional response" }).waitFor();
    expect(await page.locator(".job-draft").textContent()).toBe("Visible draft interrupted");
    expect(await activity.evaluate(node => (node as HTMLDetailsElement).open)).toBe(false);
    expect(await page.getByRole("button", { name: "Download result" }).isVisible()).toBe(false);
    expect(await page.getByRole("link", { name: "Review this job" }).getAttribute("href")).toBe("/agents/alpha?tab=jobs#reviews");
    await page.reload();
    await page.getByText("Visible draft interrupted", { exact: true }).waitFor();
    await page.goto(`${origin}/jobs/alpha/${runId}`);
    await page.getByText(completed, { exact: true }).waitFor();
    expect(await activity.evaluate(node => (node as HTMLDetailsElement).open)).toBe(true);
    expect(providerCalls).toBe(4);
  } finally {
    finish?.();
    await run;
    await browser?.close();
    if (server) await new Promise<void>(resolve => { server!.close(() => resolve()); server!.closeAllConnections(); });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
