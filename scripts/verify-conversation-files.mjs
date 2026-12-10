import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";

const fleet = await mkdtemp(join(process.cwd(), ".scratch", "conversation-files-browser-"));
process.env.ARCHIPELAGO_HOME = fleet;
delete process.env.ARCHIPELAGO_ALLOW_PAID;
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  assert.equal(new URL(input instanceof Request ? input.url : String(input)).hostname, "127.0.0.1");
  return realFetch(input, { ...init, redirect: "error" });
};
let releaseUpdate, releaseAnswer;
const update = new Promise(resolve => { releaseUpdate = resolve; });
const answer = new Promise(resolve => { releaseAnswer = resolve; });
const tool = (name, args) => ({
  id: crypto.randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
});
let turns = 0;
const fixture = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const payload = JSON.parse(body);
  const turn = ++turns;
  const fileTools = ["collect_subagent", "list_files", "mkdir", "read_file", "spawn_subagent", "write_file"];
  const chiefTools = ["delegate_work", "growth_status", "list_delegated_files", "list_worker_conversations",
    "read_delegated_file", "read_worker_conversation"];
  assert.deepEqual(payload.tools.map(tool => tool.function.name).sort(), [
    ...fileTools, ...(turn >= 4 ? chiefTools : []),
  ].sort());
  if (turn === 2) await update;
  if (turn === 3) await answer;
  const calls = turn === 1 ? [
    tool("mkdir", { path: "reports" }),
    tool("mkdir", { path: "reports/2026" }),
    tool("write_file", { path: "reports/2026/note.txt", content: "Initial note" }),
    tool("read_file", { path: "missing.txt" }),
  ] : turn === 2 ? [
    tool("write_file", { path: "reports/2026/note.txt", content: "Edited note" }),
    tool("write_file", { path: "reports/2026/analysis.csv", content: "item,amount\nnotebook,10\n" }),
  ] : turn === 4 ? [
    tool("write_file", { path: "chief-note.txt", content: "Chief workspace output" }),
  ] : [];
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({
    id: `browser-file-${turn}`, model: "z-ai/glm-5.3-flash-20260826",
    usage: { prompt_tokens: 200, completion_tokens: 50, cost: 0.0000014 },
    choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
      message: calls.length ? { tool_calls: calls } : { content: "Files saved. A filename alone, imaginary.md, is not an artifact." } }],
  }));
});
const listen = async server => {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
let server, browser;
try {
  process.env.ARCHIPELAGO_FIXTURE_URL = await listen(fixture);
  const { createConfiguredAgent } = await import("../src/local-config.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const alpha = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare notes.", openRouterKey: "fixture-key" });
  const beta = await createConfiguredAgent({ id: "beta", name: "Beta", instructions: "Own files.", openRouterKey: "other-fixture-key" });
  const chief = await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Prepare notes.", openRouterKey: "chief-fixture-key" });
  await writeFile(join(alpha, "workspace", "legacy.txt"), "Unassociated note");
  await writeFile(join(beta, "workspace", "private.txt"), "Beta note");
  server = createDashboardServer();
  const origin = await listen(server);
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  browser = await engine.launch(engine === chromium ? { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" } : {});
  const context = await browser.newContext({ viewport: { width: 1268, height: 789 }, acceptDownloads: true, reducedMotion: "reduce" });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${origin}/agents?bot=alpha&new=1`);
  const editor = page.getByRole("textbox", { name: "Message Alpha" });
  await editor.fill("Make and update a nested report.");
  await page.getByRole("combobox", { name: "Conversation work mode" }).selectOption("files");
  await page.getByRole("button", { name: "Send message" }).click();
  const inspector = page.locator(".agents-inspector");
  const row = name => inspector.getByRole("treeitem", { name, exact: true });
  await inspector.getByRole("tab", { name: "Files" }).click();
  await row("reports").waitFor();
  await row("reports").click();
  await row("2026").click();
  await row("note.txt").click();
  await inspector.getByText("Initial note", { exact: true }).waitFor();
  assert.equal(await inspector.getByLabel("Work context").inputValue(), "work");
  assert.equal(await row("legacy.txt").count(), 0);
  assert.equal(await row("private.txt").count(), 0);
  await page.getByText("missing.txt · Workspace item is missing.", { exact: true }).first().waitFor();
  releaseUpdate();
  await row("analysis.csv").waitFor();
  await inspector.getByText("Edited note", { exact: true }).waitFor();
  assert.equal(await row("note.txt").getAttribute("aria-selected"), "true");
  assert.equal(await row("2026").getAttribute("aria-expanded"), "true");
  assert.equal(await row("analysis.csv").locator(".ph-file-csv").count(), 1);
  const download = page.waitForEvent("download");
  await inspector.getByRole("link", { name: "Download file" }).click();
  const file = await download;
  assert.equal(await readFile(await file.path(), "utf8"), "Edited note");
  assert.equal(await readFile(join(alpha, "workspace", "reports/2026/note.txt"), "utf8"), "Edited note");
  releaseAnswer();
  await page.getByText(/Files saved. A filename alone/).waitFor();
  assert.equal(await row("imaginary.md").count(), 0);
  await inspector.getByLabel("Work context").selectOption("agent");
  await row("legacy.txt").click();
  await inspector.getByText("Originating work unknown.").waitFor();
  await inspector.getByLabel("Work context").selectOption("work");
  await inspector.getByText("Edited note", { exact: true }).waitFor();
  assert.equal(await row("legacy.txt").count(), 0);
  const chat = new URL(page.url()).searchParams.get("chat");
  const record = await fetch(`${origin}/api/agents/alpha/conversations/${chat}`).then(response => response.json());
  await page.goto(`${origin}/agents?bot=alpha&run=${record.messages[0].jobId}`);
  await inspector.getByRole("tab", { name: "Files" }).click();
  await row("reports").click();
  await row("2026").click();
  await row("analysis.csv").click();
  await inspector.getByText("item,amount\nnotebook,10\n", { exact: true }).waitFor();
  assert.equal(await row("legacy.txt").count(), 0);
  await page.setViewportSize({ width: 390, height: 789 });
  await page.getByRole("button", { name: "Open agent context" }).click();
  await inspector.getByText("item,amount\nnotebook,10\n", { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1268, height: 789 });
  await page.goto(`${origin}/agents?bot=chief-of-staff&new=1`);
  await page.getByRole("textbox", { name: "Message your Chief of Staff" }).fill("Write a Chief note.");
  await page.getByRole("combobox", { name: "Conversation work mode" }).selectOption("files");
  await page.getByRole("button", { name: "Send message" }).click();
  await inspector.getByRole("tab", { name: "Files" }).click();
  await row("chief-note.txt").click();
  await inspector.getByText("Chief workspace output", { exact: true }).waitFor();
  await page.getByText(/Files saved. A filename alone/).waitFor();
  assert.equal(await readFile(join(chief, "workspace", "chief-note.txt"), "utf8"), "Chief workspace output");
  assert.equal(await row("reports").count(), 0);
  assert.equal(turns, 5);
  assert.deepEqual(errors, []);
  console.log("Conversation files: real nested writes and update during active work, failed operation, scopes, preview, download and drawer passed.");
} finally {
  releaseUpdate();
  releaseAnswer();
  await browser?.close();
  for (const instance of [server, fixture].filter(Boolean)) {
    await new Promise(resolve => { instance.close(resolve); instance.closeAllConnections(); });
  }
  await rm(fleet, { recursive: true, force: true });
}
