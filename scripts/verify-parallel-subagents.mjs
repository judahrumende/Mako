import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";

const fleet = await mkdtemp(join(process.cwd(), ".scratch", "parallel-subagent-browser-"));
process.env.ARCHIPELAGO_HOME = fleet;
process.env.ARCHIPELAGO_ALLOW_PAID = "0";
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  assert.equal(new URL(input instanceof Request ? input.url : String(input)).hostname, "127.0.0.1");
  return originalFetch(input, { ...init, redirect: "error" });
};
const model = "z-ai/glm-5.3-flash-20260826";
const tasks = ["Prepare supplier note", "Prepare invoice note"];
const tool = (name, args) => ({
  id: crypto.randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
});
const gates = tasks.map(() => {
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  return { ready, release };
});
const requested = [];
const received = [];
const fixture = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const payload = JSON.parse(body);
  const child = tasks.indexOf(payload.messages[1]?.content);
  const results = payload.messages.filter(message => message.role === "tool");
  let calls = [], content = "";
  if (child === -1 && !results.length) {
    calls = tasks.map(task => tool("spawn_subagent", { title: task, task, fileAccess: "write" }));
  } else if (child !== -1 && !results.length) {
    requested.push(child);
    await gates[child].ready;
    calls = [tool("write_file", { path: `note-${child}.txt`, content: tasks[child] })];
  } else if (child !== -1) {
    content = `Result: ${tasks[child]}`;
  } else {
    received.push(...results.map(result => JSON.parse(result.content)));
    content = "Reviewed both independent notes.";
  }
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({
    id: crypto.randomUUID(), model,
    usage: { prompt_tokens: 200, completion_tokens: 50, cost: 0.0000014 },
    choices: [{ finish_reason: calls.length ? "tool_calls" : "stop",
      message: calls.length ? { tool_calls: calls } : { content } }],
  }));
});
const listen = async server => {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
let server, browser;
try {
  process.env.ARCHIPELAGO_FIXTURE_URL = await listen(fixture);
  const { createConfiguredAgent, setUnattended } = await import("../src/local-config.ts");
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const worker = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Prepare business notes.", openRouterKey: "fixture" });
  setUnattended(worker, { dailyLimitNanos: 10_000_000, lifetimeLimitNanos: 10_000_000, maxRequestNanos: 1_000_000 });
  server = createDashboardServer();
  const origin = await listen(server);
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  browser = await engine.launch(engine === chromium ? { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" } : {});
  const context = await browser.newContext({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${origin}/agents?bot=alpha&new=1`);
  await page.getByRole("textbox", { name: "Message Alpha" }).fill("Prepare independent business notes.");
  await page.getByRole("combobox", { name: "Conversation work mode" }).selectOption("files");
  await page.getByRole("button", { name: "Send message" }).click();
  const cards = tasks.map(task => page.locator(".ws-subagent-card").filter({ hasText: `Subagent · ${task}` }));
  for (const card of cards) {
    await card.getByText("Working", { exact: true }).waitFor();
    await card.getByText(/OpenRouter · z-ai\/glm-5.3-flash · Requested/).waitFor();
  }
  assert.deepEqual(requested.sort(), [0, 1]);
  const ids = await Promise.all(cards.map(card => card.getAttribute("data-subagent-id")));
  assert.notEqual(ids[0], ids[1]);
  await cards[0].locator("summary").click();
  gates[0].release();
  await cards[0].locator(".ws-subagent-status").getByText("Completed", { exact: true }).waitFor();
  await cards[0].getByText("note-0.txt · write_file", { exact: true }).waitFor();
  assert.equal(await cards[1].locator(".ws-subagent-status").textContent(), "Working");
  assert.equal(received.length, 0);
  await page.reload();
  await cards[0].getByText(`Result: ${tasks[0]}`, { exact: true }).first().waitFor();
  await cards[1].getByText("Working", { exact: true }).waitFor();
  assert.deepEqual(await Promise.all(cards.map(card => card.getAttribute("data-subagent-id"))), ids);
  gates[1].release();
  await cards[1].getByText("Completed", { exact: true }).waitFor();
  await page.getByText("Reviewed both independent notes.", { exact: true }).waitFor();
  await cards[1].locator("summary").click();
  await cards[1].getByText("note-1.txt · write_file", { exact: true }).waitFor();
  assert.deepEqual(received.map(result => result.subagentId), ids);
  assert.deepEqual(received.map(result => result.result), tasks.map(task => `Result: ${task}`));
  assert.deepEqual(await Promise.all(tasks.map((_, index) => readFile(join(worker, "workspace", `note-${index}.txt`), "utf8"))), tasks);
  await page.setViewportSize({ width: 390, height: 789 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  for (const card of cards) assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  assert.deepEqual(errors, []);
  console.log("Parallel subagents: simultaneous real requests, independent live cards, completion during sibling work, reload, exact parent results and narrow layout passed.");
} finally {
  for (const gate of gates) gate.release();
  await browser?.close();
  for (const instance of [server, fixture].filter(Boolean)) {
    await new Promise(resolve => { instance.close(resolve); instance.closeAllConnections(); });
  }
  await rm(fleet, { recursive: true, force: true });
}
