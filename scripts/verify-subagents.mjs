import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";

const fleet = await mkdtemp(join(process.cwd(), ".scratch", "subagent-browser-"));
process.env.ARCHIPELAGO_HOME = fleet;
delete process.env.ARCHIPELAGO_ALLOW_PAID;
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  assert.equal(new URL(input instanceof Request ? input.url : String(input)).hostname, "127.0.0.1");
  return originalFetch(input, { ...init, redirect: "error" });
};
const model = "z-ai/glm-5.3-flash-20260826";
const tool = (name, args) => ({
  id: crypto.randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
});
let release;
const wait = new Promise(resolve => { release = resolve; });
const requests = [];
const fixture = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  requests.push(JSON.parse(body));
  const turn = requests.length;
  const chief = turn >= 5;
  const task = chief ? "Write the Chief's private report." : "Write the Worker's private note.";
  if (turn === 2) await wait;
  const calls = turn === 9 ? [tool("spawn_subagent", {
    title: "Budget-limited review", task: "Review this note.", fileAccess: "none",
  })] : turn === 1 || turn === 5 ? [tool("spawn_subagent", {
    title: chief ? "Chief report" : "Worker note", task, fileAccess: "write",
  })] : turn === 2 || turn === 6 ? [
    tool("write_file", { path: "child.txt", content: task }),
  ] : [];
  const content = turn === 3 || turn === 7 ? `Child result: ${task}` : `Parent incorporated: ${task}`;
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({
    id: `browser-child-${turn}`, model,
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
  const worker = await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Make notes.", openRouterKey: "fixture" });
  const chief = await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Make reports.", openRouterKey: "fixture" });
  for (const directory of [worker, chief]) setUnattended(directory, {
    dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000,
  });
  server = createDashboardServer();
  const origin = await listen(server);
  const engine = process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium;
  browser = await engine.launch(engine === chromium ? { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" } : {});
  const context = await browser.newContext({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));

  const send = async (agent, name, message, target = page) => {
    await target.goto(`${origin}/agents?bot=${agent}&new=1`);
    await target.getByRole("textbox", { name }).fill(message);
    await target.getByRole("combobox", { name: "Conversation work mode" }).selectOption("files");
    await target.getByRole("button", { name: "Send message" }).click();
  };
  const card = page.locator(".ws-subagent-card");
  const summary = card.locator("summary");
  await send("alpha", "Message Alpha", "Delegate the local note.");
  await card.getByText("Subagent · Worker note", { exact: true }).waitFor();
  await card.getByText("Working", { exact: true }).waitFor();
  await card.getByText(/OpenRouter · z-ai\/glm-5.3-flash · Requested/).waitFor();
  assert.equal(await card.locator(".ws-subagent-provider").getAttribute("data-provider"), "openrouter");
  assert.ok((await card.locator(".ws-subagent-provider").evaluate(node => getComputedStyle(node).maskImage)).includes("openrouter.svg"));
  await summary.focus();
  await page.keyboard.press("Enter");
  assert.equal(await card.getAttribute("open"), "");
  await card.getByText("Assigned task", { exact: true }).waitFor();
  await card.getByText("Model selection", { exact: true }).waitFor();
  await card.getByText(/The only authorized bounded model supports text and workspace write tools/).waitFor();
  await card.getByText(/USD 0.0356 input \/ 0.0815 output per million tokens/).waitFor();
  await card.getByText("Write the Worker's private note.", { exact: true }).first().waitFor();
  release();
  await card.getByText("Completed", { exact: true }).first().waitFor();
  await card.getByText(`OpenRouter · ${model}`, { exact: true }).waitFor();
  await card.getByText("Associated files", { exact: true }).waitFor();
  await card.getByText("child.txt · write_file", { exact: true }).waitFor();
  await page.getByText("Parent incorporated: Write the Worker's private note.", { exact: true }).waitFor();
  assert.equal(await readFile(join(worker, "workspace", "child.txt"), "utf8"), "Write the Worker's private note.");
  assert.equal(await summary.evaluate(node => document.activeElement === node), true);
  const childId = await card.getAttribute("data-subagent-id");
  await page.reload();
  await card.waitFor();
  assert.equal(await card.getAttribute("data-subagent-id"), childId);
  assert.equal(await card.getAttribute("open"), "");
  await card.getByText("Child result: Write the Worker's private note.", { exact: true }).first().waitFor();
  await page.setViewportSize({ width: 390, height: 789 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await page.setViewportSize({ width: 1268, height: 789 });
  await send("chief-of-staff", "Message your Chief of Staff", "Delegate the local report.");
  await card.getByText("Subagent · Chief report", { exact: true }).waitFor();
  await card.getByText(`OpenRouter · ${model}`, { exact: true }).waitFor();
  await page.getByText("Parent incorporated: Write the Chief's private report.", { exact: true }).waitFor();
  await summary.click();
  await card.getByText("Child result: Write the Chief's private report.", { exact: true }).first().waitFor();
  assert.equal(await readFile(join(chief, "workspace", "child.txt"), "utf8"), "Write the Chief's private report.");
  const chiefChat = new URL(page.url()).searchParams.get("chat");
  assert.ok(chiefChat);
  const chiefPage = await context.newPage();
  chiefPage.on("pageerror", error => errors.push(error.message));
  await chiefPage.goto(`${origin}/chief?chat=${chiefChat}`);
  const chiefCard = chiefPage.locator(".ws-subagent-card");
  await chiefCard.getByText("Subagent · Chief report", { exact: true }).waitFor();
  assert.equal(await chiefCard.getAttribute("data-subagent-id"), await card.getAttribute("data-subagent-id"));
  await chiefCard.locator("summary").click();
  await chiefCard.getByText("Child result: Write the Chief's private report.", { exact: true }).first().waitFor();
  assert.equal(requests.length, 8);
  assert.equal(requests[1].messages[1].content, "Write the Worker's private note.");
  assert.equal(requests[5].messages[1].content, "Write the Chief's private report.");
  assert.ok(requests[3].messages.some(message => message.role === "tool" && message.content.includes("Child result:")));
  assert.ok(requests[7].messages.some(message => message.role === "tool" && message.content.includes("Child result:")));
  setUnattended(worker, { dailyLimitNanos: 1_006_600, lifetimeLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
  const limitedPage = await context.newPage();
  limitedPage.on("pageerror", error => errors.push(error.message));
  await send("alpha", "Message Alpha", "Try a review with limited allowance.", limitedPage);
  const limitedCard = limitedPage.locator(".ws-subagent-card");
  await limitedCard.getByText("Subagent · Budget-limited review", { exact: true }).waitFor();
  await limitedCard.getByText("Blocked", { exact: true }).waitFor();
  await limitedCard.getByText("No model selected", { exact: true }).waitFor();
  await limitedCard.locator("summary").click();
  await limitedCard.getByText("The remaining approved allowance cannot cover a bounded subagent request.", { exact: true }).first().waitFor();
  assert.equal(requests.length, 9);
  assert.deepEqual(errors, []);
  console.log("Subagents: real Worker and Chief child requests, model selection and budget blockers, live/settled provider identity, keyboard disclosure, focus, file evidence, reload and narrow layout passed.");
} finally {
  release();
  await browser?.close();
  for (const instance of [server, fixture].filter(Boolean)) {
    await new Promise(resolve => { instance.close(resolve); instance.closeAllConnections(); });
  }
  await rm(fleet, { recursive: true, force: true });
}
