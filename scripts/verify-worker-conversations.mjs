import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";

const fleet = await mkdtemp(join(tmpdir(), "archipelago-worker-chat-"));
process.env.ARCHIPELAGO_HOME = fleet;
delete process.env.ARCHIPELAGO_ALLOW_PAID;
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.hostname, "127.0.0.1");
  return realFetch(input, { ...init, redirect: "error" });
};
const servers = [];
const listen = async server => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
};
const requests = [];
let browser;
try {
  process.env.ARCHIPELAGO_FIXTURE_URL = await listen(createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      id: `worker-chat-${requests.length}`, model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: "A real fixture reply." } }],
    }));
  }));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await listen(createDashboardServer());
  for (const [id, name] of [["chief-of-staff", "Chief"], ["alpha", "Alpha"], ["beta", "Beta"]]) {
    const response = await fetch(`${origin}/api/agents`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id, name, instructions: `Draft for ${name}.`, openRouterKey: `fixture-${id}` }),
    });
    assert.equal(response.status, 201);
  }
  browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.goto(`${origin}/agents?bot=alpha&new=1`);
  const editor = page.getByRole("textbox", { name: "Message Alpha" });
  const send = page.getByRole("button", { name: "Send message" });
  await editor.fill("Exact Alpha instructions.");
  await page.route("**/api/agents/alpha/conversations/*/messages", route => route.abort());
  await send.click();
  await page.getByRole("button", { name: "Retry same message" }).waitFor();
  const chatUrl = page.url();
  assert.match(chatUrl, /chat=[a-f0-9-]{36}/);
  assert.equal(await editor.inputValue(), "Exact Alpha instructions.");
  await page.unroute("**/api/agents/alpha/conversations/*/messages");
  await page.reload();
  await page.getByRole("button", { name: "Retry same message" }).click();
  await page.getByText("A real fixture reply.", { exact: true }).waitFor();
  assert.equal(requests.length, 1);
  assert.equal(await editor.inputValue(), "");
  await editor.fill("An unsent follow-up.");
  await page.getByRole("tab", { name: "Chats" }).click();
  await page.locator(".agents-chat-row").getByText("Exact Alpha instructions.").waitFor();
  assert.match(await page.locator(".agents-chat-row").innerText(), /Owner/);
  assert.equal(await editor.inputValue(), "An unsent follow-up.");
  await page.reload();
  await editor.waitFor();
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="Message Alpha"]').value === "An unsent follow-up.");
  await page.getByRole("link", { name: "Beta", exact: false }).filter({ has: page.locator(".agents-bot-copy") }).click();
  await page.getByRole("textbox", { name: "Message Beta" }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Message Beta" }).inputValue(), "");
  assert.equal(await page.getByText("Exact Alpha instructions.", { exact: true }).count(), 0);
  await page.goto(chatUrl);
  await page.getByText("A real fixture reply.", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const drawer = page.getByRole("button", { name: "Open agent context" });
  await drawer.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Agent context" }).getByRole("tab", { name: "Chats" }).click();
  await page.locator(".agents-chat-row").getByText("Exact Alpha instructions.").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open agent context");
  assert.equal(await editor.inputValue(), "An unsent follow-up.");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.getByRole("link", { name: "New chat" }).first().click();
  await editor.waitFor();
  assert.equal(await editor.inputValue(), "");
  assert.equal(await page.getByText("A real fixture reply.", { exact: true }).count(), 0);
  await editor.fill("Manual job draft.");
  await page.getByRole("button", { name: "Review as job" }).click();
  await page.waitForURL("**/jobs/new?agent=alpha&draft=1");
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, []);
  console.log("Worker conversation fixture, retry, reload, agent isolation, Chats, keyboard and narrow drawer verified.");
} finally {
  await browser?.close();
  for (const server of servers.reverse()) {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
  await rm(fleet, { recursive: true, force: true });
}
