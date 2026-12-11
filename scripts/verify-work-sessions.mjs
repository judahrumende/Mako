import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import Database from "better-sqlite3";

const fleet = await mkdtemp(join(tmpdir(), "archipelago-work-sessions-"));
process.env.ARCHIPELAGO_HOME = fleet;
delete process.env.ARCHIPELAGO_ALLOW_PAID;
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.hostname, "127.0.0.1");
  return realFetch(input, { ...init, redirect: "error" });
};
const realNow = Date.now;
const minute = 60_000;
let offset = 0;
Date.now = () => realNow() + offset;
const setTime = at => { offset = at - realNow(); };
const servers = [];
const listen = async server => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
};
const calls = [];
let release, started;
const delayed = new Promise(resolve => { release = resolve; });
const delayedStarted = new Promise(resolve => { started = resolve; });
let browser;
try {
  process.env.ARCHIPELAGO_FIXTURE_URL = await listen(createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push(JSON.parse(body));
    if (body.includes("Current owner message:\\nResearch Zeta market outlook")) {
      started();
      await delayed;
    }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      id: `session-${calls.length}`, model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 30, completion_tokens: 8, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: "A recorded answer." } }],
    }));
  }));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await listen(createDashboardServer());
  const post = (route, body) => fetch(origin + route, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const read = async route => {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200);
    return response.json();
  };
  for (const [id, name] of [["chief-of-staff", "Chief"], ["alpha", "Alpha"], ["legacy", "Legacy"]]) {
    assert.equal((await post("/api/agents", { id, name, instructions: `Draft for ${name}.`, openRouterKey: `fixture-${id}` })).status, 201);
  }
  const { stateFile, agentDirectory } = await import("../src/local-config.ts");
  const { JobStore } = await import("../src/state/jobs.ts");
  const legacyChat = crypto.randomUUID(), legacyMessage = crypto.randomUUID();
  const legacy = new Database(stateFile(agentDirectory("legacy")));
  try {
    legacy.exec(`CREATE TABLE chief_conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, updatedAt INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE chief_messages (
      id TEXT PRIMARY KEY, conversationId TEXT NOT NULL, text TEXT NOT NULL, prompt TEXT NOT NULL, createdAt INTEGER NOT NULL,
      dispatchError TEXT, modelSelection TEXT
    );`);
    const now = Date.now();
    legacy.prepare("INSERT INTO chief_conversations(id,title,updatedAt) VALUES (?,?,?)").run(legacyChat, "Old report", now);
    legacy.prepare("INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt) VALUES (?,?,?,?,?)")
      .run(legacyMessage, legacyChat, "Research historic account activity.", "Original saved prompt", now);
    new JobStore(legacy).enqueueOnce(`worker-chat-${legacyMessage}`, "Original saved prompt", "Original saved answer");
  } finally { legacy.close(); }
  const legacyPath = `/api/agents/legacy/conversations/${legacyChat}`;
  const migrated = await read(legacyPath);
  assert.equal(migrated.id, legacyChat);
  assert.equal(migrated.title, "Old report");
  assert.equal(migrated.messages[0].id, legacyMessage);
  assert.equal(migrated.messages[0].output, "Original saved answer");
  assert.equal(migrated.workSession.grouping, "historical");
  assert.equal((await read(legacyPath)).workSession.id, migrated.workSession.id);
  assert.equal((await post(`${legacyPath}/messages`, { id: legacyMessage, text: "Research historic account activity." })).status, 202);
  browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
  const context = await browser.newContext({ viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  const alpha = "/api/agents/alpha/conversations";
  const chief = "/api/chief/conversations";
  const editor = page.getByRole("textbox", { name: "Message Alpha" });
  const send = page.getByRole("button", { name: "Send message" });
  const chatId = () => new URL(page.url()).searchParams.get("chat");
  const sendFromBrowser = async (text, name = editor) => {
    await name.fill(text);
    await send.click();
    await page.locator(".worker-chat-owner, .chief-bubble").getByText(text, { exact: true }).first().waitFor();
    await page.waitForFunction(() => {
      const turns = [...document.querySelectorAll(".worker-chat-turn .ws-run-activity, .chief-turn .ws-run-activity")];
      return turns.length > 0 && turns.every(node => node.dataset.state === "succeeded");
    });
    const id = chatId();
    assert.ok(id);
    return id;
  };
  await page.goto(origin + "/agents?bot=alpha");
  const first = await sendFromBrowser("Research Acme supplier pricing.\nUse the official price list.");
  assert.equal(await sendFromBrowser("Summarize Acme supplier pricing."), first);
  assert.equal(await sendFromBrowser("Add a shipping section to Acme supplier pricing."), first);
  const second = await sendFromBrowser("Draft a launch email for Northwind.");
  assert.notEqual(second, first, "Unrelated work within the same period belongs in a new chat.");
  const firstThread = await read(`${alpha}/${first}`);
  assert.equal(firstThread.messages.length, 3);
  assert.match(firstThread.title, /^Research Acme supplier pricing\./);
  assert.doesNotMatch(firstThread.title, /\r|\n/);
  assert.equal((await read(`${alpha}/${second}`)).messages.length, 1);
  // Renaming/reading old work is not meaningful activity.
  const lastActivity = firstThread.messages.at(-1).finishedAt;
  setTime(lastActivity + 150 * minute - 100);
  assert.equal((await post(alpha, { id: first, title: "Acme supplier pricing" })).status, 200);
  setTime(lastActivity + 150 * minute + 100);
  const third = await sendFromBrowser("Summarize Acme supplier pricing.");
  assert.notEqual(third, first);
  const thirdThread = await read(`${alpha}/${third}`);
  assert.equal(thirdThread.workSession.relatedConversationId, first);
  assert.notEqual(thirdThread.workSession.id, firstThread.workSession.id);
  assert.equal(thirdThread.messages.length, 1);
  assert.match(await page.getByRole("link", { name: "Earlier related chat" }).getAttribute("href"), new RegExp(`chat=${first}$`));
  await page.reload();
  assert.equal(chatId(), third);
  assert.equal(await sendFromBrowser("Summarize Acme supplier pricing."), third);
  await page.goto(`${origin}/agents?bot=alpha&chat=${first}`);
  assert.equal(await sendFromBrowser("Draft a completely different marketing announcement."), first);
  assert.equal((await read(`${alpha}/${first}`)).messages.length, 4);
  await page.goto(`${origin}/agents?bot=alpha&new=1`);
  const manualNew = await sendFromBrowser("Summarize Acme supplier pricing.");
  assert.notEqual(manualNew, first);
  assert.notEqual(manualNew, third);
  assert.equal((await read(`${alpha}/${manualNew}`)).messages.length, 1);
  await page.goto(`${origin}/agents?bot=alpha`);
  const ambiguous = await sendFromBrowser("Summarize Acme supplier pricing.");
  assert.ok(![first, third, manualNew].includes(ambiguous), "Independent matching sessions do not imply the same work identity.");
  const suppliers = await sendFromBrowser("Research suppliers");
  assert.equal(await sendFromBrowser("Investigate supplier pricing"), suppliers,
    "Related work with a more specific topic continues the current session.");
  assert.notEqual(await sendFromBrowser("Prepare marketing materials"), suppliers);

  await page.goto(`${origin}/chief`);
  const chiefEditor = page.getByRole("textbox", { name: "Message your Chief of Staff" });
  const chiefFirst = await sendFromBrowser("Review Atlas revenue targets.", chiefEditor);
  assert.equal(await sendFromBrowser("Summarize Atlas revenue targets.", chiefEditor), chiefFirst);
  const chiefSecond = await sendFromBrowser("Plan a staff onboarding meeting.", chiefEditor);
  assert.notEqual(chiefFirst, chiefSecond);

  // The request's selected routing, not the latest chat, survives a lost response.
  let lostResponse;
  let lostPosts = 0;
  await page.route("**/api/chief/conversations/messages", async route => {
    lostPosts++;
    const response = await route.fetch();
    lostResponse = await response.json();
    await route.abort();
  });
  await chiefEditor.fill("Research Quarterly Zenith expenses.");
  await send.click();
  await page.waitForURL(url => lostResponse && url.searchParams.get("chat") === lostResponse.conversationId);
  await page.reload();
  await page.waitForURL(url => url.searchParams.get("chat") === lostResponse.conversationId);
  await page.locator(".chief-bubble").getByText("Research Quarterly Zenith expenses.", { exact: true }).waitFor();
  await page.locator(".chief-answer").getByText("A recorded answer.", { exact: true }).waitFor();
  assert.equal(chatId(), lostResponse.conversationId);
  assert.equal((await read(`${chief}/${chatId()}`)).messages.length, 1);
  assert.equal(lostPosts, 1);
  assert.equal(await page.getByRole("button", { name: "Retry same message" }).count(), 0);
  await page.unroute("**/api/chief/conversations/messages");
  assert.equal(calls.filter(call => call.messages?.at(-1)?.content?.includes("Current owner message:\nResearch Quarterly Zenith expenses.")).length, 1);

  const activeRequest = { id: crypto.randomUUID(), text: "Research Zeta market outlook" };
  const activeResponse = await post(`${alpha}/messages`, activeRequest);
  assert.equal(activeResponse.status, 202);
  const activeChat = (await activeResponse.json()).conversationId;
  await page.goto(`${origin}/agents?bot=alpha&chat=${activeChat}`);
  await page.waitForFunction(async ({ alpha, activeChat }) => {
    const { messages } = await fetch(`${alpha}/${activeChat}`).then(response => response.json());
    return messages[0].state === "running";
  }, { alpha, activeChat }).catch(async error => {
    console.error(await read(`${alpha}/${activeChat}`));
    throw error;
  });
  await Promise.race([delayedStarted, new Promise((_, reject) => {
    setTimeout(() => reject(new Error("Long-running request did not reach the fixture.")), 5000).unref();
  })]);
  const runningAt = Date.now();
  const previousOffset = offset;
  setTime(runningAt + 151 * minute);
  const related = await post(`${alpha}/messages`, { id: crypto.randomUUID(), text: "Summarize Zeta market outlook" });
  // The existing one-pending-message contract protects the follow-up's response context.
  assert.equal(related.status, 400);
  assert.match((await related.json()).error, /Wait for the current response/);
  assert.equal((await read(`${alpha}/${activeChat}`)).workSession.active, true);
  const unrelated = await post(`${alpha}/messages`, { id: crypto.randomUUID(), text: "Organize office furniture inventory." });
  assert.equal(unrelated.status, 202);
  assert.notEqual((await unrelated.json()).conversationId, activeChat);
  offset = previousOffset;
  release();
  await page.getByText("A recorded answer.", { exact: true }).waitFor();
  const completedAt = (await read(`${alpha}/${activeChat}`)).messages[0].finishedAt;
  assert.ok(completedAt);
  setTime(completedAt + 149 * minute);
  const follow = await post(`${alpha}/messages`, { id: crypto.randomUUID(), text: "Summarize Zeta market outlook" });
  assert.equal(follow.status, 202);
  assert.equal((await follow.json()).conversationId, activeChat);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open agent context" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Agent context" }).getByRole("tab", { name: "Chats" }).click();
  await page.keyboard.press("Escape");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(errors, []);
  console.log("Automatic and selected sessions, related and unrelated work, clock boundary, running work, references, titles, and reload/retry verified.");
} finally {
  Date.now = realNow;
  release();
  await browser?.close();
  for (const server of servers.reverse()) {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
  await rm(fleet, { recursive: true, force: true });
}
